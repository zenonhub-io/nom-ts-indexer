# Inscriptions

Indexer plugin for the Inscriptions (ZRC-321) protocol: collections, inscriptions and token-bound ownership, derived from account block data.

ZRC-321 in the ZRC repository, `https://github.com/zenon-network/zrcs` (`ZRCS/zrc-321.md`), is canonical. This plugin is the reference implementation of its indexing rules. `vectors/` and `api/chain.json` are copies of the ZRC-321 assets, listed with their source in [ZRC-ASSETS.md](./ZRC-ASSETS.md). `vectors/README.md` describes the vectors.

## Status

The plugin applies `collection`, `inscribe` and `transfer` ops for public, encrypted and bound collections and records every op in `zrc321_ops`. A bound collection follows the slots of a decimals-0, non-mintable token that its issuer registers: the token's `IssueToken` call decides eligibility and supply (at most 10,000), and the token's sends move slots, including burns through the token contract.

## Tables (the read contract)

The plugin owns these tables in schema `indexer`. Consumers read them through their own views, as the indexer creates none. Addresses are lower-case bech32. Hashes are lower-case hex.

| Table | Holds |
| --- | --- |
| `zrc321_collections` | One row per collection, keyed by `slug`. |
| `zrc321_inscriptions` | One row per inscription, keyed by `inscription_id`. |
| `zrc321_bound_holdings` | The holder of each materialised slot of a bound collection, keyed by `(collection, slot_id)`. |
| `zrc321_ops` | One row per accepted or rejected op, keyed by block hash. |
| `zrc321_state` | The plugin's own cursor. |

The plugin derives a read model from these tables: owners, traits and counts. The ZRC-321 "HTTP API" section, subsection "Read model", defines it. It is not consensus: vectors do not assert it, and a plugin reset rebuilds it. The tables are `zrc321_owners`, `zrc321_traits` and `zrc321_trait_counts`, plus the `owner_count`, `holder_count` and `burned_count` columns of `zrc321_collections`.

Run `npm run inscriptions:reset` once after upgrading to this release so the replay fills the read model.

No foreign key points into core tables. `seq` columns exist for keyset paging and change on a reset.

## Activation

Each chain has an activation momentum height in `src/constants.ts`, keyed by the chain identifier of the genesis file. Envelopes below it change no state. Devnet (69) activates at height 1. Mainnet (1) is inactive until a height is chosen at release.

## Encrypted inscriptions

An encrypted inscription is never updated: its `updater` is `null`, `version` stays 0, and it is never frozen. An `inscribe` update that names one is rejected with `encrypted_immutable`, and `updater` and `frozen` on an encrypted create are ignored. ZRC-321 defines the rule.

## Processing

Each block that carries an op runs in the registry's transaction, which also moves the plugin's watermark, so the rows of a momentum (live) or a catch-up window become visible together with the watermark. It locks the row of `zrc321_state`, skips the block when `(momentum height, block id)` is not above the cursor, applies the op, writes the `zrc321_ops` row and moves the cursor. Redelivered blocks change nothing. A protocol rejection is an op row. Any thrown error rolls back the momentum or window and halts the plugin until the next start.

At start the plugin checks that the cursor's block hash still matches the core, and refuses to run with "core was reindexed: run the plugin reset" when it does not.

## API fixture chain

`npx tsx plugins/inscriptions/api/build-chain.ts` indexes `api/chain.json` into a scratch database and writes `api/chain.sql`, the plugin tables and the core rows they need as `INSERT` statements. The output is the same on every run. `chain.sql` belongs to this indexer: another provider indexes `chain.json` its own way.

## Dev tools

`npm run inscriptions:send-op` signs one block on a local devnet from `ZRC321_DEV_MNEMONIC` (account indexes 3 and 5 only): an op as data on a send, a token issue, or a burn. See the header of `scripts/send-op.ts`.

## Reset

With the indexer stopped, run `npm run inscriptions:reset`. It empties the five tables, restores the state row and deletes the plugin's watermark, so the next start replays the chain. A reindexed core needs a reset too.
