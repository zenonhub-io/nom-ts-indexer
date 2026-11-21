import type { Knex } from 'knex';
import type { IndexedAccountBlockEvent } from '../../../src/plugins/types.js';
import { PROTOCOL_ID, TOKEN_CONTRACT_ADDRESS, ZERO_ADDRESS } from './constants.js';
import { decodeEnvelope } from './envelope/decode.js';
import { parseStrict } from './envelope/strict-json.js';
import * as chain from './chain.js';
import { handleCollection } from './handlers/collection.js';
import { handleInscribe } from './handlers/inscribe.js';
import { handleTransfer } from './handlers/transfer.js';
import { moveSlots } from './handlers/zts-transfer.js';
import { reject, type HandlerContext, type OpName, type Outcome } from './handlers/common.js';
import * as collectionsRepo from './repository/collections.js';
import type { RejectReason, Zrc321Envelope } from './types.js';

const USER_SEND = 2;
const CONTRACT_SEND = 4;
const CONTRACT_RECEIVE = 5;
const SIGNATURE = Buffer.from(`"${PROTOCOL_ID}"`);

const HANDLERS: Record<OpName, (h: HandlerContext) => Promise<Outcome>> = {
  collection: handleCollection,
  inscribe: handleInscribe,
  transfer: handleTransfer,
};

/** What one block contributes: an envelope to apply, or a rejection to record. */
type Decision = { kind: 'apply'; envelope: Zrc321Envelope } | { kind: 'record'; outcome: Outcome };

/** A change to bound holdings that a block causes. */
interface SlotEffect {
  collection: string;
  from: string;
  to: string;
  amount: bigint;
}

function knownOp(value: unknown): OpName | undefined {
  return typeof value === 'string' && Object.hasOwn(HANDLERS, value)
    ? (value as OpName)
    : undefined;
}

/**
 * Applies the blocks of one network to the plugin tables. Each block that
 * carries an op or moves a bound token is applied behind a cursor, so a
 * redelivered block changes nothing. Given the registry's transaction, a
 * block runs in it and commits with the plugin's watermark; given a plain
 * connection, it runs in a transaction of its own. Errors propagate: the
 * block rolls back and the registry halts the plugin.
 */
export class Pipeline {
  /** Token standard to collection slug, for every bound collection. */
  private readonly bound = new Map<string, string>();
  private readonly issueCalls = new Map<string, chain.IssueCall>();

  constructor(
    private readonly db: Knex,
    private readonly activationHeight: bigint | null,
  ) {}

  /** Load the bound collections that earlier runs registered. */
  async init(): Promise<void> {
    this.bound.clear();
    for (const row of await collectionsRepo.boundTokens(this.db)) {
      this.bound.set(row.token_standard, row.slug);
    }
  }

  async process(delivered: IndexedAccountBlockEvent, db: Knex = this.db): Promise<void> {
    const event = normalise(delivered);
    const effect = await this.slotEffect(event);
    const decision = this.decide(event);
    if (effect === null && decision === null) return;

    const registered: [string, string][] = [];
    const work = async (tx: Knex.Transaction): Promise<void> => {
      const state = await tx('zrc321_state').where({ id: 1 }).forUpdate().first();
      const height = event.momentum.height;
      const cursorHeight = BigInt(state.cursor_height);
      if (
        height < cursorHeight ||
        (height === cursorHeight && BigInt(event.accountBlockId) <= BigInt(state.cursor_block_id))
      ) {
        return;
      }

      // The token effect of a block applies first, then its op
      if (effect !== null) {
        await moveSlots(tx, {
          ...effect,
          height,
          blockHash: event.hash,
        });
      }

      if (decision !== null) {
        const outcome =
          decision.kind === 'record'
            ? decision.outcome
            : await this.apply(tx, event, decision.envelope, registered);

        await tx('zrc321_ops').insert({
          block_hash: event.hash,
          momentum_height: height.toString(),
          from_address: event.fromAddress,
          to_address: event.toAddress,
          op: outcome.op ?? null,
          collection: outcome.collection ?? null,
          inscription_id: outcome.inscriptionId ?? null,
          status: outcome.status,
          reason: outcome.status === 'rejected' ? outcome.reason : null,
          version: outcome.version ?? null,
        });
      }
      await tx('zrc321_state').where({ id: 1 }).update({
        cursor_height: height.toString(),
        cursor_block_id: event.accountBlockId,
        cursor_block_hash: event.hash,
      });
    };
    await (db.isTransaction ? work(db as Knex.Transaction) : db.transaction(work));

    for (const [standard, slug] of registered) this.bound.set(standard, slug);
  }

