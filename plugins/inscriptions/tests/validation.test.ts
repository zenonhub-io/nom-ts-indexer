import { describe, it, expect } from 'vitest';
import { fieldState } from '../src/validation/field-state.js';
import {
  isPositiveInt,
  isPositiveIntString,
  isNonNegativeIntString,
  safeBigInt,
} from '../src/validation/numeric.js';
import { validUri } from '../src/validation/uri.js';
import { validIdFormat } from '../src/validation/id.js';
import { validExt } from '../src/validation/ext.js';
import { asciiLower, normaliseSlug, validName } from '../src/validation/text.js';
import { fieldTypeOk } from '../src/validation/fields.js';
import validateAddress from '../src/validation/address.js';
import { resolveEnvelopeAddress } from '../src/validation/envelope-address.js';

describe('fieldState', () => {
  it('returns absent for a missing key', () => {
    expect(fieldState({ a: 1 }, 'b')).toBe('absent');
  });

  it('returns absent for an inherited name', () => {
    expect(fieldState({}, 'constructor')).toBe('absent');
    expect(fieldState({}, 'toString')).toBe('absent');
  });

  it('returns null for an explicit null', () => {
    expect(fieldState({ a: null }, 'a')).toBe('null');
  });

  it('returns value for a present non-null', () => {
    expect(fieldState({ a: 0 }, 'a')).toBe('value');
    expect(fieldState({ a: '' }, 'a')).toBe('value');
    expect(fieldState({ a: false }, 'a')).toBe('value');
  });
});

describe('numeric', () => {
  it('isPositiveIntString accepts canonical positive integers only', () => {
    expect(isPositiveIntString('1')).toBe(true);
    expect(isPositiveIntString('9999')).toBe(true);
    for (const bad of ['0', '-1', '01', '1.5', '', ' 1', 1, null]) {
      expect(isPositiveIntString(bad)).toBe(false);
    }
  });

  it('isPositiveInt accepts safe integers and canonical strings', () => {
    expect(isPositiveInt(10000)).toBe(true);
    expect(isPositiveInt('10000')).toBe(true);
    expect(isPositiveInt(0)).toBe(false);
    expect(isPositiveInt(1.5)).toBe(false);
    expect(isPositiveInt(2 ** 53)).toBe(false);
  });

  it('isNonNegativeIntString accepts zero and canonical positives', () => {
    expect(isNonNegativeIntString('0')).toBe(true);
    expect(isNonNegativeIntString('100')).toBe(true);
    for (const bad of ['-1', '01', '', 0, null]) expect(isNonNegativeIntString(bad)).toBe(false);
  });

  it('safeBigInt parses canonical integers up to 2^53-1', () => {
    expect(safeBigInt('0')).toBe(0n);
    expect(safeBigInt('9007199254740991')).toBe(9007199254740991n);
    for (const bad of ['9007199254740992', '-1', 'abc', '12.34', '', '0x10', ' 5', '5 ', '05']) {
      expect(safeBigInt(bad)).toBeNull();
    }
  });
});

describe('validUri', () => {
  it('accepts https hosts with optional port, path, query and fragment', () => {
    for (const ok of [
      'https://example.com',
      'https://example.com/img.png',
      'https://example.com:8080/a',
      'https://example.com?x=1',
      'https://example.com#top',
      'https://a-b.c.example/path?q=1#f',
      'https://1.2.3.4/x',
      'https://localhost',
    ]) {
      expect(validUri(ok)).toBe(true);
    }
  });

  it('accepts ipfs cids with an optional path', () => {
    expect(validUri('ipfs://QmXxx')).toBe(true);
    expect(validUri('ipfs://bafybeigdyr/a/b.png')).toBe(true);
  });

  it('refuses malformed hosts', () => {
    for (const bad of [
      'https://',
      'https://.example.com',
      'https://-example.com',
      'https://exa mple.com',
      'https://example.com:',
      'https://example.com:123456',
      'https://example.com:80a',
      'https://user@example.com',
      'https://[::1]/',
      'https://exämple.com',
      'https:///path',
      'https://' + 'a'.repeat(254),
    ]) {
      expect(validUri(bad)).toBe(false);
    }
  });

  it('accepts a host of 253 bytes', () => {
    expect(validUri('https://' + 'a'.repeat(253))).toBe(true);
  });

  it('refuses spaces and non-ASCII after the host, and other schemes', () => {
    for (const bad of [
      'https://example.com/a b',
      'https://example.com/é',
      'https://example.com/\n',
      'http://example.com',
      'ipfs://',
      'ipfs:///x',
      'ipfs://Qm_x',
      'ipfs://Qm xx',
      'ftp://example.com',
      'HTTPS://example.com',
      '',
      null,
      123,
    ]) {
      expect(validUri(bad)).toBe(false);
    }
  });

  it('caps the length at 2,048 bytes', () => {
    const base = 'https://example.com/';
    expect(validUri(base + 'a'.repeat(2048 - base.length))).toBe(true);
    expect(validUri(base + 'a'.repeat(2049 - base.length))).toBe(false);
  });
});

