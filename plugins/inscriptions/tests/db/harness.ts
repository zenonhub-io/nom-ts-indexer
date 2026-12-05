import { createRequire } from 'node:module';
import type { Knex } from 'knex';
import type { IndexedAccountBlockEvent } from '../../../../src/plugins/types.js';
import { ACTIVATION_HEIGHTS } from '../../src/constants.js';
import { Pipeline } from '../../src/pipeline.js';
import { resetPlugin } from '../../src/reset.js';

const require = createRequire(import.meta.url);
const migrations = [
  require('../../migrations/20261115000001_zrc321_init.cjs'),
  require('../../migrations/20261116000001_zrc321_encrypted_no_updater.cjs'),
  require('../../migrations/20261116000002_zrc321_read_model.cjs'),
] as { up(knex: Knex): Promise<void> }[];

export async function createPluginTables(db: Knex): Promise<void> {
  for (const migration of migrations) await migration.up(db);
}

/** Empty the core rows the harness seeds and every plugin table. */
export async function clearAll(db: Knex): Promise<void> {
  await db.raw(
    'TRUNCATE nom_account_blocks, nom_momentums, nom_accounts, nom_tokens, nom_contracts, nom_contract_methods RESTART IDENTITY CASCADE',
  );
  await resetPlugin(db);
}

export interface SeedBlock {
  hash: string;
  type: number;
  from: string;
  to: string;
  data: Buffer;
  momentum: number;
  token?: string;
  amount?: string;
  pairedHash?: string;
  callStatus?: number;
}

/** A token issued by an IssueToken call that the token contract received. */
export interface SeedToken {
  tokenStandard: string;
  issueHash: string;
  /** Hash of the token contract's receive of the call. */
  receiveHash: string;
  /** Hash of the contract's send that hands the supply to the issuer. */
  supplyHash: string;
  issuer: string;
  decimals: number;
  isMintable: boolean;
  totalSupply: string;
  issuedAtHeight: number;
  /** Status of the contract's receive of the call. Defaults to 1. */
  callStatus?: number;
  /** Owner in `nom_tokens` now, when an UpdateToken moved it. Defaults to the issuer. */
  currentOwner?: string;
}

export interface SeedAccount {
  address: string;
  /** The Ed25519 public key in hex, written to `nom_accounts.public_key` as base64. */
  publicKey?: string | null;
  /** Momentum height that confirms the account's first block, or absent. */
  firstBlockHeight?: number;
}

export interface Seeded {
  events: IndexedAccountBlockEvent[];
}

/**
 * Write the core rows a scripted chain implies and return the events the
 * indexer would deliver. An account with `firstBlockHeight` gets a first
 * block in that momentum. For any other account its first listed block is
 * its first block.
 */
