# Vetro repository map

Vetro is a single application repository. The TV app, launcher, tuner, the
privileged companion package and the platform integration live under one release
tag.

| Directory | Scope |
| --- | --- |
| [app](../app/) | Vetro web app, TV screen, dashboard and service |
| [dock](../dock/) | Launcher and Control center |
| [tuner](../tuner/) | Live TV, channel list and programme guide |
| [rooting](../rooting/) | Existing platform integration |
| [companion](../companion/) | Vetro Root Companion: the TPK for firmware that refuses the archive root |
| [design](../design/) | Shared visual references |
| [docs](.) | Cross-component documentation and release conventions |

Keep cross-component documentation here and app-specific guides in
[app/docs](../app/docs/). Record user-visible changes in the shared
[changelog](../CHANGELOG.md).

## Version and release names

Use **Vetro** as the product name and the repository tag `v<version>` for an
app release. `app/config.xml`, `app/package.json` and
`app/service/build-info.js` carry the same version; the build test enforces
that they match.

| Artifact | Name | Notes |
| --- | --- | --- |
| Stable WGT | `vetro-<version>.wgt` | Unsigned release asset, signed by Apps2Samsung at install; for example `vetro-0.7.7.wgt` |
| Preview WGT | `vetro-<version>-preview-<label>.wgt` | Test build; include `unsigned` in the label when the package is unsigned |
| Local build | `app/dist/vetro-app-only.wgt` | Generated output, ignored by Git and never a release asset |

See the [release checklist](RELEASING.md) before tagging. The unsigned Vetro WGT is
a release asset. The install companion TPK built in
[companion](../companion/README.md) may also be attached only with explicit
owner approval for that release; Restore is never attached. Packages are unsigned,
an owner signs them with their own profile, and built packages stay out of Git.
