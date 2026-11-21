exports.up = async function (knex) {
  await knex.raw(`
    CREATE TABLE zrc321_collections (
      seq bigserial NOT NULL UNIQUE,
      slug varchar(64) PRIMARY KEY,
      name text NOT NULL,
      description text,
      image text,
      url text,
      type varchar(16) NOT NULL,
      creator varchar(40) NOT NULL,
      updater varchar(40) NOT NULL,
      max_supply bigint NOT NULL,
      minted bigint NOT NULL DEFAULT 0,
      token_standard varchar(26),
      slot_count bigint NOT NULL DEFAULT 0,
      frozen boolean NOT NULL DEFAULT false,
      ext jsonb,
      deploy_height bigint,
      deploy_block_hash char(64),
      updated_height bigint,
      updated_block_hash char(64)
    )
  `);
  await knex.raw(
    'CREATE UNIQUE INDEX zrc321_collections_token_standard_unique ON zrc321_collections (token_standard) WHERE token_standard IS NOT NULL',
  );
  await knex.raw('CREATE INDEX zrc321_collections_type_seq ON zrc321_collections (type, seq)');
  await knex.raw('CREATE INDEX zrc321_collections_creator_seq ON zrc321_collections (creator, seq)');
  await knex.raw('CREATE INDEX zrc321_collections_updater_seq ON zrc321_collections (updater, seq)');

  await knex.raw(`
    CREATE TABLE zrc321_inscriptions (
      seq bigserial NOT NULL UNIQUE,
      inscription_id varchar(128) PRIMARY KEY,
      collection varchar(64) NOT NULL,
      number bigint NOT NULL,
      name text,
      image text,
      enc varchar(16),
      payload text,
      creator varchar(40) NOT NULL,
      updater varchar(40) NOT NULL,
      owner varchar(40),
      version bigint NOT NULL DEFAULT 0,
      frozen boolean NOT NULL DEFAULT false,
      ext jsonb,
      inscribe_height bigint,
      inscribe_block_hash char(64),
      updated_height bigint,
      updated_block_hash char(64),
      UNIQUE (collection, number)
    )
  `);
  await knex.raw('CREATE INDEX zrc321_inscriptions_owner_seq ON zrc321_inscriptions (owner, seq)');
  await knex.raw(
    'CREATE INDEX zrc321_inscriptions_updater_seq ON zrc321_inscriptions (updater, seq)',
  );
  await knex.raw(
    'CREATE INDEX zrc321_inscriptions_creator_seq ON zrc321_inscriptions (creator, seq)',
  );

  await knex.raw(`
    CREATE TABLE zrc321_bound_holdings (
      collection varchar(64) NOT NULL,
      slot_id bigint NOT NULL,
      owner varchar(40) NOT NULL,
      acquired_height bigint NOT NULL,
      acquired_block_hash char(64) NOT NULL,
      PRIMARY KEY (collection, slot_id)
    )
  `);
  await knex.raw(
    'CREATE INDEX zrc321_bound_holdings_collection_owner ON zrc321_bound_holdings (collection, owner, slot_id)',
  );
  await knex.raw(
    'CREATE INDEX zrc321_bound_holdings_owner_collection ON zrc321_bound_holdings (owner, collection, slot_id)',
  );

  await knex.raw(`
    CREATE TABLE zrc321_ops (
      seq bigserial PRIMARY KEY,
      block_hash char(64) NOT NULL UNIQUE,
      momentum_height bigint NOT NULL,
      from_address varchar(40) NOT NULL,
      to_address varchar(40) NOT NULL,
      op varchar(16),
      collection varchar(64),
      inscription_id varchar(128),
      status varchar(8) NOT NULL,
      reason varchar(32),
      version bigint
    )
  `);
  await knex.raw(
    'CREATE INDEX zrc321_ops_inscription_seq ON zrc321_ops (inscription_id, seq)',
  );
  await knex.raw('CREATE INDEX zrc321_ops_collection_seq ON zrc321_ops (collection, seq)');
  await knex.raw('CREATE INDEX zrc321_ops_from_seq ON zrc321_ops (from_address, seq)');
  await knex.raw(
    "CREATE INDEX zrc321_ops_rejected_seq ON zrc321_ops (seq) WHERE status = 'rejected'",
  );

  await knex.raw(`
    CREATE TABLE zrc321_state (
      id smallint PRIMARY KEY CHECK (id = 1),
      cursor_height bigint NOT NULL,
      cursor_block_id bigint NOT NULL,
      cursor_block_hash char(64),
      protocol_version int NOT NULL
    )
  `);
  await knex.raw(
    'INSERT INTO zrc321_state (id, cursor_height, cursor_block_id, cursor_block_hash, protocol_version) VALUES (1, 0, 0, NULL, 1)',
  );
};

exports.down = async function (knex) {
  for (const table of [
    'zrc321_state',
    'zrc321_ops',
    'zrc321_bound_holdings',
    'zrc321_inscriptions',
    'zrc321_collections',
  ]) {
    await knex.schema.dropTableIfExists(table);
  }
};
