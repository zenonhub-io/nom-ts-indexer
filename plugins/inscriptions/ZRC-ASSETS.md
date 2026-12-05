# ZRC assets

These files are byte-for-byte copies of files in the ZRC repository, `https://github.com/zenon-network/zrcs`, copied from commit `8f7d4ad18172f6cad205ee013031031db21b53a6`. The ZRC repository is canonical.

| Copy | Source |
| --- | --- |
| `vectors/` | `assets/zrc-321/vectors/` |
| `api/chain.json` | `assets/zrc-321/chain.json` |

Never edit a copy in place. Change the file in the ZRC repository first, copy it here again, and update the commit above. Check the copies against a local checkout of the ZRC repository with:

```bash
diff -r plugins/inscriptions/vectors <zrcs>/assets/zrc-321/vectors
diff plugins/inscriptions/api/chain.json <zrcs>/assets/zrc-321/chain.json
```

`api/chain.sql` is not a ZRC asset. `api/build-chain.ts` writes it from `api/chain.json`.
