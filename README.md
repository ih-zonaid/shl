# shellular (combined repo)

This repo merges [`shellular-org/app`](https://github.com/shellular-org/app) and
[`shellular-org/packages`](https://github.com/shellular-org/packages) into one
repo, using `git subtree`. Each keeps its own history compressed into a single
squashed commit at import time — see `app/` and `packages/`.

`server` (the relay/central server) was deliberately left out: the CLI's
`shellular-local` entry point (`packages/cli/src/local.ts`) runs its own
in-process relay for LAN-only use, so no central server is needed for that
workflow. If you ever need it, clone it separately from
`https://github.com/shellular-org/server`.

## Remotes

```
$ git remote -v
origin      git@github.com-ihzonaid:ih-zonaid/shl.git   (your fork — day-to-day push/pull)
app         https://github.com/shellular-org/app.git    (upstream, subtree source for app/)
packages    https://github.com/shellular-org/packages.git (upstream, subtree source for packages/)
```

- **`origin`** is yours. Every normal `git push` / `git pull` targets this.
- **`app`** and **`packages`** are read-only references to the *original*
  upstream repos, kept around only so you can pull in their future updates
  (see below). Don't `git push` to them — you almost certainly don't have
  write access, and it's not how this workflow is meant to work anyway.

## Everyday work (this repo)

Nothing special — it's a normal git repo now. Edit files anywhere under
`app/` or `packages/`, then:

```bash
git add -A
git commit -m "..."
git push origin main
```

First push needs `-u` to set the upstream tracking branch:

```bash
git push -u origin main
```

That's it. Both subtrees live in one working tree, one commit history, one
remote to push to.

## Pulling updates from the real upstream repos

If `shellular-org/app` or `shellular-org/packages` get new commits on their
`main` branch upstream and you want them here too, pull them into the
matching subtree:

```bash
# app/
git fetch app main
git subtree pull --prefix=app app main --squash -m "Merge upstream app updates"

# packages/
git fetch packages main
git subtree pull --prefix=packages packages main --squash -m "Merge upstream packages updates"
```

Each `subtree pull` is just a merge scoped to that subdirectory — resolve
conflicts the same way you would for any other merge, then commit and
`git push origin main` as usual.

If you only want to check what's new without merging yet:

```bash
git fetch app main
git log HEAD..app/main --oneline    # commits upstream has that you don't
```

## Notes

- `--squash` was used on every subtree import/pull so this repo's `.git`
  stays small — you get the upstream *content*, not its full commit-by-commit
  history. If you ever need the original per-commit history, it's still
  intact in your original clones under `shellular-org/app` and
  `shellular-org/packages`.
- The CLI package (`packages/cli`) is AGPL-3.0-only. If you deploy this as a
  network service, AGPL requires making your modified source available to
  users of that service.
