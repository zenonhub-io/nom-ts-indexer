import knex from 'knex';
import knexConfig from '../../../src/database/knexfile.js';
import { resetPlugin } from '../src/reset.js';

async function main(): Promise<void> {
  const db = knex(knexConfig);
  try {
    await resetPlugin(db);
    console.log('Inscriptions plugin reset. Start the indexer to replay.');
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
