import { describe, expect, it } from 'vitest';
import { traitPairs } from '../src/read-model.js';

const attr = (trait_type: unknown, value: unknown) => ({ trait_type, value });
const ext = (list: unknown) => ({ 'attributes.v1': list });

describe('traitPairs', () => {
  it('lists the valid pairs of attributes.v1', () => {
    expect(traitPairs(ext([attr('Mood', 'Calm'), attr('Eyes', 'Blue')]))).toEqual([
      ['Mood', 'Calm'],
      ['Eyes', 'Blue'],
    ]);
  });

  it('skips malformed entries', () => {
    const list = [
      attr(5, 'x'),
      attr('a', 5),
      attr('', 'x'),
      attr('a', ''),
      attr('a', 'v'.repeat(129)),
      attr('t'.repeat(129), 'v'),
      'text',
      null,
      [1],
      { trait_type: 'only type' },
      attr('ok', 'yes'),
    ];
    expect(traitPairs(ext(list))).toEqual([['ok', 'yes']]);
  });

  it('counts a repeated pair once', () => {
    expect(traitPairs(ext([attr('a', 'b'), attr('a', 'b'), attr('a', 'c')]))).toEqual([
      ['a', 'b'],
      ['a', 'c'],
    ]);
  });

  it('reads only the first 50 entries', () => {
    const list = Array.from({ length: 60 }, (_, i) => attr(`t${i}`, 'v'));
    expect(traitPairs(ext(list))).toHaveLength(50);
    const padded = [...Array.from({ length: 50 }, () => 'junk'), attr('late', 'v')];
    expect(traitPairs(ext(padded))).toEqual([]);
  });

  it('measures length in code points', () => {
    expect(traitPairs(ext([attr('😀'.repeat(128), 'v')]))).toHaveLength(1);
    expect(traitPairs(ext([attr('😀'.repeat(129), 'v')]))).toHaveLength(0);
  });

  it('ignores ext that has no list', () => {
    for (const value of [null, undefined, 'x', [], {}, ext('x'), ext({}), ext(null)]) {
      expect(traitPairs(value)).toEqual([]);
    }
  });
});
