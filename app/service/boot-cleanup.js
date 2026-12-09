'use strict';
// Close apps at boot (Quick settings, Experimental).
//
// The TV loads some apps in the background at startup — Netflix among them — even though their start-at-boot flag is off:
// the app framework keeps recently used apps warm so they open fast. They then sit in memory until something closes them.
// With this on, Vetro ends the apps the owner picks after every restart: it reads what runs and closes the chosen ones
// that are not on screen and not playing sound. An app the owner opens stays; only the background load is stopped, and
// the app still opens when it is chosen (a cold start the first time). Nothing is uninstalled or disabled.
//
// The pass runs once per boot for up to ten minutes, because an app can be loaded long after the TV answers — on a Frame
// (LS03B) Netflix was preloaded about four minutes after boot (the same polling the Ambient win uses). Which boot this is comes from quick-wins.js currentBoot: the boot id plus the boot
// time from /proc/stat, since the boot id alone came back unchanged after a restart on a QN85A. Saving the list closes
// the chosen apps right away as well, so the setting does not have to wait for the next boot.
//
// The close is the one Extra performance mode uses (performance-mode.js closeScript): end it (-t), then kill it (-k) if
// the process is still there. The app on screen, apps reporting sound and the TV's own apps (isProtected) are never
// touched. The list of apps to offer is the launcher's All apps list (performance-mode choices).
var fs = require('fs');
var atomicFile = require('./atomic-file.js');
var perf = require('./performance-mode.js');
var currentBoot = require('./quick-wins.js').currentBoot;

var FILE = '/opt/usr/home/owner/share/vetro-boot-cleanup.json';
var APP_ID_RE = /^[A-Za-z0-9_.-]{1,180}$/;
var BOOT_POLL_MS = 10000, BOOT_POLLS = 60;   // look for a late load for up to ten minutes

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }

// Which of the chosen apps to end now: running, not the app on screen, not playing sound, not one of the TV's own.
function chooseTargets(s, apps) {
    var out = [];
    s.background.forEach(function (a) {
        if (apps.indexOf(a.id) < 0 || a.id === s.fg || perf.isProtected(a.id)) return;
        if (s.audioPids.indexOf(a.pid) >= 0 || s.playing.indexOf(a.id) >= 0) return;
        return out.push({id: a.id, pid: a.pid});
    });
    return out;
}

function BootCleanup(execute, options) {
    options = options || {};
    this.execute = execute;
    this.fs = options.fs || fs;
    this.file = options.file || FILE;
    this.sleep = options.sleep || function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    this.bootId = options.bootId || currentBoot;
    this.choicesFn = options.choices || function () { return []; };
    this.log = options.log || function () {};
    this.busy = false;
}

// The saved list and the boot the pass last ran in. A missing or unparsable file is an empty list.
BootCleanup.prototype.load = function () {
    var o = {};
    try { o = JSON.parse(this.fs.readFileSync(this.file, 'utf8')) || {}; } catch (e) { o = {}; }
    return {apps: (Array.isArray(o.apps) ? o.apps : []).filter(function (id) { return typeof id === 'string' && APP_ID_RE.test(id); }).slice(0, 100),
        lastBoot: typeof o.lastBoot === 'string' ? o.lastBoot : null};
};

BootCleanup.prototype.save = function (state) {
    try { atomicFile.write(this.fs, this.file, JSON.stringify({apps: state.apps || [], lastBoot: state.lastBoot || null})); }
    catch (e) { throw new Error('The setting could not be saved: ' + e.message); }
};

// What the switch shows and the apps to offer: the launcher's All apps list, plus nothing of its own.
BootCleanup.prototype.read = function () {
    var st = this.load(), choices = [];
    try { choices = this.choicesFn() || []; } catch (e) { choices = []; }
    return Promise.resolve({apps: st.apps, choices: choices});
};

// One pass: end the chosen apps that run in the background. Resolves with the ids closed; never rejects.
BootCleanup.prototype.cleanup = function () {
    if (this.busy) return Promise.resolve([]);
    var st = this.load();
    if (!st.apps.length) return Promise.resolve([]);
    var self = this;
    this.busy = true;
    return this.execute(wrap(perf.READ), 20000).then(function (r) {
        if (!r || r.exit_code || r.timed_out) return [];
        var targets;
        try { targets = chooseTargets(perf.parse(r.stdout), st.apps); } catch (e) { return []; }
        if (!targets.length) return [];
        return self.execute(wrap(perf.closeScript(targets)), 30000).then(function (c) {
            var lines = String(c && c.stdout || '').split('\n');
            var closed = lines.filter(function (l) { return l.indexOf('CLOSED|') === 0; }).map(function (l) { return l.slice(7); });
            var left = lines.filter(function (l) { return l.indexOf('LEFT|') === 0; }).map(function (l) { return l.slice(5); });
            if (closed.length) self.log('boot cleanup: closed ' + closed.join(', '));
            if (left.length) self.log('boot cleanup: still running after -t and -k: ' + left.join(', '));
            return closed;
        }, function () { return []; });
    }, function () { return []; }).then(function (x) { self.busy = false; return x; });
};

// Once per boot: look for the chosen apps for a couple of minutes and end them. The boot id is saved when the look is
// done, so a Vetro restart within the same boot does not run it again. Resolves with the ids closed; never rejects.
BootCleanup.prototype.boot = function () {
    var st = this.load();
    if (!st.apps.length) return Promise.resolve([]);
    var id = this.bootId();
    if (id && st.lastBoot === id) return Promise.resolve([]);
    var self = this, n = 0;
    function poll() {
        if (!self.load().apps.length) return Promise.resolve([]);   // the list was cleared meanwhile
        return self.cleanup().then(function (closed) {
            if (++n >= BOOT_POLLS) return closed;
            return self.sleep(BOOT_POLL_MS).then(poll);
        });
    }
    return poll().then(function (closed) {
        if (id) { var s = self.load(); s.lastBoot = id; try { self.save(s); } catch (e) { /* the next boot runs it again */ } }
        return closed;
    });
};

// Set the list and close the chosen apps right away, so the setting does not wait for the next boot.
BootCleanup.prototype.setApps = function (ids) {
    if (!Array.isArray(ids) || ids.length > 100 || !ids.every(function (id) { return typeof id === 'string' && APP_ID_RE.test(id); }))
        return Promise.reject(Error('Invalid app list'));
    var st = this.load();
    st.apps = ids.filter(function (id, i) { return ids.indexOf(id) === i; });
    this.save(st);
    var self = this;
    return this.cleanup().then(function () { return self.read(); });
};

module.exports = {BootCleanup: BootCleanup, chooseTargets: chooseTargets, FILE: FILE, BOOT_POLL_MS: BOOT_POLL_MS, BOOT_POLLS: BOOT_POLLS};