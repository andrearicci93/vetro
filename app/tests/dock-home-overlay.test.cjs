'use strict';
// Home over an app for a custom Home app: api/home-wait, home-press and home-ack hand the next Home press to the app that waits,
// and the launcher launches it as before whenever nothing waits, the app declines or it does not answer in time.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path');
const { PluginHost } = require('../service/plugin-host.js');
const launcher = require('../service/plugin-launcher.js');

function json(r, obj, code) { r.code = code || 200; r.headersSent = true; r.body = obj; }
function res() {
    const r = { code: 0, body: null, headersSent: false, closers: [], setHeader() {}, writeHead(c) { r.code = c; r.headersSent = true; }, end(b) { r.body = b; },
        on(ev, f) { if (ev === 'close') r.closers.push(f); } };
    return r;
}

// Timers the test fires itself.
let timers = [];
const setT = (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; };
const clearT = t => { if (t) t.live = false; };
const fire = ms => { const due = timers.filter(t => t.live && (ms === undefined || t.ms === ms)); due.forEach(t => { t.live = false; t.f(); }); return due.length; };

const dock = { readState: () => ({ enabled: false, customApp: 'TayroSmartTV.Native' }), installed: () => true, supervise: () => Promise.resolve() };
const services = { agentConnected: () => true, json, readJson: (req, _r, cb) => cb(JSON.parse(req.body || '{}')) };
const host = new PluginHost({ dir: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-home-overlay-')), 'p'), external: false, services, stableMs: 10 })
    .register(launcher.definition(dock, { tickMs: 60000, setTimeout: setT, clearTimeout: clearT }));
host.start();

const call = (method, sub, query, address) => {
    const r = res();
    host.dispatch('launcher', { method, url: '/plugins/launcher/api/' + sub + (query || ''), headers: {}, socket: { remoteAddress: address || '127.0.0.1' } }, r, sub, json);
    return r;
};
const wait = q => call('GET', 'home-wait', q);
const press = () => call('POST', 'home-press');
const ack = (id, take) => call('POST', 'home-ack', '?id=' + id + '&take=' + (take ? 1 : 0));

// Nothing waits: the launcher launches the app as before.
let p = press();
assert.deepEqual(p.body, { taken: false });

// The app waits, Home is pressed, the app takes it.
let w = wait();
assert.equal(w.body, null, 'held until a press or the time limit');
assert.equal(timers.filter(t => t.live)[0].ms, 25000, 'the default wait');
p = press();
assert.deepEqual(w.body, { home: true, id: '1' });
assert.equal(p.body, null, 'the launcher waits for the app\'s answer');
let a = ack('1', true);
assert.deepEqual(a.body, { ok: true });
assert.deepEqual(p.body, { taken: true });
assert.equal(dock.lastHomeHandOff.how, 'taken');

// Home again over the app's own bar: it declines, and the launcher launches it (the full Home).
w = wait(); p = press(); ack(w.body.id, false);
assert.deepEqual(p.body, { taken: false });
assert.equal(dock.lastHomeHandOff.how, 'declined');

// No answer in time: launched as before, so a stuck app never leaves Home dead.
w = wait(); p = press();
assert.equal(fire(1200), 1);
assert.deepEqual(p.body, { taken: false });
assert.equal(dock.lastHomeHandOff.how, 'no answer');
assert.equal(ack(w.body.id, true).code, 409, 'a late answer finds nothing to answer');

// The wait ends after its time; a newer wait replaces an older one; the app going away stops waiting.
timers = [];
w = wait('?ms=5');
assert.equal(timers[0].ms, 1000, 'at least a second');
fire();
assert.deepEqual(w.body, { home: false });
const older = wait('?ms=99999');
assert.equal(timers[timers.length - 1].ms, 30000, 'at most 30 s');
w = wait();
assert.deepEqual(older.body, { home: false, replaced: true });
w.closers.forEach(f => f());
assert.deepEqual(press().body, { taken: false }, 'the app that waited is gone');

// Only apps on the TV.
for (const [m, sub] of [['GET', 'home-wait'], ['POST', 'home-press'], ['POST', 'home-ack']]) {
    assert.equal(call(m, sub, '', '192.168.1.20').code, 403, sub + ' from another device');
}

// Stopping the plugin answers whatever waits.
w = wait(); p = press();
host.stop('launcher');
assert.deepEqual(p.body, { taken: false });

console.log('dock-home-overlay: ok');
process.exit(0);
