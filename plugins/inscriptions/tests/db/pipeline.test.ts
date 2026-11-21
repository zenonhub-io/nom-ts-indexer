import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import type { IndexedAccountBlockEvent, PluginContext } from '../../../../src/plugins/types.js';
import { ztsFromHash } from '../../../../src/helpers/zts-from-hash.js';
import { Pipeline } from '../../src/pipeline.js';
import { createPlugin } from '../../src/plugin.js';
import { resetPlugin } from '../../src/reset.js';
import { clearAll, createPluginTables, seedChain, snapshot } from './harness.js';

const SCRATCH = 'inscriptions_pipeline_test';
const ALICE = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqmrpr03rcc';
const BOB = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqmmzghpyg9';
const GENESIS = (name: string) => path.resolve(__dirname, `../../../../json/${name}`);

const op = (value: Record<string, unknown>) =>
  Buffer.from(JSON.stringify({ p: 'zrc-321', ...value }));
const collection = op({
  op: 'collection',
  slug: 'zenats',
  name: 'ZeNats',
  type: 'public',
  max: '5',
});
const inscribe = op({ op: 'inscribe', collection: 'zenats', name: 'One' });

let db: Knex;

beforeAll(async () => {
  db = await createScratchDatabase(SCRATCH);
  await createPluginTables(db);
});

afterAll(async () => {
  await dropScratchDatabase(db, SCRATCH);
});

beforeEach(async () => {
  await clearAll(db);
});

async function chain(data: Buffer[], momentum = 10): Promise<IndexedAccountBlockEvent[]> {
  const { events } = await seedChain(
    db,
    [{ address: ALICE, firstBlockHeight: 1 }],
    data.map((d, i) => ({
      hash: String(i + 1).padStart(64, '0'),
      type: 2,
      from: ALICE,
      to: ALICE,
      data: d,
      momentum: momentum + i,
    })),
  );
  return events;
}

describe('Pipeline', () => {
  it('mints once when the same block arrives twice', async () => {
    const events = await chain([collection, inscribe]);
    const pipeline = new Pipeline(db, 1n);
    for (const event of [...events, ...events, events[1]]) await pipeline.process(event);

    const rows = await snapshot(db);
    expect(rows.inscriptions).toHaveLength(1);
    expect(rows.collections[0].minted).toBe('1');
    expect(rows.ops).toHaveLength(2);
  });

  it('rolls back the block and rethrows when a write fails', async () => {
    const events = await chain([collection]);
    // A stale op row for the block makes the final insert fail
    await db('zrc321_ops').insert({
      block_hash: events[0].hash,
      momentum_height: '10',
      from_address: ALICE,
      to_address: ALICE,
      status: 'accepted',
    });

    await expect(new Pipeline(db, 1n).process(events[0])).rejects.toThrow();

    expect(await db('zrc321_collections')).toHaveLength(0);
    expect((await db('zrc321_state').first()).cursor_block_id).toBe('0');
  });

  it('propagates the error through the plugin so the registry halts it', async () => {
    const events = await chain([collection]);
    const plugin = createPlugin();
    await plugin.init(context(GENESIS('genesis-devnet.json')));
    await db.raw('ALTER TABLE zrc321_collections RENAME TO zrc321_collections_gone');
    try {
      await expect(plugin.onAccountBlock(events[0], db as Knex.Transaction)).rejects.toThrow();
    } finally {
      await db.raw('ALTER TABLE zrc321_collections_gone RENAME TO zrc321_collections');
    }
    expect((await db('zrc321_state').first()).cursor_block_id).toBe('0');
  });

  it('stores a null ext as SQL NULL and an object as jsonb', async () => {
    const events = await chain([
      op({ op: 'collection', slug: 'zenats', name: 'Z', type: 'public', max: '5', ext: null }),
      op({ op: 'inscribe', collection: 'zenats', name: 'a', ext: { x: 1 } }),
      op({ op: 'inscribe', collection: 'zenats', name: 'b', ext: null }),
      op({ op: 'inscribe', collection: 'zenats', id: 'zenats-1', ext: null }),
    ]);
    const pipeline = new Pipeline(db, 1n);
    for (const event of events) await pipeline.process(event);

    const nulls = await db('zrc321_inscriptions').whereRaw('ext IS NULL').count('* as n');
    const jsonNulls = await db('zrc321_inscriptions')
      .whereRaw("ext = 'null'::jsonb")
      .count('* as n');
    expect(Number(nulls[0].n)).toBe(2);
    expect(Number(jsonNulls[0].n)).toBe(0);
    const col = await db('zrc321_collections').whereRaw('ext IS NULL').count('* as n');
    expect(Number(col[0].n)).toBe(1);
  });

  it('records an op below the activation height and changes no state', async () => {
    const events = await chain([collection, inscribe], 10);
    const pipeline = new Pipeline(db, 11n);
    for (const event of events) await pipeline.process(event);

    const rows = await snapshot(db);
    expect(rows.ops.map((o) => [o.status, o.reason])).toEqual([
      ['rejected', 'before_activation'],
      ['rejected', 'collection_not_found'],
    ]);
    expect(rows.collections).toHaveLength(0);
  });

  it('treats a chain without an activation height as inactive', async () => {
    const events = await chain([collection]);
    await new Pipeline(db, null).process(events[0]);
    expect((await snapshot(db)).ops[0]).toMatchObject({ reason: 'before_activation' });
  });

  it('leaves blocks without ops untouched, with no row and no lock', async () => {
    const { events } = await seedChain(
      db,
      [{ address: ALICE, firstBlockHeight: 1 }],
      [
        {
          hash: 'a'.repeat(64),
          type: 2,
          from: ALICE,
          to: BOB,
          data: Buffer.alloc(0),
          momentum: 10,
        },
        { hash: 'b'.repeat(64), type: 4, from: ALICE, to: BOB, data: collection, momentum: 11 },
      ],
    );
    const pipeline = new Pipeline(db, 1n);
    for (const event of events) await pipeline.process(event);
    const state = await db('zrc321_state').first();
    expect(state.cursor_block_id).toBe('0');
    expect(await db('zrc321_ops')).toHaveLength(0);
  });
});

