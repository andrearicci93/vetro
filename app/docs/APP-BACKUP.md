# App data backups

**Quick settings → General → App data** saves what one app keeps on the TV (sign-in, settings, playlists) and puts it back later. It needs root. The Settings file is something else: it holds Vetro's own choices.

- One app at a time, and only apps Vetro may uninstall. System apps, protected apps and Vetro itself are refused. There is no way to restore every app at once.
- Only `<package>/data` is saved, without web caches and links. The installed program is never saved or replaced.
- The app is closed first. A restore replaces the app's data; it does not mix old and new files.
- Before a restore, the current data is saved as a backup marked "before a restore".

## What a restore checks

Nothing in the archive is trusted. Each member must be a plain file or a directory under that app's `data/`; otherwise the restore is refused before the app's data is touched. The archive is unpacked beside the data, gets the owner and the Smack label of the app's data directory, and is then exchanged with the current data by renames. If the exchange fails, the current data is put back. If the TV loses power during the exchange, restore the "before a restore" backup.

## Files and API

Backups are in `/home/owner/share/vetro-backups` on the TV, readable only by the TV's `owner` user. They can hold account access: do not publish them. They are never uploaded, and stay until deleted.

- `GET /app-backup` lists the apps and the backups.
- `POST /app-backup` with `{"action":"create","packageId":"…"}`, `{"action":"restore","name":"…"}` or `{"action":"remove","name":"…"}`.
- `GET /app-backup/download?name=…` downloads one backup.
