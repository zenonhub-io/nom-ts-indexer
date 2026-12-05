import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import type { Knex } from 'knex';
import type { PluginContext } from '../../../../src/plugins/types.js';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import { checkBalances } from '../../src/check.js';
import { createPlugin } from '../../src/plugin.js';
import { Pipeline } from '../../src/pipeline.js';
import { resetPlugin } from '../../src/reset.js';
import {
  ALICE,
  BOB,
  CAROL,
  CHAIN_HEIGHT,
  QSR,
  ZNN,
  clearAll,
  createPluginTables,
  scriptChain,
  seedCore,
  setIndexedHeight,
  snapshot,
} from './harness.js';

const SCRATCH = 'balances_plugin_test';
const GENESIS_DAY = '2021-11-24';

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

function context(): PluginContext {
  return {
    config: {},
    log: { info: () => {}, warn: () => {}, error: () => {} },
    db: db() as PluginContext['db'],
    databaseUrl: '',
    genesisPath: path.resolve(__dirname, 'genesis.json'),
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
  await seedCore(db());
});

describe('genesis', () => {
  it('applies once, on the genesis day, with the last entry of a repeated address', async () => {
    await createPlugin().init(context());
    const first = await snapshot(db());

    expect(first.state.genesis_applied).toBe(true);
    expect(first.days).toEqual(
      [
        [ALICE, QSR, '500'],
        [ALICE, ZNN, '1000'],
        [BOB, ZNN, '200'],
        [CAROL, QSR, '9'],
        [CAROL, ZNN, '7'],
      ]
        .sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1))
        .map(([address, token_standard, balance]) => ({
          address,
          token_standard,
          day: GENESIS_DAY,
          balance,
        })),
    );

    await createPlugin().init(context());
    expect(await snapshot(db())).toEqual(first);
  });

  it('refuses a watermark above 0 before genesis is applied', async () => {
    await db()('indexer_plugin_state').insert({
      name: 'balances',
      watermark: 5,
      updated_at: new Date(),
    });

    await expect(createPlugin().init(context())).rejects.toThrow(
      'balances replays from momentum 1: remove startHeight and run npm run balances:reset',
    );
    expect((await snapshot(db())).days).toEqual([]);
  });

  it('refuses a genesis address the core has not seeded', async () => {
    const carol = await db()('nom_accounts').where({ address: CAROL }).first();
    await db()('nom_account_tokens').where({ account_id: carol.id }).delete();
    await db()('nom_accounts').where({ id: carol.id }).delete();

    await expect(createPlugin().init(context())).rejects.toThrow(
      'seed the core before the balances plugin starts',
    );
    expect((await snapshot(db())).state.genesis_applied).toBe(false);
  });
});

describe('start check', () => {
  it('refuses to start when the cursor block no longer matches the core', async () => {
    const momentums = await scriptChain(db());
    await createPlugin().init(context());
    await new Pipeline(db()).process(momentums[0].events[0]);

    await expect(createPlugin().init(context())).resolves.toBeUndefined();

    await db()('nom_account_blocks')
      .where({ id: momentums[0].events[0].accountBlockId })
      .update({ hash: 'd'.repeat(64) });
    await expect(createPlugin().init(context())).rejects.toThrow(
      'core was reindexed: run the plugin reset',
    );
  });
});

describe('reset', () => {
  it('refuses to start after a reset that ran while the indexer was live', async () => {
    const momentums = await scriptChain(db());
    await createPlugin().init(context());
    const pipeline = new Pipeline(db());
    await pipeline.process(momentums[0].events[0]);
    await resetPlugin(db());
    await pipeline.process(momentums[1].events[2]);

    await expect(createPlugin().init(context())).rejects.toThrow(
      'balances reset ran while the indexer was running',
    );
  });

  it('empties the tables and the watermark, and a replay restores the rows', async () => {
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    const momentums = await scriptChain(db());
    await pluginRegistry.load();
    for (const { momentum, events } of momentums) {
      await pluginRegistry.dispatchMomentum(momentum, events);
    }
    const live = await snapshot(db());
    await pluginRegistry.shutdown();

    await resetPlugin(db());

    expect((await snapshot(db())).days).toEqual([]);
    expect((await snapshot(db())).state).toEqual({
      id: 1,
      cursor_block_id: '0',
      cursor_height: '0',
      cursor_block_hash: null,
      genesis_applied: false,
    });
    expect(await db()('indexer_plugin_state').where({ name: 'balances' }).first()).toBeUndefined();

    await pluginRegistry.load();
    await pluginRegistry.catchUp(BigInt(CHAIN_HEIGHT));
    expect(await snapshot(db())).toEqual(live);
    await pluginRegistry.shutdown();
  });
});

describe('checkBalances', () => {
  it('reports behind while the watermark is below the indexed height', async () => {
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    const momentums = await scriptChain(db());
    await pluginRegistry.load();
    for (const { momentum, events } of momentums.slice(0, 3)) {
      await pluginRegistry.dispatchMomentum(momentum, events);
    }
    await setIndexedHeight(db(), CHAIN_HEIGHT);

    expect(await checkBalances(db())).toEqual({
      status: 'behind',
      indexedHeight: '12',
      watermark: '4',
      mismatchCount: 0,
      mismatches: [],
    });
    await pluginRegistry.shutdown();
  });

  it('names the address, token and both values of a differing balance', async () => {
    const { pluginRegistry } = await import('../../../../src/services/plugin-registry.js');
    const momentums = await scriptChain(db());
    await pluginRegistry.load();
    for (const { momentum, events } of momentums) {
      await pluginRegistry.dispatchMomentum(momentum, events);
    }
    await setIndexedHeight(db(), CHAIN_HEIGHT);
    const alice = await db()('nom_accounts').where({ address: ALICE }).first();
    const znn = await db()('nom_tokens').where({ token_standard: ZNN }).first();
    await db()('nom_account_tokens')
      .where({ account_id: alice.id, token_id: znn.id })
      .update({ balance: '761' });

    const report = await checkBalances(db());

    expect(report.status).toBe('mismatch');
    expect(report.mismatchCount).toBe(1);
    expect(report.mismatches).toEqual([
      { address: ALICE, tokenStandard: ZNN, plugin: '760', core: '761' },
    ]);
    await pluginRegistry.shutdown();
  });
});
