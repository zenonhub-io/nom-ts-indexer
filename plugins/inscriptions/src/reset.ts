import type { Knex } from 'knex';

const TABLES = [
  'zrc321_trait_counts',
  'zrc321_traits',
  'zrc321_owners',
  'zrc321_ops',
  'zrc321_bound_holdings',
  'zrc321_inscriptions',
  'zrc321_collections',
  'zrc321_state',
];

/**
 * Empty the plugin's tables, restore its state row and delete its
 * watermark, so the next start replays the chain from the beginning. Run
 * it with the indexer stopped.
 */
export async function resetPlugin(db: Knex): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.raw(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY`);
    await tx('zrc321_state').insert({
      id: 1,
      cursor_height: 0,
      cursor_block_id: 0,
      cursor_block_hash: null,
      protocol_version: 1,
    });
    await tx('indexer_plugin_state').where({ name: 'inscriptions' }).delete();
  });
}
