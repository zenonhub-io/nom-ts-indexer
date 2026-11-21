import { createRequire } from 'node:module';
import type { Knex } from 'knex';
import type {
  ZenonIndexerPlugin,
  PluginContext,
  IndexedAccountBlockEvent,
} from '../../../src/plugins/types.js';
import { ACTIVATION_HEIGHTS } from './constants.js';
import * as chain from './chain.js';
import { Pipeline } from './pipeline.js';

const require = createRequire(import.meta.url);

/** The chain identifier of the genesis file, e.g. 1 (mainnet) or 69 (devnet). */
function chainIdentifier(genesisPath: string): number {
  const genesis = require(genesisPath) as { ChainIdentifier: number };
  return genesis.ChainIdentifier;
}

export function createPlugin(): ZenonIndexerPlugin {
  let ctx: PluginContext;
  let pipeline: Pipeline;

  return {
    name: 'inscriptions',

    async init(pluginCtx: PluginContext): Promise<void> {
      ctx = pluginCtx;

      const state = await ctx.db('zrc321_state').where({ id: 1 }).first();
      if (BigInt(state.cursor_block_id) > 0n) {
        const hash = await chain.blockHashById(ctx.db, state.cursor_block_id);
        if (hash !== state.cursor_block_hash) {
          throw new Error('core was reindexed: run the plugin reset');
        }
      }

      const id = chainIdentifier(ctx.genesisPath);
      const activation = ACTIVATION_HEIGHTS[id] ?? null;
      pipeline = new Pipeline(ctx.db, activation);
      await pipeline.init();
      ctx.log.info(
        `Inscriptions plugin initialised, chain ${id}, ` +
          (activation === null ? 'inactive' : `active from momentum ${activation}`),
      );
    },

    async onAccountBlock(event: IndexedAccountBlockEvent, tx: Knex.Transaction): Promise<void> {
      await pipeline.process(event, tx);
    },

    async shutdown(): Promise<void> {
      ctx.log.info('Inscriptions plugin shutting down');
    },
  };
}