  /** The slot change a block causes in a registered bound collection, if any. */
  private async slotEffect(event: IndexedAccountBlockEvent): Promise<SlotEffect | null> {
    if (this.bound.size === 0) return null;

    const isSend = event.blockType === USER_SEND || event.blockType === CONTRACT_SEND;
    if (isSend && event.tokenStandard !== null) {
      const collection = this.bound.get(event.tokenStandard);
      const amount = BigInt(event.amount);
      if (collection === undefined || amount === 0n || event.fromAddress === event.toAddress) {
        return null;
      }
      return { collection, from: event.fromAddress, to: event.toAddress, amount };
    }

    // A successful call to the token contract that carried a bound token is a burn
    const isBurn =
      event.blockType === CONTRACT_RECEIVE &&
      event.fromAddress === TOKEN_CONTRACT_ADDRESS &&
      event.callStatus === 1 &&
      event.pairedBlockHash !== null;
    if (!isBurn) return null;

    const send = await chain.pairedSend(this.db, event.pairedBlockHash as string);
    const collection = send.tokenStandard === null ? undefined : this.bound.get(send.tokenStandard);
    if (collection === undefined || send.amount === 0n) return null;
    return { collection, from: TOKEN_CONTRACT_ADDRESS, to: ZERO_ADDRESS, amount: send.amount };
  }

  /** `null`: the block needs no row and no state change. */
  private decide(event: IndexedAccountBlockEvent): Decision | null {
    if (event.blockType !== USER_SEND || event.rawData.length === 0) return null;

    const active = this.activationHeight !== null && event.momentum.height >= this.activationHeight;
    const decoded = decodeEnvelope(event.rawData);

    if (decoded !== null && decoded.ok) {
      if (!active) {
        const op = knownOp(decoded.envelope.op);
        return { kind: 'record', outcome: reject('before_activation', { op }) };
      }
      return { kind: 'apply', envelope: decoded.envelope };
    }

    // Data that names the protocol but is not a strict JSON envelope
    if (!active || !event.rawData.includes(SIGNATURE)) return null;
    const errorClass = decoded === null ? parseFailure(event.rawData) : decoded.class;
    if (errorClass === null) return null;
    const reason: RejectReason = errorClass === 'duplicate_key' ? 'duplicate_key' : 'invalid_json';
    return { kind: 'record', outcome: reject(reason, {}) };
  }

  private async apply(
    tx: Knex.Transaction,
    event: IndexedAccountBlockEvent,
    envelope: Zrc321Envelope,
    registered: [string, string][],
  ): Promise<Outcome> {
    const op = knownOp(envelope.op);
    if (op === undefined) return reject('invalid_op', {});

    return HANDLERS[op]({
      tx,
      event,
      envelope,
      signer: event.fromAddress,
      height: event.momentum.height,
      firstBlock: (address) => chain.firstBlockMomentumHeight(tx, address),
      issueCall: (standard) => this.issueCall(tx, standard),
      tokenHistory: (standard, upToBlockId) => chain.tokenHistory(tx, standard, upToBlockId),
      registerBound: (standard, slug) => registered.push([standard, slug]),
    });
  }

  /** Looks the call up once its receive exists, since a found call never changes after that. */
  private async issueCall(tx: Knex.Transaction, standard: string): Promise<chain.IssueCall | null> {
    const cached = this.issueCalls.get(standard);
    if (cached !== undefined) return cached;

    const call = await chain.issueCall(tx, standard);
    if (call !== null && call.receiveStatus !== null) this.issueCalls.set(standard, call);
    return call;
  }
}

/**
 * Live dispatch builds heights as bigint, while catch-up passes the
 * strings Postgres returns for bigint columns. Every height the pipeline
 * compares or stores is a bigint from here on.
 */
function normalise(event: IndexedAccountBlockEvent): IndexedAccountBlockEvent {
  return {
    ...event,
    height: BigInt(event.height),
    momentum: { ...event.momentum, height: BigInt(event.momentum.height) },
  };
}

/** The class when data that is not an envelope fails strict parsing, else `null`. */
function parseFailure(raw: Buffer): string | null {
  const parsed = parseStrict(raw);
  return parsed.ok ? null : parsed.class;
}
