import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import { createPlugin } from '../../src/plugin.js';
import { checkBalances } from '../../src/check.js';
import { resetPlugin } from '../../src/reset.js';
import {
  CHAIN_HEIGHT,
  clearAll,
  createPluginTables,
  expectedDays,
  scriptChain,
  seedCore,
  setIndexedHeight,
  snapshot,
} from './harness.js';

const SCRATCH = 'balances_parity_test';

const dbRef: { current?: Knex } = {};

vi.mock('../../../../src/services/database.js', () => ({
  databaseService: { getDb: () => dbRef.current },
}));
vi.mock('../../../../src/database/knex.js', () => ({
  db: new Proxy(() => undefined, {
    apply: (_target, _this, args) =>
      (dbRef.current as unknown as (...a: unknown[]) => unknown)(...args),
    get: (_target, prop) => {
      const value = (dbRef.current as unknown as Record<string | symbol, unknown>)[prop];
      return typeof value === 'function' ? value.bind(dbRef.current) : value;
    },
  }),
}));
vi.mock('../../../../src/config/genesis.js', () => ({
  genesisPath: path.resolve(__dirname, 'genesis.json'),
}));
vi.mock('../../../../src/config/plugins.js', () => ({
  pluginsConfig: [{ package: 'balances-under-test', enabled: true, config: {} }],
  isLocalPlugin: () => false,
}));
vi.doMock('balances-under-test', () => ({ default: createPlugin }));

function db(): Knex {
  return dbRef.current as Knex;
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
  await seedCore(db());
});

describe('parity with the core', () => {
  it('live dispatch matches the core balances and the hand-written day rows', async () => {
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    const momentums = await scriptChain(db());
    await pluginRegistry.load();
    for (const { momentum, events } of momentums) {
      await pluginRegistry.dispatchMomentum(momentum, events);
    }
    await setIndexedHeight(db(), CHAIN_HEIGHT);

    const report = await checkBalances(db());
    expect(report).toMatchObject({ status: 'ok', mismatchCount: 0, watermark: '12' });
    expect((await snapshot(db())).days).toEqual(expectedDays());
    await pluginRegistry.shutdown();
  });

  it('a replay after a reset gives the live rows, and a lost watermark changes nothing', async () => {
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    const momentums = await scriptChain(db());
    await pluginRegistry.load();
    for (const { momentum, events } of momentums) {
      await pluginRegistry.dispatchMomentum(momentum, events);
    }
    const live = await snapshot(db());
    await pluginRegistry.shutdown();

    await resetPlugin(db());
    await pluginRegistry.load();
    await pluginRegistry.catchUp(BigInt(CHAIN_HEIGHT));
    const replayed = await snapshot(db());
    expect(replayed).toEqual(live);

    await db()('indexer_plugin_state').update({ watermark: 0 });
    await pluginRegistry.catchUp(BigInt(CHAIN_HEIGHT));
    expect(await snapshot(db())).toEqual(live);
    const state = await db()('indexer_plugin_state').where({ name: 'balances' }).first();
    expect(state.watermark).toBe(String(CHAIN_HEIGHT));
    await pluginRegistry.shutdown();
  });

  it('writes a momentum in the registry transaction without a savepoint', async () => {
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    const momentums = await scriptChain(db());
    await pluginRegistry.load();
    const statements: string[] = [];
    const record = (query: { sql: string }) => statements.push(query.sql);
    db().on('query', record);

    await pluginRegistry.dispatchMomentum(momentums[1].momentum, momentums[1].events);

    db().off('query', record);
    expect(statements.some((sql) => /savepoint/i.test(sql))).toBe(false);
    const state = await db()('indexer_plugin_state').where({ name: 'balances' }).first();
    expect(state.watermark).toBe('3');
    await pluginRegistry.shutdown();
  });
});
