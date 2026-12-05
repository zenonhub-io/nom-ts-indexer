import type { Knex } from 'knex';
import { ztsFromHash } from '../../../src/helpers/zts-from-hash.js';
import { TOKEN_CONTRACT_ADDRESS, ZERO_ADDRESS } from './constants.js';

/**
 * Core reads. Each reads immutable history, so replay and live indexing
 * give the same answer.
 */

/**
 * Momentum height that confirmed the address's account-chain block at
 * height 1, or `null` when the address has none.
 */
export async function firstBlockMomentumHeight(db: Knex, address: string): Promise<bigint | null> {
  const row = await db('nom_accounts as acc')
    .join('nom_account_blocks as ab', 'ab.account_id', 'acc.id')
    .join('nom_momentums as m', 'ab.momentum_id', 'm.id')
    .where('acc.address', address)
    .where('ab.height', 1)
    .select('m.height')
    .first();
  return row ? BigInt(row.height) : null;
}

/** Hash of the core block with this id, or `null` when none exists. */
export async function blockHashById(db: Knex, id: string): Promise<string | null> {
  const row = await db('nom_account_blocks').where({ id }).select('hash').first();
  return row ? row.hash : null;
}

export interface IssueCall {
  issuer: string;
  decimals: number;
  isMintable: boolean;
  totalSupply: bigint;
  /** Status of the token contract's receive of the call, `null` when not received yet. */
  receiveStatus: number | null;
  /** Momentum height that confirmed the receive, `null` when not received yet. */
  receiveMomentumHeight: bigint | null;
}

/**
 * The `IssueToken` call that created `tokenStandard`: a user send to the
 * token contract whose hash derives the standard. The call arguments, the
 * sender and the receive are immutable, unlike the token's current state.
 */
export async function issueCall(db: Knex, tokenStandard: string): Promise<IssueCall | null> {
  const rows = await db('nom_account_blocks as ab')
    .join('nom_contract_methods as cm', 'ab.contract_method_id', 'cm.id')
    .join('nom_contracts as con', 'cm.contract_id', 'con.id')
    .join('nom_accounts as sender', 'ab.account_id', 'sender.id')
    .join('nom_accounts as target', 'ab.to_account_id', 'target.id')
    .join('nom_account_block_data as data', 'data.account_block_id', 'ab.id')
    .leftJoin('nom_account_blocks as rec', 'ab.paired_account_block_id', 'rec.id')
    .leftJoin('nom_momentums as mom', 'rec.momentum_id', 'mom.id')
    .where({ 'ab.block_type': 2, 'cm.name': 'IssueToken', 'con.name': 'Token Contract' })
    .where('target.address', TOKEN_CONTRACT_ADDRESS)
    .whereNotNull('data.decoded')
    .orderBy('ab.id')
    .select(
      'ab.hash',
      'sender.address as issuer',
      'rec.call_status',
      'mom.height as receive_height',
      db.raw("data.decoded::jsonb ->> 'decimals' as decimals"),
      db.raw("data.decoded::jsonb ->> 'isMintable' as is_mintable"),
      db.raw("data.decoded::jsonb ->> 'totalSupply' as total_supply"),
    );

  for (const row of rows) {
    if (ztsFromHash(row.hash) !== tokenStandard) continue;
    return {
      issuer: row.issuer,
      decimals: Number(row.decimals),
      isMintable: row.is_mintable !== 'false',
      totalSupply: BigInt(row.total_supply),
      receiveStatus: row.call_status ?? null,
      receiveMomentumHeight: row.receive_height === null ? null : BigInt(row.receive_height),
    };
  }
  return null;
}

/** One step of a token's history that can move slots. */
export interface HistoryRow {
  kind: 'send' | 'burn';
  blockId: number;
  hash: string;
  from: string;
  to: string;
  amount: bigint;
  momentumHeight: bigint;
}

const HISTORY_PAGE = 10_000;

/**
 * Every send of `tokenStandard` (types 2 and 4, non-zero amount) with a
 * block id up to and including `upToBlockId`, in chain order, read in
 * pages by block id. A send to the token contract that the contract
 * received successfully is followed by a `burn` step at the receive.
 * Missing core rows throw: the core is inconsistent and the plugin halts.
 */
