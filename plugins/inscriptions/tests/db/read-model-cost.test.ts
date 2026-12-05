import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import { createPluginTables } from './harness.js';

/**
 * The hub's heaviest reads on a database of a realistic size: 1,000
 * collections, 300,000 inscriptions (100,000 in one collection with 20,000
 * owners), about one million trait rows and 600,000 ops. Each query must
 * stay off sequential scans of the big tables and answer in well under
 * 100 ms.
 */
const SCRATCH = 'inscriptions_read_cost_test';
const ADDRESS = `'z1' || lpad(`;

let db: Knex;

const address = (expr: string) => `${ADDRESS}(${expr})::text, 38, '0')`;

beforeAll(async () => {
  db = await createScratchDatabase(SCRATCH);
  await createPluginTables(db);

  await db.raw(`
    INSERT INTO zrc321_collections (slug, name, type, creator, updater, max_supply, minted, deploy_height)
    SELECT CASE WHEN n = 0 THEN 'big' ELSE 'c' || n END, 'Collection ' || n,
           (ARRAY['public', 'encrypted', 'bound'])[1 + n % 3], ${address('n')}, ${address('n')},
           1000000, CASE WHEN n = 0 THEN 100000 ELSE 200 END, 1000 + n
    FROM generate_series(0, 999) AS n
  `);
  await db.raw(`
    INSERT INTO zrc321_inscriptions
      (inscription_id, collection, number, name, creator, updater, owner, inscribe_height, ext)
    SELECT 'big-' || n, 'big', n, 'Item ' || n, ${address('1')}, ${address('1')},
           ${address('n % 20000 + 1000')}, 1000 + n,
           jsonb_build_object('attributes.v1', jsonb_build_array(
             jsonb_build_object('trait_type', 't0', 'value', 'v' || (n % 10)),
             jsonb_build_object('trait_type', 't1', 'value', 'v' || (n % 7)),
             jsonb_build_object('trait_type', 't2', 'value', 'v' || (n % 5))))
    FROM generate_series(1, 100000) AS n
  `);
  await db.raw(`
    INSERT INTO zrc321_inscriptions
      (inscription_id, collection, number, name, creator, updater, owner, inscribe_height)
    SELECT 'c' || c || '-' || n, 'c' || c, n, 'Item ' || n, ${address('c')}, ${address('c')},
           ${address('(c * 7 + n) % 5000 + 30000')}, 200000 + c * 200 + n
    FROM generate_series(1, 999) AS c, generate_series(1, 200) AS n
  `);
  await db.raw(`
    INSERT INTO zrc321_traits (collection, trait_type, value, number)
    SELECT 'big', t.type, 'v' || (n % t.modulo), n
    FROM generate_series(1, 100000) AS n,
         (VALUES ('t0', 10), ('t1', 7), ('t2', 5)) AS t(type, modulo)
  `);
  await db.raw(`
    INSERT INTO zrc321_trait_counts (collection, trait_type, value, items)
    SELECT collection, trait_type, value, count(*) FROM zrc321_traits GROUP BY 1, 2, 3
  `);
  await db.raw(`
    INSERT INTO zrc321_owners (collection, owner, items, slots)
    SELECT collection, owner, count(*), 0 FROM zrc321_inscriptions GROUP BY 1, 2
  `);
  await db.raw(`
    INSERT INTO zrc321_bound_holdings (collection, slot_id, owner, acquired_height, acquired_block_hash)
    SELECT 'c2', n, ${address('n % 300 + 5')}, 5000 + n, repeat('a', 64)
    FROM generate_series(1, 10000) AS n
  `);
  await db.raw(`
    INSERT INTO zrc321_ops (block_hash, momentum_height, from_address, to_address, op, collection,
                            inscription_id, status, reason)
    SELECT lpad(to_hex(n), 64, '0'), 1000 + n / 5, ${address('n % 3000')}, ${address('n % 3000')}, 'inscribe',
           CASE WHEN n % 3 = 0 THEN 'big' ELSE 'c' || (n % 999 + 1) END,
           CASE WHEN n % 3 = 0 THEN 'big-' || (n % 100000 + 1) ELSE 'c' || (n % 999 + 1) || '-' || (n % 200 + 1) END,
           CASE WHEN n % 20 = 0 THEN 'rejected' ELSE 'accepted' END,
           CASE WHEN n % 20 = 0 THEN 'wrong_updater' END
    FROM generate_series(1, 600000) AS n
  `);
  await db.raw('ANALYZE');
}, 900000);

