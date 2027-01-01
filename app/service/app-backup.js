'use strict';
// Backup of one app's own data (sign-in, settings, playlists), to put back after the app was reinstalled or broke.
//
// - One app at a time, and only the apps Vetro may uninstall (component-actions.js): not system, not protected, not Vetro. There is
//   no "restore everything": one bad archive must never reach more than the app it was made from.
// - Only <package>/data, never the installed program: an old archive cannot bring old code back.
// - A restore trusts nothing in the archive. Every member must be a plain file or a directory under <package>/data/, or the archive is
//   refused before anything is written. It is unpacked beside the data, gets the owner and the Smack label the data directory has on
//   this TV, and is exchanged with the current data by renames; a failed exchange puts the current data back.
// - The current data is saved first, as an ordinary backup marked "undo".
// Plain ES5, like every module the TV loads.
var actions = require('./component-actions.js');
var path = require('path');

var ROOT = '/home/owner/share/vetro-backups', APPS = '/opt/usr/home/owner/apps_rw';
var PACKAGE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
var NAME_RE = /^(\d{13})-([A-Za-z0-9][A-Za-z0-9_.-]{0,119})\.(saved|undo)\.tar\.gz$/;
var APP_ID_RE = /^[A-Za-z0-9_.-]{1,180}$/;
var LINE_RE = /^(\d+) (.+)$/;
var LONG = 120000, SHORT = 30000;       // LONG is the most the root agent accepts
var CACHES = ['Cache', 'Code Cache', 'GPUCache'];

function sq(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function refuse(message, statusCode) { var e = new Error(message); e.statusCode = statusCode || 400; return e; }
function parseName(name) {
    var m = typeof name === 'string' ? NAME_RE.exec(name) : null;
    if (!m || m[2].indexOf('..') >= 0) throw refuse('Invalid backup name');
    return {name: name, createdAt: Number(m[1]), packageId: m[2], kind: m[3]};
}

// opts: execute(cmd, timeoutMs), inventory(force) and, for tests, root, apps, smack and now.
function AppBackup(opts) {
    this.execute = opts.execute;
    this.inventory = opts.inventory;
    this.root = opts.root || ROOT;
    this.apps = opts.apps || APPS;
    this.smack = opts.smack || '/sys/fs/smackfs';
    this.now = opts.now || Date.now;
}

AppBackup.prototype.run = function (lines, timeoutMs) {
    return this.execute(lines.join('\n'), timeoutMs).then(function (r) {
        if (r.timed_out) throw new Error('The TV took too long; read the list again before another try');
        if (r.exit_code !== 0) throw new Error(String(r.stderr || '').trim().split('\n').pop().slice(0, 300) || 'The TV refused the command');
        return String(r.stdout || '');
    });
};

// What can be backed up on this TV: [{packageId, name, appIds}].
AppBackup.prototype.candidates = function (rows) {
    var byPackage = {}, order = [];
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
        if (!row || !PACKAGE_RE.test(row.packageId || '') || row.packageId.indexOf('..') >= 0 || !APP_ID_RE.test(row.appId || '')) return;
        if (!Object.prototype.hasOwnProperty.call(byPackage, row.packageId)) { byPackage[row.packageId] = []; order.push(row.packageId); }
        byPackage[row.packageId].push(row);
    });
    return order.filter(function (id) {
        return byPackage[id].every(function (row) { return actions.availability(row, rows, []).uninstall.allowed; });
    }).map(function (id) {
        var shown = byPackage[id].filter(function (row) { return row.show === true; })[0] || byPackage[id][0];
        return {packageId: id, name: shown.name || shown.appId, appIds: byPackage[id].map(function (row) { return row.appId; })};
    }).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
};

AppBackup.prototype.find = function (packageId) {
    var self = this;
    return this.inventory(true).then(function (d) {
        if (d.registryError) throw refuse('The TV’s app list could not be read', 503);
        var app = self.candidates(d.apps).filter(function (a) { return a.packageId === packageId; })[0];
        if (!app) throw refuse('This app is not installed, or is not one Vetro may change');
        return app;
    });
};

