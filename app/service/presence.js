'use strict';
// Read-only foreground application state from the TV application manager.
// The command is fixed and only lists running apps; nothing is started,
// resumed or terminated. AUL status codes: 2 focus, 3 visible, 4 background,
// 8 service. Only 3, 4 and 8 have been observed on the test TV; 2 is assumed.
// The window manager's full-screen app (memory/appfw/current_fullscreen_appid) is read too and wins when it names a running app:
// Samsung's volume bar (org.tizen.volume-app) takes the focus for a moment at every volume change and was shown as the foreground
// app, while that key stayed on the app under it (The Freestyle 2nd Gen, Tizen 8.0, 2026-11-29). Without the key, focus decides.
var COMMAND = 'aul_test getallappstatus 2>&1; [ -x /usr/bin/buxton2ctl ] && /usr/bin/buxton2ctl get memory memory/appfw/current_fullscreen_appid 2>/dev/null; true';
var FOREGROUND = {2: 1, 3: 2};
var APP_ID = /^[A-Za-z0-9_.-]+$/;
var APP_STATUS_RE = /pid:\s*(\d+)\s+appid:\s*(\S+)[^=]*?status:\s*(\d+)/g;   // stateful: reset lastIndex before each use
var FULLSCREEN_RE = /^\[memory\] memory\/appfw\/current_fullscreen_appid = String: (\S+)\s*$/m;

function parse(text) {
    var re = APP_STATUS_RE, m, best = null, running = 0, f = FULLSCREEN_RE.exec(String(text || '')), full = null;
    re.lastIndex = 0;   // the regex is shared and global: always start from the beginning
    while ((m = re.exec(String(text || '')))) {
        if (!APP_ID.test(m[2])) continue;
        running++;
        if (f && m[2] === f[1] && !full) full = {appId: m[2], pid: +m[1], status: +m[3]};
        var rank = FOREGROUND[+m[3]];
        if (rank && (!best || rank < best.rank)) best = {rank: rank, appId: m[2], pid: +m[1], status: +m[3]};
    }
    if (!running) throw new Error('application status unreadable');
    if (full) return {foreground: full, running: running};
    return {foreground: best ? {appId: best.appId, pid: best.pid, status: best.status} : null, running: running};
}

function Presence(execute) { this.execute = execute; this.pending = null; }
Presence.prototype.read = function () {
    if (this.pending) return this.pending;
    var self = this;
    this.pending = this.execute(COMMAND, 8000).then(function (r) {
        if (r.exit_code || r.timed_out) throw new Error('application status unavailable');
        var d = parse(r.stdout);
        d.ts = Date.now();
        return d;
    }).finally(function () { self.pending = null; });
    return this.pending;
};

module.exports = {Presence: Presence, parse: parse, COMMAND: COMMAND};
