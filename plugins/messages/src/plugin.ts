import type { Knex } from 'knex';
import type {
  ZenonIndexerPlugin,
  PluginContext,
  IndexedAccountBlockEvent,
} from '../../../src/plugins/types.js';
import { Pipeline } from './pipeline.js';

export function createPlugin(): ZenonIndexerPlugin {
  let ctx: PluginContext;
  let pipeline: Pipeline;

  return {
    name: 'messages',

    async init(pluginCtx: PluginContext): Promise<void> {
      ctx = pluginCtx;

      const state = await ctx.db('zms_state').where({ id: 1 }).first();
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

      pipeline = new Pipeline(ctx.db);
      ctx.log.info('Messages plugin initialised');
    },

    async onAccountBlock(event: IndexedAccountBlockEvent, tx: Knex.Transaction): Promise<void> {
      await pipeline.process(event, tx);
    },

    async shutdown(): Promise<void> {
      ctx.log.info('Messages plugin shutting down');
    },
  };
}
