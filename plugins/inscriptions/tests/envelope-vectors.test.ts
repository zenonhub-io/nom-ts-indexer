import { describe, it, expect } from 'vitest';
import { decodeEnvelope } from '../src/envelope/decode.js';

interface Vector {
  name: string;
  data_base64: string;
  expect: { envelope: boolean; class?: string };
}

const modules = import.meta.glob<Vector>('../vectors/envelope/*.json', {
  eager: true,
  import: 'default',
});

describe('envelope vectors', () => {
  it('has vectors', () => {
    expect(Object.keys(modules).length).toBeGreaterThan(50);
  });

  for (const [file, vector] of Object.entries(modules)) {
    it(`${file.split('/').pop()}: ${vector.name}`, () => {
      const result = decodeEnvelope(Buffer.from(vector.data_base64, 'base64'));
      expect(result?.ok === true).toBe(vector.expect.envelope);
      if (vector.expect.class) {
        const actual = result === null ? 'not_zrc321' : result.ok ? undefined : result.class;
        expect(actual).toBe(vector.expect.class);
      }
    });
  }
});
