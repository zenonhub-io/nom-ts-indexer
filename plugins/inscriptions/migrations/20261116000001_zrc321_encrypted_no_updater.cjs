exports.up = async function (knex) {
  await knex.raw('ALTER TABLE zrc321_inscriptions ALTER COLUMN updater DROP NOT NULL');
};

exports.down = async function (knex) {
  await knex.raw('UPDATE zrc321_inscriptions SET updater = creator WHERE updater IS NULL');
  await knex.raw('ALTER TABLE zrc321_inscriptions ALTER COLUMN updater SET NOT NULL');
};
