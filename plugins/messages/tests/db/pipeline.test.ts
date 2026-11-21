import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { Knex } from 'knex';
import type { PluginContext } from '../../../../src/plugins/types.js';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import { Pipeline } from '../../src/pipeline.js';
import { createPlugin } from '../../src/plugin.js';
import { resetPlugin } from '../../src/reset.js';
import { clearAll, createPluginTables, seedChain, snapshot, type SeedBlock } from './harness.js';

const SCRATCH = 'messages_pipeline_test';
const ALICE = 'z1qrrj2jrdy7w9q43760ur9c23a0lz5sa5mhc6tw';
const BOB = 'z1qzu7lpzeav0qv0jsxd85vf8k9vnpc0vgf4493y';
const ZNN = 'zts1znnxxxxxxxxxxxxx9z4ulx';

const dbRef: { current?: Knex } = {};

vi.mock('../../../../src/services/database.js', () => ({
  databaseService: { getDb: () => dbRef.current },
}));
vi.mock('../../../../src/config/genesis.js', () => ({
  genesisPath: path.resolve(__dirname, '../../../../json/genesis-devnet.json'),
}));
vi.mock('../../../../src/config/plugins.js', () => ({
  pluginsConfig: [{ package: 'messages-under-test', enabled: true, config: {} }],
  isLocalPlugin: () => false,
}));
vi.doMock('messages-under-test', () => ({ default: createPlugin }));

let hashes = 0;

/** A message block with a fresh hash, unless `hash` names one. */
function message(from: string, to: string, hash?: string): SeedBlock {
  hashes += 1;
  const data = Buffer.alloc(77, hashes);
  Buffer.from([0xff, 0x7a, 0x6d, 0x73, 1]).copy(data);
  return {
    hash: hash ?? hashes.toString(16).padStart(64, '0'),
    type: 2,
    from,
    to,
    token: ZNN,
    amount: '0',
    data,
  };
}

function db(): Knex {
  return dbRef.current as Knex;
}

function context(): PluginContext {
  return {
    config: {},
    log: { info: () => {}, warn: () => {}, error: () => {} },
    db: db() as PluginContext['db'],
    databaseUrl: '',
    genesisPath: '',
  };
}

beforeAll(async () => {
  dbRef.current = await createScratchDatabase(SCRATCH);
  await createPluginTables(db());
});

afterAll(async () => {
  await dropScratchDatabase(dbRef.current, SCRATCH);
});

beforeEach(async () => {
  await clearAll(db());
  await db()('indexer_plugin_state').delete();
});

describe('thread rows', () => {
  it('gives a message to oneself one thread row', async () => {
    const events = await seedChain(db(), [], [{ height: 10, blocks: [message(ALICE, ALICE)] }]);
    const pipeline = new Pipeline(db());
    for (const event of events) await pipeline.process(event);

    expect((await snapshot(db())).threads).toEqual([
      {
        address: ALICE,
        counterparty: ALICE,
        message_count: '1',
        sent_count: '1',
        last_momentum_height: '10',
        last_block_hash: events[0].hash,
      },
    ]);
  });

  it('keeps the higher hash of one momentum last when it arrives first', async () => {
    const high = 'f'.repeat(64);
    const low = 'e'.repeat(64);
    const events = await seedChain(
      db(),
      [],
      [{ height: 10, blocks: [message(ALICE, BOB, high), message(BOB, ALICE, low)] }],
    );
    const pipeline = new Pipeline(db());
    for (const event of events) await pipeline.process(event);

    const { threads } = await snapshot(db());
    expect(threads.map((t) => [t.address, t.message_count, t.last_block_hash])).toEqual([
      [ALICE, '2', high],
      [BOB, '2', high],
    ]);
  });

  it('counts the messages each side wrote across momentums', async () => {
    const events = await seedChain(
      db(),
      [],
      [
        { height: 10, blocks: [message(ALICE, BOB)] },
        { height: 11, blocks: [message(BOB, ALICE)] },
        { height: 12, blocks: [message(ALICE, BOB)] },
      ],
    );
    const pipeline = new Pipeline(db());
    for (const event of events) await pipeline.process(event);

    const { threads } = await snapshot(db());
    expect(threads).toEqual([
      {
        address: ALICE,
        counterparty: BOB,
        message_count: '3',
        sent_count: '2',
        last_momentum_height: '12',
        last_block_hash: events[2].hash,
      },
      {
        address: BOB,
        counterparty: ALICE,
        message_count: '3',
        sent_count: '1',
        last_momentum_height: '12',
        last_block_hash: events[2].hash,
      },
    ]);
  });

  it('changes no row on redelivery, and a non-message block touches no table', async () => {
    const events = await seedChain(
      db(),
      [],
      [
        { height: 10, blocks: [message(ALICE, BOB), message(BOB, ALICE)] },
        { height: 11, blocks: [{ ...message(ALICE, BOB), amount: '1' }] },
      ],
    );
    const pipeline = new Pipeline(db());
    for (const event of events) await pipeline.process(event);
    const first = await snapshot(db());
    expect(first.messages).toHaveLength(2);
    expect(first.state).toMatchObject({
      cursor_height: '10',
      cursor_block_id: String(events[1].accountBlockId),
      cursor_block_hash: events[1].hash,
    });

    for (const event of events) await pipeline.process(event);
    expect(await snapshot(db())).toEqual(first);
  });
});

