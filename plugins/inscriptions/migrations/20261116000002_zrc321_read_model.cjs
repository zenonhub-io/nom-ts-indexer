// Derived tables and indexes for the hub's pages. They are not consensus:
// the plugin rebuilds them from the chain on a reset.
exports.up = async function (knex) {
  await knex.raw(`
    CREATE TABLE zrc321_owners (
      collection varchar(64) NOT NULL,
      owner varchar(40) NOT NULL,
      items bigint NOT NULL DEFAULT 0,
      slots bigint NOT NULL DEFAULT 0,
      PRIMARY KEY (collection, owner)
    )
  `);
  await knex.raw(
    'CREATE INDEX zrc321_owners_items ON zrc321_owners (collection, items DESC, owner)',
  );
  await knex.raw(
    'CREATE INDEX zrc321_owners_slots ON zrc321_owners (collection, slots DESC, owner)',
  );
  await knex.raw('CREATE INDEX zrc321_owners_owner ON zrc321_owners (owner, collection)');
  await knex.raw('CREATE INDEX zrc321_owners_with_items ON zrc321_owners (owner) WHERE items > 0');

  await knex.raw(`
    ALTER TABLE zrc321_collections
      ADD COLUMN owner_count bigint NOT NULL DEFAULT 0,
      ADD COLUMN holder_count bigint NOT NULL DEFAULT 0,
      ADD COLUMN burned_count bigint NOT NULL DEFAULT 0
  `);

  await knex.raw(`
    CREATE TABLE zrc321_traits (
      collection varchar(64) NOT NULL,
      trait_type varchar(128) NOT NULL,
      value varchar(128) NOT NULL,
      number bigint NOT NULL,
      PRIMARY KEY (collection, trait_type, value, number)
    )
  `);
  await knex.raw('CREATE INDEX zrc321_traits_number ON zrc321_traits (collection, number)');

  await knex.raw(`
    CREATE TABLE zrc321_trait_counts (
      collection varchar(64) NOT NULL,
      trait_type varchar(128) NOT NULL,
      value varchar(128) NOT NULL,
      items bigint NOT NULL,
      PRIMARY KEY (collection, trait_type, value)
    )
  `);

  await knex.raw(
    'CREATE INDEX zrc321_inscriptions_inscribe_height ON zrc321_inscriptions (inscribe_height)',
  );
  await knex.raw(
    'CREATE INDEX zrc321_inscriptions_owner_collection_seq ON zrc321_inscriptions (owner, collection, seq)',
  );
  await knex.raw(
    'CREATE INDEX zrc321_inscriptions_name_prefix ON zrc321_inscriptions (collection, lower(name) text_pattern_ops)',
  );
  await knex.raw('CREATE INDEX zrc321_ops_momentum_height ON zrc321_ops (momentum_height)');
  await knex.raw(
    "CREATE INDEX zrc321_ops_rejected_momentum_height ON zrc321_ops (momentum_height) WHERE status = 'rejected'",
  );
};

exports.down = async function (knex) {
  for (const index of [
    'zrc321_ops_rejected_momentum_height',
    'zrc321_ops_momentum_height',
    'zrc321_inscriptions_name_prefix',
    'zrc321_inscriptions_owner_collection_seq',
    'zrc321_inscriptions_inscribe_height',
  ]) {
    await knex.raw(`DROP INDEX IF EXISTS ${index}`);
  }
  await knex.schema.dropTableIfExists('zrc321_trait_counts');
  await knex.schema.dropTableIfExists('zrc321_traits');
  await knex.raw(`
    ALTER TABLE zrc321_collections
      DROP COLUMN IF EXISTS owner_count,
      DROP COLUMN IF EXISTS holder_count,
      DROP COLUMN IF EXISTS burned_count
  `);
  await knex.schema.dropTableIfExists('zrc321_owners');
};
