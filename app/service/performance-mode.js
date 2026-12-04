'use strict';
// Extra performance mode (Quick settings, Experimental). One job: close apps left in the background, after IDLE_MS without being
// on screen, and the longest-idle one at once (after LOW_IDLE_MS) when the TV's available memory falls under LOW_MEMORY_KIB.
// Never the app on screen, an app playing sound, Vetro, the TV's own apps, Samsung Home (Close idle Samsung Home has its own
// rule) or an app the owner keeps open. It turns on or changes no other setting: Reduce motion, Close idle Samsung Home and the
// background-service wins keep their own switches. Measured on a Q80A (2026-11-22, one run each): Netflix ~100 MiB and NOW ~95 MiB
// in background; Samsung's own memory killer already closes background apps under pressure, so the cleanup frees memory earlier
// (less swap), at the cost of a cold start on reopening.
// The app selection follows #281's Free up RAM by swiezaczek: UI apps only, oom_score_adj >= 300, and in the cpu background cgroup
// where resourced uses it (#281's S90C). A 2021 Q80A has that group but leaves it empty (Netflix in background sat in the root
// group): there resourced's oom_score_adj alone tells them apart, 600 in background and 200 on screen (2026-11-22).
// Test builds of 0.7.1 (abb451e) also turned on Reduce motion, Close idle Samsung Home and three wins, and kept in FILE what they
// turned on ("owned"). That ledger is read as legacy: the next Off puts back what it lists, if still as it was left, and drops it;
// Restore the TV drops it too. Nothing writes it any more.
var fs = require('fs');

var FILE = '/opt/usr/home/owner/share/vetro-performance.json';
var WINS = ['telemetry', 'multiscreen', 'ambient'];
var IDLE_MS = 15 * 60000;          // a background app not on screen for this long is closed
var LOW_MEMORY_KIB = 500 * 1024;   // under this much available memory the longest-idle background app goes at once
var LOW_IDLE_MS = 2 * 60000;       // ...if it has been in the background for at least this long
var TICK_MS = 60000;
var IDLE_TICK_MS = 3 * TICK_MS;    // when no manageable user UI app is running, poll every 3 minutes
var APP_ID_RE = /^[A-Za-z0-9_.-]{1,180}$/;
var PKGDB = '/opt/dbspace/.pkgmgr_parser.db';
var MCDB = '/opt/usr/home/owner/.applications/dbspace/.media_controller.db';
// The TV's own UI apps (the Task manager's list, dock/src/Core/Tasks.cs, and #281's), Samsung Home (its own rule) and Vetro.
var PROTECTED = ['org.tizen.tv-viewer', 'org.tizen.menu', 'org.tizen.function-osd', 'com.samsung.tv.sboard-app', 'org.tizen.welcome-mode',
    'org.tizen.hbbtv', 'org.tizen.ScreenMirroring-app-tv', 'com.samsung.hitcomp', 'org.tizen.volume', 'org.tizen.volume-app',
    'org.tizen.screen-saver', 'com.samsung.tv.notification', 'com.samsung.tv.coba.adagent', 'org.tizen.ambientapp', 'com.samsung.tv.quicklaunch',
    'com.samsung.tv.bixbycapsuleviewer', 'com.samsung.tv.airplay-app-2', 'org.tizen.voice-app', 'org.tizen.autofilld', 'org.tizen.litewebappservice',
    'com.samsung.tv.preview-updater', 'capi-bnr-tv', 'com.samsung.tv.csfs', 'com.samsung.tv.home.sidebar', 'com.samsung.tv.home.media', 'p2p-asm-UI'];
// On Tizen 9 and 10 tvctx-manager respawns org.tizen.browser when its graceful end (-t) leaves memory/browser_service/should_preload at 1
// (#374 by swiezaczek, S90C), so there it is killed directly with -k. The firmware's own context rules say which TVs work that way:
// the Q80A and the 2022 firmware have no should_preload rule and keep -t then -k.
var DIRECT_KILL = ['org.tizen.browser'];
var DIRECT_KILL_RULE = 'grep -q should_preload /etc/tvctx-manager/appctx-config.json 2>/dev/null';
function isProtected(id) { return PROTECTED.indexOf(id) >= 0 || /^vetrotvapp/.test(id) || /^org\.tizen\.chromium-efl/.test(id); }

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }

