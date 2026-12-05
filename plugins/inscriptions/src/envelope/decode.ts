import { PROTOCOL_ID } from '../constants.js';
import type { Zrc321Envelope } from '../types.js';
import { parseStrict } from './strict-json.js';
import type { DecodeResult } from './types.js';

const OPEN_BRACE = 0x7b;

function isJsonWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function startsLikeObject(raw: Uint8Array): boolean {
  for (const byte of raw) {
    if (isJsonWhitespace(byte)) continue;
    return byte === OPEN_BRACE;
  }
  return false;
}

/**
 * Decode the data of a user send. Returns `null` when the data is not
 * addressed to this protocol: it does not start with `{`, or its parsed
 * `p` is not "zrc-321". A rejected result means the data starts like an
 * object but breaks the strict JSON rules.
 */
export function decodeEnvelope(raw: Uint8Array): DecodeResult {
  if (!startsLikeObject(raw)) return null;

  const parsed = parseStrict(raw);
  if (!parsed.ok) return { ok: false, class: parsed.class };

  const envelope = parsed.value as Record<string, unknown>;
  if (envelope.p !== PROTOCOL_ID) return null;

  return { ok: true, envelope: envelope as Zrc321Envelope };
}
