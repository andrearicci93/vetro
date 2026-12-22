# Releasing Vetro

A release is one repository tag and one signed WGT for the Vetro TV app. Package
signing keys, generated packages and local build directories stay out of Git.

## Before building

1. Set the same version in `app/config.xml`, `app/package.json` and
   `app/service/build-info.js`. Do not raise `shell` for a version-only change.
2. Add the user-visible changes to [CHANGELOG.md](../CHANGELOG.md).
3. Run the app suite from `app/`:

   ```sh
   npm test
   ```

4. Run the remaining repository checks from the repository root:

   ```sh
   node rooting/tests/run.cjs
   dotnet run -c Release --project dock/tests
   python3 .github/scripts/test_parse_log.py
   python3 .github/scripts/audit_release.py
   python3 companion/verify.py --sources-only
   ```

5. Rebuild the native launcher with `sh dock/build.sh` when `dock/` changed.
6. Build and sign the WGT outside the checkout with the release certificate.
   `node build.cjs` produces the unsigned app-only package used for local
   checks; it is not the release artifact.

## Release asset

| Build | Filename |
| --- | --- |
| Stable | `vetro-<version>.wgt` |
| Preview | `vetro-<version>-preview-<label>.wgt` |

Use lowercase names, an explicit version and no spaces. For an unsigned preview,
keep `unsigned` in `<label>`, for example
`vetro-0.7.7-preview-unsigned.wgt`.

Before publishing, confirm that the package manifest reports the intended
version, the package ID is `vetrotvapp`, the TV label is **Vetro** and the icon is
`app/icon.png`.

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

1. Create the annotated tag `v<version>` from the audited commit.
2. Create a GitHub release whose only package asset is the signed WGT.
3. Attach a SHA-256 checksum and the matching changelog section.
4. Re-download the asset and verify its checksum and manifest.

Do not attach local builds, signing material, diagnostic reports or TPK
packages. The companion source is in [companion](../companion/README.md) and is
built there, but no TPK is a release asset: the packages are unsigned and an
owner signs them with their own profile.