afterAll(async () => {
  await dropScratchDatabase(db, SCRATCH);
});

interface Case {
  name: string;
  /** The plan may scan a big table: the planner picks it when the whole table is cheap to read. */
  scansOk?: boolean;
  sql: string;
  bindings?: unknown[];
}

const OWNER = `z1${'1020'.padStart(38, '0')}`;
const TOP = 700000;
const WINDOW_START = 1000 + 600000 / 5 - 8640;

const cases: Case[] = [
  {
    name: 'collections list, type filter, keyset',
    sql: `SELECT * FROM zrc321_collections WHERE type = 'public' AND seq < 900 ORDER BY seq DESC LIMIT 25`,
  },
  { name: 'collection detail', sql: `SELECT * FROM zrc321_collections WHERE slug = 'big'` },
  {
    name: 'last op of a collection',
    sql: `SELECT momentum_height FROM zrc321_ops WHERE collection = 'big' ORDER BY seq DESC LIMIT 1`,
  },
  {
    name: 'items of the big collection, keyset by number',
    sql: `SELECT * FROM zrc321_inscriptions WHERE collection = 'big' AND number > 50000 ORDER BY number LIMIT 25`,
  },
  {
    name: 'items filtered by two trait types',
    sql: `SELECT * FROM zrc321_inscriptions WHERE collection = 'big'
          AND number IN (SELECT number FROM zrc321_traits WHERE collection = 'big' AND trait_type = 't1' AND value IN ('v1', 'v2'))
          AND number IN (SELECT number FROM zrc321_traits WHERE collection = 'big' AND trait_type = 't2' AND value IN ('v3'))
          ORDER BY number LIMIT 25`,
  },
  {
    name: 'items by name prefix',
    sql: `SELECT * FROM zrc321_inscriptions WHERE collection = 'big' AND lower(name) LIKE 'item 99%' ORDER BY number LIMIT 25`,
  },
  {
    name: 'item detail',
    sql: `SELECT * FROM zrc321_inscriptions WHERE inscription_id = 'big-4242'`,
  },
  {
    name: 'trait counts of a collection',
    sql: `SELECT * FROM zrc321_trait_counts WHERE collection = 'big' ORDER BY trait_type, value LIMIT 500`,
  },
  {
    name: 'owners by items',
    sql: `SELECT * FROM zrc321_owners WHERE collection = 'big' ORDER BY items DESC, owner LIMIT 25`,
  },
  {
    name: 'owners by slots',
    sql: `SELECT * FROM zrc321_owners WHERE collection = 'c2' ORDER BY slots DESC, owner LIMIT 25`,
  },
  {
    name: 'owned grid of an account',
    sql: `SELECT * FROM zrc321_inscriptions WHERE owner = ? ORDER BY seq DESC LIMIT 25`,
    bindings: [OWNER],
  },
  {
    name: 'owned grid filtered by collection',
    sql: `SELECT * FROM zrc321_inscriptions WHERE owner = ? AND collection = 'big' ORDER BY seq DESC LIMIT 25`,
    bindings: [OWNER],
  },
  {
    name: 'collections an account owns in',
    sql: `SELECT * FROM zrc321_owners WHERE owner = ? ORDER BY collection LIMIT 100`,
    bindings: [OWNER],
  },
  {
    name: 'collections an account created or manages',
    sql: `SELECT * FROM zrc321_collections WHERE creator = ? OR updater = ? ORDER BY seq DESC LIMIT 25`,
    bindings: [`z1${'5'.padStart(38, '0')}`, `z1${'5'.padStart(38, '0')}`],
  },
  {
    name: 'ops of a collection',
    sql: `SELECT * FROM zrc321_ops WHERE collection = 'big' AND seq < ${TOP} ORDER BY seq DESC LIMIT 25`,
  },
  {
    name: 'ops of an inscription',
    sql: `SELECT * FROM zrc321_ops WHERE inscription_id = 'big-4242' ORDER BY seq DESC LIMIT 25`,
  },
  {
    name: 'ops of an address',
    sql: `SELECT * FROM zrc321_ops WHERE from_address = ? AND seq < ${TOP} ORDER BY seq DESC LIMIT 25`,
    bindings: [`z1${'7'.padStart(38, '0')}`],
  },
  {
    name: 'op of a block',
    sql: `SELECT * FROM zrc321_ops WHERE block_hash = '${(4242).toString(16).padStart(64, '0')}'`,
  },
  {
    name: 'bound slots, keyset',
    sql: `SELECT * FROM zrc321_bound_holdings WHERE collection = 'c2' AND slot_id > 5000 ORDER BY slot_id LIMIT 25`,
  },
  {
    name: 'stat: items in the last 7 days (capped)',
    sql: `SELECT count(*) FROM (SELECT 1 FROM zrc321_inscriptions WHERE inscribe_height >= 380000 LIMIT 10001) t`,
  },
  {
    name: 'stat: operations in 24 hours (capped)',
    sql: `SELECT count(*) FROM (SELECT 1 FROM zrc321_ops WHERE momentum_height >= ${WINDOW_START} LIMIT 10001) t`,
  },
  {
    name: 'stat: rejections in 24 hours (capped)',
    sql: `SELECT count(*) FROM (SELECT 1 FROM zrc321_ops WHERE status = 'rejected' AND momentum_height >= ${WINDOW_START} LIMIT 10001) t`,
  },
  {
    name: 'stat: owner rows with items (capped, stops early)',
    scansOk: true,
    sql: `SELECT count(*) FROM (SELECT 1 FROM zrc321_owners WHERE items > 0 LIMIT 10001) t`,
  },
  {
    name: 'stat: distinct owners (capped, may scan)',
    scansOk: true,
    sql: `SELECT count(*) FROM (SELECT owner FROM zrc321_owners WHERE items > 0 GROUP BY owner ORDER BY owner LIMIT 10001) t`,
  },
];

