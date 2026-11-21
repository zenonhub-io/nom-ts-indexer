export const PROTOCOL_ID = 'zrc-321';
export const MAX_SAFE_INTEGER = 2n ** 53n - 1n;

/** Longest `name`, in Unicode code points. */
export const MAX_NAME_LENGTH = 128;
/** Longest `slug`, in bytes. */
export const MAX_SLUG_LENGTH = 64;
/** Longest inscription `id`, in bytes. */
export const MAX_ID_LENGTH = 128;
/** Deepest nesting of arrays and objects in an envelope. */
export const MAX_JSON_DEPTH = 32;
/** Longest `image` or `url`, in bytes. */
export const MAX_URI_LENGTH = 2048;
/** Smallest decoded `payload`: the `box_seal` overhead (32-byte key, 16-byte tag). */
export const MIN_PAYLOAD_BYTES = 48;

/** Most units a bound token may have issued and still register. */
export const BOUND_SUPPLY_CAP = 10_000n;
/** The token embedded contract. A `Burn` call to it retires bound slots. */
export const TOKEN_CONTRACT_ADDRESS = 'z1qxemdeddedxt0kenxxxxxxxxxxxxxxxxh9amk0';
/** Retired bound slots move here. */
export const ZERO_ADDRESS = 'z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f';

/**
 * Momentum height from which a chain's envelopes count, keyed by chain
 * identifier. `null` means the protocol is not active on that chain.
 */
export const ACTIVATION_HEIGHTS: Readonly<Record<number, bigint | null>> = {
  1: null,
  69: 1n,
};
