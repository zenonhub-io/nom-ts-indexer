import { describe, expect, it } from 'vitest';
import type { IndexedAccountBlockEvent } from '../../../src/plugins/types.js';
import {
  BURN_ADDRESS,
  EMBEDDED_CONTRACTS,
  QSR_TOKEN_STANDARD,
  ZNN_TOKEN_STANDARD,
} from '../../../src/constants/zenon.js';
import { admit } from '../src/admission.js';

const ALICE = 'z1qrrj2jrdy7w9q43760ur9c23a0lz5sa5mhc6tw';
const BOB = 'z1qzu7lpzeav0qv0jsxd85vf8k9vnpc0vgf4493y';
const MARKER = [0xff, 0x7a, 0x6d, 0x73];

function envelope(length = 77, version = 1): Buffer {
  const data = Buffer.alloc(length, 0xab);
  Buffer.from([...MARKER, version]).copy(data);
  return data;
}

function block(overrides: Partial<IndexedAccountBlockEvent> = {}): IndexedAccountBlockEvent {
  return {
    accountBlockId: 7,
    hash: 'a'.repeat(64),
    blockType: 2,
    height: 3n,
    fromAddress: ALICE,
    toAddress: BOB,
    amount: '0',
    tokenStandard: ZNN_TOKEN_STANDARD,
    rawData: envelope(),
    decodedArgs: null,
    momentum: { momentumId: 1, height: 10n, hash: 'm', timestamp: 1767225700 },
    contractMethod: null,
    pairedBlockHash: null,
    callStatus: null,
    ...overrides,
  };
}

describe('admit', () => {
  it('admits a zero-amount ZNN user send of a v1 envelope to a user address', () => {
    const data = envelope();
    expect(admit(block({ rawData: data }))).toEqual({
      block_hash: 'a'.repeat(64),
      momentum_height: '10',
      created_at: new Date(1767225700 * 1000),
      from_address: ALICE,
      to_address: BOB,
      party_a: ALICE,
      party_b: BOB,
      version: 1,
      data_length: 77,
      envelope: data.toString('base64'),
    });
  });

  it('reads the momentum height that catch-up passes as a string', () => {
    const event = block();
    (event.momentum as { height: unknown }).height = '10';
    expect(admit(event)?.momentum_height).toBe('10');
  });

  it('orders the pair by byte order whichever side sends', () => {
    expect(admit(block({ fromAddress: BOB, toAddress: ALICE }))).toMatchObject({
      party_a: ALICE,
      party_b: BOB,
    });
  });

  it('admits only user sends', () => {
    for (const type of [1, 3, 4, 5]) expect(admit(block({ blockType: type }))).toBeNull();
  });

  it('admits only user recipients', () => {
    const contracts = EMBEDDED_CONTRACTS.flatMap((c) => (c.address === null ? [] : [c.address]));
    expect(contracts).toHaveLength(12);
    for (const address of contracts) expect(admit(block({ toAddress: address }))).toBeNull();
  });

  it('admits a send to oneself and to the zero address', () => {
    expect(admit(block({ toAddress: ALICE }))).toMatchObject({ party_a: ALICE, party_b: ALICE });
    expect(admit(block({ toAddress: BURN_ADDRESS }))).not.toBeNull();
  });

  it('admits only ZNN', () => {
    expect(admit(block({ tokenStandard: QSR_TOKEN_STANDARD }))).toBeNull();
    expect(admit(block({ tokenStandard: null }))).toBeNull();
  });

  it('admits only a zero amount', () => {
    expect(admit(block({ amount: '1' }))).toBeNull();
    expect(admit(block({ amount: '100000000' }))).toBeNull();
  });

  it('admits data of at least 77 bytes', () => {
    expect(admit(block({ rawData: envelope(76) }))).toBeNull();
    expect(admit(block({ rawData: envelope(78) }))?.data_length).toBe(78);
  });

  it('admits only data that starts with the marker', () => {
    const shifted = Buffer.concat([Buffer.from([0]), envelope(77)]);
    expect(admit(block({ rawData: shifted }))).toBeNull();
    const wrong = envelope();
    wrong[3] = 0x74;
    expect(admit(block({ rawData: wrong }))).toBeNull();
    expect(admit(block({ rawData: Buffer.alloc(0) }))).toBeNull();
  });

  it('records every version byte', () => {
    expect(admit(block({ rawData: envelope(77, 2) }))?.version).toBe(2);
    expect(admit(block({ rawData: envelope(77, 255) }))?.version).toBe(255);
  });
});
