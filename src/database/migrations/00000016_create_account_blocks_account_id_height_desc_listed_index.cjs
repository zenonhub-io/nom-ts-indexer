// CREATE INDEX CONCURRENTLY cannot run inside a transaction.
exports.config = { transaction: false };

exports.up = async function (knex) {
  // A cancelled or failed concurrent build leaves an invalid index under this name, which would block every retry.
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS nom_account_blocks_account_id_height_desc_listed_index');
  await knex.raw(
    'CREATE INDEX CONCURRENTLY nom_account_blocks_account_id_height_desc_listed_index ON nom_account_blocks (account_id, height DESC) WHERE block_type IN (1, 2, 4)',
  );
};

exports.down = async function (knex) {
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS nom_account_blocks_account_id_height_desc_listed_index');
};