export async function seedChain(
  db: Knex,
  accounts: SeedAccount[],
  blocks: SeedBlock[],
  tokens: SeedToken[] = [],
  /** Momentum timestamps in Unix seconds by height. Every listed height gets a momentum. A momentum without an entry uses its height as the timestamp. */
  timestamps: Map<number, number> = new Map(),
): Promise<Seeded> {
  const accountIds = new Map<string, number>();
  const chainHeights = new Map<string, number>();

  const publicKeys = new Map(accounts.map((a) => [a.address, a.publicKey ?? null]));
  const ensureAccount = async (address: string): Promise<number> => {
    const known = accountIds.get(address);
    if (known !== undefined) return known;
    const publicKey = publicKeys.get(address);
    const [row] = await db('nom_accounts')
      .insert({
        address,
        public_key: publicKey ? Buffer.from(publicKey, 'hex').toString('base64') : null,
      })
      .returning('id');
    accountIds.set(address, row.id);
    return row.id;
  };

  const producer = await ensureAccount('z1producer');
  const heights = new Set<number>([
    ...blocks.map((b) => b.momentum),
    ...accounts.flatMap((a) => (a.firstBlockHeight === undefined ? [] : [a.firstBlockHeight])),
    ...tokens.map((t) => t.issuedAtHeight),
    ...timestamps.keys(),
  ]);
  const seconds = (height: number): number => timestamps.get(height) ?? height;
  const momentumIds = new Map<number, number>();
  for (const height of [...heights].sort((a, b) => a - b)) {
    const [row] = await db('nom_momentums')
      .insert({
        height,
        hash: `m${height}`,
        producer_account_id: producer,
        created_at: new Date(seconds(height) * 1000),
      })
      .returning('id');
    momentumIds.set(height, row.id);
  }

  const tokenIds = new Map<string, number>();
  const blockIds = new Map<string, number>();

  const insertBlock: InsertBlock = async (hash, type, from, to, momentum, extra = {}) => {
    const chainHeight = (chainHeights.get(from) ?? 0) + 1;
    chainHeights.set(from, chainHeight);
    const [row] = await db('nom_account_blocks')
      .insert({
        block_type: type,
        height: chainHeight,
        account_id: await ensureAccount(from),
        to_account_id: await ensureAccount(to),
        momentum_id: momentumIds.get(momentum),
        hash,
        created_at: new Date(seconds(momentum) * 1000),
        token_id: extra.token === undefined ? null : tokenIds.get(extra.token),
        amount: extra.amount ?? '0',
        call_status: extra.callStatus ?? null,
        contract_method_id: extra.methodId ?? null,
        paired_account_block_id:
          extra.pairedHash === undefined ? null : blockIds.get(extra.pairedHash),
      })
      .returning('id');
    blockIds.set(hash, row.id);
    if (extra.pairedHash !== undefined) {
      await db('nom_account_blocks')
        .where({ id: blockIds.get(extra.pairedHash) })
        .update({ paired_account_block_id: row.id });
    }
    return { id: row.id as number, chainHeight };
  };

  for (const account of accounts) {
    if (account.firstBlockHeight === undefined) continue;
    await insertBlock(
      `first-${account.address}`.padEnd(64, '0').slice(0, 64),
      2,
      account.address,
      account.address,
      account.firstBlockHeight,
    );
  }

  if (tokens.length > 0) await seedTokens(db, tokens, ensureAccount, insertBlock, tokenIds);

  const events: IndexedAccountBlockEvent[] = [];
  for (const block of blocks) {
    const { id, chainHeight } = await insertBlock(
      block.hash,
      block.type,
      block.from,
      block.to,
      block.momentum,
      {
        token: block.token,
        amount: block.amount,
        pairedHash: block.pairedHash,
        callStatus: block.callStatus,
      },
    );
    if (block.data.length > 0) {
      await db('nom_account_block_data').insert({
        account_block_id: id,
        raw: block.data.toString('base64'),
      });
    }
    events.push({
      accountBlockId: id,
      hash: block.hash,
      blockType: block.type,
      height: BigInt(chainHeight),
      fromAddress: block.from,
      toAddress: block.to,
      amount: block.amount ?? '0',
      tokenStandard: block.token ?? null,
      rawData: block.data,
      decodedArgs: null,
      momentum: {
        momentumId: momentumIds.get(block.momentum) as number,
        height: BigInt(block.momentum),
        hash: `m${block.momentum}`,
        timestamp: seconds(block.momentum),
      },
      contractMethod: null,
      pairedBlockHash: block.pairedHash ?? null,
      callStatus: block.callStatus ?? null,
    });
  }
  return { events };
}

export interface Snapshot {
  ops: Record<string, unknown>[];
  collections: Record<string, unknown>[];
  inscriptions: Record<string, unknown>[];
  holdings: Record<string, unknown>[];
}

function withoutSeq(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map(({ seq: _seq, ...rest }) => rest);
}

export async function snapshot(db: Knex): Promise<Snapshot> {
  return {
    ops: withoutSeq(await db('zrc321_ops').orderBy('seq')),
    collections: withoutSeq(await db('zrc321_collections').orderBy('seq')).map(
      // The owner, holder and burned counts are derived for the hub, not protocol state
      ({ owner_count: _o, holder_count: _h, burned_count: _b, ...rest }) => rest,
    ),
    inscriptions: withoutSeq(await db('zrc321_inscriptions').orderBy('seq')),
    holdings: await db('zrc321_bound_holdings').orderBy(['collection', 'slot_id']),
  };
}

const TOKEN_CONTRACT = 'z1qxemdeddedxt0kenxxxxxxxxxxxxxxxxh9amk0';

type InsertBlock = (
  hash: string,
  type: number,
  from: string,
  to: string,
  momentum: number,
  extra?: {
    token?: string;
    amount?: string;
    pairedHash?: string;
    callStatus?: number;
    methodId?: number;
  },
) => Promise<{ id: number; chainHeight: number }>;

/**
 * Write each token's IssueToken send, the contract's receive and the send
 * that hands the supply to the issuer, plus the token row.
 */
