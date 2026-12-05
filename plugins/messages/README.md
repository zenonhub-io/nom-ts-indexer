# Messages

Indexer plugin for encrypted messages (ZRC-2): one row per message and one thread row per address and counterparty, derived from account block data.

ZRC-2 in the ZRC repository, `https://github.com/zenon-network/zrcs` (`ZRCS/zrc-2.md`), is canonical. This plugin is a reference implementation of its "Indexing" section. `vectors/` and `api/chain.json` are copies of the ZRC-2 assets, listed with their source in [ZRC-ASSETS.md](./ZRC-ASSETS.md).

## Admission

A block is a message when all of these hold:

1. It is a user send (block type 2).
2. Its recipient is a user address: the first byte of the address core is `0x00`. Every embedded contract has a non-zero first byte.
3. Its token is ZNN (`zts1znnxxxxxxxxxxxxx9z4ulx`).
4. Its amount is 0.
5. Its data is at least 77 bytes and starts with the marker `ff 7a 6d 73`.

Every version byte is recorded. A message to oneself and a message to the zero address are admitted.

## Tables (the read contract)

The plugin owns these tables in schema `indexer`. Consumers read them through their own views, as the indexer creates none. Addresses are lower-case bech32. Hashes are lower-case hex.

| Table | Holds |
| --- | --- |
| `zms_messages` | One row per message, keyed by `block_hash`: `momentum_height`, `created_at` (the momentum time), `from_address`, `to_address`, `party_a` and `party_b` (the lower and the higher of the two addresses by byte order), `version` (byte 4 of the data), `data_length` and `envelope` (the data as standard padded base64). |
| `zms_threads` | One row per `(address, counterparty)`: `message_count` (messages between the two), `sent_count` (messages `address` wrote), and the last message as `last_momentum_height` and `last_block_hash`. A message to oneself gives one row. |
| `zms_state` | The plugin's own cursor. |

Chain order is `(momentum_height, block_hash)` ascending, comparing hashes by byte order. The last message of a thread is the greatest in chain order. `seq` in `zms_messages` is insertion order, for a consumer's change cursor only, and a reset renumbers it. No foreign key points into core tables.

## Processing

Each message runs in the registry's transaction, which also moves the plugin's watermark, so the messages of a momentum (live) or a catch-up window become visible together with the watermark. It locks the row of `zms_state`, skips the block when `(momentum height, block id)` is not above the cursor, inserts the message, upserts both thread rows and moves the cursor. Redelivered blocks change nothing. A block that is not a message touches no table. A thrown error rolls back the momentum or window and halts the plugin.

At start the plugin checks that the cursor's block hash still matches the core, and refuses to run with "core was reindexed: run the plugin reset" when it does not.

## Start height

Leave `startHeight` unset for this plugin in `plugins.json`. ZRC-2 counts messages from momentum 1 on every network, so a plugin that starts above it misses history and does not conform.

## Reset

With the indexer stopped, run `npm run messages:reset`. It empties the three tables, restores the state row and deletes the plugin's watermark, so the next start replays the chain from genesis. A reindexed core needs a reset too.

## Fixture chain

`api/chain.sql` is the ZRC-2 API fixture chain applied by this plugin: the core rows and plugin rows that `api/chain.json` implies, as INSERT statements. API providers load it to run the ZRC-2 HTTP fixtures. Rebuild it after a change to `api/chain.json` or to the plugin, with Postgres running (`docker compose up -d postgres`):

```bash
npx tsx plugins/messages/api/build-chain.ts
```
