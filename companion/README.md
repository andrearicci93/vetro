# Vetro Root Companion

The TPK The TV needs when its firmware refuses the SDB archive root: `org.vetro.physmap`.
It patches its own process credentials through a physical-memory primitive the TV already
exposes, then stays on the TV as the root agent the app talks to. Vetro's own package
(`app/`) is the app you open; this is the piece that stays underneath.

Current version **2.12.33**. The round-by-round build log is a local record and is
intentionally not tracked; the public release notes are in [CHANGELOG.md](../CHANGELOG.md).

## What it does on the TV

1. Opens a physmap node (`/dev/sdp_mem`, `/dev/video*` through `ndp_codec`, or ALSA), maps
   a page read-write and walks the kernel task list back from the current process to `init_cred`,
   then writes its own uid/gid and capabilities.
2. Disarms UEP — the kernel word `s_uepStatus` that refuses unsigned native code — for the
   firmware variants that carry an address for it, and reads the word back to report what it found.
3. Installs `/opt/etc/parseinfo.sh` as the shared AWK boot hook dispatcher and adds its hook
   file `41-vetro-persist.sh` under `/opt/etc/root-hooks.d`. It saves the vendor script once
   as `/opt/etc/parseinfo.sh.vendor` and leaves a proof marker so a cold reboot shows the
   hook ran as root. It refuses an unknown `parseinfo.sh` without a change.
4. Serves the root agent on `127.0.0.1:26202` (`SAMSUNG-TV-ROOT/1`: `AUTH`, `EXEC`, `PING`) and a
   small HTTP page with the report, the probes and `bundle.zip` for diagnostics.

Two packages come out of one source tree: the install TPK and a **Restore** TPK that removes
Vetro's hook file and puts a valid vendor script back, or the shared fallback boot hook, when no
other hook file remains. Both are
unsigned — an owner signs them with their own profile (Developer Mode, Apps → 12345) or the TV
refuses them. Only the install TPK is eligible for preview ZIPs, Apps2Samsung or a GitHub release
with explicit owner approval for that release; Restore stays local for owner-led recovery and is
never a distribution artifact.

## Layout

| Path | What it is |
| --- | --- |
| [src/Program.cs](src/Program.cs) | The app: cred patch, UEP, boot hook, agent, screens |
| [src/Collector.cs](src/Collector.cs), [src/FileServer.cs](src/FileServer.cs) | Diagnostics collection and the local HTTP page |
| [src/KeyHelper.cs](src/KeyHelper.cs), [src/NikelKey.cs](src/NikelKey.cs) | Firmware key derivation (TEEC, NikeL) |
| [src/r12probe/](src/r12probe/) | The child probe the app runs under the recovered .NET host |
| [src/tizen-manifest.xml](src/tizen-manifest.xml), [src/tizen-manifest-restore.xml](src/tizen-manifest-restore.xml) | The two variants; the version and the labels live here |
| [src/physprobe.c](src/physprobe.c) | Freestanding ARM read-only physmap probe, built per [src/BUILD-physprobe.md](src/BUILD-physprobe.md) |
| [package.py](package.py) | Builds both TPKs into `dist/` |
| [verify.py](verify.py) | 297 checks over the sources and both built TPKs |
| [tools/make-icon.py](tools/make-icon.py) | Rebuilds the icon from [design/icon-reference.png](../design/icon-reference.png) |
| [CHANGELOG.md](../CHANGELOG.md) | The public release notes; the round-by-round build log stays local and out of Git |

`src/vetro-cve.elf`, `src/vetro-physprobe.elf` and `src/vetro-winner.elf` are prebuilt ARM payloads
committed as build inputs; `app/native/dotnet1720` and `app/native/libsystemd-shared-244.so` are
copied into the package from the app, which ships the same two files to the same TVs.

## Build

Needs the .NET SDK and the Tizen .NET framework DLLs the project compiles against. Point
`VETRO_TIZEN_FRAMEWORK` at them (a TV dump has them under `/usr/share/dotnet.tizen/framework`),
or keep a copy in `companion/tizen-framework`.

```sh
cd companion
VETRO_TIZEN_FRAMEWORK=/path/to/dotnet.tizen/framework python3 package.py
```

Output, none of it in Git:

| File | What it is |
| --- | --- |
| `dist/VetroPhysmapPersist-<version>.tpk` | Install package: app, `org.vetro.physmap.svc` service, payloads |
| `dist/VetroPhysmapPersistRestore-<version>.tpk` | Local recovery only: the app built with `RESTORE`; exclude from preview ZIPs and Apps2Samsung |

## Check

```sh
python3 verify.py                 # sources + both TPKs from dist/
python3 verify.py --sources-only  # what CI runs: no Tizen framework, no TPKs
```

The suite is the package's own record of what each round asserted, from the hook marker and the
app ids up to the address arithmetic in the physmap walk. A version bump touches
[src/tizen-manifest.xml](src/tizen-manifest.xml), [src/tizen-manifest-restore.xml](src/tizen-manifest-restore.xml),
the version strings in [verify.py](verify.py), and the hook marker the installed hook is checked
against — the version is not cosmetic here.

## In the app

`rooting/service/platform.js` picks this package as the root backend for the firmware families that
carry one; `app/service/dashboard.js` tells the owner to search for and download Vetro Root Companion
from Apps2Samsung. Neither file builds it: only the install TPK may go into preview ZIPs, the
Apps2Samsung catalog or, with explicit owner approval for that release, a GitHub release.
Both built packages stay out of Git and Restore is never distributed, as the
[release checklist](../docs/RELEASING.md) says.

## What is proven

Live on 1722 TVs (T-KSU2E, T-X22UD) and monitors through the `physmap` backend: the credential
patch, the boot hook and the agent connecting as uid 0. The UEP disarm reports the word it wrote
and read back; no TV has yet shown unsigned code running after it, so treat that line as a claim
about the word, not proof about execution. No 1740 build is in the field yet.
