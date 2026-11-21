import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Knex } from 'knex';
import type { IndexedAccountBlockEvent } from '../../../../src/plugins/types.js';
import { resetPlugin } from '../../src/reset.js';

const require = createRequire(import.meta.url);
const migrations = [require('../../migrations/20261117000001_zms_init.cjs')] as {
  up(knex: Knex): Promise<void>;
}[];

/** Produces every seeded momentum and owns every seeded token. */
const ZERO_ADDRESS = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f';

const TOKEN_NAMES: Record<string, { name: string; symbol: string; decimals: number }> = {
  zts1znnxxxxxxxxxxxxx9z4ulx: { name: 'ZNN', symbol: 'ZNN', decimals: 8 },
  zts1qsrxxxxxxxxxxxxxmrhjll: { name: 'QSR', symbol: 'QSR', decimals: 8 },
};

export async function createPluginTables(db: Knex): Promise<void> {
  for (const migration of migrations) await migration.up(db);
}

/** Empty the core rows the harness seeds and every plugin table. */
export async function clearAll(db: Knex): Promise<void> {
  await db.raw(
    'TRUNCATE nom_account_block_data, nom_account_blocks, nom_momentums, nom_tokens, nom_accounts RESTART IDENTITY CASCADE',
  );
  await resetPlugin(db);
}

export interface SeedAccount {
  address: string;
  /** The Ed25519 public key in hex, written to `nom_accounts.public_key` as base64. */
  publicKey?: string | null;
}

export interface SeedBlock {
  hash: string;
  type: number;
  from: string;
  to: string;
  data: Buffer;
  token?: string;
  amount?: string;
}

export interface SeedMomentum {
  height: number;
  /** Unix seconds. Defaults to the height. */
  timestamp?: number;
  blocks: SeedBlock[];
}

/**
 * Write the core rows of a scripted chain and return the events the
 * indexer would deliver, in core id order. Listed accounts are written
 * first, in list order. Blocks get ids in the order they are listed.
 */
export async function seedChain(
  db: Knex,
  accounts: SeedAccount[],
  momentums: SeedMomentum[],
): Promise<IndexedAccountBlockEvent[]> {
  const accountIds = new Map<string, number>();
  const chainHeights = new Map<string, number>();
  const tokenIds = new Map<string, number>();

  const ensureAccount = async (address: string, publicKey?: string | null): Promise<number> => {
    const known = accountIds.get(address);
    if (known !== undefined) return known;
    const [row] = await db('nom_accounts')
      .insert({
        address,
        public_key: publicKey ? Buffer.from(publicKey, 'hex').toString('base64') : null,
      })
      .returning('id');
    accountIds.set(address, row.id);
    return row.id;
  };

  const ensureToken = async (standard: string): Promise<number> => {
    const known = tokenIds.get(standard);
    if (known !== undefined) return known;
    const meta = TOKEN_NAMES[standard] ?? { name: 'Token', symbol: 'TKN', decimals: 0 };
    const [row] = await db('nom_tokens')
      .insert({
        ...meta,
        owner_id: await ensureAccount(ZERO_ADDRESS),
        domain: 'zenon.network',
        token_standard: standard,
      })
      .returning('id');
    tokenIds.set(standard, row.id);
    return row.id;
  };

  for (const account of accounts) await ensureAccount(account.address, account.publicKey);
  const producer = await ensureAccount(ZERO_ADDRESS);

  const events: IndexedAccountBlockEvent[] = [];
  for (const momentum of momentums) {
    const timestamp = momentum.timestamp ?? momentum.height;
    const createdAt = new Date(timestamp * 1000);
    const hash = createHash('sha256').update(`momentum ${momentum.height}`).digest('hex');
    const [row] = await db('nom_momentums')
      .insert({
        height: momentum.height,
        hash,
        producer_account_id: producer,
        created_at: createdAt,
      })
      .returning('id');
    const momentumEvent = {
      momentumId: row.id as number,
      height: BigInt(momentum.height),
      hash,
      timestamp,
    };

    for (const block of momentum.blocks) {
      const chainHeight = (chainHeights.get(block.from) ?? 0) + 1;
      chainHeights.set(block.from, chainHeight);
      const [inserted] = await db('nom_account_blocks')
        .insert({
          block_type: block.type,
          height: chainHeight,
          account_id: await ensureAccount(block.from),
          to_account_id: await ensureAccount(block.to),
          momentum_id: row.id,
          hash: block.hash,
          created_at: createdAt,
          token_id: block.token === undefined ? null : await ensureToken(block.token),
          amount: block.amount ?? '0',
        })
        .returning('id');
      if (block.data.length > 0) {
        await db('nom_account_block_data').insert({
          account_block_id: inserted.id,
          raw: block.data.toString('base64'),
        });
      }
      events.push({
        accountBlockId: inserted.id,
        hash: block.hash,
        blockType: block.type,
        height: BigInt(chainHeight),
        fromAddress: block.from,
        toAddress: block.to,
        amount: block.amount ?? '0',
        tokenStandard: block.token ?? null,
        rawData: block.data,
        decodedArgs: null,
        momentum: momentumEvent,
        contractMethod: null,
        pairedBlockHash: null,
        callStatus: null,
      });
    }
  }
  return events;
}

export interface Snapshot {
  messages: Record<string, unknown>[];
  threads: Record<string, unknown>[];
  state: Record<string, unknown>;
}

/** Every plugin row, messages without `seq` and in chain order. */
export async function snapshot(db: Knex): Promise<Snapshot> {
  const messages = await db('zms_messages')
    .orderBy('momentum_height')
    .orderByRaw('block_hash COLLATE "C"');
  return {
    messages: messages.map(({ seq: _seq, ...rest }) => rest),
    threads: await db('zms_threads').orderBy(['address', 'counterparty']),
    state: await db('zms_state').where({ id: 1 }).first(),
  };
}

export interface VectorBlock {
  hash: string;
  type: number;
  from: string;
  to: string;
  data_base64: string;
  token?: string;
  amount?: string;
}

/** A state vector of `vectors/state/`, the format of `vectors/README.md`. */
export interface StateVector {
  name: string;
  momentums: { height: number; blocks: VectorBlock[] }[];
  expect: {
    messages: {
      hash: string;
      momentumHeight: number;
      from: string;
      to: string;
      version: number;
      dataLength: number;
    }[];
  };
}

/** The fixture chain `api/chain.json`. */
export interface ChainFile {
  name: string;
  indexed_height: number;
  accounts: { address: string; public_key: string | null }[];
  momentums: { height: number; timestamp: number; blocks: VectorBlock[] }[];
}

/** Seed the core rows of a state vector or fixture chain. */
export async function loadChain(
  db: Knex,
  chain: { momentums: (StateVector | ChainFile)['momentums']; accounts?: ChainFile['accounts'] },
): Promise<IndexedAccountBlockEvent[]> {
  return seedChain(
    db,
    (chain.accounts ?? []).map((a) => ({ address: a.address, publicKey: a.public_key })),
    chain.momentums.map((m) => ({
      height: m.height,
      timestamp: 'timestamp' in m ? m.timestamp : undefined,
      blocks: m.blocks.map((b) => ({
        hash: b.hash,
        type: b.type,
        from: b.from,
        to: b.to,
        token: b.token,
        amount: b.amount,
        data: Buffer.from(b.data_base64, 'base64'),
      })),
    })),
  );
}
