import type { Knex } from 'knex';
import type { HistoryRow } from './chain.js';
import { rebuildSlots } from './read-model.js';
import { applySlotAssignment } from './handlers/zts-transfer.js';

const CHUNK = 1000;

/** Index of the first element of the sorted `list` that is not below `slot`. */
function lowerBound(list: readonly bigint[], slot: bigint): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid] < slot) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Add the sorted `slots` to the sorted `list`, keeping it sorted. */
function insertSorted(list: bigint[], slots: readonly bigint[]): void {
  if (slots.length === 0) return;
  if (list.length === 0 || list[list.length - 1] < slots[0]) {
    for (const slot of slots) list.push(slot);
    return;
  }
  if (slots.length <= 16) {
    for (const slot of slots) list.splice(lowerBound(list, slot), 0, slot);
    return;
  }
  const merged: bigint[] = [];
  let i = 0;
  let j = 0;
  while (i < list.length || j < slots.length) {
    if (j >= slots.length || (i < list.length && list[i] < slots[j])) merged.push(list[i++]);
    else merged.push(slots[j++]);
  }
  list.length = 0;
  for (const slot of merged) list.push(slot);
}

/**
 * Replay a token's history into the holdings of a newly registered bound
 * collection. The history folds in memory with `applySlotAssignment`, one
 * step at a time, and only the final holdings are written, so the cost in
 * statements depends on the slots (at most the supply cap) and not on the
 * number of sends. It runs in the registering block's transaction, over
 * rows that were final before that block, so every indexer gets the same
 * answer. A database error propagates and halts the plugin.
 */
export async function replayHistory(
  tx: Knex.Transaction,
  collection: string,
  maxSupply: bigint,
  history: AsyncIterable<HistoryRow>,
): Promise<void> {
  const held = new Map<string, bigint[]>();
  const acquired = new Map<bigint, { height: bigint; hash: string }>();
  let slotCount = 0n;

  for await (const step of history) {
    if (step.from === step.to) continue;

    const sender = held.get(step.from) ?? [];
    const plan = applySlotAssignment(sender, step.amount, slotCount, maxSupply);
    sender.splice(0, plan.moved.length);
    held.set(step.from, sender);

    const receiver = held.get(step.to) ?? [];
    insertSorted(receiver, plan.moved);
    insertSorted(receiver, plan.created);
    held.set(step.to, receiver);

    for (const slot of [...plan.moved, ...plan.created]) {
      acquired.set(slot, { height: step.momentumHeight, hash: step.hash });
    }
    slotCount += BigInt(plan.created.length);
  }

  const rows = [...held.entries()].flatMap(([owner, slots]) =>
    slots.map((slot) => ({
      collection,
      slot_id: slot.toString(),
      owner,
      acquired_height: (acquired.get(slot) as { height: bigint }).height.toString(),
      acquired_block_hash: (acquired.get(slot) as { hash: string }).hash,
    })),
  );
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx('zrc321_bound_holdings').insert(rows.slice(i, i + CHUNK));
  }
  if (slotCount > 0n) {
    await tx('zrc321_collections')
      .where({ slug: collection })
      .update({ slot_count: slotCount.toString() });
  }
  await rebuildSlots(tx, collection);
}
