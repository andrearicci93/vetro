# Releasing Vetro

A release has four public parts, all built from the same commit:

- `main`, from which Apps2Samsung builds its own Vetro WGT;
- the annotated tag `v<version>`;
- the signed self-update on the `updates` branch, which the dashboard's Software
  update reads;
- the GitHub release, with the **unsigned** WGT and its checksums.

The WGT is not signed here: Apps2Samsung signs it with the user's own certificate
during installation. Only the self-update bundle is signed, with the Vetro update
key. When the owner explicitly approves it for that release, the install companion
TPK may also be attached. Signing keys, generated packages and local build
directories stay out of Git.

This page says what a release contains and what to check. The exact commands, in
order, are in [AGENTS.md](../AGENTS.md#publishing-a-release-on-github).

## Before building

1. Set the same version in `app/config.xml`, `app/package.json` and
   `app/service/build-info.js`. Do not raise `shell` for a version-only change.
   A fix to a published version always gets a new version number: the updater
   ignores a bundle with the version already installed.
2. Add the user-visible changes to [CHANGELOG.md](../CHANGELOG.md) and date the
   version section.
3. Run the app suite from `app/`:

   ```sh
   npm test
   ```

4. Run the remaining repository checks from the repository root:

   ```sh
   node rooting/tests/run.cjs
   dotnet run -c Release --project dock/tests
   dotnet run -c Release --project tuner/tests
   python3 .github/scripts/test_parse_log.py
   python3 app/tests/boot-test.test.py
   python3 .github/scripts/audit_release.py
   python3 companion/verify.py --sources-only
   ```

5. Rebuild the native launcher with `sh dock/build.sh` when `dock/` changed, and
   the tuner with `sh tuner/build.sh` when `tuner/` changed.
6. Commit the release. Build only from that commit, with `app/` and `rooting/`
   clean; any later commit means building again.

## Building

Write both artifacts to a folder outside the checkout:

- **WGT**: the files from `collectIntegration()` in `rooting/build.cjs`, zipped
  without signatures. This is the same package the Apps2Samsung catalog builds.
  `node build.cjs` in `app/` produces the app-only package used for local checks;
  it has no root integration and is not the release artifact.
- **Self-update**: `node rooting/release.cjs build <folder>` with
  `VETRO_UPDATE_KEY` set. It writes `vetro-update-<version>.json` and
  `update-index.json`, and stops if the signature is wrong or published versions
  could not apply the bundle.

In both, `service/build-info.js` must report the intended version, the release
commit as `sourceRevision` and `sourceDirty: false`.

## Release asset

| Build | Filename |
| --- | --- |
| Stable, unsigned | `vetro-<version>.wgt` |
| Preview | `vetro-<version>-preview-<label>.wgt` |

Use lowercase names, an explicit version and no spaces. For an unsigned preview,
keep `unsigned` in `<label>`, for example
`vetro-0.7.7-preview-unsigned.wgt`. The release notes say that the stable WGT is
unsigned.

Before publishing, confirm that the package manifest reports the intended
version, the package ID is `vetrotvapp`, the TV label is **Vetro** and the icon is
`app/icon.png`. The package must include the root adapter and `payload/`, and no
signatures, certificates or C# sources.

## Companion preview and Apps2Samsung

The only companion package eligible for a preview ZIP or an Apps2Samsung catalog
submission is `VetroPhysmapPersist-<version>.tpk`, whose TV label is **Vetro Root
Companion**. `VetroPhysmapPersistRestore-<version>.tpk` is a local recovery
artifact: keep its sources and build in the repository, but never include it in
preview ZIPs, catalog metadata or user installation instructions.

Assemble preview ZIPs from an explicit allowlist — the preview WGT, the install
TPK, `README.txt` and `SHA256SUMS` — and inspect the final archive listing before
sharing it. `companion/package.py` intentionally still builds both TPKs; building
Restore does not make it a distribution artifact. Apps2Samsung catalog metadata
lives outside this repository and needs separate owner approval before changes.

## Publishing

Publishing needs explicit owner approval. When approved:

1. Push the audited commit to `main`, fast-forward only. This already publishes:
   Apps2Samsung builds from `main`, so never push unfinished work there.
2. Create and push the annotated tag `v<version>` from the same commit.
3. On the `updates` branch, add `vetro-update-<version>.json` and replace
   `update-index.json`. Keep the older bundles. Without this step the dashboard
   does not offer the release to installed TVs.
4. Create a GitHub release with the unsigned WGT, `SHA256SUMS` and, only when
   explicitly approved for that release, the install companion TPK. The notes carry
   the matching changelog section and say what was not tested on a TV.
5. Re-download the assets and the files on `updates`, verify checksums, signature
   and manifests, and check that CI passed for `main` and the tag.

Do not attach local builds, signing material, diagnostic reports, the Restore TPK
or any companion TPK not explicitly approved for that release. The companion
source is in [companion](../companion/README.md) and is built there; packages are
unsigned, an owner signs them with their own profile, and built packages stay out
of Git.
