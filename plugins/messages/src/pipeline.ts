import type { Knex } from 'knex';
import type { IndexedAccountBlockEvent } from '../../../src/plugins/types.js';
import { admit, type AdmittedMessage } from './admission.js';

/** The upserted message is later in chain order than the thread's stored last message. */
const NEWER =
  '(excluded.last_momentum_height, excluded.last_block_hash COLLATE "C") > ' +
  '(zms_threads.last_momentum_height, zms_threads.last_block_hash COLLATE "C")';

/**
 * Records the messages of one network behind a cursor, so a redelivered
 * block changes nothing. Given the registry's transaction, a message runs
 * in it and commits with the plugin's watermark; given a plain
 * connection, it runs in a transaction of its own. An error propagates to
 * the registry and rolls the block back.
 */
export class Pipeline {
  constructor(private readonly db: Knex) {}

  async process(event: IndexedAccountBlockEvent, db: Knex = this.db): Promise<void> {
    const message = admit(event);
    if (message === null) return;

    // Catch-up passes the strings Postgres returns for bigint columns
    const height = BigInt(event.momentum.height);
    const blockId = BigInt(event.accountBlockId);

    const work = async (tx: Knex.Transaction): Promise<void> => {
      const state = await tx('zms_state').where({ id: 1 }).forUpdate().first();
      const cursorHeight = BigInt(state.cursor_height);
      if (
        height < cursorHeight ||
        (height === cursorHeight && blockId <= BigInt(state.cursor_block_id))
      ) {
        return;
      }

      await tx('zms_messages').insert(message);
      await upsertThread(tx, message.from_address, message.to_address, 1, message);
      if (message.from_address !== message.to_address) {
        await upsertThread(tx, message.to_address, message.from_address, 0, message);
      }
      await tx('zms_state').where({ id: 1 }).update({
        cursor_height: height.toString(),
        cursor_block_id: blockId.toString(),
        cursor_block_hash: message.block_hash,
      });
    };
    await (db.isTransaction ? work(db as Knex.Transaction) : db.transaction(work));
  }
}

/**
 * Count the message in the thread of `address` with `counterparty`. The
 * last message moves only to a message later in chain order, so the
 * result does not depend on the order blocks of one momentum arrive in.
 */
async function upsertThread(
  tx: Knex.Transaction,
  address: string,
  counterparty: string,
  sent: number,
  message: AdmittedMessage,
): Promise<void> {
  await tx('zms_threads')
    .insert({
      address,
      counterparty,
      message_count: 1,
      sent_count: sent,
      last_momentum_height: message.momentum_height,
      last_block_hash: message.block_hash,
    })
    .onConflict(['address', 'counterparty'])
    .merge({
      message_count: tx.raw('zms_threads.message_count + 1'),
      sent_count: tx.raw('zms_threads.sent_count + excluded.sent_count'),
      last_momentum_height: tx.raw(
        `CASE WHEN ${NEWER} THEN excluded.last_momentum_height ELSE zms_threads.last_momentum_height END`,
      ),
      last_block_hash: tx.raw(
        `CASE WHEN ${NEWER} THEN excluded.last_block_hash ELSE zms_threads.last_block_hash END`,
      ),
    });
}
