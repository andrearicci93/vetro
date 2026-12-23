'use strict';
// Start Vetro again when it stops (Quick settings, Experimental, off by default).
//
// The TV's own auto-restart does not always bring the service back: an S95B (Tizen 6.5) with onboot and autorestart both true stayed
// without it, with the TV on, until the Vetro app was opened. The service cannot start itself, so with this switch on a small shell loop
// runs beside it as a systemd unit of its own (as the launcher does, see dock.js): it survives the end of the service, of
// wrt-service and of the root agent. The TV refuses unsigned script files, so the loop is passed inline, as in updater.js.
//
// Once a minute it looks in /proc/net/tcp for a listener on Vetro's port (shell builtins only, no process and no request). When there
// is none twice in a row it starts vetrotvapp.svc alone, never the app with its screen. A launcher process left behind without a service
// is ended first (the -k / -s pair of updater.js), because starting an app the TV thinks is running does nothing.
//
// It waits 5 minutes after a try, then 10, 20, 40 and 60, and stops trying after MAX_TRIES. A run of CALM_ROUNDS (10 minutes) counts as
// a start that worked and clears both the count and the wait. So a service that ends again and again after a useful run is started
// every time (the S95B: after about 22, 25 and 45 minutes), and one that ends within a few minutes of each start is given up on. It
// does nothing while an update waits for its confirmation (the updater's watchdog has that time), and it ends by itself when the
// switch is off, when Vetro is uninstalled or its service disabled, or when the TV is shutting down. The unit is transient: a restart
// of the TV removes it, and Vetro starts it again while the switch is on.
//
// Tested with a real shell and fake TV commands; not tried on a TV.
var fs = require('fs');
var atomicFile = require('./atomic-file.js');

var FILE = '/opt/usr/home/owner/share/vetro-service-keeper.json';
var UPDATE_DIR = '/opt/usr/home/owner/share/vetro-update';
var COUNT_FILE = '/tmp/vetro-service-keeper';
var UNIT = 'vetro-service-keeper';
var APP_ID = 'vetrotvapp.svc';
var DB = '/opt/dbspace/.pkgmgr_parser.db';
var CHECK_MS = 10 * 60000;
var MAX_TRIES = 6, CALM_ROUNDS = 10, UPDATE_ROUNDS = 6;
var PATH_RE = /^\/[A-Za-z0-9_.\/-]+$/;

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }

// The loop. Every value is a constant or a checked number or path. The braces make the shell read all of it before it runs any, since
// it comes in on standard input. round, settle and proc are for the tests.
function loop(o) {
    var paths = [o.file, o.updateDir, o.countFile, o.proc || '/proc'];
    if (!paths.every(function (p) { return PATH_RE.test(p); })) throw new Error('Unsafe path');
    if (!(o.port >= 1 && o.port <= 65535)) throw new Error('Invalid port');
    var hex = ('0000' + Number(o.port).toString(16).toUpperCase()).slice(-4);
    return ['{',
        'chosen() { l=; read -r l < ' + paths[0] + ' || [ -n "$l" ] || return 1; case "$l" in *\'"on":true\'*) return 0 ;; esac; return 1; }',
        'up() { for f in ' + paths[3] + '/net/tcp ' + paths[3] + '/net/tcp6; do [ -r $f ] || continue; while read -r n a r s x; do case "$s $a" in "0A "*:' + hex + ') return 0 ;; esac; done < $f; done; return 1; }',
        'runs() { app_launcher -S 2>/dev/null </dev/null | grep -q "' + APP_ID + ' ("; }',
        'gone=0; calm=0; tries=0; wait=0; held=0; starts=0',
        'while sleep ' + (o.round || 60) + ' </dev/null; do',
        '  chosen || exit 0',
        '  [ $wait -gt 0 ] && wait=$((wait-1))',
        '  if up; then gone=0; held=0; calm=$((calm+1)); [ $calm -ge ' + CALM_ROUNDS + ' ] && { tries=0; wait=0; }; continue; fi',
        '  calm=0; gone=$((gone+1)); [ $gone -ge 2 ] || continue',
        '  if [ -f ' + paths[1] + '/pending.json ] && [ $held -lt ' + UPDATE_ROUNDS + ' ]; then held=$((held+1)); continue; fi',
        '  [ $wait -eq 0 ] && [ $tries -lt ' + MAX_TRIES + ' ] || continue',
        '  [ "$(systemctl is-system-running 2>/dev/null </dev/null)" = stopping ] && exit 0',
        // An empty answer is a database that is busy: the next round asks again.
        '  k=$(sqlite3 -readonly -cmd ".timeout 5000" ' + DB + ' "SELECT count(*) FROM package_app_info WHERE app_id=\'' + APP_ID + '\' AND ifnull(app_disable,\'false\')!=\'true\';" 2>/dev/null </dev/null)',
        '  case "$k" in 0) exit 0 ;; 1) ;; *) continue ;; esac',
        '  tries=$((tries+1)); starts=$((starts+1))',
        '  case $tries in 1) wait=5 ;; 2) wait=10 ;; 3) wait=20 ;; 4) wait=40 ;; *) wait=60 ;; esac',
        '  if runs; then app_launcher -k ' + APP_ID + ' >/dev/null 2>&1 </dev/null; sleep ' + (o.settle || 8) + ' </dev/null; fi',
        '  runs || app_launcher -s ' + APP_ID + ' >/dev/null 2>&1 </dev/null',
        '  echo $starts > ' + paths[2],
        'done',
        '}'].join('\n');
}

