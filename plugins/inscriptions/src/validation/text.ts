import { MAX_NAME_LENGTH, MAX_SLUG_LENGTH } from '../constants.js';

/** Lower-case A to Z only. Other characters are unchanged. */
export function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The normalised slug, or `null` when it is not a valid slug. */
export function normaliseSlug(value: string): string | null {
  const slug = asciiLower(value);
  if (slug.length > MAX_SLUG_LENGTH || !SLUG.test(slug)) return null;
  return slug;
}

/** True when `name` has at most 128 Unicode code points. */
export function validName(name: string): boolean {
  return Array.from(name).length <= MAX_NAME_LENGTH;
}
