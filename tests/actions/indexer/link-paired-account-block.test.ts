import { describe, it, expect, beforeEach } from 'vitest';
import { makeMockKnex, type MockKnex, type MockKnexBuilder } from '../../helpers/mock-knex.js';
import { linkPairedAccountBlock } from '../../../src/actions/indexer/link-paired-account-block.js';

const SEND = 2;
const RECEIVE = 3;

/** Records every builder, so a test can read each update the link makes. */
function recording(base: MockKnex) {
  const builders: MockKnexBuilder[] = [];
  const tx: any = (table: string) => {
    const builder = base(table);
    builders.push(builder);
    return builder;
  };
  tx.resolveNext = base.resolveNext;
  const updates = () =>
    builders
      .filter((b) => (b.update as any).mock.calls.length > 0)
      .map((b) => ({
        where: (b.where as any).mock.calls[0][0],
        set: (b.update as any).mock.calls[0][0],
      }));
  return { tx, updates };
}

function row(overrides: Record<string, unknown>) {
  return {
    id: 20,
    paired_account_block_id: null,
    account_id: 1,
    to_account_id: 2,
    token_id: 5,
    amount: '100',
    hash: 'paired_hash',
    created_at: new Date(),
    contract_method_id: null,
    momentum_id: 3,
    block_type: SEND,
    ...overrides,
  };
}

describe('linkPairedAccountBlock', () => {
  let base: MockKnex;

  beforeEach(() => {
    base = makeMockKnex();
  });

  it('returns null when paired block is not found', async () => {
    base.resolveNext(null);

    const result = await linkPairedAccountBlock(
      base,
      { id: 1, accountId: 2, toAccountId: 1, blockType: RECEIVE },
      'missing_hash',
    );

    expect(result).toBeNull();
  });

  it('links a receive by the addressee and its send both ways', async () => {
    const { tx, updates } = recording(base);
    tx.resolveNext(row({ id: 20, account_id: 1, to_account_id: 2, block_type: SEND }));

    const result = await linkPairedAccountBlock(
      tx,
      { id: 10, accountId: 2, toAccountId: 1, blockType: RECEIVE },
      'paired_hash',
    );

    expect(result).toEqual({
      id: 20,
      accountId: 1,
      toAccountId: 2,
      tokenId: 5,
      blockType: SEND,
      amount: '100',
      hash: 'paired_hash',
      createdAt: expect.any(Date),
      contractMethodId: null,
      momentumId: 3,
    });
    expect(updates()).toEqual([
      { where: { id: 10, paired_account_block_id: null }, set: { paired_account_block_id: 20 } },
      { where: { id: 20, paired_account_block_id: null }, set: { paired_account_block_id: 10 } },
    ]);
  });

  it('links a receive by another account to its send, but not the send to it', async () => {
    const { tx, updates } = recording(base);
    tx.resolveNext(row({ id: 20, account_id: 1, to_account_id: 2, block_type: SEND }));

    const result = await linkPairedAccountBlock(
      tx,
      { id: 10, accountId: 7, toAccountId: 1, blockType: RECEIVE },
      'paired_hash',
    );

    expect(result!.id).toBe(20);
    expect(updates()).toEqual([
      { where: { id: 10, paired_account_block_id: null }, set: { paired_account_block_id: 20 } },
    ]);
  });

  it('links a send to a stored receive by its addressee', async () => {
    const { tx, updates } = recording(base);
    tx.resolveNext(row({ id: 30, account_id: 2, to_account_id: 1, block_type: RECEIVE }));

    await linkPairedAccountBlock(
      tx,
      { id: 10, accountId: 1, toAccountId: 2, blockType: SEND },
      'paired_hash',
    );

    expect(updates()).toEqual([
      { where: { id: 30, paired_account_block_id: null }, set: { paired_account_block_id: 10 } },
      { where: { id: 10, paired_account_block_id: null }, set: { paired_account_block_id: 30 } },
    ]);
  });

  it('only sets a link that is still empty', async () => {
    const { tx, updates } = recording(base);
    tx.resolveNext(
      row({
        id: 20,
        paired_account_block_id: 99,
        account_id: 1,
        to_account_id: 2,
        block_type: SEND,
      }),
    );

    await linkPairedAccountBlock(
      tx,
      { id: 10, accountId: 2, toAccountId: 1, blockType: RECEIVE },
      'paired_hash',
    );

    for (const u of updates()) {
      expect(u.where.paired_account_block_id).toBeNull();
    }
  });

  it('defaults blockType to 0 when null', async () => {
    base.resolveNext(row({ token_id: null, amount: '0', block_type: null }));

    const result = await linkPairedAccountBlock(
      base,
      { id: 10, accountId: 2, toAccountId: 1, blockType: RECEIVE },
      'paired_hash',
    );

    expect(result!.blockType).toBe(0);
  });
});