const BIG_TABLES = [
  'zrc321_inscriptions',
  'zrc321_traits',
  'zrc321_ops',
  'zrc321_owners',
  'zrc321_bound_holdings',
];

function seqScans(node: Record<string, unknown>, found: string[] = []): string[] {
  if (node['Node Type'] === 'Seq Scan' && BIG_TABLES.includes(node['Relation Name'] as string)) {
    found.push(node['Relation Name'] as string);
  }
  for (const child of (node['Plans'] as Record<string, unknown>[] | undefined) ?? []) {
    seqScans(child, found);
  }
  return found;
}

describe('hub reads on a realistic database', () => {
  const timings: string[] = [];

  for (const query of cases) {
    it(query.name, async () => {
      const bindings = (query.bindings ?? []) as never;
      const explain = await db.raw(`EXPLAIN (FORMAT JSON) ${query.sql}`, bindings);
      const plan = explain.rows[0]['QUERY PLAN'][0].Plan as Record<string, unknown>;
      if (!query.scansOk) expect(seqScans(plan)).toEqual([]);

      await db.raw(query.sql, bindings);
      const runs: number[] = [];
      for (let i = 0; i < 7; i++) {
        const start = process.hrtime.bigint();
        await db.raw(query.sql, bindings);
        runs.push(Number(process.hrtime.bigint() - start) / 1e6);
      }
      runs.sort((a, b) => a - b);
      const median = runs[3];
      timings.push(`${median.toFixed(2).padStart(8)} ms  ${query.name}`);
      expect(median).toBeLessThan(query.scansOk ? 500 : 100);
    });
  }

  it('reports the timings', () => {
    console.log(`hub reads, median of 7 (ms):\n${timings.join('\n')}`);
  });
});
