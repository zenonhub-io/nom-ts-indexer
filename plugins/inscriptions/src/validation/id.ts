import { MAX_ID_LENGTH, MAX_SAFE_INTEGER } from '../constants.js';
import { asciiLower } from './text.js';

export interface ParsedId {
  slug: string;
  number: bigint;
}

/**
 * Parse `{slug}-{n}` after ASCII lower-casing. `expectedSlug` must already
 * be normalised. Returns `null` when the id is malformed, too long, or
 * names another slug.
 */
export function validIdFormat(id: string, expectedSlug: string): ParsedId | null {
  const lower = asciiLower(id);
  if (lower.length > MAX_ID_LENGTH) return null;

  const lastHyphen = lower.lastIndexOf('-');
  if (lastHyphen <= 0) return null;

  const slug = lower.slice(0, lastHyphen);
  const numStr = lower.slice(lastHyphen + 1);

  if (slug !== expectedSlug) return null;
  if (!/^[1-9][0-9]*$/.test(numStr)) return null;

  const num = BigInt(numStr);
  if (num > MAX_SAFE_INTEGER) return null;

  return { slug, number: num };
}