async function seedTokens(
  db: Knex,
  tokens: SeedToken[],
  ensureAccount: (address: string) => Promise<number>,
  insertBlock: InsertBlock,
  tokenIds: Map<string, number>,
): Promise<void> {
  const contractAccount = await ensureAccount(TOKEN_CONTRACT);
  const [contract] = await db('nom_contracts')
    .insert({ account_id: contractAccount, name: 'Token Contract' })
    .returning('id');
  const [method] = await db('nom_contract_methods')
    .insert({
      contract_id: contract.id,
      name: 'IssueToken',
      signature: 'IssueToken()',
      fingerprint: 'aaaaaaaa',
    })
    .returning('id');

  for (const token of tokens) {
    const [row] = await db('nom_tokens')
      .insert({
        decimals: token.decimals,
        owner_id: await ensureAccount(token.currentOwner ?? token.issuer),
        name: 'Token',
        symbol: 'TKN',
        domain: 'example.com',
        token_standard: token.tokenStandard,
        total_supply: token.totalSupply,
        max_supply: token.totalSupply,
        is_mintable: token.isMintable,
      })
      .returning('id');
    tokenIds.set(token.tokenStandard, row.id);

    const call = await insertBlock(
      token.issueHash,
      2,
      token.issuer,
      TOKEN_CONTRACT,
      token.issuedAtHeight,
      {
        methodId: method.id,
      },
    );
    await db('nom_account_block_data').insert({
      account_block_id: call.id,
      raw: '',
      decoded: JSON.stringify({
        tokenName: 'Token',
        tokenSymbol: 'TKN',
        tokenDomain: 'example.com',
        totalSupply: token.totalSupply,
        maxSupply: token.totalSupply,
        decimals: token.decimals,
        isMintable: token.isMintable,
        isBurnable: true,
        isUtility: false,
      }),
    });
    await insertBlock(token.receiveHash, 5, TOKEN_CONTRACT, token.issuer, token.issuedAtHeight, {
      pairedHash: token.issueHash,
      callStatus: token.callStatus ?? 1,
    });
    await insertBlock(token.supplyHash, 4, TOKEN_CONTRACT, token.issuer, token.issuedAtHeight, {
      token: token.tokenStandard,
      amount: token.totalSupply,
    });
  }
}

const ZERO = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f';

const EXPECTED_TRAITS = `
  SELECT DISTINCT i.collection, i.number, a.elem ->> 'trait_type' AS trait_type, a.elem ->> 'value' AS value
  FROM zrc321_inscriptions i,
    LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(i.ext -> 'attributes.v1') = 'array' THEN i.ext -> 'attributes.v1' ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS a(elem, n)
  WHERE a.n <= 50
    AND jsonb_typeof(a.elem) = 'object'
    AND jsonb_typeof(a.elem -> 'trait_type') = 'string'
    AND jsonb_typeof(a.elem -> 'value') = 'string'
    AND char_length(a.elem ->> 'trait_type') BETWEEN 1 AND 128
    AND char_length(a.elem ->> 'value') BETWEEN 1 AND 128
`;

/**
 * Compare the derived read tables with the same figures computed by plain
 * SQL over the state tables. Returns one line per difference.
 */
export async function readModelMismatches(db: Knex): Promise<string[]> {
  const problems: string[] = [];
  const check = async (label: string, sql: string, bindings: unknown[] = []) => {
    const { rows } = await db.raw(sql, bindings as never);
    for (const row of rows) problems.push(`${label}: ${JSON.stringify(row)}`);
  };

  await check(
    'owners',
    `WITH expected AS (
       SELECT coalesce(i.collection, h.collection) AS collection, coalesce(i.owner, h.owner) AS owner,
              coalesce(i.items, 0) AS items, coalesce(h.slots, 0) AS slots
       FROM (SELECT collection, owner, count(*) AS items FROM zrc321_inscriptions WHERE owner IS NOT NULL GROUP BY 1, 2) i
       FULL JOIN (SELECT collection, owner, count(*) AS slots FROM zrc321_bound_holdings GROUP BY 1, 2) h
         ON i.collection = h.collection AND i.owner = h.owner
     )
     SELECT e.collection, e.owner, e.items AS expected_items, o.items, e.slots AS expected_slots, o.slots
     FROM expected e
     FULL JOIN zrc321_owners o ON o.collection = e.collection AND o.owner = e.owner
     WHERE o.collection IS NULL OR e.collection IS NULL
        OR o.items IS DISTINCT FROM e.items OR o.slots IS DISTINCT FROM e.slots`,
  );
  await check(
    'collection counts',
    `SELECT c.slug, c.owner_count, c.holder_count, c.burned_count FROM zrc321_collections c
     WHERE c.owner_count IS DISTINCT FROM (SELECT count(*) FROM zrc321_owners o WHERE o.collection = c.slug AND o.items > 0)
        OR c.holder_count IS DISTINCT FROM (SELECT count(*) FROM zrc321_owners o WHERE o.collection = c.slug AND o.slots > 0 AND o.owner <> ?)
        OR c.burned_count IS DISTINCT FROM (SELECT coalesce(sum(o.slots), 0) FROM zrc321_owners o WHERE o.collection = c.slug AND o.owner = ?)`,
    [ZERO, ZERO],
  );
  await check(
    'traits missing or extra',
    `(SELECT 'missing' AS side, collection, number, trait_type, value FROM (${EXPECTED_TRAITS}) e
      EXCEPT SELECT 'missing', collection, number, trait_type, value FROM zrc321_traits)
     UNION ALL
     (SELECT 'extra', collection, number, trait_type, value FROM zrc321_traits
      EXCEPT SELECT 'extra', collection, number, trait_type, value FROM (${EXPECTED_TRAITS}) e)`,
  );
  await check(
    'trait counts',
    `WITH expected AS (SELECT collection, trait_type, value, count(*) AS items FROM (${EXPECTED_TRAITS}) e GROUP BY 1, 2, 3)
     SELECT e.collection, e.trait_type, e.value, e.items AS expected_items, t.items
     FROM expected e FULL JOIN zrc321_trait_counts t
       ON t.collection = e.collection AND t.trait_type = e.trait_type AND t.value = e.value
     WHERE t.collection IS NULL OR e.collection IS NULL OR t.items IS DISTINCT FROM e.items`,
  );
  return problems;
}

