# Conformance vectors

Vectors pin the verdicts of the Inscriptions (ZRC-321) protocol so other implementers can check theirs. The indexer's `inscriptions` plugin is the reference runner. Copy the folder to reuse it.

## Envelope vectors

`envelope/*.json`, one case per file:

```json
{
  "name": "duplicate key inside ext",
  "data_base64": "eyJwIjoi...",
  "expect": { "envelope": false, "class": "duplicate_key" }
}
```

- Each vector is the `data` of a type-2 user send block at or above the activation height. Block type and activation are not part of an envelope vector.
- `data_base64` is the block `data` as raw bytes, base64 encoded for storage in the file. The chain carries the bytes themselves.
- `expect.envelope` is the consensus verdict: `true` when the data is an envelope (it parses under the strict rules and its parsed `p` is `"zrc-321"`), `false` otherwise.
- `expect.class` is advisory and appears when `envelope` is `false`. Implementers may report other classes.

| Class | Meaning |
| --- | --- |
| `not_zrc321` | The data does not start with `{` after optional JSON whitespace, or its parsed `p` is not `"zrc-321"`. |
| `invalid_json` | Not valid RFC 8259 JSON, not valid UTF-8, or content after the object. |
| `duplicate_key` | A key repeats within one object, compared after decoding escapes, at any depth. |
| `invalid_number` | A number that is not an integer of magnitude at most 2^53-1. |
| `invalid_string` | `\u0000` or an unpaired surrogate in a string or key. |
| `too_deep` | Nesting deeper than 32. |
| `not_object` | The root is valid JSON but not an object. |

## State vectors

`state/*.json` hold a scripted chain and the plugin state it must produce:

```json
{
  "name": "creates a public collection",
  "chain_id": 69,
  "accounts": [{ "address": "z1...", "first_block_height": 1 }],
  "momentums": [
    { "height": 10, "blocks": [
      { "hash": "...64 hex...", "type": 2, "from": "z1...", "to": "z1...", "data_utf8": "{\"p\":\"zrc-321\",...}" }
    ] }
  ],
  "expect": {
    "ops": [{ "hash": "...", "status": "accepted" }],
    "collections": [],
    "inscriptions": [],
    "holdings": []
  }
}
```

- `tokens` (optional) lists tokens issued by an `IssueToken` call: `token_standard`, `issue_hash`, `receive_hash`, `supply_hash`, `issuer`, `decimals`, `is_mintable`, `total_supply`, `issued_at_height`, and optionally `call_status` (the token contract's receive of the call, default 1) and `current_owner` (an owner that differs from the issuer now). The runner writes the call, its receive and the send that hands the supply to the issuer at that momentum, before the listed blocks. The call has the hash `issue_hash`, the receive `receive_hash` and the supply send `supply_hash`, each 64 hex characters. `token_standard` is derived from `issue_hash` as the chain derives it.
- A block may carry `token`, `amount`, `paired_hash` and `call_status`. A token send has a `token` and an `amount`. A contract receive has `type` 5, the contract as `from`, the `paired_hash` of its send and a `call_status`. A refund is a `type` 4 send from the contract.
- `chain_id` selects the activation height: 69 (devnet) activates at momentum 1, and 1 (mainnet) is inactive until a height is chosen.
- An account with `first_block_height` has its first account-chain block confirmed in that momentum. An account without it has its first block at the first block it sends in the vector.
- Blocks in a momentum are listed in canonical order. `data_base64` may replace `data_utf8` for byte-level cases. A block without data has empty data.
- `expect.ops` lists the op rows in order, with `status` and, for a rejection, an advisory `reason`. The reference runner also checks `reason`. Other implementers compare `status` only.
- `expect.collections`, `inscriptions` and `holdings` list every row in order with every column except `seq`. Bigint columns are strings. `ext` is the stored JSON, or `null` for none. A block hash column holds the hash of the block that wrote it.
- The runner (`tests/db/vectors.test.ts`) seeds a scratch database with the core rows the vector implies, feeds the blocks to the plugin, compares the tables, then delivers every block a second time and checks that nothing changes.
- Portable behaviours the vectors pin: only type-2 user sends carry ops; an address equal to the sender needs no history; an address whose first block shares the momentum of the op is inactive; a frozen collection refuses creates, not updates or transfers; every accepted inscribe update bumps the version; encrypted inscriptions ignore outer `name`, `image` and `ext`.

## Portable cases for the field rules

Implementers MUST agree on these verdicts. Each is an outcome of the field rules in the protocol document.

- P3, types: `"frozen":null`, `"name":null`, `"max":0.5` (invalid number), `"max":"0"`, `"max":"01"` and `"ext":[]` are all refused. `"description":null`, `"image":null`, `"url":null` and `"ext":null` are accepted and clear the field.
- P4, slug and id: `İ` and the Kelvin sign `K` in a slug are refused (ASCII folding only). `A-B` becomes `a-b`. A slug of 64 bytes is accepted and of 65 refused. An id of 128 bytes is accepted and of 129 refused. `id` `x-0` and `x-01` are refused.
- P4, name: 128 code points are accepted and 129 refused, counting an astral character as one.
- P19, URI: `https://example.com` is accepted. `HTTPS://example.com`, `http://example.com`, a trailing newline, a space, a port of 6 digits (`:99999` is 5 digits and accepted), a host of 254 bytes, a leading dot or hyphen in the host, userinfo, a bracketed host and non-ASCII are refused. A host of 253 bytes is accepted. `ipfs://` needs 1 or more characters of `[A-Za-z0-9]`.
- P20, payload: standard padded base64 of 48 decoded bytes is accepted and of 47 refused. The URL-safe alphabet, missing padding, whitespace and non-zero unused bits in the final character are refused.