describe('slug, id and name rules', () => {
  it('lower-cases A to Z only', () => {
    expect(asciiLower('AbC-1')).toBe('abc-1');
    expect(asciiLower('İSTANBUL')).toBe('İstanbul');
    expect(asciiLower('ẞ')).toBe('ẞ');
  });

  it('accepts hyphenated lower-case slugs after ASCII lower-casing', () => {
    expect(normaliseSlug('My-Collection')).toBe('my-collection');
    expect(normaliseSlug('a')).toBe('a');
    expect(normaliseSlug('a1-b2-c3')).toBe('a1-b2-c3');
  });

  it('refuses malformed slugs', () => {
    for (const bad of ['', '-a', 'a-', 'a--b', 'a_b', 'a b', 'ß', 'İ', 'a.b']) {
      expect(normaliseSlug(bad)).toBeNull();
    }
  });

  it('caps a slug at 64 bytes', () => {
    expect(normaliseSlug('a'.repeat(64))).toBe('a'.repeat(64));
    expect(normaliseSlug('a'.repeat(65))).toBeNull();
  });

  it('parses a valid id', () => {
    expect(validIdFormat('my-collection-1', 'my-collection')).toEqual({
      slug: 'my-collection',
      number: 1n,
    });
  });

  it('lower-cases the id before comparing', () => {
    expect(validIdFormat('MY-COLLECTION-1', 'my-collection')).toEqual({
      slug: 'my-collection',
      number: 1n,
    });
  });

  it('refuses a wrong slug, leading zero, zero, overflow and a missing hyphen', () => {
    expect(validIdFormat('other-1', 'my-collection')).toBeNull();
    expect(validIdFormat('my-collection-01', 'my-collection')).toBeNull();
    expect(validIdFormat('my-collection-0', 'my-collection')).toBeNull();
    expect(validIdFormat('col-9007199254740992', 'col')).toBeNull();
    expect(validIdFormat('mycollection1', 'mycollection')).toBeNull();
    expect(validIdFormat('col-9007199254740991', 'col')?.number).toBe(9007199254740991n);
  });

  it('caps an id at 128 bytes', () => {
    const slug = 'a'.repeat(120);
    expect(validIdFormat(`${slug}-1234567`, slug)).not.toBeNull();
    expect(validIdFormat(`${slug}-12345678`, slug)).toBeNull();
  });

  it('counts a name in code points', () => {
    expect(validName('a'.repeat(128))).toBe(true);
    expect(validName('a'.repeat(129))).toBe(false);
    expect(validName('😀'.repeat(128))).toBe(true);
    expect(validName('😀'.repeat(129))).toBe(false);
  });
});

