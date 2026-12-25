import { BlockTypeEnum } from 'znn-typescript-sdk';
import type { LinkedBlock } from './insert-account-block.js';

const RECEIVE_TYPES: number[] = [
  BlockTypeEnum.GenesisReceive,
  BlockTypeEnum.UserReceive,
  BlockTypeEnum.ContractReceive,
];

/**
 * Link a send and its receive. The receive always names its send. The send
 * names the receive only when the receive's account is the send's
 * `toAddress`: before momentum 10,109,240 the node accepted a receive by any
 * account, so one send can have two receives and only one is the addressee's.
 * Returns the paired block as a LinkedBlock, or null if not found in the DB.
 */
export async function linkPairedAccountBlock(
  tx: any,
  block: Pick<LinkedBlock, 'id' | 'accountId' | 'toAccountId' | 'blockType'>,
  pairedHash: string,
): Promise<LinkedBlock | null> {
  const paired = await tx('nom_account_blocks')
    .where({ hash: pairedHash })
    .select(
      'id',
      'paired_account_block_id',
      'account_id',
      'to_account_id',
      'token_id',
      'block_type',
      'amount',
      'hash',
      'created_at',
      'contract_method_id',
      'momentum_id',
    )
    .first();
  if (!paired) return null;

  const pairedBlock: LinkedBlock = {
    id: paired.id,
    accountId: paired.account_id,
    toAccountId: paired.to_account_id,
    tokenId: paired.token_id,
    blockType: paired.block_type ?? 0,
    amount: paired.amount,
    hash: paired.hash,
    createdAt: paired.created_at,
    contractMethodId: paired.contract_method_id,
    momentumId: paired.momentum_id,
  };

  const [send, receive] = RECEIVE_TYPES.includes(block.blockType)
    ? [pairedBlock, block]
    : [block, pairedBlock];

  await tx('nom_account_blocks')
    .where({ id: receive.id, paired_account_block_id: null })
    .update({ paired_account_block_id: send.id });

  if (receive.accountId === send.toAccountId) {
    await tx('nom_account_blocks')
      .where({ id: send.id, paired_account_block_id: null })
      .update({ paired_account_block_id: receive.id });
  }

  return pairedBlock;
}
