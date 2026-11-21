import { Address, ZNN_ZTS } from 'znn-typescript-sdk';
import type { IndexedAccountBlockEvent } from '../../../src/plugins/types.js';

const USER_SEND = 2;
const ZNN_TOKEN_STANDARD = ZNN_ZTS.toString();
const MARKER = Buffer.from([0xff, 0x7a, 0x6d, 0x73]);
/** The smallest envelope: marker, version, nonce, tag and one padded block. */
const MIN_LENGTH = 77;

/** One `zms_messages` row, without `seq`. */
export interface AdmittedMessage {
  block_hash: string;
  momentum_height: string;
  created_at: Date;
  from_address: string;
  to_address: string;
  party_a: string;
  party_b: string;
  version: number;
  data_length: number;
  envelope: string;
}

/** Whether the address is a user address: its first core byte is the user type byte. */
function isUserAddress(address: string): boolean {
  try {
    return Address.parse(address).getBytes()[0] === Address.userByte;
  } catch {
    return false;
  }
}

/**
 * The message row a block holds, or `null` when it is not a message. A
 * message is a user send of zero ZNN to a user address whose data is at
 * least 77 bytes and starts with the marker. Every version byte counts.
 */
export function admit(event: IndexedAccountBlockEvent): AdmittedMessage | null {
  const data = event.rawData;
  if (
    event.blockType !== USER_SEND ||
    event.tokenStandard !== ZNN_TOKEN_STANDARD ||
    BigInt(event.amount) !== 0n ||
    data.length < MIN_LENGTH ||
    !data.subarray(0, MARKER.length).equals(MARKER) ||
    !isUserAddress(event.toAddress)
  ) {
    return null;
  }

  const from = event.fromAddress;
  const to = event.toAddress;
  return {
    block_hash: event.hash,
    momentum_height: BigInt(event.momentum.height).toString(),
    created_at: new Date(event.momentum.timestamp * 1000),
    from_address: from,
    to_address: to,
    party_a: from < to ? from : to,
    party_b: from < to ? to : from,
    version: data[4],
    data_length: data.length,
    envelope: data.toString('base64'),
  };
}
