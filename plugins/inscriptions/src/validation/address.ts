import { Address } from 'znn-typescript-sdk';

/** Returns the lower-case address, or `null` when `input` is not a valid address. */
export default function validateAddress(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  try {
    return Address.parse(input).toString();
  } catch {
    return null;
  }
}
