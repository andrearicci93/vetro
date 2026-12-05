# Updating Vetro without reinstalling

[Back to Vetro](../../README.md)

Vetro can update itself from **Quick settings → General → Software update**. You press **Check for update**; the dashboard (in your browser) asks GitHub for the newest signed update, and **Update** sends it to the TV.

The **Update Vetro** tile on the TV screen does the same without a browser. The TV page cannot reach GitHub (its package only allows the service's own address), so there the service itself downloads `update-index.json` and the bundle over HTTPS and passes them to the same updater: the signature and file hashes are checked exactly as for an update sent from the dashboard, and the bundle is limited to 8 MiB. This path has not been tried on a TV yet; if the TV's certificates do not let the service reach GitHub, the tile says so and the dashboard keeps working. No computer has to be connected to the TV, and **Host PC IP** stays at `127.0.0.1`.

This is a file swap done with the root agent, not a new install. It cannot change what the package declares in `config.xml` (privileges, service flags). When a version does, Vetro says so and you install it once more with Apps2Samsung.

## Which versions can update

The TV runs the updater of the version it is on. That updater writes the whole swap as one shell script for the root agent, which takes at most 64 KiB.

- **0.7.0 and later** update from here. The 0.7.0 updater's script takes about 1 KB for each file that differs, so about 60 files may differ from 0.7.0, whichever release changed them (a TV left on 0.7.0 goes straight to the newest update); `rooting/release.cjs` refuses a bundle that a TV on 0.7.0 could not apply. From 0.7.1 the script lists the files once and loops over them, about 150 bytes per file, so an update can replace the whole package.
- **0.5.0** cannot take 0.7.1 or a later version: **Check for update** answers *Path not allowed in an update: payload/net6/…* and nothing on the TV changes. Install the new version with Apps2Samsung. (Since 0.7.1 updates carry `payload/net6`, which the 0.5.0 updater refuses; without it, a 0.5.0 would accept the update and then fail at the root agent half way.)
- **Versions before 0.5.0** have no updater: install with Apps2Samsung.

## What an update covers

Everything Vetro ships except `config.xml`: the service and dashboard (`service/`), the **launcher** (`native/dock/`: the program and its pictures), `native/TvState.dll`, the root helpers (`payload/`, picked up when the service starts again), `index.html` and the icon. Plugins and settings live outside the package and stay.

The version the TV has on record for Vetro (the package manager's `package_version` and the web app registry's `version`, which TV-Store, Apps2Samsung and Samsung's Apps menu read) would stay at the installed one, because `config.xml` is not replaced. `registry-version.js` writes the running version into both rows each time the service starts with the root agent connected, so the number is right after an update, after Go back and after a watchdog rollback. It is skipped while an update waits for its confirmation, never creates a row, and its last result is `registry` in `GET /update`.

The launcher is a separate program that keeps running the old version when the service restarts, so an update that changed its files restarts it: if the launcher is on, the new version starts it again and only then confirms itself. If the launcher will not start, the update is not confirmed and the watchdog puts back all the files, the launcher's included, and stops the new launcher so the old one starts again. A launcher that is off is simply updated for the next time you turn it on.

## How it stays safe

- **Signed.** An update is a text file whose manifest is signed (RSA-SHA256) with the maintainer's offline key. The public key is part of the package (`app/service/update-key.js`). The TV refuses anything else, wherever it came from. A hacked GitHub account alone cannot push code to your TV.
- **Checked twice.** The service verifies the signature and every file's SHA-256 against the manifest. The root script checks each staged file again just before copying it.
- **Limited.** Only `service/*.js`, `native/`, `payload/`, `index.html` and `icon.png` can be replaced. Paths with `..` are refused.
- **Reversible.** The files being replaced are saved first. If the new version has not confirmed itself within 4 minutes (it does so once the root agent has connected), a watchdog started by the update puts the old files back and restarts. **Go back to the previous version** does the same by hand.
- **Your settings stay.** The dashboard port chosen at install time is kept; rules, DNS and plugin settings live outside the package.
- **Nothing runs by itself, unless you ask for notices.** By default nothing contacts GitHub unless you press the button. **Quick settings → Developer settings → Update notices** is a switch (off by default, saved in that browser) that makes the dashboard look for a new Vetro update and for newer plugin versions as the page opens, and every six hours while it stays open. A dot then appears on Quick settings or Vetro Shards. Nothing is downloaded to the TV or installed: you still press **Update** yourself. The check is made by the browser, so it only happens while the dashboard is open.

## Publishing a release (maintainer)

```sh
# once: make the key pair, keep update-private.pem offline, paste the public key into app/service/update-key.js
node rooting/release.cjs keygen ~/vetro-keys

# per release: bump the version in app/config.xml, app/package.json and app/service/build-info.js, then
VETRO_UPDATE_KEY=~/vetro-keys/update-private.pem node rooting/release.cjs build /tmp/vetro-update
```

This writes `vetro-update-<version>.json` (about 1.4 MB) and `update-index.json`. Publish both in the folder the dashboard reads (`VETRO_UPDATE_SOURCE`, default the `updates` branch of the repository on `raw.githubusercontent.com`, which allows browser downloads). Raise `shell` in `app/service/build-info.js` only when `config.xml` changes something a file swap cannot (privileges, service flags). The `version` attribute changes every release and stays behind on the TV after an update, so it does not count; raising `shell` for it makes every TV on the previous version reinstall instead of update. Installs built from the `v0.7.1` tag (commit `24cbee6`, which Apps2Samsung built until 27 Nov 2026) report `shell` 2 although `config.xml` is the same as at 1: the next real `config.xml` change has to raise `shell` to 3, not 2. A service flag Vetro can set from the running service does not need that: `allow.bgservice` (0.7.3) is added to the package registry by `service-metadata.js` once the root agent is connected, so `shell` stays 1 and every TV keeps updating in the app.

An installed Vetro can take updates only if its package already contained the key: the first release with this feature has to be installed the usual way.

## Measured on the Q80A (2026-10-30, firmware 2310.0, Node 12.4)

- `sha256sum`, `curl` (7.68, OpenSSL 1.1.1w, certificates verified), `setsid`, `nohup`, `base64` and `cp`/`mv` exist. `wget` does not. `curl` reaches `raw.githubusercontent.com`, `api.github.com` and `github.com` from the TV in 0.2 to 0.8 s, so a download made by the TV itself is possible.
- The install folder `/opt/usr/apps/vetrotvapp/res/wgt` is owned by `tizenglobalapp` and writable by the root agent only (the service runs as `owner`). It is on a read-write filesystem. Copy, `chmod` and `mv -f` over an existing file work.
- `app_launcher -k vetrotvapp.svc` is enough to restart the service: a new process was up and answering in about 3 s, and the root agent was connected again right after.
- That holds where the service is a process of its own (the Q80A, Tizen 6.0). On Tizen 6.5 to 9 the service runs inside Samsung's shared `wrt-service` process (the `vetrotvapp.svc` process there is a stub of about 5 MB, in every public diagnostic), and `app_launcher -k` / `-s` only stop and start it inside that process, which keeps the code it loaded ([#296](https://github.com/andrearicci93/vetro/issues/296)). Since 0.7.1 the service writes its pid to `service.pid` in the update folder at every start, and the restart ends that process when it is a `wrt-service`, then starts the service. This path is checked by tests only: no Tizen 6.5 or later TV has run it yet.
- **The TV refuses to run a shell script file that is not signed** (`[uep][bash] the file is NOT signed!!`), also with `sh file`; `sh -c "<text>"` works. The updater therefore never writes a script and runs it: the watchdog and the restart are passed inline, as base64 (`updater.js`, `detached()`). This was found on the TV; a first version wrote the watchdog to `/tmp` and would have failed.
- `printf '%s\n'` printed a literal `\n` through the root agent; the updater uses `echo`.
- The generated apply script was run on the TV's own shell against a throw-away folder in `/tmp`: hashes checked, files replaced, a new file added, old ones backed up, and with no confirmation the inline watchdog put everything back and restarted.
- Replaced `.js` files do run: the installed service was started from files swapped by hand after the install (dashboard.js, build-info.js, ...), so the UEP does not block `require`d files.

## End-to-end test on the Q80A (2026-10-30)

Run against the real installation, with a throw-away test key (the TV was put back byte for byte afterwards).

1. **First swap** (0.4.0 to 0.4.1, five files, driven from a computer because the installed version had no updater): the service came back in the new version, the root agent reconnected, the version confirmed itself and the watchdog stood down.
2. **Update through the TV's own `/update` endpoints** (0.4.1 to 0.4.2, a `.js` and a `.dll`): a wrong SHA-256 and a tampered file were refused, the signed bundle (1.37 MB) was accepted and applied, the service was back in about 20 seconds with `last.state = updated`. The modified `TvState.dll` ran normally.
3. **An update that cannot start** (0.4.3 with a syntax error in `main.js`): Vetro was down from 16:50:03; the watchdog restored the previous files and restarted the service at about 16:53:57 (3 min 54 s), the dashboard reported `last.state = rolled-back`, and the broken file was gone.

Found while testing: a failed hash check stops the script before anything is replaced (fail closed); `/exec` accepts bodies up to 64 KiB only; a process search by text (`pkill -f`) also matches the script that runs it.

## Still not measured

- **A reboot after a swap.** The swapped files on the test TV all date from after its last boot, and the test did not restart the whole TV.
- **Replacing a `.dll` in `payload/`** (the root helpers). `native/TvState.dll` was replaced and ran; the root chain was not touched.
- The dashboard buttons themselves (the flow above was driven by script) and the real release key.
- The dashboard downloading from GitHub in a browser (CORS on the chosen source).