describe('registry catch-up', () => {
  it('replays across a window boundary, and again after the watermark is lost', async () => {
    vi.resetModules();
    await seedChain(
      db(),
      [],
      [
        { height: 999, blocks: [message(ALICE, BOB)] },
        { height: 1000, blocks: [message(BOB, ALICE)] },
        { height: 1001, blocks: [message(ALICE, BOB)] },
        { height: 1500, blocks: [message(ALICE, ALICE)] },
      ],
    );
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    await pluginRegistry.load();

    await pluginRegistry.catchUp(1500n);
    const applied = await snapshot(db());
    expect(applied.messages.map((m) => m.momentum_height)).toEqual(['999', '1000', '1001', '1500']);
    const state = await db()('indexer_plugin_state').where({ name: 'messages' }).first();
    expect(state.watermark).toBe('1500');

    // A lost watermark replays every window, and the cursor keeps the rows unchanged
    await db()('indexer_plugin_state').update({ watermark: 0 });
    await pluginRegistry.catchUp(1500n);
    expect(await snapshot(db())).toEqual(applied);
    await pluginRegistry.shutdown();
  });
});

describe('registry transaction', () => {
  it('writes the messages of a momentum in the registry transaction without a savepoint', async () => {
    vi.resetModules();
    const events = await seedChain(
      db(),
      [],
      [{ height: 10, blocks: [message(ALICE, BOB), message(BOB, ALICE)] }],
    );
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    await pluginRegistry.load();
    const statements: string[] = [];
    const record = (query: { sql: string }) => statements.push(query.sql);
    db().on('query', record);

    await pluginRegistry.dispatchMomentum(events[0].momentum, events);

    db().off('query', record);
    expect(statements.some((sql) => /savepoint/i.test(sql))).toBe(false);
    expect((await snapshot(db())).messages).toHaveLength(2);
    const state = await db()('indexer_plugin_state').where({ name: 'messages' }).first();
    expect(state.watermark).toBe('10');
    await pluginRegistry.shutdown();
  });
});

describe('plugin', () => {
  it('refuses to start when the cursor block no longer matches the core', async () => {
    const events = await seedChain(db(), [], [{ height: 10, blocks: [message(ALICE, BOB)] }]);
    await new Pipeline(db()).process(events[0]);

    await expect(createPlugin().init(context())).resolves.toBeUndefined();

    await db()('nom_account_blocks')
      .where({ id: events[0].accountBlockId })
      .update({ hash: 'd'.repeat(64) });
    await expect(createPlugin().init(context())).rejects.toThrow(
      'core was reindexed: run the plugin reset',
    );
  });

  it('reset empties the tables and the watermark, and a replay restores the rows', async () => {
    const events = await seedChain(
      db(),
      [],
      [
        { height: 10, blocks: [message(ALICE, BOB)] },
        { height: 11, blocks: [message(BOB, ALICE)] },
      ],
    );
    let pipeline = new Pipeline(db());
    for (const event of events) await pipeline.process(event);
    const applied = await snapshot(db());
    await db()('indexer_plugin_state').insert({
      name: 'messages',
      watermark: 11,
      updated_at: new Date(),
    });

    await resetPlugin(db());
    expect(await snapshot(db())).toEqual({
      messages: [],
      threads: [],
      state: { id: 1, cursor_height: '0', cursor_block_id: '0', cursor_block_hash: null },
    });
    expect(await db()('indexer_plugin_state').where({ name: 'messages' })).toEqual([]);

    pipeline = new Pipeline(db());
    for (const event of events) await pipeline.process(event);
    expect(await snapshot(db())).toEqual(applied);
  });
});