// The UI apps a person can open (the package database): asked once an hour, they change only with installs.
var UIAPPS = 'sqlite3 -readonly -cmd ".timeout 3000" ' + PKGDB + ' "SELECT app_id FROM package_app_info WHERE app_component=\'uiapp\' AND ifnull(app_nodisplay,\'false\')!=\'true\';" 2>/dev/null; true';
var UIAPPS_MS = 3600000;
// One read of what runs, with no process started per app (shell builtins read /proc): the app on screen, available memory, whether
// resourced uses the cpu background cgroup, and every running app (pid, oom_score_adj, in that cgroup). About 0.3 s on a Q80A before this rewrite.
var READ = [
    'f=$(vconftool get memory/appfw/current_fullscreen_appid 2>/dev/null | sed -n "s/.*value = \\([^ (]*\\).*/\\1/p"); echo "FG|$f"',
    'echo "MEM|$(awk \'/^MemAvailable:/{print $2}\' /proc/meminfo 2>/dev/null)"',
    '[ -s /sys/fs/cgroup/cpu/background/cgroup.procs ] && echo "CG|1" || echo "CG|0"',
    'app_launcher -S 2>/dev/null | sed -n "s/^[[:space:]]*\\([^[:space:]]*\\)[[:space:]]*(\\([0-9]*\\)).*/\\1 \\2/p" | while read -r id pid; do',
    '  [ -n "$pid" ] && [ -r "/proc/$pid/oom_score_adj" ] || continue',
    '  read -r a < "/proc/$pid/oom_score_adj"; c=0',
    '  while read -r l; do case "$l" in *:cpu:/background*|*:cpu,cpuacct:/background*) c=1;; esac; done < "/proc/$pid/cgroup"',
    '  echo "BG|$id|$pid|$a|$c"',
    'done',
    'true'
].join('\n');

// Checked only when choose() has at least one candidate ready to close: PulseAudio streams currently playing (pid) and
// media-controller servers currently playing (app id; Spotify registers there).
var AUDIO_READ = [
    'PULSE_SERVER=unix:/run/pulse/native pactl list sink-inputs 2>/dev/null | awk \'/^Sink Input/{c=""} /Corked:/{c=$2} /application.process.id/{gsub(/"/,"",$3); if(c=="no") print "AUD|" $3}\'',
    '[ -r ' + MCDB + ' ] && sqlite3 -readonly -cmd ".timeout 3000" ' + MCDB + ' "SELECT name FROM server_info WHERE playback_state NOT IN (0,2,3);" 2>/dev/null | sed "s/^/MC|/"',
    'true'
].join('\n');

function parse(out) {
    var s = {fg: null, memKiB: null, cgroupInUse: false, background: [], audioPids: [], playing: []};
    String(out || '').split('\n').forEach(function (line) {
        var f = line.split('|');
        if (f[0] === 'FG') s.fg = f[1] || null;
        else if (f[0] === 'MEM' && /^\d+$/.test(f[1])) s.memKiB = Number(f[1]);
        else if (f[0] === 'CG') s.cgroupInUse = f[1] === '1';
        else if (f[0] === 'BG' && APP_ID_RE.test(f[1]) && /^\d+$/.test(f[2])) s.background.push({id: f[1], pid: Number(f[2]), adj: /^-?\d+$/.test(f[3]) ? Number(f[3]) : null, cg: f[4] === '1'});
        else if (f[0] === 'AUD' && /^\d+$/.test(f[1])) s.audioPids.push(Number(f[1]));
        else if (f[0] === 'MC' && APP_ID_RE.test(f[1])) s.playing.push(f[1]);
    });
    return s;
}

function isManageable(id, keep, uiApps) {
    return !!id && !isProtected(id) && keep.indexOf(id) < 0 && uiApps.indexOf(id) >= 0;
}

function hasManageableApp(s, keepOpen, uiApps) {
    if (!uiApps) return true;
    var keep = keepOpen || [];
    if (isManageable(s.fg, keep, uiApps)) return true;
    return s.background.some(function (a) { return isManageable(a.id, keep, uiApps); });
}

