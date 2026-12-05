# Releases

This fork builds the indexer image the Zenon Hub runs. It follows `digitalSloth/nom-ts-indexer` and adds the hub's plugins.

## Branches

- `main` mirrors upstream `main`. Nothing is committed to it.
- `hub` is the default branch: upstream plus the plugins and the release workflow. Every change, plugin work included, lands on `hub` through a pull request.

## Taking upstream changes

1. Sync `main`: `gh repo sync zenonhub-io/nom-ts-indexer --branch main`.
2. Open a pull request from `main` into `hub` and merge it once CI passes. Conflicts can only arise in the shared root files: `package.json`, `package-lock.json`, `plugins.example.json`, `tsconfig.eslint.json` and the Vitest configs.

## Publishing an image

1. Tag a commit on `hub` with `vX.Y.Z` and push the tag.
2. The `Release` workflow runs CI, refuses a tag that is not on `hub`, then pushes `ghcr.io/zenonhub-io/nom-ts-indexer:vX.Y.Z` and `:latest`. The image reports the tag as `imageTag` on `/health`.
3. On the hub's app server, run `zenonhub-indexer-deploy vX.Y.Z`. A rollback is the same command with the previous tag.
