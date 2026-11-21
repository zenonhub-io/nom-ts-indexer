import type { Zrc321Envelope } from '../types.js';
import { fieldState } from './field-state.js';
import validateAddress from './address.js';

/**
 * Momentum height that confirmed the address's first account block, or
 * `null` when the address has no blocks.
 */
export type FirstBlockLookup = (address: string) => Promise<bigint | null>;

export type EnvelopeAddressResult =
  | { state: 'absent' }
  | { state: 'value'; address: string }
  | { state: 'rejected'; reason: 'invalid_address' | 'inactive_address'; details?: string };

/**
 * Resolve and validate an envelope-supplied address field (`updater`,
 * `recipient`):
 *  - absent: the caller decides the default
 *  - null: rejected
 *  - string: must parse and, unless it is the signer, its first block must
 *    be confirmed in a momentum strictly below `momentumHeight`
 */
export async function resolveEnvelopeAddress(
  firstBlockMomentumHeight: FirstBlockLookup,
  envelope: Zrc321Envelope,
  field: 'updater' | 'recipient',
  signer: string,
  momentumHeight: bigint,
): Promise<EnvelopeAddressResult> {
  const state = fieldState(envelope, field);
  if (state === 'absent') return { state: 'absent' };
  if (state === 'null') return { state: 'rejected', reason: 'invalid_address' };

  const validated = validateAddress(envelope[field]);
  if (!validated) return { state: 'rejected', reason: 'invalid_address' };

  if (validated !== signer) {
    const first = await firstBlockMomentumHeight(validated);
    if (first === null || first >= momentumHeight) {
      return {
        state: 'rejected',
        reason: 'inactive_address',
        details: `${field} has no prior on-chain history`,
      };
    }
  }

  return { state: 'value', address: validated };
}