// The apps to close now, longest idle first: {id, pid}. lastFront: app id -> ms the app was last seen on screen (or first seen at all).
// uiApps: the openable UI apps (null: not known yet, nothing is closed).
function choose(s, lastFront, now, keepOpen, uiApps) {
    var keep = keepOpen || [];
    if (!uiApps) return [];
    var candidates = s.background.filter(function (a) {
        if (a.id === s.fg || isProtected(a.id) || keep.indexOf(a.id) >= 0 || uiApps.indexOf(a.id) < 0) return false;
        if (s.cgroupInUse && !a.cg) return false;                                  // resourced puts background apps there: this one is not
        if (a.adj === null || a.adj < 300) return false;                       // resourced still counts it as in use (or says nothing)
        if (s.audioPids.indexOf(a.pid) >= 0 || s.playing.indexOf(a.id) >= 0) return false;   // playing sound
        return true;
    }).map(function (a) { return {id: a.id, pid: a.pid, idle: now - (lastFront[a.id] === undefined ? now : lastFront[a.id])}; });
    candidates.sort(function (x, y) { return y.idle - x.idle; });
    var out = candidates.filter(function (c) { return c.idle >= IDLE_MS; });
    if (s.memKiB !== null && s.memKiB < LOW_MEMORY_KIB) {
        var first = candidates.filter(function (c) { return c.idle >= LOW_IDLE_MS && out.indexOf(c) < 0; })[0];
        if (first) out.push(first);
    }
    return out.map(function (c) { return {id: c.id, pid: c.pid}; });
}

// Asked to end (-t), then killed (-k) if its process is still there; counted as closed only when the process is gone. An app can take
// over a second to leave after -k (Apple TV on the Q80A, 2026-11-22: still there at 1 s, gone at 2 s), so each step waits up to 2 s.
// A DIRECT_KILL app is killed with -k alone on firmware whose context rules ask for it.
function closeScript(apps) {
    function wait(p) { return 'i=0; while [ -d ' + p + ' ] && [ $i -lt 8 ]; do sleep 0.25; i=$((i+1)); done'; }
    return apps.map(function (a) {
        var p = '/proc/' + a.pid;
        var both = 'app_launcher -t ' + a.id + ' >/dev/null 2>&1; ' + wait(p) + '; if [ -d ' + p + ' ]; then app_launcher -k ' + a.id + ' >/dev/null 2>&1; ' + wait(p) + '; fi';
        var stop = DIRECT_KILL.indexOf(a.id) >= 0
            ? 'if ' + DIRECT_KILL_RULE + '; then app_launcher -k ' + a.id + ' >/dev/null 2>&1; ' + wait(p) + '; else ' + both + '; fi'
            : both;
        return stop + '; if [ -d ' + p + ' ]; then echo "LEFT|' + a.id + '"; else echo "CLOSED|' + a.id + '"; fi';
    }).join('\n') + '\ntrue';
}

function PerformanceMode(execute, options) {
    options = options || {};
    this.execute = execute;
    this.dock = options.dock || null;
    this.wins = options.wins || null;
    this.fs = options.fs || fs;
    this.file = options.file || FILE;
    this.now = options.now || function () { return Date.now(); };
    this.log = options.log || function () {};
    this.busy = false;
    this.lastFront = {};
    this.closedCount = 0;
    this.recent = [];   // the last closes: {id, at}
    this.uiApps = null; this.uiAt = 0;
    this.idleAt = null;
}

PerformanceMode.prototype.loadUiApps = function () {
    var self = this, now = this.now();
    if (this.uiApps && now - this.uiAt < UIAPPS_MS) return Promise.resolve(this.uiApps);
    return this.execute(wrap(UIAPPS), 15000).then(function (r) {
        var ids = String(r && r.stdout || '').split('\n').filter(function (id) { return APP_ID_RE.test(id); });
        if (ids.length) { self.uiApps = ids; self.uiAt = now; }
        return self.uiApps;
    }, function () { return self.uiApps; });
};

// The saved state: on, the keep-open list, and the legacy ledger of the 0.7.1 test builds (what they turned on, see the top).
PerformanceMode.prototype.load = function () {
    var o = {};
    try { o = JSON.parse(this.fs.readFileSync(this.file, 'utf8')) || {}; } catch (e) { o = {}; }
    var owned = o.owned || {};
    return {on: o.on === true,
        legacy: {motion: !!owned.motion, idleHome: !!owned.idleHome,
            wins: (Array.isArray(owned.wins) ? owned.wins : []).filter(function (id) { return WINS.indexOf(id) >= 0; })},
        keepOpen: (Array.isArray(o.keepOpen) ? o.keepOpen : []).filter(function (id) { return APP_ID_RE.test(id); }).slice(0, 100)};
};