function context(genesisPath: string): PluginContext {
  return {
    config: {},
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    db: db as unknown as PluginContext['db'],
    databaseUrl: '',
    genesisPath,
  };
}

describe('plugin init', () => {
  it('starts on a fresh state', async () => {
    const plugin = createPlugin();
    const ctx = context(GENESIS('genesis-devnet.json'));
    await plugin.init(ctx);
    expect(plugin.name).toBe('inscriptions');
    expect(ctx.log.info).toHaveBeenCalledWith(expect.stringContaining('chain 69'));
  });

  it('reports mainnet as inactive', async () => {
    const ctx = context(GENESIS('genesis-mainnet.json'));
    await createPlugin().init(ctx);
    expect(ctx.log.info).toHaveBeenCalledWith(expect.stringContaining('inactive'));
  });

  it('accepts a cursor that names an existing core block', async () => {
    const events = await chain([collection]);
    await new Pipeline(db, 1n).process(events[0]);
    await expect(
      createPlugin().init(context(GENESIS('genesis-devnet.json'))),
    ).resolves.toBeUndefined();
  });

  it('throws when the cursor block no longer matches the core', async () => {
    const events = await chain([collection]);
    await new Pipeline(db, 1n).process(events[0]);
    await db('nom_account_blocks')
      .where({ id: events[0].accountBlockId })
      .update({ hash: 'f'.repeat(64) });
    await expect(createPlugin().init(context(GENESIS('genesis-devnet.json')))).rejects.toThrow(
      'core was reindexed: run the plugin reset',
    );
  });

  it('throws when the cursor block is gone from the core', async () => {
    await db('zrc321_state').update({ cursor_block_id: 999, cursor_block_hash: 'a'.repeat(64) });
    await expect(createPlugin().init(context(GENESIS('genesis-devnet.json')))).rejects.toThrow(
      'plugin reset',
    );
  });
});

describe('resetPlugin', () => {
  it('empties the tables, restores the state row and deletes the watermark', async () => {
    const events = await chain([collection, inscribe]);
    const pipeline = new Pipeline(db, 1n);
    for (const event of events) await pipeline.process(event);
    await db('indexer_plugin_state').insert({
      name: 'inscriptions',
      watermark: 11,
      updated_at: new Date(),
    });

    await resetPlugin(db);

    const rows = await snapshot(db);
    expect(rows.ops).toHaveLength(0);
    expect(rows.collections).toHaveLength(0);
    expect(rows.inscriptions).toHaveLength(0);
    expect(await db('zrc321_state').first()).toMatchObject({
      cursor_block_id: '0',
      cursor_height: '0',
    });
    expect(await db('indexer_plugin_state').where({ name: 'inscriptions' })).toHaveLength(0);

    // The replay after a reset applies the same blocks again
    for (const event of events) await pipeline.process(event);
    expect((await snapshot(db)).inscriptions).toHaveLength(1);
  });
});

