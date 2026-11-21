# Indexing vectors

Vectors pin which account blocks are encrypted messages under ZRC-2 "Indexing", so indexers can check their admission rule. The indexer's `messages` plugin is the reference runner.

## State vectors

`state/*.json`, one case per file, hold a scripted chain and the messages it contains:

```json
{
  "name": "a 77-byte v1 envelope is a message",
  "momentums": [
    { "height": 10, "blocks": [
      { "hash": "...64 hex...", "type": 2, "from": "z1...", "to": "z1...", "token": "zts1znnxxxxxxxxxxxxx9z4ulx", "amount": "0", "data_base64": "/3ptcwE..." }
    ] }
  ],
  "expect": {
    "messages": [ { "hash": "...64 hex...", "momentumHeight": 10, "from": "z1...", "to": "z1...", "version": 1, "dataLength": 77 } ]
  }
}
```

- `momentums` lists momentums in ascending height. Each momentum lists its account blocks in the order of the momentum's content.
- A block has `hash`, `type` (the block type), `from`, `to`, `data_base64` (the block `data` as raw bytes, base64 encoded for storage in the file), and optionally `token` and `amount`.
- A block without `token` carries no token. `amount` is the amount in base units, as a decimal string. A block without `amount` carries amount 0.
- `expect.messages` lists every message the chain contains, in chain order: momentum height ascending, then block hash ascending. `version` is byte 4 of the data and `dataLength` is the data length in bytes.
- A runner applies every block, compares the messages it recorded with `expect.messages`, then delivers every block a second time and compares again. Redelivery MUST NOT change the result.

## Cases

| File | Case |
| --- | --- |
| `v1-envelope.json` | A 77-byte v1 envelope is one message. |
| `short-envelope.json` | 76 bytes that start with the marker are not a message. |
| `odd-length.json` | A 78-byte v1 envelope, whose length minus 45 is not a multiple of 32, is one message with `dataLength` 78. |
| `version-2.json` | Version byte `02` is a message with `version` 2. |
| `marker-missing.json` | Data without the marker, and data with the marker at offset 1, are not messages. |
| `block-types.json` | A valid envelope on block types 1, 3, 4 and 5 is not a message. |
| `embedded-contracts.json` | A send to each of the 12 embedded contract addresses is not a message. |
| `amount-and-token.json` | An amount of 1, the QSR token, and no token are not messages. |
| `self-message.json` | A message to oneself is one message. |
| `same-momentum-order.json` | Two messages in one momentum, the higher hash listed first, are expected lower hash first. |
| `zero-address.json` | A send to the zero address is one message. |