var ACTIVE = 'systemctl is-active ' + UNIT + '.service 2>/dev/null';
// One line out: K|<state of the unit>|<starts since the TV started>.
var REPORT = 'n=; [ -r COUNT ] && read -r n < COUNT; echo "K|$(' + ACTIVE + ')|$n"\ntrue';

function ServiceKeeper(deps) {
    this.execute = deps.execute;
    this.port = deps.port;
    this.file = deps.file || FILE;
    this.updateDir = deps.updateDir || UPDATE_DIR;
    this.countFile = deps.countFile || COUNT_FILE;
    this.busy = false;
}

ServiceKeeper.prototype.chosen = function () {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')).on === true; } catch (e) { return false; }
};
ServiceKeeper.prototype.loopText = function () {
    return loop({file: this.file, updateDir: this.updateDir, countFile: this.countFile, port: this.port});
};
ServiceKeeper.prototype.readScript = function () { return REPORT.split('COUNT').join(this.countFile); };
// No $ in the unit's command line: systemd would expand it.
ServiceKeeper.prototype.startScript = function () {
    return 'if [ "$(' + ACTIVE + ')" != active ]; then\n' +
        '  systemctl reset-failed ' + UNIT + '.service >/dev/null 2>&1\n' +
        '  systemd-run --unit=' + UNIT + ' --collect -p Nice=10 -p StandardOutput=null -p StandardError=null /bin/sh -c "' + wrap(this.loopText()) + '" >/dev/null 2>&1\n' +
        'fi\n' + this.readScript();
};
ServiceKeeper.prototype.stopScript = function () {
    return 'systemctl stop ' + UNIT + '.service >/dev/null 2>&1\nrm -f ' + this.countFile + '\n' + this.readScript();
};

ServiceKeeper.prototype.run = function (script) {
    return this.execute(wrap(script), 15000).then(function (r) {
        var m = r && !r.exit_code && !r.timed_out && /^K\|([a-z-]*)\|(\d*)$/m.exec(String(r.stdout || ''));
        if (!m) throw new Error('The TV did not answer');
        return {running: m[1] === 'active', starts: m[2] === '' ? 0 : Number(m[2])};
    });
};
ServiceKeeper.prototype.status = function (got) {
    var on = this.chosen();
    return {status: on ? (got.running ? 'on' : 'partial') : (got.running ? 'partial' : 'off'), chosen: on, running: got.running, starts: got.starts};
};
ServiceKeeper.prototype.read = function () {
    var self = this;
    return this.run(this.readScript()).then(function (got) { return self.status(got); });
};
// The choice is saved first: the loop reads it every round, so off holds even when the TV does not answer.
ServiceKeeper.prototype.apply = function (on) {
    var self = this;
    return Promise.resolve().then(function () {
        try { atomicFile.write(fs, self.file, JSON.stringify({on: on === true})); }
        catch (e) { throw new Error('The setting could not be saved: ' + e.message); }
        return self.run(on === true ? self.startScript() : self.stopScript());
    }).then(function (got) { return self.status(got); });
};
// At every start of Vetro and every CHECK_MS, only while chosen: a unit that is there is left alone. Never rejects.
ServiceKeeper.prototype.tick = function () {
    var self = this;
    if (this.busy || !this.chosen()) return Promise.resolve(null);
    this.busy = true;
    return Promise.resolve().then(function () { return self.run(self.startScript()); }).then(function (got) { return self.status(got); })
        .catch(function () { return null; }).then(function (r) { self.busy = false; return r; });
};

module.exports = {ServiceKeeper: ServiceKeeper, loop: loop, wrap: wrap, FILE: FILE, UNIT: UNIT, CHECK_MS: CHECK_MS, MAX_TRIES: MAX_TRIES};
