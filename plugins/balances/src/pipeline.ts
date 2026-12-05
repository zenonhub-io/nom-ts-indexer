import type { Knex } from 'knex';
import type { IndexedAccountBlockEvent } from '../../../src/plugins/types.js';
import { ztsFromHash } from '../../../src/helpers/zts-from-hash.js';

const TOKEN_CONTRACT = 'Token Contract';

const USER_SEND = 2;
const USER_RECEIVE = 3;
const CONTRACT_SEND = 4;
const CONTRACT_RECEIVE = 5;
const CALL_SUCCESS = 1;

interface Change {
  accountId: number;
  tokenId: number;
  delta: bigint;
}

/**
 * Records the balance changes of the core's accounting in one row per
 * account, token and UTC day, behind a cursor so a redelivered block
 * changes nothing. Given the registry's transaction, a block runs in it
 * and commits with the plugin's watermark; given a plain connection, it
 * runs in a transaction of its own. An error propagates to the registry
 * and rolls the block back.
 */
export class Pipeline {
  constructor(private readonly db: Knex) {}

  async process(event: IndexedAccountBlockEvent, db: Knex = this.db): Promise<void> {
    const isSend = event.blockType === USER_SEND || event.blockType === CONTRACT_SEND;
    const isReceive = event.blockType === USER_RECEIVE || event.blockType === CONTRACT_RECEIVE;
    if (!isSend && !isReceive) return;
    if (isSend && (event.amount === '0' || event.tokenStandard === null)) return;

    // Catch-up passes the strings Postgres returns for bigint columns
    const height = BigInt(event.momentum.height);
    const blockId = BigInt(event.accountBlockId);
    const day = new Date(Number(event.momentum.timestamp) * 1000).toISOString().slice(0, 10);

    const work = async (tx: Knex.Transaction): Promise<void> => {
      const changes = await collectChanges(tx, event.accountBlockId);
      if (changes.length === 0) return;

      const moved = await tx.raw(
        `UPDATE balances_state
         SET cursor_height = ?, cursor_block_id = ?, cursor_block_hash = ?
         WHERE id = 1 AND (cursor_height, cursor_block_id) < (?, ?)
         RETURNING id`,
        [height.toString(), blockId.toString(), event.hash, height.toString(), blockId.toString()],
      );
      if (moved.rows.length === 0) return;

      for (const change of changes) {
        await tx.raw(
          `INSERT INTO balances_daily (account_id, token_id, balance, day)
           SELECT ?, ?, COALESCE((
               SELECT balance FROM balances_daily
               WHERE account_id = ? AND token_id = ?
               ORDER BY day DESC LIMIT 1
             ), 0) + ?::numeric, ?::date
           ON CONFLICT (account_id, token_id, day) DO UPDATE SET balance = excluded.balance`,
          [
            change.accountId,
            change.tokenId,
            change.accountId,
            change.tokenId,
            change.delta.toString(),
            day,
          ],
        );
      }
    };
    await (db.isTransaction ? work(db as Knex.Transaction) : db.transaction(work));
  }
}

/**
 * The block's changes to `nom_account_tokens`, read from core rows so live
 * dispatch and catch-up agree, summed per account and token. A pair that
 * nets to zero is dropped.
 */
async function collectChanges(tx: Knex.Transaction, blockId: number): Promise<Change[]> {
  const row = await tx('nom_account_blocks as b')
    .leftJoin('nom_account_blocks as p', function () {
      this.on('p.id', 'b.paired_account_block_id').andOn(tx.raw('b.block_type IN (3, 5)'));
    })
    .leftJoin('nom_contract_methods as cm', 'cm.id', 'p.contract_method_id')
    .leftJoin('nom_contracts as con', 'con.id', 'cm.contract_id')
    .where('b.id', blockId)
    .select(
      'b.account_id',
      'b.token_id',
      'b.amount',
      'b.block_type',
      'b.call_status',
      'p.id as paired_id',
      'p.hash as paired_hash',
      'p.token_id as paired_token_id',
      'p.amount as paired_amount',
      'cm.name as method_name',
      'con.name as contract_name',
    )
    .first();
  if (!row) throw new Error(`core block ${blockId} is missing`);

  const sums = new Map<string, Change>();
  const add = (tokenId: number, delta: bigint): void => {
    const key = `${row.account_id}:${tokenId}`;
    const known = sums.get(key);
    if (known) known.delta += delta;
    else sums.set(key, { accountId: row.account_id, tokenId, delta });
  };

  if (row.block_type === USER_SEND || row.block_type === CONTRACT_SEND) {
    if (row.amount !== '0' && row.token_id !== null) add(row.token_id, -BigInt(row.amount));
  } else if (row.paired_id !== null && row.paired_amount !== '0' && row.paired_token_id !== null) {
    add(row.paired_token_id, BigInt(row.paired_amount));
  }

  const isHandled =
    row.block_type === CONTRACT_RECEIVE &&
    row.call_status === CALL_SUCCESS &&
    row.paired_id !== null &&
    row.contract_name === TOKEN_CONTRACT;
  if (isHandled && row.method_name === 'IssueToken') {
    const supply = await tx('nom_account_block_data')
      .where({ account_block_id: row.paired_id })
      .select(tx.raw("decoded::jsonb ->> 'totalSupply' as total_supply"))
      .first();
    if (supply?.total_supply == null) {
      throw new Error(`IssueToken send ${row.paired_id} has no decoded total supply`);
    }
    const token = await tx('nom_tokens')
      .where({ token_standard: ztsFromHash(row.paired_hash) })
      .select('id')
      .first();
    if (!token) throw new Error(`token issued by send ${row.paired_id} is missing`);
    add(token.id, BigInt(String(supply.total_supply)));
  } else if (isHandled && row.method_name === 'Mint') {
    const mint = await tx('nom_token_mints')
      .where({ account_block_id: row.paired_id })
      .select('token_id', 'amount')
      .first();
    if (!mint) throw new Error(`Mint send ${row.paired_id} has no nom_token_mints row`);
    add(mint.token_id, BigInt(mint.amount));
  } else if (isHandled && row.method_name === 'Burn') {
    add(row.paired_token_id, -BigInt(row.paired_amount));
  }

  return [...sums.values()].filter((change) => change.delta !== 0n);
}