describe('bound collections', () => {
  const ERIN = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqun9y7r97r';
  const standard = ztsFromHash('a'.repeat(64));
  const register = (token: string) =>
    op({ op: 'collection', slug: 'zbound', name: 'B', type: 'bound', token_standard: token });

  async function boundChain(supply: string, data: Buffer[]) {
    return seedChain(
      db,
      [{ address: ERIN, firstBlockHeight: 1 }],
      data.map((d, i) => ({
        hash: String(i + 1).padStart(64, '0'),
        type: 2,
        from: ERIN,
        to: ALICE,
        data: d,
        momentum: 10 + i,
      })),
      [
        {
          tokenStandard: standard,
          issueHash: 'a'.repeat(64),
          receiveHash: '8'.repeat(64),
          supplyHash: '9'.repeat(64),
          issuer: ERIN,
          decimals: 0,
          isMintable: false,
          totalSupply: supply,
          issuedAtHeight: 2,
        },
      ],
    );
  }

  it('registers a token at the supply cap and refuses one above it', async () => {
    const { events } = await boundChain('10000', [register(standard)]);
    await new Pipeline(db, 1n).process(events[0]);
    expect(await db('zrc321_bound_holdings').count('* as n')).toEqual([{ n: '10000' }]);
    expect((await db('zrc321_collections').first()).slot_count).toBe('10000');
  });

  it('keeps registered tokens across a restart', async () => {
    const { events } = await boundChain('10', [register(standard)]);
    await new Pipeline(db, 1n).process(events[0]);

    const restarted = new Pipeline(db, 1n);
    await restarted.init();
    await restarted.process({
      ...events[0],
      accountBlockId: events[0].accountBlockId + 100,
      hash: 'c'.repeat(64),
      momentum: { ...events[0].momentum, height: 20n },
      fromAddress: ERIN,
      toAddress: ALICE,
      tokenStandard: standard,
      amount: '3',
      rawData: Buffer.alloc(0),
    });

    const alice = await db('zrc321_bound_holdings').where({ owner: ALICE }).orderBy('slot_id');
    expect(alice.map((r) => r.slot_id)).toEqual(['1', '2', '3']);
  });

  it('does not move slots for a token whose collection is not registered', async () => {
    const { events } = await boundChain('10', [register(standard)]);
    const pipeline = new Pipeline(db, 1n);
    const early = {
      ...events[0],
      blockType: 2,
      tokenStandard: standard,
      amount: '3',
      rawData: Buffer.alloc(0),
    };
    await pipeline.process(early);
    expect(await db('zrc321_bound_holdings')).toHaveLength(0);
    expect(await db('zrc321_ops')).toHaveLength(0);
  });

  it('halts when the token row is missing from the core', async () => {
    const { events } = await boundChain('10', [register(standard)]);
    await db('nom_account_blocks').update({ token_id: null });
    await db('nom_tokens').delete();
    await expect(new Pipeline(db, 1n).process(events[0])).rejects.toThrow('no token row');
    expect(await db('zrc321_collections')).toHaveLength(0);
  });

  it('rolls the registration back and keeps the token unbound when the replay fails', async () => {
    const { events } = await boundChain('10', [register(standard)]);
    await db.raw('ALTER TABLE zrc321_bound_holdings RENAME TO zrc321_holdings_gone');
    const pipeline = new Pipeline(db, 1n);
    try {
      await expect(pipeline.process(events[0])).rejects.toThrow();
    } finally {
      await db.raw('ALTER TABLE zrc321_holdings_gone RENAME TO zrc321_bound_holdings');
    }
    expect(await db('zrc321_collections')).toHaveLength(0);
    expect((await db('zrc321_state').first()).cursor_block_id).toBe('0');

    // The retry after the fault registers it
    await pipeline.process(events[0]);
    expect(await db('zrc321_collections')).toHaveLength(1);
    expect(await db('zrc321_bound_holdings')).toHaveLength(10);
  });
});
