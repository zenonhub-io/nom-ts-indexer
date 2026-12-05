import type { Knex } from 'knex';

/**
 * Empty the plugin's tables, restore its state row and delete its
 * watermark, so the next start applies genesis and replays the chain from
 * momentum 1. Run it with the indexer stopped.
 */
export async function resetPlugin(db: Knex): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.raw('TRUNCATE balances_daily, balances_state');
    await tx('balances_state').insert({
      id: 1,
      cursor_block_id: 0,
      cursor_height: 0,
      cursor_block_hash: null,
      genesis_applied: false,
    });
    await tx('indexer_plugin_state').where({ name: 'balances' }).delete();
  });
}
