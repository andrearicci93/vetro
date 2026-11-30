'use strict';
// The version the TV has on record for Vetro itself.
//
// A self-update (updater.js) swaps files with the root agent and never installs a package, so config.xml, the package
// manager's row (package_info.package_version in .pkgmgr_parser.db) and the web app registry's row (widgetinfo.version in
// .webappservice.db) keep the version of the install. Apps2Samsung's TV-Store, Samsung's own Apps menu and `pkgcmd -l` read
// those rows, so after an update from inside Vetro they still said the old version and offered an update that was
// already installed.
//
// sync() writes the running version into both rows. It runs at every start once the root agent is connected, not only after an
// update: that also puts the right number back after a Go back or a watchdog rollback, and repairs a TV that was already out of
// step. It changes nothing when the rows already match, never touches a row that does not exist, and never fails the caller.
// Written for Node 4: promise chains, no arrow functions.

var PKG_DB = '/opt/dbspace/.pkgmgr_parser.db';
var WAS_DB = '/opt/dbspace/.webappservice.db';
var PACKAGE = 'vetrotvapp';
var VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
var PATH_RE = /^\/[A-Za-z0-9_.\/-]{1,200}$/;

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }

// `version` is checked against VERSION_RE and the paths against PATH_RE, so nothing in the text can close a quote.
function script(version, pkgDb, wasDb) {
    var q = "'" + version + "'", p = "'" + PACKAGE + "'";
    var read = function (db, sql) { return '$(sqlite3 -readonly ' + db + ' "' + sql + '" 2>/dev/null)'; };
    var set = function (db, sql) { return 'sqlite3 -bail -cmd ".timeout 5000" ' + db + ' "' + sql + '" 2>/dev/null'; };
    var pkgGet = "SELECT package_version FROM package_info WHERE package=" + p + ";";
    var wasGet = "SELECT version FROM widgetinfo WHERE pkgname=" + p + ";";
    return [
        'P=' + pkgDb, 'W=' + wasDb, 'V=' + q,
        'a=' + read('"$P"', pkgGet), 'b=' + read('"$W"', wasGet),
        'echo "BEFORE|$a|$b"',
        // A row that is missing (nothing printed) is left alone: this is not the place to register a package.
        '[ -z "$a" ] || [ "$a" = "$V" ] || ' + set('"$P"', "UPDATE package_info SET package_version=" + q + " WHERE package=" + p + ";") + ' || echo "pkgmgr write failed"',
        '[ -z "$b" ] || [ "$b" = "$V" ] || ' + set('"$W"', "UPDATE widgetinfo SET version=" + q + " WHERE pkgname=" + p + ";") + ' || echo "registry write failed"',
        'a=' + read('"$P"', pkgGet), 'b=' + read('"$W"', wasGet),
        'echo "AFTER|$a|$b"'
    ].join('\n') + '\n';
}

function parse(text) {
    var out = {before: null, after: null};
    String(text || '').split('\n').forEach(function (l) {
        var m = /^(BEFORE|AFTER)\|([^|]*)\|([^|]*)$/.exec(l.trim());
        if (m) out[m[1].toLowerCase()] = {pkgmgr: m[2] || null, registry: m[3] || null};
    });
    return out;
}

// Resolves with {ok, version, changed, before, after, error?}. `ok` means every row that exists now says `version`.
function sync(execute, version, options) {
    options = options || {};
    var pkgDb = options.pkgDb || PKG_DB, wasDb = options.wasDb || WAS_DB;
    if (typeof execute !== 'function' || !VERSION_RE.test(String(version || '')) || !PATH_RE.test(pkgDb) || !PATH_RE.test(wasDb)) {
        return Promise.resolve({ok: false, version: version || null, error: 'invalid input'});
    }
    return Promise.resolve().then(function () {
        return execute(wrap(script(version, pkgDb, wasDb)), 15000);
    }).then(function (r) {
        if (!r || r.timed_out || r.exit_code) return {ok: false, version: version, error: 'the root shell failed' + (r && r.stderr ? ': ' + String(r.stderr).trim().slice(0, 120) : '')};
        var p = parse(r.stdout);
        if (!p.before || !p.after) return {ok: false, version: version, error: 'no answer from the registry'};
        var rows = [p.after.pkgmgr, p.after.registry].filter(function (v) { return v !== null; });
        var ok = rows.length > 0 && rows.every(function (v) { return v === version; });
        var changed = p.before.pkgmgr !== p.after.pkgmgr || p.before.registry !== p.after.registry;
        var res = {ok: ok, version: version, changed: changed, before: p.before, after: p.after};
        if (!ok) res.error = rows.length ? 'a row still says another version' : 'Vetro is not in the registry';
        return res;
    }, function (e) { return {ok: false, version: version, error: e && e.message || String(e)}; });
}

module.exports = {sync: sync, script: script, parse: parse, PKG_DB: PKG_DB, WAS_DB: WAS_DB, PACKAGE: PACKAGE};
