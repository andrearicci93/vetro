# Instructions for agents

## Publishing a release on GitHub

A release has four public parts, all built from the same commit: `main`, the tag `v<version>`, the signed self-update
on the `updates` branch, and the GitHub release with the unsigned WGT.

The WGT is **not** signed by us: Apps2Samsung signs it at install time. Only the self-update bundle is signed.
[docs/RELEASING.md](docs/RELEASING.md) covers file names, package checks and the companion rules; keep the two in step.

### Rules

- Publish only when the owner asks for that version. Replies, Discord, the site, `vetro-plugins` and the Apps2Samsung
  catalog each need their own go.
- **Pushing `main` already publishes.** Apps2Samsung builds its Vetro WGT from `main` every few hours. Never push
  unfinished work there, and never force-push it.
- **A fix gets a new version number.** The in-app updater ignores a bundle with the version already installed.
- **Never skip `updates`.** Without the bundle, installed TVs are not offered the release (this happened with 0.7.7).
- Check `git status` first. Leave out files that are not part of the release, and ask if another session is changing them.
- Never commit keys, WGT, TPK or bundles to `main`.

### 1. Prepare the commit

1. Set the same version in `app/config.xml`, `app/package.json` and `app/service/build-info.js`. Leave `shell` alone unless
   privileges or service flags in `config.xml` changed; the comment in `build-info.js` says which number comes next.
2. In `CHANGELOG.md`, give the version section its date: `## <version> — YYYY-MM-DD`. Write in English and say what was not
   tried on a TV.
3. If `dock/` or `tuner/` sources changed, run `sh dock/build.sh` or `sh tuner/build.sh` and include the rebuilt files in
   `app/native/`.
4. Run the same checks as CI:

   ```sh
   node app/tests/run.cjs
   node rooting/tests/run.cjs
   python3 companion/verify.py --sources-only
   dotnet run -c Release --project dock/tests
   dotnet run -c Release --project tuner/tests
   python3 .github/scripts/test_parse_log.py
   python3 app/tests/boot-test.test.py
   python3 .github/scripts/audit_release.py
   ```

5. Commit as `Release <version>: <summary>`. If the work is on a release branch, push that branch and wait for green CI.

### 2. Build outside the repository

Build after the release commit, with `app/` and `rooting/` clean. Any later commit means building again.

```sh
V=<version>
D=$(mktemp -d); mkdir -p "$D/assets" "$D/update"

# Unsigned WGT, root integration included (the same command as the Apps2Samsung catalog)
node -e "const r=require('./rooting/build.cjs'),a=require('./app/build.cjs');require('fs').writeFileSync(process.argv[1],a.zip(r.collectIntegration()))" "$D/assets/vetro-$V.wgt"
(cd "$D/assets" && shasum -a 256 "vetro-$V.wgt" > SHA256SUMS)

# Signed self-update: vetro-update-<version>.json and update-index.json
VETRO_UPDATE_KEY=<path to update-private.pem> node rooting/release.cjs build "$D/update"

unzip -p "$D/assets/vetro-$V.wgt" service/build-info.js
```

`build-info.js` must show the new version, `sourceRevision` equal to `git rev-parse HEAD` and `sourceDirty: false`. The WGT
must contain `service/root-agent.js` and `payload/`, and no signatures, certificates or `.cs` files. `release.cjs` checks the
signature and whether published versions can apply the bundle: stop if it fails. Do not use `app/dist/vetro-app-only.wgt`,
which has no root integration.

The companion TPK is attached only if the owner approves it for this release; add it to `SHA256SUMS`. If the companion has
not changed it can be left out, since the catalog keeps the previous one. Never attach the Restore TPK.

### 3. Publish, in this order

1. **`main`**, fast-forward only: `git push origin HEAD:refs/heads/main`
2. **Tag**, annotated: `git tag -a v$V -m "Vetro $V" && git push origin refs/tags/v$V`
3. **`updates`**, from a temporary worktree. Add the new bundle, replace the index and keep the older bundles:

   ```sh
   git fetch origin updates
   git worktree add --detach "$D/updates" origin/updates
   cp "$D/update/"*.json "$D/updates/"
   git -C "$D/updates" add update-index.json "vetro-update-$V.json"
   git -C "$D/updates" commit -m "Publish signed update $V ($(git rev-parse --short HEAD))"
   git -C "$D/updates" push origin HEAD:refs/heads/updates
   git worktree remove "$D/updates"
   ```

4. **GitHub release**:

   ```sh
   gh release create "v$V" "$D/assets/vetro-$V.wgt" "$D/assets/SHA256SUMS" \
     --title "Vetro $V" --notes-file "$D/notes.md" --verify-tag --latest
   ```

   The notes are in English: the changelog section for this version, how to install or update, that the WGT is unsigned,
   whether the companion is attached, which checks passed and what was not tested on hardware.

### 4. Verify what is public

- Download the release assets again (`gh release download`) and run `shasum -a 256 -c SHA256SUMS`.
- Download `update-index.json` and the bundle from
  `https://raw.githubusercontent.com/andrearicci93/vetro/updates/` and compare them with the local files (`cmp`). The raw
  URL can serve the old index for a few minutes.
- `git ls-remote origin` shows `main` and `v<version>^{}` on the release commit.
- CI is green for `main` and for the tag.

Then report the release link, the commit, the checksums, what was not tested and what still waits for the owner's go.
Record the publication in the owner's private notes, not in this repository.
