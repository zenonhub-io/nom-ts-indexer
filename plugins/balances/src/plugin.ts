import { createRequire } from 'node:module';
import type { Knex } from 'knex';
import type {
  ZenonIndexerPlugin,
  PluginContext,
  IndexedAccountBlockEvent,
} from '../../../src/plugins/types.js';
import { Pipeline } from './pipeline.js';

const ZNN = 'zts1znnxxxxxxxxxxxxx9z4ulx';
const QSR = 'zts1qsrxxxxxxxxxxxxxmrhjll';
const CHUNK = 1000;

const require = createRequire(import.meta.url);

interface GenesisFile {
  GenesisTimestampSec: number;
  GenesisBlocks: { Blocks: { Address: string; BalanceList: Record<string, string> }[] };
}

export function createPlugin(): ZenonIndexerPlugin {
  let ctx: PluginContext;
  let pipeline: Pipeline;

  return {
    name: 'balances',

    async init(pluginCtx: PluginContext): Promise<void> {
      ctx = pluginCtx;

      const state = await ctx.db('balances_state').where({ id: 1 }).first();
      if (BigInt(state.cursor_block_id) > 0n) {
        const block = await ctx
          .db('nom_account_blocks')
          .where({ id: state.cursor_block_id })
          .select('hash')
          .first();
        if (block?.hash !== state.cursor_block_hash) {
          throw new Error('core was reindexed: run the plugin reset');
        }
      }

      if (!state.genesis_applied && BigInt(state.cursor_block_id) > 0n) {
        throw new Error(
          'balances reset ran while the indexer was running: stop the indexer and run npm run balances:reset again',
        );
      }

      if (!state.genesis_applied) {
        const watermark = await ctx
          .db('indexer_plugin_state')
          .where({ name: 'balances' })
          .select('watermark')
          .first();
        if (watermark && BigInt(watermark.watermark) > 0n) {
          throw new Error(
            'balances replays from momentum 1: remove startHeight and run npm run balances:reset',
          );
        }
        await applyGenesis(ctx);
      }

      pipeline = new Pipeline(ctx.db);
      ctx.log.info('Balances plugin initialised');
    },

    async onAccountBlock(event: IndexedAccountBlockEvent, tx: Knex.Transaction): Promise<void> {
      await pipeline.process(event, tx);
    },

    async shutdown(): Promise<void> {
      ctx.log.info('Balances plugin shutting down');
    },
  };
}

/**
 * Write the ZNN and QSR balances of the genesis file, mirroring the core
 * seeder: a later entry of an address replaces an earlier amount only
 * when it is above 0.
 */
async function applyGenesis(ctx: PluginContext): Promise<void> {
  const genesis = require(ctx.genesisPath) as GenesisFile;
  const day = new Date(genesis.GenesisTimestampSec * 1000).toISOString().slice(0, 10);

  const amounts = new Map<string, { znn: bigint; qsr: bigint }>();
  for (const block of genesis.GenesisBlocks.Blocks) {
    const known = amounts.get(block.Address) ?? { znn: 0n, qsr: 0n };
    const znn = BigInt(block.BalanceList[ZNN] || '0');
    const qsr = BigInt(block.BalanceList[QSR] || '0');
    if (znn > 0n) known.znn = znn;
    if (qsr > 0n) known.qsr = qsr;
    amounts.set(block.Address, known);
  }

  await ctx.db.transaction(async (tx) => {
    const state = await tx('balances_state').where({ id: 1 }).forUpdate().first();
    if (state.genesis_applied) return;

    const tokens = await tx('nom_tokens')
      .whereIn('token_standard', [ZNN, QSR])
      .select('id', 'token_standard');
    const znnId = tokens.find((t) => t.token_standard === ZNN)?.id;
    const qsrId = tokens.find((t) => t.token_standard === QSR)?.id;
    if (znnId === undefined || qsrId === undefined) {
      throw new Error('seed the core before the balances plugin starts');
    }

    const addresses = [...amounts.keys()];
    const accountIds = new Map<string, number>();
    for (let i = 0; i < addresses.length; i += CHUNK) {
      const rows = await tx('nom_accounts')
        .whereIn('address', addresses.slice(i, i + CHUNK))
        .select('id', 'address');
      for (const row of rows) accountIds.set(row.address, row.id);
    }

    const rows: { account_id: number; token_id: number; balance: string; day: string }[] = [];
    for (const [address, { znn, qsr }] of amounts) {
      const accountId = accountIds.get(address);
      if (accountId === undefined)
        throw new Error('seed the core before the balances plugin starts');
      if (znn > 0n)
        rows.push({ account_id: accountId, token_id: znnId, balance: znn.toString(), day });
      if (qsr > 0n)
        rows.push({ account_id: accountId, token_id: qsrId, balance: qsr.toString(), day });
    }
    for (let i = 0; i < rows.length; i += CHUNK) {
      await tx('balances_daily').insert(rows.slice(i, i + CHUNK));
    }

    await tx('balances_state').where({ id: 1 }).update({ genesis_applied: true });
  });
}
