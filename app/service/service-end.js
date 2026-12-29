'use strict';
// How the service ends, and what is remembered about it.
//
// Ending after an uncaught error. On most Tizen 6.5 to 9 TVs the service is a worker thread inside Samsung's shared wrt-service
// process (#296), and process.exit() in a worker ends that thread only. In Tizen's public 6.5 source the small vetrotvapp.svc process
// (the launcher) is ended by FinalizeService, which runs when the service is stopped through the runtime and not when its thread
// just exits (wrtjs service_runner.ts, chromium-efl wrt_service_manager.cc), and auto-restart follows the death of that small process
// (amd_app_status.c). So process.exit(1) there would leave the launcher running with nothing behind it, and no restart. In a
// worker the service therefore asks the runtime to end it, the way a web service ends itself, and exits by itself only if that did not
// happen within EXIT_WAIT_MS. In a process of its own it exits at once, as before.
// Read in the public source and tested with a worker in Node; not seen on a TV. Samsung's TV build may differ from that source.
//
// The last end. A small file in /tmp (memory, gone at a restart of the TV) is written at the start and once a minute. The next start
// reads it: how the run before ended (an error, a stop the runtime asked for, a signal, or nothing noted: the process or the thread was
// ended from outside), how long it had run, the TV's available memory at the last look, and whether the process that ran it is the
// same one. Fixed words and numbers, and for an error its class and the place in Vetro's own code: never its message.
//
// Plain ES5, and no worker_threads on Node 4.4 (then the service is never a worker).
var fs = require('fs');
var os = require('os');
var atomicFile = require('./atomic-file.js');

var FILE = '/tmp/vetro-service-run.json';
var BEAT_MS = 60000;
var EXIT_WAIT_MS = 5000;
var HOWS = ['error', 'stopped', 'signal'];
var ERROR_NAME_RE = /^[A-Za-z]{1,40}$/, ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,40}$/, PLACE_RE = /^[a-z0-9-]{1,40}\.js:\d{1,6}$/;
var FRAME_RE = /[\/\\]service[\/\\]([a-z0-9-]{1,40}\.js):(\d{1,6})/;
var AVAILABLE_RE = /^MemAvailable:\s+(\d+) kB/m;

function inWorker() {
    try { return require('worker_threads').isMainThread === false; } catch (e) { return false; }
}
function runtimeExit() {
    if (typeof tizen === 'undefined') throw new Error('no Tizen runtime');
    tizen.application.getCurrentApplication().exit();
}
function availableKiB() {
    try { var m = AVAILABLE_RE.exec(fs.readFileSync('/proc/meminfo', 'utf8')); return m ? Number(m[1]) : null; } catch (e) { return null; }
}
function text(re, v) { return typeof v === 'string' && re.test(v) ? v : null; }
function count(v) { return typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : null; }

function ServiceEnd(options) {
    var o = options || {};
    this.file = o.file || process.env.VETRO_RUN_FILE || FILE;
    this.pid = o.pid || process.pid;
    this.uptime = o.uptime || function () { return os.uptime(); };
    this.available = o.available || availableKiB;
    this.inWorker = o.inWorker || inWorker;
    this.runtimeExit = o.runtimeExit || runtimeExit;
    this.exit = o.exit || function (code) { process.exit(code); };
    this.exitWaitMs = o.exitWaitMs || EXIT_WAIT_MS;
    this.run = null;       // this run, as written to the file
    this.last = null;      // how the run before it ended
    this.leaving = false;
}

// Called by the copy of the service that owns the port. The TV's uptime is the clock: the date can be wrong or jump.
ServiceEnd.prototype.start = function () {
    if (this.run) return;
    var now = Math.floor(this.uptime());
    this.last = this._read(now);
    this.run = {pid: this.pid, started: now, seen: now, availableKiB: this.available(), how: null};
    this._write();
};

ServiceEnd.prototype._read = function (now) {
    var d;
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { return null; }
    var started = count(d && d.started), seen = count(d && d.seen);
    if (started === null || seen === null || seen < started || seen > now) return null;   // not of this start of the TV
    return {how: HOWS.indexOf(d.how) >= 0 ? d.how : 'unknown', error: text(ERROR_NAME_RE, d.error), code: text(ERROR_CODE_RE, d.code), place: text(PLACE_RE, d.place),
        ranSeconds: seen - started, downSeconds: now - seen, availableKiB: count(d.availableKiB), sameProcess: d.pid === this.pid};
};

ServiceEnd.prototype._write = function () {
    try { atomicFile.write(fs, this.file, JSON.stringify(this.run), {mode: 384}); } catch (e) { /* information only: the service runs without it */ }
};

ServiceEnd.prototype.beat = function () {
    if (!this.run || this.run.how) return;
    this.run.seen = Math.floor(this.uptime());
    this.run.availableKiB = this.available();
    this._write();
};

// The first reason counts: the stop that follows an error is part of it.
ServiceEnd.prototype.note = function (how, error) {
    if (!this.run || this.run.how) return;
    this.run.how = how;
    if (error) {
        var frame = FRAME_RE.exec(String(error.stack || ''));
        this.run.error = text(ERROR_NAME_RE, error.name);
        this.run.code = text(ERROR_CODE_RE, error.code);
        this.run.place = frame ? frame[1] + ':' + frame[2] : null;
    }
    this.run.seen = Math.floor(this.uptime());
    this._write();
};

// The end after an uncaught error (see the top of this file). Errors thrown while the runtime is ending the service change nothing.
ServiceEnd.prototype.leave = function (error) {
    var self = this;
    if (this.leaving) return;
    this.leaving = true;
    this.note('error', error);
    if (!this.inWorker()) return this.exit(1);
    try { this.runtimeExit(); } catch (e) { return this.exit(1); }
    setTimeout(function () { self.exit(1); }, this.exitWaitMs);
};

module.exports = {ServiceEnd: ServiceEnd, FILE: FILE, BEAT_MS: BEAT_MS, EXIT_WAIT_MS: EXIT_WAIT_MS};
