# Balances

Indexer plugin for balance history: one row per account, token and UTC day on which the balance changed, holding the balance at the end of that day.

## What it records

The plugin mirrors the core's accounting in `nom_account_tokens`, not the node's ledger. Each core write to `nom_account_tokens` has one plugin rule, and there are no others. A is the block's account. The plugin reads every amount, token and account from core rows by block id, never from the event body, so live dispatch and catch-up compute the same changes.

| Core write | Plugin rule |
| --- | --- |
| Send debit | Block type 2 or 4, amount not `0`, token set: A minus the block's amount of the block's token |
| Receive credit | Block type 3 or 5 with a paired send, paired amount not `0`, paired token set: A plus the paired amount of the paired token |
| IssueToken | Block type 5, `call_status = 1`, paired send's method `IssueToken` of `Token Contract`: A plus `totalSupply` of the call data, token `ztsFromHash(paired hash)` |
| Mint | Same, method `Mint`: A plus `amount` of `token_id` from the `nom_token_mints` row of the paired send |
| Burn | Same, method `Burn`: A minus the paired send's amount of the paired send's token |
| Genesis | ZNN and QSR of each `GenesisBlocks.Blocks[].BalanceList` of the genesis file, above 0, a later entry of an address replacing an earlier amount only when it is above 0. Day: the UTC date of `GenesisTimestampSec` |

Genesis receive blocks (type 1) change no core balance, so the plugin skips them. A failed call (`call_status = 2`) gets the receive credit and no handler rule. A pair whose changes in one block net to zero (a `Burn` receive for the token contract) writes nothing.

## Invariant and `balances:check`

When the plugin's watermark equals `indexer_state.last_indexed_momentum`, the balance of the latest `balances_daily` row of every (account, token) equals `nom_account_tokens.balance`, a missing side counting as 0.

`npm run balances:check` tests it in one read-only snapshot over the whole table, so run it as an operator command, not on a schedule. Exit codes: 0 holds, 1 mismatches (listed), 2 plugin behind (retry once it has caught up).

## Tables (the read contract)

The plugin owns these tables in schema `indexer`. Consumers read them through their own views, as the indexer creates none.

| Table | Holds |
| --- | --- |
| `balances_daily` | One row per `(account_id, token_id, day)`: `balance` in base units at the end of the UTC day. The day is the UTC date of the confirming momentum. A day without a row keeps the previous balance. Zero balances stay as rows |
| `balances_state` | One row: the cursor (`cursor_height`, `cursor_block_id`, `cursor_block_hash`) and `genesis_applied` |

`account_id` and `token_id` are core ids. No foreign key points into core tables, so the plugin never blocks a core truncate or reset. Ids change on a core reindex, which the start check turns into a reset. A consumer uses them for filtering only.

## Processing

Each block with a non-zero change runs in the registry's transaction, which also moves the plugin's watermark, so a crash never leaves half a momentum applied. A single `UPDATE ... WHERE (cursor_height, cursor_block_id) < (?, ?) RETURNING id` moves the cursor. No returned row means the block was applied before, and the plugin skips it. Replays and redeliveries change nothing.

A day row holds a sum, so the order of blocks inside a momentum or a day never changes a stored balance. Per change, one upsert reads the pair's latest row, adds the change and writes the day's row.

At start the plugin:

1. Refuses a reindexed core: "core was reindexed: run the plugin reset".
2. Refuses `startHeight`: "balances replays from momentum 1: remove startHeight and run npm run balances:reset". History that starts above genesis breaks the invariant.
3. Applies genesis once from the genesis file, in one transaction. It throws "seed the core before the balances plugin starts" when a genesis address or ZNN or QSR is missing from the core.

## Start height

Leave `startHeight` unset. The plugin replays from momentum 1.

## Reset

With the indexer stopped, run `npm run balances:reset`. It empties both tables, restores the state row and deletes the plugin's watermark, so the next start applies genesis and replays from momentum 1. A reindexed core needs a reset too.

## Size and backfill time on mainnet

The registry replays a new plugin's history at startup, before the indexer resumes. An indexer that syncs from genesis with the plugin enabled builds the history as it goes, with no pause. Adding the plugin to an indexer that is already synced pauses live indexing for the whole replay.

Measured on mainnet at momentum 14,734,895 (2026-11-26): the replay from genesis took 44 minutes on a local Postgres 16, and `balances_daily` holds 322,093 rows for 22,199 accounts and 327 tokens, 39 MB including its index. `npm run balances:check` reported every balance matching. The table gets one row per (account, token, UTC day) with a change. Count the rows an indexer would produce with:

```sql
SELECT count(*) FROM (
  SELECT DISTINCT b.account_id,
         CASE WHEN b.block_type IN (3, 5) THEN p.token_id ELSE b.token_id END,
         (m.created_at AT TIME ZONE 'UTC')::date
  FROM nom_account_blocks b
  JOIN nom_momentums m ON m.id = b.momentum_id
  LEFT JOIN nom_account_blocks p ON p.id = b.paired_account_block_id AND b.block_type IN (3, 5)
  WHERE (b.block_type IN (2, 4) AND b.amount <> '0')
     OR (b.block_type IN (3, 5) AND p.amount <> '0')
) changed
```
