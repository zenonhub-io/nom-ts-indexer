import knex from 'knex';
import knexConfig from '../../../src/database/knexfile.js';
import { checkBalances } from '../src/check.js';

async function main(): Promise<number> {
  const db = knex(knexConfig);
  try {
    const report = await checkBalances(db);
    if (report.status === 'behind') {
      console.log(
        `Plugin behind: watermark ${report.watermark}, indexed height ${report.indexedHeight}. Retry once it has caught up.`,
      );
      return 2;
    }
    if (report.status === 'mismatch') {
      console.log(`${report.mismatchCount} balance(s) differ from nom_account_tokens:`);
      for (const m of report.mismatches) {
        console.log(`${m.address} ${m.tokenStandard} plugin=${m.plugin} core=${m.core}`);
      }
      if (report.mismatchCount > report.mismatches.length) {
        console.log(`... and ${report.mismatchCount - report.mismatches.length} more`);
      }
      return 1;
    }
    console.log(`ok: every balance matches at momentum ${report.indexedHeight}`);
    return 0;
  } finally {
    await db.destroy();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
