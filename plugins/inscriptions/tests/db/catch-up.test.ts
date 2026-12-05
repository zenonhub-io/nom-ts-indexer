import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import type { IndexedAccountBlockEvent } from '../../../../src/plugins/types.js';
import { createPlugin } from '../../src/plugin.js';
import { clearAll, createPluginTables, seedChain, snapshot } from './harness.js';

const SCRATCH = 'inscriptions_catchup_test';
const ALICE = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqmrpr03rcc';

const dbRef: { current?: Knex } = {};

vi.mock('../../../../src/services/database.js', () => ({
  databaseService: { getDb: () => dbRef.current },
}));
vi.mock('../../../../src/config/genesis.js', () => ({
  genesisPath: path.resolve(__dirname, '../../../../json/genesis-devnet.json'),
}));
vi.mock('../../../../src/config/plugins.js', () => ({
  pluginsConfig: [{ package: 'inscriptions-under-test', enabled: true, config: {} }],
  isLocalPlugin: () => false,
}));
vi.doMock('inscriptions-under-test', () => ({ default: createPlugin }));

const op = (value: Record<string, unknown>) =>
  Buffer.from(JSON.stringify({ p: 'zrc-321', ...value }));

/** Deliver blocks as live indexing does: one dispatch per momentum, in order. */
async function dispatchLive(
  registry: {
    dispatchMomentum(
      momentum: IndexedAccountBlockEvent['momentum'],
      blocks: IndexedAccountBlockEvent[],
    ): Promise<void>;
  },
  events: IndexedAccountBlockEvent[],
): Promise<void> {
  const heights = [...new Set(events.map((e) => BigInt(e.momentum.height)))];
  for (const height of heights) {
    const blocks = events.filter((e) => BigInt(e.momentum.height) === height);
    await registry.dispatchMomentum(blocks[0].momentum, blocks);
  }
}

beforeAll(async () => {
  dbRef.current = await createScratchDatabase(SCRATCH);
  await createPluginTables(dbRef.current);
});

afterAll(async () => {
  await dropScratchDatabase(dbRef.current, SCRATCH);
});

beforeEach(async () => {
  await clearAll(dbRef.current as Knex);
  await (dbRef.current as Knex)('indexer_plugin_state').delete();
});

describe('registry catch-up', () => {
  async function seed() {
    const db = dbRef.current as Knex;
    return seedChain(
      db,
      [{ address: ALICE, firstBlockHeight: 1 }],
      [
        {
          data: op({ op: 'collection', slug: 'zenats', name: 'Z', type: 'public', max: '5' }),
          momentum: 10,
        },
        { data: op({ op: 'inscribe', collection: 'zenats', name: 'One' }), momentum: 10 },
        {
          data: op({ op: 'inscribe', collection: 'zenats', id: 'zenats-1', name: 'Edited' }),
          momentum: 11,
        },
      ].map((b, i) => ({
        hash: String(i + 1).padStart(64, '0'),
        type: 2,
        from: ALICE,
        to: ALICE,
        ...b,
      })),
    );
  }

  it('replays blocks the plugin already applied without halting or changing state', async () => {
    vi.resetModules();
    const db = dbRef.current as Knex;
    const { events } = await seed();
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    await pluginRegistry.load();

    // Live delivery applies everything, with heights as bigint
    await dispatchLive(pluginRegistry, events);
    const applied = await snapshot(db);
    expect(applied.ops.map((o) => o.status)).toEqual(['accepted', 'accepted', 'accepted']);

    // With the watermark lost, catch-up delivers every block again with string heights
    await db('indexer_plugin_state').update({ watermark: 0 });
    await pluginRegistry.catchUp(11n);
    expect(await snapshot(db)).toEqual(applied);

    // The plugin is still registered: a later block still applies
    await dispatchLive(pluginRegistry, [
      {
        ...events[1],
        accountBlockId: events[2].accountBlockId + 1,
        hash: 'f'.repeat(64),
        momentum: { ...events[1].momentum, height: 12n },
        rawData: op({ op: 'inscribe', collection: 'zenats', name: 'Two' }),
      },
    ]);
    expect((await snapshot(db)).inscriptions).toHaveLength(2);
    await pluginRegistry.shutdown();
  });

  it('writes in the registry transaction without a savepoint', async () => {
    vi.resetModules();
    const db = dbRef.current as Knex;
    const { events } = await seed();
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    await pluginRegistry.load();
    const statements: string[] = [];
    const record = (query: { sql: string }) => statements.push(query.sql);
    db.on('query', record);

    await dispatchLive(pluginRegistry, events);

    db.off('query', record);
    expect(statements.some((sql) => /savepoint/i.test(sql))).toBe(false);
    expect((await snapshot(db)).ops).toHaveLength(3);
    await pluginRegistry.shutdown();
  });

  it('replays the cursor momentum after the watermark is lost', async () => {
    vi.resetModules();
    const db = dbRef.current as Knex;
    const { events } = await seed();
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    await pluginRegistry.load();

    // Catch-up applies the chain with string heights
    await pluginRegistry.catchUp(11n);
    const applied = await snapshot(db);
    expect(applied.ops).toHaveLength(3);

    // A lost watermark means the next start replays the window
    await db('indexer_plugin_state').update({ watermark: 0 });
    await pluginRegistry.catchUp(11n);
    expect(await snapshot(db)).toEqual(applied);

    // The replay did not halt the plugin: a later block still applies
    await dispatchLive(pluginRegistry, [
      {
        ...events[1],
        accountBlockId: events[2].accountBlockId + 1,
        hash: 'e'.repeat(64),
        momentum: { ...events[1].momentum, height: 12n },
        rawData: op({ op: 'inscribe', collection: 'zenats', name: 'Two' }),
      },
    ]);
    expect((await snapshot(db)).inscriptions).toHaveLength(2);
    applied.inscriptions = (await snapshot(db)).inscriptions;
    applied.ops = (await snapshot(db)).ops;
    applied.collections = (await snapshot(db)).collections;

    // Live redelivery of the cursor momentum's blocks changes nothing either
    await dispatchLive(pluginRegistry, events);
    expect(await snapshot(db)).toEqual(applied);
    await pluginRegistry.shutdown();
  });
});