AppBackup.prototype.list = function () {
    var self = this, root = this.root;
    return this.inventory(false).then(function (d) {
        if (d.registryError) throw refuse('The TV’s app list could not be read', 503);
        return self.run(['cd ' + sq(root) + ' 2>/dev/null || exit 0', 'for f in *.tar.gz; do [ -f "$f" ] && [ ! -L "$f" ] && stat -c "%s %n" "$f"; done', 'exit 0'], SHORT).then(function (out) {
            var backups = [];
            out.split('\n').forEach(function (line) {
                var m = LINE_RE.exec(line), b;
                if (!m) return;
                try { b = parseName(m[2]); } catch (e) { return; }      // not one of ours
                b.size = Number(m[1]); backups.push(b);
            });
            backups.sort(function (a, b) { return b.createdAt - a.createdAt; });
            return {apps: self.candidates(d.apps).map(function (a) { return {packageId: a.packageId, name: a.name}; }), backups: backups};
        });
    });
};

// Start of every script that touches an app's data. A link in place of a directory would lead root somewhere else.
AppBackup.prototype.head = function (packageId) {
    return ['fail() { echo "$1" >&2; exit 1; }', 'ROOT=' + sq(this.root), 'APPS=' + sq(this.apps), 'PKG=' + sq(packageId),
        'P="$APPS/$PKG"; D="$P/data"; W="$P/.vetro-restore"',
        '[ -d "$P" ] && [ ! -L "$P" ] && [ -d "$D" ] && [ ! -L "$D" ] || fail "This app has no data directory"',
        'OWN=$(stat -c %u:%g "$D") && [ -n "$OWN" ] || fail "The owner of the app data could not be read"'];
};

// A database copied or replaced under a running app would be damaged.
function stopApp(appIds) {
    return ['running() { app_launcher -S 2>/dev/null | awk -v id="$1" \'$1 == id {f=1} END {exit !f}\'; }',
        'for id in ' + appIds.map(sq).join(' ') + '; do running "$id" || continue; app_launcher -t "$id" >/dev/null 2>&1; n=0',
        'while running "$id"; do n=$((n+1)); [ $n -le 10 ] || fail "The app is still running; close it and try again"; sleep 0.5; done; done'];
}

AppBackup.prototype.save = function (app, kind) {
    var name = this.now() + '-' + app.packageId + '.' + kind + '.tar.gz';
    var skip = CACHES.map(function (c) { return '-name ' + sq(c); }).join(' -o ');
    return this.run(this.head(app.packageId).concat(stopApp(app.appIds), [
        'umask 077; [ ! -L "$ROOT" ] && mkdir -p "$ROOT" && chmod 700 "$ROOT" && chown "$OWN" "$ROOT" || fail "The backup directory could not be made"',
        'NEED=$(du -sk "$D" | cut -f1); FREE=$(df -Pk "$ROOT" | awk \'NR==2 {print $4}\')',
        '[ "$FREE" -gt $((NEED + 51200)) ] || fail "Not enough free space on the TV"',
        'F="$ROOT/"' + sq(name) + '; trap \'rm -f "$F.list" "$F.part"\' EXIT',
        'cd "$APPS" && find "$PKG/data" -type d \\( ' + skip + ' \\) -prune -o \\( -type f -o -type d \\) -print0 > "$F.list" || fail "The app data could not be listed"',
        'tar --null --no-recursion --hard-dereference -T "$F.list" -czf "$F.part" || fail "The app data could not be saved"',
        'chown "$OWN" "$F.part" && mv "$F.part" "$F" || fail "The backup could not be kept"'
    ]), LONG).then(function () { return parseName(name); });
};

AppBackup.prototype.create = function (packageId) {
    var self = this;
    return this.find(packageId).then(function (app) { return self.save(app, 'saved'); }).then(function (b) { return {ok: true, backup: b}; });
};

