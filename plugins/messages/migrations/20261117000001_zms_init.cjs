exports.up = async function (knex) {
  await knex.raw(`
    CREATE TABLE zms_messages (
      -- Insertion order, for a consumer's change cursor only. A reset renumbers it
      seq bigserial NOT NULL UNIQUE,
      block_hash char(64) PRIMARY KEY,
      momentum_height bigint NOT NULL,
      -- The momentum's timestamp
      created_at timestamptz NOT NULL,
      from_address varchar(40) NOT NULL,
      to_address varchar(40) NOT NULL,
      -- The lower and the higher of from_address and to_address, by byte order
      party_a varchar(40) NOT NULL,
      party_b varchar(40) NOT NULL,
      -- Byte 4 of the data
      version smallint NOT NULL,
      data_length integer NOT NULL,
      -- The data as standard padded base64, without line breaks
      envelope text NOT NULL
    )
  `);
  await knex.raw(
    'CREATE INDEX zms_messages_pair ON zms_messages (party_a, party_b, momentum_height, block_hash)',
  );

  await knex.raw(`
    CREATE TABLE zms_threads (
      address varchar(40) NOT NULL,
      counterparty varchar(40) NOT NULL,
      message_count bigint NOT NULL,
      -- Messages that address wrote to counterparty
      sent_count bigint NOT NULL,
      last_momentum_height bigint NOT NULL,
      last_block_hash char(64) NOT NULL,
      PRIMARY KEY (address, counterparty)
    )
  `);
  await knex.raw(
    'CREATE INDEX zms_threads_recent ON zms_threads (address, last_momentum_height, last_block_hash)',
  );

  await knex.raw(`
    CREATE TABLE zms_state (
      id smallint PRIMARY KEY CHECK (id = 1),
      cursor_height bigint NOT NULL,
      cursor_block_id bigint NOT NULL,
      cursor_block_hash char(64)
    )
  `);
  await knex.raw(
    'INSERT INTO zms_state (id, cursor_height, cursor_block_id, cursor_block_hash) VALUES (1, 0, 0, NULL)',
  );
};

exports.down = async function (knex) {
  for (const table of ['zms_state', 'zms_threads', 'zms_messages']) {
    await knex.schema.dropTableIfExists(table);
  }
};
