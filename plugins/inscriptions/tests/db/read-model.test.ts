import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Knex } from 'knex';
import { createScratchDatabase, dropScratchDatabase } from '../../../../tests/db/scratch.js';
import {
  clearAll,
  createPluginTables,
  loadVector,
  readModelMismatches,
  type StateVector,
} from './harness.js';

const SCRATCH = 'inscriptions_read_model_test';
const ZERO = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f';

const vectors = import.meta.glob<StateVector>('../../vectors/state/*.json', {
  eager: true,
  import: 'default',
});
const vector = (name: string): StateVector => vectors[`../../vectors/state/${name}.json`];

let db: Knex;

beforeAll(async () => {
  db = await createScratchDatabase(SCRATCH);
  await createPluginTables(db);
});

afterAll(async () => {
  await dropScratchDatabase(db, SCRATCH);
});

async function run(name: string): Promise<void> {
  await clearAll(db);
  const { events, pipeline } = await loadVector(db, vector(name));
  for (const event of events) await pipeline.process(event);
  expect(await readModelMismatches(db)).toEqual([]);
}

const counts = async (collection: string) =>
  db('zrc321_collections').where({ slug: collection }).first();

describe('read model', () => {
  it('keeps traits: malformed skipped, capped at 50 entries, a repeat counted once, update replaces', async () => {
    await run('public-traits');
    // After the updates: item 1 has Mood Angry only, item 2 has no ext
    const rows = await db('zrc321_trait_counts').orderBy(['trait_type', 'value']);
    expect(rows).toEqual([
      { collection: 'zenats', trait_type: 'Mood', value: 'Angry', items: '1' },
    ]);
    expect(await db('zrc321_traits')).toEqual([
      { collection: 'zenats', trait_type: 'Mood', value: 'Angry', number: '1' },
    ]);
  });

  it('counts owners by items and moves one item on a transfer', async () => {
    await run('public-transfer');
    const owners = await db('zrc321_owners').orderBy('owner');
    expect(owners.map((o) => [o.items, o.slots])).toEqual([['1', '0']]);
    expect((await counts('zenats')).owner_count).toBe('1');
  });

  it('counts encrypted inscriptions as items', async () => {
    await run('encrypted-inscribe-create');
    const owners = await db('zrc321_owners').orderBy('items', 'desc');
    expect(owners.map((o) => o.items)).toEqual(['2', '1']);
    expect((await counts('secret')).owner_count).toBe('2');
  });

  it('moves a bound inscription and its slot with the token', async () => {
    await run('bound-inscribe-owner-follows-slot');
    const collection = await counts('zbound');
    // Two inscriptions and two slots, held by two accounts after the sends
    expect(collection.owner_count).toBe('2');
    expect(collection.holder_count).toBe('2');
    const owners = await db('zrc321_owners').where({ collection: 'zbound' });
    expect(owners.map((o) => [o.items, o.slots])).toEqual(
      expect.arrayContaining([
        ['1', '1'],
        ['1', '1'],
      ]),
    );
  });

  it('raises burned_count and lowers holder_count when slots are burned', async () => {
    await run('bound-burn-live');
    const collection = await counts('zbound');
    expect(collection.burned_count).toBe('2');
    const zero = await db('zrc321_owners').where({ collection: 'zbound', owner: ZERO }).first();
    expect(zero.slots).toBe('2');
    // The issuer and alice still hold slots, and the zero address is not a holder
    expect(collection.holder_count).toBe('2');
  });

  it('gives a replayed registration the same figures as live indexing', async () => {
    await run('bound-slot-example-live');
    const live = await db('zrc321_owners').where({ collection: 'zbound' }).orderBy('owner');
    const liveCounts = await counts('zbound');
    await run('bound-slot-example-replay');
    const replayed = await db('zrc321_owners').where({ collection: 'zbound' }).orderBy('owner');
    const replayCounts = await counts('zbound');
    expect(replayed).toEqual(live);
    expect([replayCounts.holder_count, replayCounts.burned_count]).toEqual([
      liveCounts.holder_count,
      liveCounts.burned_count,
    ]);
  });

  it('stays consistent across every state vector', async () => {
    for (const name of Object.keys(vectors).map((f) => f.split('/').pop()!.replace('.json', ''))) {
      await run(name);
    }
  });
});
