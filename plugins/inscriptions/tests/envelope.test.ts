import { describe, it, expect } from 'vitest';
import { decodeEnvelope } from '../src/envelope/decode.js';
import { parseStrict } from '../src/envelope/strict-json.js';
import { validatePayload } from '../src/envelope/validate.js';

function buf(json: string): Buffer {
  return Buffer.from(json, 'utf-8');
}

describe('decodeEnvelope', () => {
  it('accepts a valid envelope and keeps its fields', () => {
    const result = decodeEnvelope(
      buf(
        '{"p":"zrc-321","op":"collection","slug":"test","name":"Test","type":"public","max":"100"}',
      ),
    );
    expect(result?.ok).toBe(true);
    if (result?.ok) {
      expect(result.envelope.op).toBe('collection');
      expect(result.envelope.slug).toBe('test');
    }
  });

  it('keeps null values', () => {
    const result = decodeEnvelope(buf('{"p":"zrc-321","op":"collection","description":null}'));
    expect(result?.ok && result.envelope.description).toBeNull();
  });

  it('ignores data that is not an object', () => {
    expect(decodeEnvelope(buf('[1,2,3]'))).toBeNull();
    expect(decodeEnvelope(buf('"hello"'))).toBeNull();
    expect(decodeEnvelope(Buffer.alloc(0))).toBeNull();
    expect(decodeEnvelope(buf('   '))).toBeNull();
  });

  it('ignores an object whose parsed p differs', () => {
    expect(decodeEnvelope(buf('{"op":"collection"}'))).toBeNull();
    expect(decodeEnvelope(buf('{"p":"wrong"}'))).toBeNull();
    expect(decodeEnvelope(buf('{}'))).toBeNull();
  });

  it('detects by the parsed p value, not by the raw bytes', () => {
    expect(decodeEnvelope(buf('{"p":"zrc\\u002d321"}'))?.ok).toBe(true);
    expect(decodeEnvelope(buf('{"p":"zrc-321"}'))?.ok).toBe(true);
  });

  it('rejects an object that starts like an envelope but is not strict JSON', () => {
    expect(decodeEnvelope(buf('{"p":"zrc-321",'))).toEqual({ ok: false, class: 'invalid_json' });
  });

  it('accepts data of the full chain size', () => {
    const head = '{"p":"zrc-321","description":"';
    const data = head + 'x'.repeat(16384 - head.length - 2) + '"}';
    expect(Buffer.byteLength(data)).toBe(16384);
    expect(decodeEnvelope(buf(data))?.ok).toBe(true);
  });
});

describe('parseStrict', () => {
  const parse = (json: string) => parseStrict(buf(json));

  it('distinguishes duplicate keys by decoded text', () => {
    expect(parse('{"a":1,"a":2}')).toEqual({ ok: false, class: 'duplicate_key' });
    expect(parse('{"b":1,"c":2}').ok).toBe(true);
    expect(parse('{"a":1,"\\u0061":2}')).toEqual({ ok: false, class: 'duplicate_key' });
  });

  it('rejects an out of range negative integer', () => {
    expect(parse('{"n":-99999999999999999999}')).toEqual({ ok: false, class: 'invalid_number' });
  });

  it('rejects U+0000, an unpaired surrogate and depth 33', () => {
    expect(parse('{"a":"\\u0000"}')).toEqual({ ok: false, class: 'invalid_string' });
    expect(parse('{"a":"\\ud800"}')).toEqual({ ok: false, class: 'invalid_string' });
    expect(parse(`{"a":${'['.repeat(32)}${']'.repeat(32)}}`)).toEqual({
      ok: false,
      class: 'too_deep',
    });
    expect(parse(`{"a":${'['.repeat(31)}${']'.repeat(31)}}`).ok).toBe(true);
  });

  it('refuses negative zero and a leading zero after a minus', () => {
    expect(parse('{"n":-0}')).toEqual({ ok: false, class: 'invalid_number' });
    expect(parse('{"n":-01}')).toEqual({ ok: false, class: 'invalid_number' });
    expect(parse('{"n":0}').ok).toBe(true);
    expect(parse('{"n":-10}').ok).toBe(true);
  });

  it('rejects a root that is not an object', () => {
    expect(parse('[1]')).toEqual({ ok: false, class: 'not_object' });
    expect(parse('1')).toEqual({ ok: false, class: 'not_object' });
  });

  it('decodes an escaped pair into one code point and keeps __proto__ as data', () => {
    const result = parse('{"a":"\\ud83d\\ude00","__proto__":1}');
    expect(result.ok && (result.value as Record<string, unknown>).a).toBe('😀');
    expect(result.ok && Object.hasOwn(result.value as object, '__proto__')).toBe(true);
  });

  it('rejects a byte order mark', () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buf('{}')]);
    expect(parseStrict(bytes)).toEqual({ ok: false, class: 'invalid_json' });
  });
});

describe('validatePayload', () => {
  const bytes = (n: number) => Buffer.alloc(n, 1).toString('base64');

  it('accepts standard padded base64 of at least 48 bytes', () => {
    expect(validatePayload(bytes(48))).toBe(true);
    expect(validatePayload(bytes(49))).toBe(true);
    expect(validatePayload(bytes(50))).toBe(true);
  });

  it('rejects fewer than 48 decoded bytes', () => {
    expect(validatePayload(bytes(47))).toBe(false);
    expect(validatePayload('')).toBe(false);
  });

  it('requires the unused bits of the final character to be zero', () => {
    const stem = bytes(49).slice(0, -4); // 49 bytes end in "AQ==", 50 bytes in "AQE="
    expect(validatePayload(`${stem}AQ==`)).toBe(true);
    expect(validatePayload(`${stem}AR==`)).toBe(false);

    const stem3 = bytes(50).slice(0, -4);
    expect(validatePayload(`${stem3}AQE=`)).toBe(true);
    expect(validatePayload(`${stem3}AQF=`)).toBe(false);
  });

  it('rejects the URL-safe alphabet, missing padding and stray characters', () => {
    const base = Buffer.alloc(49, 0xfb).toString('base64');
    expect(base).toContain('+');
    expect(validatePayload(base.replace(/\+/g, '-').replace(/\//g, '_'))).toBe(false);
    expect(validatePayload(bytes(49).replace(/=+$/, ''))).toBe(false);
    expect(validatePayload(bytes(48) + '\n')).toBe(false);
    expect(validatePayload(bytes(48) + '=')).toBe(false);
    expect(validatePayload(42)).toBe(false);
  });
});