function legacyNames(l) {
    return (l.motion ? ['motion'] : []).concat(l.idleHome ? ['idleHome'] : [], l.wins);
}

PerformanceMode.prototype.save = function (state) {
    var tmp = this.file + '.tmp', out = {on: state.on === true, keepOpen: state.keepOpen || []};
    if (state.legacy && legacyNames(state.legacy).length) out.owned = state.legacy;   // kept as it was until the next Off or Restore
    this.fs.writeFileSync(tmp, JSON.stringify(out) + '\n', {mode: 0o600});
    this.fs.renameSync(tmp, this.file);
};

// The apps to offer for "never close": the launcher's All apps list (vetro-dock-allapps.tsv: slug, name, app id), the apps the
// owner sees on Samsung's Apps screen; inputs, keys and the TV's own apps are left out.
PerformanceMode.prototype.choices = function () {
    var file = this.dock && this.dock.allAppsFile, seen = {}, out = [];
    if (!file) return out;
    try {
        this.fs.readFileSync(file, 'utf8').split('\n').forEach(function (line) {
            // An app hidden from All apps is still an app to keep open: its line follows this comment mark (dock-catalog HIDDEN_PREFIX).
            if (line.indexOf('#hidden\t') === 0) line = line.slice(8);
            if (!line || line.charAt(0) === '#') return;
            var f = line.split('\t'), id = f[2], name = f[1];
            if (!id || !name || !APP_ID_RE.test(id) || isProtected(id) || seen[id]) return;
            seen[id] = 1; out.push({appId: id, name: name});
        });
    } catch (e) { /* no list yet (launcher off or never built): the dashboard says so */ }
    return out;
};

PerformanceMode.prototype.dockState = function () {
    try { return this.dock ? this.dock.readState() : null; } catch (e) { return null; }
};

// The state: on or off, the keep-open list and its choices, what was closed, and what the next Off still puts back for a test build.
PerformanceMode.prototype.read = function () {
    var st = this.load();
    return Promise.resolve({on: st.on, status: st.on ? 'on' : 'off', keepOpen: st.keepOpen, choices: this.choices(), closed: this.closedCount,
        recent: this.recent.slice(), busy: this.busy, legacy: legacyNames(st.legacy), idleMinutes: IDLE_MS / 60000,
        lowIdleMinutes: LOW_IDLE_MS / 60000, lowMemoryMiB: LOW_MEMORY_KIB / 1024});
};

// On starts the background cleanup and changes nothing else. Off stops it; on a TV that ran a 0.7.1 test build it also puts back
// what that build's ledger says it turned on, each part only if it is still as the build left it, and then drops the ledger.
PerformanceMode.prototype.apply = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(Error('Invalid state'));
    if (this.busy) return Promise.reject(Error('Extra performance mode is already being changed'));
    this.busy = true;
    var st = this.load(), errors = [];
    function step(promise, what) { return promise.then(null, function (e) { errors.push(what + ': ' + (e && e.message || e)); }); }
    var task;
    if (on) task = Promise.resolve().then(function () { st.on = true; self.lastFront = {}; self.idleAt = null; });
    else {
        var l = st.legacy;
        task = Promise.resolve().then(function () {
            var d = self.dockState();
            if (l.motion && d && d.noMotion === true && self.dock) return step(self.dock.setNoMotion(false), 'Reduce motion');
        }).then(function () {
            var d = self.dockState();
            if (l.idleHome && d && d.closeIdleHome !== false && self.dock) return step(self.dock.setCloseIdleHome(false), 'Close idle Samsung Home');
        }).then(function () {
            if (!self.wins || !l.wins.length) return;
            return self.wins.read().then(function (w) {
                return l.wins.reduce(function (p, id) {
                    return p.then(function () {
                        var s = w.wins[id] && w.wins[id].status;
                        if (s !== 'on' && s !== 'partial') return;   // turned off by hand since: left as it is
                        return step(self.wins.apply(id, false), id);
                    });
                }, Promise.resolve());
            }, function (e) { errors.push('wins: ' + e.message); });
        }).then(function () { st.on = false; st.legacy = {motion: false, idleHome: false, wins: []}; self.idleAt = null; });
    }
    return task.then(function () {
        self.save(st);
        self.busy = false;
        return self.read().then(function (r) { r.errors = errors; return r; });
    }, function (e) { self.busy = false; throw e; });
};

