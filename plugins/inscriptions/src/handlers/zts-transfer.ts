import type { Knex } from 'knex';
import { moveItems, moveSlots as readModelMoveSlots } from '../read-model.js';

export interface SlotPlan {
  /** Held slots that change owner, lowest first. */
  moved: bigint[];
  /** New slots created for the part the sender does not hold, in order. */
  created: bigint[];
}

/**
 * Decide which slots a transfer of `amount` tokens moves. The sender gives
 * its lowest held slots first. Any shortfall creates new slots numbered
 * after the existing ones, capped at `maxSupply`.
 *
 * @param held The sender's slots, lowest first. Only the first `amount` count.
 */
export function applySlotAssignment(
  held: readonly bigint[],
  amount: bigint,
  slotCount: bigint,
  maxSupply: bigint,
): SlotPlan {
  const takeCount = amount < BigInt(held.length) ? Number(amount) : held.length;
  const moved = held.slice(0, takeCount);

  const shortfall = amount - BigInt(takeCount);
  const room = maxSupply > slotCount ? maxSupply - slotCount : 0n;
  const createCount = shortfall < room ? shortfall : room;
  const created: bigint[] = [];
  for (let i = 1n; i <= createCount; i++) created.push(slotCount + i);

  return { moved, created };
}

export interface SlotMove {
  collection: string;
  from: string;
  to: string;
  amount: bigint;
  height: bigint;
  blockHash: string;
}

const CHUNK = 1000;

/**
 * Move `amount` slots of a bound collection from one address to another
 * inside the block's transaction, and set the owner of the matching
 * inscriptions.
 */
export async function moveSlots(tx: Knex.Transaction, move: SlotMove): Promise<void> {
  const collection = await tx('zrc321_collections')
    .where({ slug: move.collection })
    .select('slot_count', 'max_supply')
    .first();
  if (!collection) throw new Error(`bound collection ${move.collection} is missing`);

  const slotCount = BigInt(collection.slot_count);
  const maxSupply = BigInt(collection.max_supply);
  // The collection never holds more slots than its supply
  const limit = move.amount < maxSupply ? move.amount : maxSupply;
  const held = await tx('zrc321_bound_holdings')
    .where({ collection: move.collection, owner: move.from })
    .orderBy('slot_id')
    .limit(Number(limit))
    .select('slot_id');

  const plan = applySlotAssignment(
    held.map((row) => BigInt(row.slot_id)),
    move.amount,
    slotCount,
    maxSupply,
  );
  const at = { acquired_height: move.height.toString(), acquired_block_hash: move.blockHash };

  for (let i = 0; i < plan.moved.length; i += CHUNK) {
    await tx('zrc321_bound_holdings')
      .where({ collection: move.collection })
      .whereIn('slot_id', plan.moved.slice(i, i + CHUNK).map(String))
      .update({ owner: move.to, ...at });
  }
  for (let i = 0; i < plan.created.length; i += CHUNK) {
    await tx('zrc321_bound_holdings').insert(
      plan.created.slice(i, i + CHUNK).map((slot) => ({
        collection: move.collection,
        slot_id: slot.toString(),
        owner: move.to,
        ...at,
      })),
    );
  }
  if (plan.created.length > 0) {
    await tx('zrc321_collections')
      .where({ slug: move.collection })
      .update({ slot_count: (slotCount + BigInt(plan.created.length)).toString() });
  }

  await readModelMoveSlots(tx, move.collection, move.from, move.to, plan.moved.length);
  await readModelMoveSlots(tx, move.collection, null, move.to, plan.created.length);

  const touched = [...plan.moved, ...plan.created];
  const items = new Map<string | null, number>();
  for (let i = 0; i < touched.length; i += CHUNK) {
    const numbers = touched.slice(i, i + CHUNK).map(String);
    const owned: { owner: string | null; n: string }[] = await tx('zrc321_inscriptions')
      .where({ collection: move.collection })
      .whereIn('number', numbers)
      .groupBy('owner')
      .select('owner')
      .count({ n: '*' });
    for (const row of owned) items.set(row.owner, (items.get(row.owner) ?? 0) + Number(row.n));
    await tx('zrc321_inscriptions')
      .where({ collection: move.collection })
      .whereIn('number', numbers)
      .update({ owner: move.to });
  }
  for (const [previous, count] of items) {
    await moveItems(tx, move.collection, previous, move.to, count);
  }
}