AppBackup.prototype.restore = function (name) {
    var self = this, wanted, app, undo;
    try { wanted = parseName(name); } catch (e) { return Promise.reject(e); }
    return this.find(wanted.packageId).then(function (found) {
        app = found;
        // 1. Check the whole archive, then unpack it beside the data. Nothing the app uses is touched.
        return self.run(self.head(app.packageId).concat([
            'F="$ROOT/"' + sq(name) + '; [ -f "$F" ] && [ ! -L "$F" ] || fail "Backup not found"',
            // Names come from the plain listing, types from the verbose one, whose names could be mistaken for its other columns.
            'rm -rf "$W" && mkdir -m 700 "$W" || fail "No room to unpack the backup"', 'OK=; trap \'[ -n "$OK" ] || rm -rf "$W"\' EXIT',
            'tar -tzf "$F" > "$W/names" && tar -tvzf "$F" > "$W/types" || fail "The backup is damaged"',
            'awk -v p="$PKG/data/" \'index($0, p) != 1 || ("/" $0 "/") ~ /\\/\\.\\.\\// {bad=1} END {exit bad || NR == 0}\' "$W/names" || fail "The backup holds files outside this app; nothing was changed"',
            'awk \'!/^[-d]/ {bad=1} END {exit bad || NR == 0}\' "$W/types" || fail "The backup holds links or special files; nothing was changed"',
            '[ "$(wc -l < "$W/names")" = "$(wc -l < "$W/types")" ] || fail "The backup is damaged"',
            'NEED=$(gzip -dc "$F" | wc -c); FREE=$(df -Pk "$P" | awk \'NR==2 {print $4}\')',
            '[ "$FREE" -gt $((NEED / 1024 + 51200)) ] || fail "Not enough free space on the TV"',
            'umask 0; mkdir -m 700 "$W/new" "$W/old" && tar -xzf "$F" -C "$W/new" --no-same-owner --no-same-permissions || fail "The backup could not be unpacked"',
            'N="$W/new/$PKG/data"; [ -d "$N" ] || fail "The backup is empty"',
            '[ -z "$(find "$W/new" ! -type f ! -type d | head -n 1)" ] || fail "The backup holds links or special files; nothing was changed"',
            'chown -R "$OWN" "$N" || fail "The owner could not be set; nothing was changed"',
            // Without the app's own label its files would be there and the app could not open them.
            'if [ -d ' + sq(self.smack) + ' ]; then L=$(chsmack "$D" 2>/dev/null | sed -n \'s/.* access="\\([^"]*\\)".*/\\1/p\'); [ -n "$L" ] && find "$N" -exec chsmack -a "$L" {} + || fail "The app’s access label could not be set; nothing was changed"; fi',
            'OK=1'
        ]), LONG);
    }).then(function () {
        // 2. Keep what the app has now.
        return self.save(app, 'undo');
    }).then(function (b) {
        undo = b;
        // 3. Exchange the contents; the data directory itself stays, with its own rights and label.
        return self.run(self.head(app.packageId).concat('trap \'rm -rf "$W"\' EXIT', stopApp(app.appIds), [
            'N="$W/new/$PKG/data"; [ -d "$N" ] && [ -d "$W/old" ] || fail "The unpacked backup is gone; nothing was changed"',
            'move() { for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; mv "$f" "$2"/ || return 1; done; }',
            'trap - EXIT',
            // Not everything left: what is still in place is the app's own data, so only bring the rest back.
            'if ! move "$D" "$W/old"; then move "$W/old" "$D" && rm -rf "$W" && fail "The app data could not be moved; the app has its data back"',
            'elif move "$N" "$D"; then rm -rf "$W"; exit 0',
            'else mkdir "$W/failed" && move "$D" "$W/failed" && move "$W/old" "$D" && rm -rf "$W" && fail "The restore failed; the app has its data back"; fi',
            'fail "The restore failed half way; restore the undo backup"'
        ]), SHORT);
    }).then(function () { return {ok: true, restored: wanted, undo: undo}; }, function (e) {
        // Before the exchange there is nothing to keep in the work directory; during it, the script above has decided.
        if (undo || !app) throw e;
        return self.run(['rm -rf ' + sq(self.apps + '/' + app.packageId + '/.vetro-restore')], SHORT).catch(function () {}).then(function () { throw e; });
    });
};

AppBackup.prototype.remove = function (name) {
    try { parseName(name); } catch (e) { return Promise.reject(e); }
    return this.run(['[ -f ' + sq(this.root + '/' + name) + ' ] || { echo "Backup not found" >&2; exit 1; }', 'rm -f ' + sq(this.root + '/' + name)], SHORT)
        .then(function () { return {ok: true, removed: name}; });
};

AppBackup.prototype.file = function (name) { return path.posix.join(this.root, parseName(name).name); };

module.exports = {AppBackup: AppBackup, parseName: parseName};