PerformanceMode.prototype.setKeepOpen = function (ids) {
    if (!Array.isArray(ids) || ids.length > 100 || !ids.every(function (id) { return typeof id === 'string' && APP_ID_RE.test(id); }))
        return Promise.reject(Error('Invalid app list'));
    var st = this.load();
    st.keepOpen = ids.filter(function (id, i) { return ids.indexOf(id) === i; });
    this.idleAt = null;
    this.save(st);
    return this.read();
};

// Restore the TV: the mode goes off, and a test build's ledger goes (Restore turns those settings back with everything else).
PerformanceMode.prototype.forget = function () {
    this.idleAt = null;
    this.save({on: false, keepOpen: this.load().keepOpen});
};

// Every TICK_MS while the mode is on: note the app on screen, close what has been idle too long.
// When no manageable user UI app is running, back off to IDLE_TICK_MS (3 minutes) to reduce root-agent wakeups.
PerformanceMode.prototype.tick = function () {
    var self = this;
    if (this.busy || this.ticking) return Promise.resolve([]);
    var st = this.load();
    if (!st.on) { this.lastFront = {}; this.idleAt = null; return Promise.resolve([]); }
    var startedAt = this.now();
    if (this.idleAt !== null && startedAt >= this.idleAt && startedAt - this.idleAt < IDLE_TICK_MS) return Promise.resolve([]);
    this.ticking = true;
    var ui = null;
    return this.loadUiApps().then(function (u) { ui = u; return self.execute(wrap(READ), 20000); }).then(function (r) {
        if (!r || r.exit_code || r.timed_out) { self.idleAt = null; return []; }
        var s = parse(r.stdout), now = self.now();
        if (s.fg) self.lastFront[s.fg] = now;
        s.background.forEach(function (a) { if (self.lastFront[a.id] === undefined) self.lastFront[a.id] = now; });
        Object.keys(self.lastFront).forEach(function (id) {   // forget apps that are gone, so a reopened one starts a new count
            if (id !== s.fg && !s.background.some(function (a) { return a.id === id; })) delete self.lastFront[id];
        });
        self.idleAt = hasManageableApp(s, st.keepOpen, ui) ? null : startedAt;
        var apps = choose(s, self.lastFront, now, st.keepOpen, ui);
        if (!apps.length) return [];
        return self.execute(wrap(AUDIO_READ), 15000).then(function (a) {
            if (!a || a.exit_code || a.timed_out) return [];
            var audio = parse(a.stdout);
            s.audioPids = s.audioPids.concat(audio.audioPids);
            s.playing = s.playing.concat(audio.playing);
            var toClose = choose(s, self.lastFront, now, st.keepOpen, ui);
            if (!toClose.length) return [];
            return self.execute(wrap(closeScript(toClose)), 30000).then(function (c) {
                var closed = String(c && c.stdout || '').split('\n').filter(function (l) { return l.indexOf('CLOSED|') === 0; }).map(function (l) { return l.slice(7); });
                closed.forEach(function (id) { delete self.lastFront[id]; self.closedCount++; self.recent.unshift({id: id, at: now}); });
                self.recent = self.recent.slice(0, 5);
                var left = String(c && c.stdout || '').split('\n').filter(function (l) { return l.indexOf('LEFT|') === 0; }).map(function (l) { return l.slice(5); });
                if (closed.length) self.log('performance: closed ' + closed.join(', ') + (s.memKiB !== null ? ' (available ' + Math.round(s.memKiB / 1024) + ' MiB)' : ''));
                if (left.length) self.log('performance: still running after -t and -k: ' + left.join(', '));
                return closed;
            });
        });
    }).then(function (x) { self.ticking = false; return x; }, function () { self.ticking = false; self.idleAt = null; return []; });
};

module.exports = {PerformanceMode: PerformanceMode, parse: parse, choose: choose, closeScript: closeScript, READ: READ, AUDIO_READ: AUDIO_READ, UIAPPS: UIAPPS, FILE: FILE,
    WINS: WINS, IDLE_MS: IDLE_MS, LOW_MEMORY_KIB: LOW_MEMORY_KIB, LOW_IDLE_MS: LOW_IDLE_MS, TICK_MS: TICK_MS, IDLE_TICK_MS: IDLE_TICK_MS, isProtected: isProtected};
