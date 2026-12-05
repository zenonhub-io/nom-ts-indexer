import { MIN_PAYLOAD_BYTES } from '../constants.js';

const STANDARD_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * True when `value` is canonical standard base64 (RFC 4648 section 4: `+/`,
 * `=` padding, length a multiple of 4, unused bits of the final character
 * zero) of at least 48 decoded bytes.
 */
export function validatePayload(value: unknown): boolean {
  if (typeof value !== 'string' || !STANDARD_BASE64.test(value)) return false;

  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if (padding > 0) {
    const last = ALPHABET.indexOf(value[value.length - padding - 1]);
    if (last % (padding === 2 ? 16 : 4) !== 0) return false;
  }
  return (value.length / 4) * 3 - padding >= MIN_PAYLOAD_BYTES;
}
