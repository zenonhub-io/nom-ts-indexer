import type { Knex } from 'knex';

export interface BalanceMismatch {
  address: string;
  tokenStandard: string;
  /** The latest `balances_daily` balance, null when the pair has no row. */
  plugin: string | null;
  /** The `nom_account_tokens` balance, null when the pair has no row. */
  core: string | null;
}

export interface CheckReport {
  status: 'ok' | 'behind' | 'mismatch';
  indexedHeight: string;
  watermark: string;
  mismatchCount: number;
  /** At most `limit`, by address then token standard. */
  mismatches: BalanceMismatch[];
}

const MISMATCHES = `
  WITH latest AS (
    SELECT DISTINCT ON (account_id, token_id) account_id, token_id, balance
    FROM balances_daily
    ORDER BY account_id, token_id, day DESC
  )
  SELECT acc.address, tok.token_standard, l.balance::text AS plugin, t.balance::text AS core
  FROM latest l
  FULL JOIN nom_account_tokens t ON t.account_id = l.account_id AND t.token_id = l.token_id
  JOIN nom_accounts acc ON acc.id = COALESCE(l.account_id, t.account_id)
  JOIN nom_tokens tok ON tok.id = COALESCE(l.token_id, t.token_id)
  WHERE COALESCE(l.balance, 0) <> COALESCE(t.balance::numeric, 0)
  ORDER BY acc.address, tok.token_standard
`;

/**
 * Compare the latest `balances_daily` balance of every account and token
 * with `nom_account_tokens`, in one read-only snapshot. The comparison
 * holds only while the plugin's watermark equals the indexed height, so a
 * plugin that is behind reports `behind` and no mismatch.
 */
export async function checkBalances(db: Knex, limit = 20): Promise<CheckReport> {
  return db.transaction(async (tx) => {
    await tx.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');

    const indexed = await tx('indexer_state').select('last_indexed_momentum').first();
    const plugin = await tx('indexer_plugin_state')
      .where({ name: 'balances' })
      .select('watermark')
      .first();
    const indexedHeight = String(indexed?.last_indexed_momentum ?? 0);
    const watermark = String(plugin?.watermark ?? 0);
    if (indexedHeight !== watermark) {
      return { status: 'behind', indexedHeight, watermark, mismatchCount: 0, mismatches: [] };
    }

    const { rows } = await tx.raw(MISMATCHES);
    return {
      status: rows.length === 0 ? 'ok' : 'mismatch',
      indexedHeight,
      watermark,
      mismatchCount: rows.length,
      mismatches: rows
        .slice(0, limit)
        .map(
          (r: {
            address: string;
            token_standard: string;
            plugin: string | null;
            core: string | null;
          }) => ({
            address: r.address,
            tokenStandard: r.token_standard,
            plugin: r.plugin,
            core: r.core,
          }),
        ),
    };
  });
}
