import { MAX_SAFE_INTEGER } from '../constants.js';

export function isPositiveIntString(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /^[1-9][0-9]*$/.test(value);
}

/**
 * Accepts a positive integer as either a string or a JS number up to 2^53-1.
 */
export function isPositiveInt(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER;
  }
  return isPositiveIntString(value);
}

export function isNonNegativeIntString(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /^(0|[1-9][0-9]*)$/.test(value);
}

/** Parses a canonical non-negative integer string up to 2^53-1. */
export function safeBigInt(value: string): bigint | null {
  if (!isNonNegativeIntString(value)) return null;
  const n = BigInt(value);
  return n > MAX_SAFE_INTEGER ? null : n;
}

/**
 * Parses the wire `max`: a positive integer, or a canonical positive
 * integer string, up to 2^53-1. Returns `null` for anything else.
 */
export function parseMax(value: unknown): bigint | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null;
  }
  if (!isPositiveIntString(value)) return null;
  return safeBigInt(value as string);
}