describe('fieldTypeOk', () => {
  it('requires strings for string fields', () => {
    for (const key of ['slug', 'name', 'id', 'collection', 'recipient', 'enc', 'payload']) {
      expect(fieldTypeOk(key, 'x')).toBe(true);
      expect(fieldTypeOk(key, 1)).toBe(false);
      expect(fieldTypeOk(key, true)).toBe(false);
      expect(fieldTypeOk(key, {})).toBe(false);
      expect(fieldTypeOk(key, ['x'])).toBe(false);
    }
  });

  it('accepts null only for description, image, url and ext', () => {
    for (const key of ['description', 'image', 'url', 'ext']) {
      expect(fieldTypeOk(key, null)).toBe(true);
    }
    for (const key of ['name', 'slug', 'frozen', 'max', 'updater', 'payload', 'enc', 'type']) {
      expect(fieldTypeOk(key, null)).toBe(false);
    }
  });

  it('requires a boolean for frozen', () => {
    expect(fieldTypeOk('frozen', true)).toBe(true);
    expect(fieldTypeOk('frozen', false)).toBe(true);
    expect(fieldTypeOk('frozen', 'true')).toBe(false);
    expect(fieldTypeOk('frozen', 0)).toBe(false);
  });

  it('takes max as an integer or a canonical positive integer string', () => {
    expect(fieldTypeOk('max', 100)).toBe(true);
    expect(fieldTypeOk('max', '100')).toBe(true);
    for (const bad of ['0', '01', '-1', '1.5', '', 1.5, true, {}]) {
      expect(fieldTypeOk('max', bad)).toBe(false);
    }
  });

  it('requires an object for ext', () => {
    expect(fieldTypeOk('ext', {})).toBe(true);
    expect(fieldTypeOk('ext', [])).toBe(false);
    expect(fieldTypeOk('ext', 'x')).toBe(false);
  });

  it('passes keys outside the table', () => {
    expect(fieldTypeOk('whatever', 5)).toBe(true);
    expect(fieldTypeOk('constructor', 5)).toBe(true);
  });
});

describe('validExt', () => {
  it('accepts null and objects, refuses everything else', () => {
    expect(validExt(null)).toBe(true);
    expect(validExt({ key: 'value' })).toBe(true);
    expect(validExt({})).toBe(true);
    for (const bad of [[], 'hello', 42, undefined]) expect(validExt(bad)).toBe(false);
  });
});

describe('validateAddress', () => {
  it('lower-cases a valid address', () => {
    const upper = 'Z1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQSGGV2F';
    expect(validateAddress('z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f')).toBe(
      'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f',
    );
    expect(validateAddress(upper)).toBe('z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f');
  });

  it('refuses malformed input', () => {
    for (const bad of [null, 123, undefined, {}, '', 'not-an-address', 'abc123']) {
      expect(validateAddress(bad)).toBeNull();
    }
    expect(validateAddress('x1qyqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq')).toBeNull();
    expect(validateAddress('z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2g')).toBeNull();
  });
});

describe('resolveEnvelopeAddress', () => {
  const signer = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f';
  const other = 'z1qxemdeddedxt0kenxxxxxxxxxxxxxxxxh9amk0';
  const envelope = (value: unknown) => ({ p: 'zrc-321', updater: value });

  it('reports an absent field', async () => {
    const result = await resolveEnvelopeAddress(
      async () => null,
      { p: 'zrc-321' },
      'updater',
      signer,
      10n,
    );
    expect(result).toEqual({ state: 'absent' });
  });

  it('refuses null and malformed addresses', async () => {
    for (const value of [null, 5, 'nope']) {
      const result = await resolveEnvelopeAddress(
        async () => 1n,
        envelope(value),
        'updater',
        signer,
        10n,
      );
      expect(result).toMatchObject({ state: 'rejected', reason: 'invalid_address' });
    }
  });

  it('accepts the signer without a history lookup', async () => {
    const lookup = async () => {
      throw new Error('not expected');
    };
    const result = await resolveEnvelopeAddress(lookup, envelope(signer), 'updater', signer, 10n);
    expect(result).toEqual({ state: 'value', address: signer });
  });

  it('requires the first block strictly below the op momentum', async () => {
    const at = (h: bigint | null) => async () => h;
    const run = (h: bigint | null) =>
      resolveEnvelopeAddress(at(h), envelope(other), 'updater', signer, 10n);

    expect(await run(9n)).toEqual({ state: 'value', address: other });
    expect(await run(10n)).toMatchObject({ state: 'rejected', reason: 'inactive_address' });
    expect(await run(11n)).toMatchObject({ state: 'rejected', reason: 'inactive_address' });
    expect(await run(null)).toMatchObject({ state: 'rejected', reason: 'inactive_address' });
  });

  it('lower-cases an upper-case address before the lookup', async () => {
    let seen = '';
    const result = await resolveEnvelopeAddress(
      async (address) => {
        seen = address;
        return 1n;
      },
      envelope(other.toUpperCase()),
      'updater',
      signer,
      10n,
    );
    expect(seen).toBe(other);
    expect(result).toEqual({ state: 'value', address: other });
  });
});
