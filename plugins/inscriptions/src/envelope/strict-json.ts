import { MAX_JSON_DEPTH } from '../constants.js';
import type { EnvelopeClass, JsonValue, ParseResult } from './types.js';

class ParseError extends Error {
  constructor(readonly errorClass: EnvelopeClass) {
    super(errorClass);
  }
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

function fail(errorClass: EnvelopeClass): never {
  throw new ParseError(errorClass);
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

function hexValue(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return fail('invalid_json');
}

/**
 * Hand-written RFC 8259 parser for the account block data of an envelope.
 * It refuses what parsers disagree on: duplicate keys at any depth,
 * numbers other than safe integers, U+0000 and unpaired surrogates in
 * strings, and nesting deeper than 32. Objects have no prototype, so a
 * key such as `__proto__` is plain data.
 */
class Parser {
  private pos = 0;

  constructor(private readonly text: string) {}

  parseDocument(): JsonValue {
    this.skipWhitespace();
    const value = this.parseValue(0);
    this.skipWhitespace();
    if (this.pos !== this.text.length) fail('invalid_json');
    return value;
  }

  private skipWhitespace(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') return;
      this.pos++;
    }
  }

  private parseValue(depth: number): JsonValue {
    const ch = this.text[this.pos];
    if (ch === '{') return this.parseObject(depth + 1);
    if (ch === '[') return this.parseArray(depth + 1);
    if (ch === '"') return this.parseString();
    if (ch === '-' || isDigit(ch)) return this.parseNumber();
    if (this.text.startsWith('true', this.pos)) {
      this.pos += 4;
      return true;
    }
    if (this.text.startsWith('false', this.pos)) {
      this.pos += 5;
      return false;
    }
    if (this.text.startsWith('null', this.pos)) {
      this.pos += 4;
      return null;
    }
    return fail('invalid_json');
  }

  private parseObject(depth: number): JsonValue {
    if (depth > MAX_JSON_DEPTH) fail('too_deep');
    const result: { [key: string]: JsonValue } = Object.create(null);
    this.pos++;
    this.skipWhitespace();
    if (this.text[this.pos] === '}') {
      this.pos++;
      return result;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.pos] !== '"') fail('invalid_json');
      const key = this.parseString();
      if (key in result) fail('duplicate_key');
      this.skipWhitespace();
      if (this.text[this.pos] !== ':') fail('invalid_json');
      this.pos++;
      this.skipWhitespace();
      result[key] = this.parseValue(depth);
      this.skipWhitespace();
      const next = this.text[this.pos++];
      if (next === '}') return result;
      if (next !== ',') fail('invalid_json');
    }
  }

  private parseArray(depth: number): JsonValue {
    if (depth > MAX_JSON_DEPTH) fail('too_deep');
    const result: JsonValue[] = [];
    this.pos++;
    this.skipWhitespace();
    if (this.text[this.pos] === ']') {
      this.pos++;
      return result;
    }
    for (;;) {
      this.skipWhitespace();
      result.push(this.parseValue(depth));
      this.skipWhitespace();
      const next = this.text[this.pos++];
      if (next === ']') return result;
      if (next !== ',') fail('invalid_json');
    }
  }

  private parseNumber(): number {
    const start = this.pos;
    const negative = this.text[this.pos] === '-';
    if (negative) this.pos++;
    if (this.text[this.pos] === '0') {
      if (negative) fail('invalid_number');
      this.pos++;
      if (isDigit(this.text[this.pos])) fail('invalid_number');
    } else if (isDigit(this.text[this.pos])) {
      while (isDigit(this.text[this.pos])) this.pos++;
    } else {
      fail('invalid_json');
    }
    const next = this.text[this.pos];
    if (next === '.' || next === 'e' || next === 'E') fail('invalid_number');

    const token = this.text.slice(start, this.pos);
    const digits = token.startsWith('-') ? token.slice(1) : token;
    if (digits.length > 16 || BigInt(digits) > BigInt(MAX_SAFE)) fail('invalid_number');
    return Number(token);
  }

  private parseString(): string {
    this.pos++;
    let out = '';
    for (;;) {
      if (this.pos >= this.text.length) fail('invalid_json');
      const ch = this.text[this.pos++];
      if (ch === '"') return out;
      if (ch < ' ') fail('invalid_json');
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      const esc = this.text[this.pos++];
      switch (esc) {
        case '"':
        case '\\':
        case '/':
          out += esc;
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        case 'u':
          out += this.parseUnicodeEscape();
          break;
        default:
          fail('invalid_json');
      }
    }
  }

  private readHex4(): number {
    if (this.pos + 4 > this.text.length) fail('invalid_json');
    let code = 0;
    for (let i = 0; i < 4; i++) code = code * 16 + hexValue(this.text[this.pos + i]);
    this.pos += 4;
    return code;
  }

  private parseUnicodeEscape(): string {
    const code = this.readHex4();
    if (code === 0) fail('invalid_string');
    if (code >= 0xdc00 && code <= 0xdfff) fail('invalid_string');
    if (code < 0xd800 || code > 0xdbff) return String.fromCharCode(code);

    if (this.text[this.pos] !== '\\' || this.text[this.pos + 1] !== 'u') fail('invalid_string');
    this.pos += 2;
    const low = this.readHex4();
    if (low < 0xdc00 || low > 0xdfff) fail('invalid_string');
    return String.fromCharCode(code, low);
  }
}

/**
 * Parse UTF-8 JSON bytes under the strict rules of the protocol. The root
 * must be an object. A byte order mark, invalid UTF-8 or trailing content
 * is `invalid_json`.
 */
export function parseStrict(bytes: Uint8Array): ParseResult {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { ok: false, class: 'invalid_json' };
  }

  try {
    const value = new Parser(text).parseDocument();
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, class: 'not_object' };
    }
    return { ok: true, value };
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, class: err.errorClass };
    throw err;
  }
}
