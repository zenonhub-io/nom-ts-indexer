# ZRC assets

These files are byte-for-byte copies of files in the ZRC repository, `https://github.com/zenon-network/zrcs`, copied from commit `f492989ba93c5e1ba7246b37d9790f22df189555`. The ZRC repository is canonical.

| Copy | Source |
| --- | --- |
| `vectors/` | `assets/zrc-2/vectors/` |
| `api/chain.json` | `assets/zrc-2/chain.json` |

Never edit a copy in place. Change the file in the ZRC repository first, copy it here again, and update the commit above. Check the copies against a local checkout of the ZRC repository with:

```bash
diff -r plugins/messages/vectors <zrcs>/assets/zrc-2/vectors
diff plugins/messages/api/chain.json <zrcs>/assets/zrc-2/chain.json
```

`api/chain.sql` is not a ZRC asset. `api/build-chain.ts` writes it from `api/chain.json`.
