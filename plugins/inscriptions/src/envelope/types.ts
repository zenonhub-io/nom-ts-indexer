import type { Zrc321Envelope } from '../types.js';

/** Why a block's data is not an envelope. Advisory: only the verdict is consensus. */
export type EnvelopeClass =
  | 'invalid_json'
  | 'duplicate_key'
  | 'invalid_number'
  | 'invalid_string'
  | 'too_deep'
  | 'not_object'
  | 'not_zrc321';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ParseResult = { ok: true; value: JsonValue } | { ok: false; class: EnvelopeClass };

/** `null` means the data is not addressed to this protocol. */
export type DecodeResult =
  | { ok: true; envelope: Zrc321Envelope }
  | { ok: false; class: EnvelopeClass }
  | null;
