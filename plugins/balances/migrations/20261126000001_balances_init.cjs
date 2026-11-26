exports.up = async function (knex) {
  await knex.raw(`
    CREATE TABLE balances_daily (
      account_id integer NOT NULL,
      token_id integer NOT NULL,
      -- Balance in base units at the end of the UTC day
      balance numeric NOT NULL,
      day date NOT NULL,
      PRIMARY KEY (account_id, token_id, day)
    )
  `);
  await knex.raw(`
    CREATE TABLE balances_state (
      id smallint PRIMARY KEY CHECK (id = 1),
      cursor_block_id bigint NOT NULL,
      cursor_height bigint NOT NULL,
      cursor_block_hash char(64),
      genesis_applied boolean NOT NULL
    )
  `);
  await knex.raw(
    'INSERT INTO balances_state (id, cursor_block_id, cursor_height, cursor_block_hash, genesis_applied) VALUES (1, 0, 0, NULL, false)',
  );
};

exports.down = async function (knex) {
  await knex.raw('DROP TABLE IF EXISTS balances_state');
  await knex.raw('DROP TABLE IF EXISTS balances_daily');
};
