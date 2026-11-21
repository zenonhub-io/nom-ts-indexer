import { TokenStandard } from 'znn-typescript-sdk';

/**
 * Returns the lower-case token standard, or `null` when `input` is not a
 * valid bech32 token standard. All-upper input is valid and mixed case is
 * not, as for addresses.
 */
export function parseTokenStandard(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  try {
    return TokenStandard.parse(input).toString();
  } catch {
    return null;
  }
}