/** The fixture chain `api/chain.json`: a state vector's accounts and tokens, with momentum timestamps and keys. */
export interface ChainFile extends Omit<StateVector, 'accounts' | 'momentums' | 'expect'> {
  indexed_height: number;
  accounts: (StateVector['accounts'][number] & { public_key: string | null })[];
  momentums: (StateVector['momentums'][number] & { timestamp: number })[];
}

export interface StateVector {
  name: string;
  chain_id: number;
  accounts: { address: string; first_block_height?: number }[];
  tokens?: {
    token_standard: string;
    issue_hash: string;
    receive_hash: string;
    supply_hash: string;
    issuer: string;
    decimals: number;
    is_mintable: boolean;
    total_supply: string;
    issued_at_height: number;
    call_status?: number;
    current_owner?: string;
  }[];
  momentums: {
    height: number;
    blocks: {
      hash: string;
      type: number;
      from: string;
      to: string;
      data_utf8?: string;
      data_base64?: string;
      token?: string;
      amount?: string;
      paired_hash?: string;
      call_status?: number;
    }[];
  }[];
  expect: {
    ops: { hash: string; status: string; reason?: string }[];
    collections?: Record<string, unknown>[];
    inscriptions?: Record<string, unknown>[];
    holdings?: Record<string, unknown>[];
  };
}

/** Seed the core rows a state vector implies and build the pipeline that applies it. */
export async function loadVector(
  db: Knex,
  vector: Omit<StateVector, 'expect'> & Partial<Pick<ChainFile, 'indexed_height'>>,
): Promise<{ events: IndexedAccountBlockEvent[]; pipeline: Pipeline }> {
  const { events } = await seedChain(
    db,
    vector.accounts.map((a) => ({
      address: a.address,
      firstBlockHeight: a.first_block_height,
      publicKey: 'public_key' in a ? (a.public_key as string | null) : undefined,
    })),
    vector.momentums.flatMap((m) =>
      m.blocks.map((b) => ({
        hash: b.hash,
        type: b.type,
        from: b.from,
        to: b.to,
        momentum: m.height,
        token: b.token,
        amount: b.amount,
        pairedHash: b.paired_hash,
        callStatus: b.call_status,
        data:
          b.data_base64 !== undefined
            ? Buffer.from(b.data_base64, 'base64')
            : Buffer.from(b.data_utf8 ?? '', 'utf8'),
      })),
    ),
    (vector.tokens ?? []).map((t) => ({
      tokenStandard: t.token_standard,
      issueHash: t.issue_hash,
      receiveHash: t.receive_hash,
      supplyHash: t.supply_hash,
      issuer: t.issuer,
      decimals: t.decimals,
      isMintable: t.is_mintable,
      totalSupply: t.total_supply,
      issuedAtHeight: t.issued_at_height,
      callStatus: t.call_status,
      currentOwner: t.current_owner,
    })),
    new Map(
      vector.momentums.flatMap((m) =>
        'timestamp' in m ? [[m.height, m.timestamp as number] as [number, number]] : [],
      ),
    ),
  );
  return { events, pipeline: new Pipeline(db, ACTIVATION_HEIGHTS[vector.chain_id] ?? null) };
}
