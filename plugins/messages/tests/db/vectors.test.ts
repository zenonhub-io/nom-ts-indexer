import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import { Pipeline } from '../../src/pipeline.js';
import { clearAll, createPluginTables, loadChain, snapshot, type StateVector } from './harness.js';

const SCRATCH = 'messages_vectors_test';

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
    expect(Object.keys(modules).length).toBeGreaterThanOrEqual(11);
  });

  for (const [file, vector] of Object.entries(modules)) {
    it(`${file.split('/').pop()}: ${vector.name}`, async () => {
      await clearAll(db);
      const events = await loadChain(db, vector);
      const pipeline = new Pipeline(db);

      for (const event of events) await pipeline.process(event);
      const first = await snapshot(db);

      expect(
        first.messages.map((m) => ({
          hash: m.block_hash,
          momentumHeight: Number(m.momentum_height),
          from: m.from_address,
          to: m.to_address,
          version: m.version,
          dataLength: m.data_length,
        })),
      ).toEqual(vector.expect.messages);

      // Redelivering every block changes nothing
      for (const event of events) await pipeline.process(event);
      expect(await snapshot(db)).toEqual(first);
    });
  }
});
