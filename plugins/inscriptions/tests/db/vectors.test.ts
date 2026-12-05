import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import {
  clearAll,
  createPluginTables,
  loadVector,
  readModelMismatches,
  snapshot,
  type StateVector,
} from './harness.js';

const SCRATCH = 'inscriptions_vectors_test';

const modules = import.meta.glob<StateVector>('../../vectors/state/*.json', {
  eager: true,
  import: 'default',
});

let db: Knex;

beforeAll(async () => {
  db = await createScratchDatabase(SCRATCH);
  await createPluginTables(db);
});

afterAll(async () => {
  await dropScratchDatabase(db, SCRATCH);
});

describe('state vectors', () => {
  it('has vectors', () => {
    expect(Object.keys(modules).length).toBeGreaterThan(20);
  });

  for (const [file, vector] of Object.entries(modules)) {
    it(`${file.split('/').pop()}: ${vector.name}`, async () => {
      await clearAll(db);
      const { events, pipeline } = await loadVector(db, vector);

      for (const event of events) await pipeline.process(event);
      const first = await snapshot(db);

      expect(first.ops).toHaveLength(vector.expect.ops.length);
      vector.expect.ops.forEach((op, i) => {
        expect(first.ops[i]).toMatchObject({
          block_hash: op.hash,
          status: op.status,
          reason: op.reason ?? null,
        });
      });
      for (const key of ['collections', 'inscriptions', 'holdings'] as const) {
        const expected = vector.expect[key];
        if (expected !== undefined) expect(first[key]).toEqual(expected);
      }

      // Redelivering every block changes nothing
      for (const event of events) await pipeline.process(event);
      expect(await snapshot(db)).toEqual(first);

      // The derived read tables match figures computed from the state tables
      expect(await readModelMismatches(db)).toEqual([]);
    });
  }
});
