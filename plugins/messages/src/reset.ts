import type { Knex } from 'knex';

/**
 * Empty the plugin's tables, restore its state row and delete its
 * watermark, so the next start replays the chain from the beginning. Run
 * it with the indexer stopped.
 */
export async function resetPlugin(db: Knex): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.raw('TRUNCATE zms_messages, zms_threads, zms_state RESTART IDENTITY');
    await tx('zms_state').insert({
      id: 1,
      cursor_height: 0,
      cursor_block_id: 0,
      cursor_block_hash: null,
    });
    await tx('indexer_plugin_state').where({ name: 'messages' }).delete();
  });
}