export async function* tokenHistory(
  db: Knex,
  tokenStandard: string,
  upToBlockId: number,
): AsyncGenerator<HistoryRow> {
  const token = await db('nom_tokens')
    .where({ token_standard: tokenStandard })
    .select('id')
    .first();
  if (!token) throw new Error(`token ${tokenStandard} has an issue call but no token row`);
  const tokenContract = await db('nom_accounts')
    .where({ address: TOKEN_CONTRACT_ADDRESS })
    .select('id')
    .first();
  if (!tokenContract) throw new Error('the token contract has no account row');

  // Burn steps sit at the receive, after the send, so they wait for the sends before them
  let pendingBurns: HistoryRow[] = [];
  let after = 0;
  for (;;) {
    const rows = await db('nom_account_blocks as ab')
      .join('nom_accounts as from_acc', 'ab.account_id', 'from_acc.id')
      .join('nom_accounts as to_acc', 'ab.to_account_id', 'to_acc.id')
      .join('nom_momentums as mom', 'ab.momentum_id', 'mom.id')
      .leftJoin('nom_account_blocks as rec', function () {
        this.on('rec.paired_account_block_id', 'ab.id')
          .andOnVal('rec.block_type', 5)
          .andOnVal('rec.call_status', 1);
      })
      .leftJoin('nom_momentums as rec_mom', 'rec.momentum_id', 'rec_mom.id')
      .where('ab.token_id', token.id)
      .whereIn('ab.block_type', [2, 4])
      .whereNot('ab.amount', '0')
      .where('ab.id', '>', after)
      .where('ab.id', '<=', upToBlockId)
      .orderBy('ab.id')
      .limit(HISTORY_PAGE)
      .select(
        'ab.id',
        'ab.hash',
        'ab.amount',
        'from_acc.address as from_address',
        'to_acc.address as to_address',
        'mom.height as momentum_height',
        'rec.id as rec_id',
        'rec.hash as rec_hash',
        'rec_mom.height as rec_height',
        'rec.account_id as rec_account_id',
      );

    for (const row of rows) {
      const ready = pendingBurns.filter((burn) => burn.blockId < row.id);
      pendingBurns = pendingBurns.filter((burn) => burn.blockId > row.id);
      yield* ready;

      yield {
        kind: 'send',
        blockId: row.id,
        hash: row.hash,
        from: row.from_address,
        to: row.to_address,
        amount: BigInt(row.amount),
        momentumHeight: BigInt(row.momentum_height),
      };
      if (
        row.rec_id !== null &&
        row.rec_id <= upToBlockId &&
        row.rec_account_id === tokenContract.id
      ) {
        pendingBurns.push({
          kind: 'burn',
          blockId: row.rec_id,
          hash: row.rec_hash,
          from: TOKEN_CONTRACT_ADDRESS,
          to: ZERO_ADDRESS,
          amount: BigInt(row.amount),
          momentumHeight: BigInt(row.rec_height),
        });
        pendingBurns.sort((a, b) => a.blockId - b.blockId);
      }
    }

    if (rows.length < HISTORY_PAGE) break;
    after = rows[rows.length - 1].id;
  }
  yield* pendingBurns;
}

/**
 * The token and amount of the send block with this hash. A missing block,
 * or a block with an amount and no token row, means the core is
 * inconsistent and throws.
 */
export async function pairedSend(
  db: Knex,
  hash: string,
): Promise<{ tokenStandard: string | null; amount: bigint }> {
  const row = await db('nom_account_blocks as ab')
    .leftJoin('nom_tokens as tok', 'ab.token_id', 'tok.id')
    .where('ab.hash', hash)
    .select('tok.token_standard', 'ab.amount')
    .first();
  if (!row) throw new Error(`paired send ${hash} is missing`);
  if (row.token_standard === null && row.amount !== '0') {
    throw new Error(`paired send ${hash} carries an amount but no token row`);
  }
  return { tokenStandard: row.token_standard, amount: BigInt(row.amount) };
}
