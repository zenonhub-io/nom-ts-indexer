import { describe, expect, it } from 'vitest';
import { applySlotAssignment } from '../src/handlers/zts-transfer.js';

const slots = (...n: number[]) => n.map(BigInt);

describe('applySlotAssignment', () => {
  it('moves the lowest held slots first', () => {
    expect(applySlotAssignment(slots(3, 4, 5, 9), 2n, 10n, 10n)).toEqual({
      moved: slots(3, 4),
      created: [],
    });
  });

  it('creates slots for the part the sender does not hold', () => {
    expect(applySlotAssignment(slots(1), 3n, 4n, 10n)).toEqual({
      moved: slots(1),
      created: slots(5, 6),
    });
  });

  it('creates every slot when the sender holds none', () => {
    expect(applySlotAssignment([], 3n, 0n, 10n)).toEqual({ moved: [], created: slots(1, 2, 3) });
  });

  it('caps new slots at the supply', () => {
    expect(applySlotAssignment([], 5n, 8n, 10n)).toEqual({ moved: [], created: slots(9, 10) });
    expect(applySlotAssignment([], 5n, 10n, 10n)).toEqual({ moved: [], created: [] });
  });

  it('moves nothing for a zero amount', () => {
    expect(applySlotAssignment(slots(1, 2), 0n, 2n, 10n)).toEqual({ moved: [], created: [] });
  });

  it('ignores held slots beyond the amount', () => {
    expect(applySlotAssignment(slots(1, 2, 3), 1n, 3n, 3n).moved).toEqual(slots(1));
  });
});
