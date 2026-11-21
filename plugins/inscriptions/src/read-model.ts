import type { Knex } from 'knex';
import { ZERO_ADDRESS } from './constants.js';

/**
 * The derived tables the hub reads: `zrc321_owners`, the three counts on
 * `zrc321_collections`, `zrc321_traits` and `zrc321_trait_counts`. They are
 * not consensus. Handlers keep them in step inside the block's transaction,
 * and a plugin reset rebuilds them.
 */

type OwnerRow = { items: string; slots: string } | undefined;

async function readOwner(tx: Knex, collection: string, owner: string): Promise<OwnerRow> {
  return tx('zrc321_owners').where({ collection, owner }).select('items', 'slots').first();
}

/** Write the owner row, or delete it when it holds nothing. */
async function writeOwner(
  tx: Knex,
  collection: string,
  owner: string,
  items: bigint,
  slots: bigint,
): Promise<void> {
  if (items === 0n && slots === 0n) {
    await tx('zrc321_owners').where({ collection, owner }).delete();
    return;
  }
  await tx('zrc321_owners')
    .insert({ collection, owner, items: items.toString(), slots: slots.toString() })
    .onConflict(['collection', 'owner'])
    .merge();
}

async function addToCollection(
  tx: Knex,
  collection: string,
  counts: { owner?: number; holder?: number; burned?: bigint },
): Promise<void> {
  const update: Record<string, Knex.Raw> = {};
  if (counts.owner) update.owner_count = tx.raw('owner_count + ?', [counts.owner]);
  if (counts.holder) update.holder_count = tx.raw('holder_count + ?', [counts.holder]);
  if (counts.burned) update.burned_count = tx.raw('burned_count + ?', [counts.burned.toString()]);
  if (Object.keys(update).length > 0)
    await tx('zrc321_collections').where({ slug: collection }).update(update);
}

/**
 * Move `count` items between owners of a collection. `from` is null when an
 * item is created. `owner_count` counts the rows with items.
 */
export async function moveItems(
  tx: Knex,
  collection: string,
  from: string | null,
  to: string | null,
  count: number,
): Promise<void> {
  if (count === 0 || from === to) return;
  const amount = BigInt(count);
  let owners = 0;

  for (const [address, delta] of [
    [from, -amount],
    [to, amount],
  ] as const) {
    if (address === null) continue;
    const row = await readOwner(tx, collection, address);
    const before = BigInt(row?.items ?? 0);
    const after = before + delta;
    await writeOwner(tx, collection, address, after, BigInt(row?.slots ?? 0));
    owners += (after > 0n ? 1 : 0) - (before > 0n ? 1 : 0);
  }
  await addToCollection(tx, collection, { owner: owners });
}

/**
 * Move `count` slots of a bound collection. `from` is null when slots are
 * created. `holder_count` counts the rows with slots, the zero address
 * excluded, and `burned_count` is the zero address's slots.
 */
export async function moveSlots(
  tx: Knex,
  collection: string,
  from: string | null,
  to: string,
  count: number,
): Promise<void> {
  if (count === 0 || from === to) return;
  const amount = BigInt(count);
  let holders = 0;
  let burned = 0n;

  for (const [address, delta] of [
    [from, -amount],
    [to, amount],
  ] as const) {
    if (address === null) continue;
    const row = await readOwner(tx, collection, address);
    const before = BigInt(row?.slots ?? 0);
    const after = before + delta;
    await writeOwner(tx, collection, address, BigInt(row?.items ?? 0), after);
    if (address === ZERO_ADDRESS) burned += delta;
    else holders += (after > 0n ? 1 : 0) - (before > 0n ? 1 : 0);
  }
  await addToCollection(tx, collection, { holder: holders, burned });
}

/**
 * Fill the slot figures of a collection from its final holdings, after a
 * replay wrote them in one go.
 */
export async function rebuildSlots(tx: Knex, collection: string): Promise<void> {
  const rows: { owner: string; slots: string }[] = await tx('zrc321_bound_holdings')
    .where({ collection })
    .groupBy('owner')
    .select('owner')
    .count({ slots: '*' });

  let holders = 0;
  let burned = 0n;
  for (const row of rows) {
    const slots = BigInt(row.slots);
    await writeOwner(tx, collection, row.owner, 0n, slots);
    if (row.owner === ZERO_ADDRESS) burned = slots;
    else holders++;
  }
  await tx('zrc321_collections')
    .where({ slug: collection })
    .update({ holder_count: holders, burned_count: burned.toString() });
}

const MAX_TRAIT_ENTRIES = 50;
const MAX_TRAIT_LENGTH = 128;

function validTraitText(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && Array.from(value).length <= MAX_TRAIT_LENGTH
  );
}

/** The distinct (trait_type, value) pairs of `ext["attributes.v1"]` that the hub lists. */
export function traitPairs(ext: unknown): [string, string][] {
  if (ext === null || typeof ext !== 'object' || Array.isArray(ext)) return [];
  const attributes = (ext as Record<string, unknown>)['attributes.v1'];
  if (!Array.isArray(attributes)) return [];

  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const entry of attributes.slice(0, MAX_TRAIT_ENTRIES)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { trait_type: type, value } = entry as Record<string, unknown>;
    if (!validTraitText(type) || !validTraitText(value)) continue;
    const key = JSON.stringify([type, value]);
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([type, value]);
  }
  return pairs;
}

/**
 * Replace an item's traits with those of its new `ext`, lowering the counts
 * of the traits it had and raising those of the traits it has.
 */
export async function replaceTraits(
  tx: Knex,
  collection: string,
  number: bigint,
  ext: unknown,
): Promise<void> {
  const old: { trait_type: string; value: string }[] = await tx('zrc321_traits')
    .where({ collection, number: number.toString() })
    .delete()
    .returning(['trait_type', 'value']);
  for (const row of old) {
    const key = { collection, trait_type: row.trait_type, value: row.value };
    await tx('zrc321_trait_counts').where(key).decrement('items', 1);
    await tx('zrc321_trait_counts').where(key).where('items', '<=', 0).delete();
  }

  for (const [type, value] of traitPairs(ext)) {
    await tx('zrc321_traits').insert({
      collection,
      trait_type: type,
      value,
      number: number.toString(),
    });
    await tx('zrc321_trait_counts')
      .insert({ collection, trait_type: type, value, items: 1 })
      .onConflict(['collection', 'trait_type', 'value'])
      .merge({ items: tx.raw('zrc321_trait_counts.items + 1') });
  }
}
