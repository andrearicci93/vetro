'use strict';
// Regression tests for the root-agent lifecycle (design and bug list: app/docs/STATE-MACHINES.md, bugs B1 and B2).
//  - B2: the launching flag must not stay set when the agent connects while a launch attempt is still failing;
//  - B1: repeated launch failures (and callback timeouts) back off instead of retrying every 8 s forever;
//  - B1: the diagnostic log files stop growing at a fixed size.
// platform.js is loaded in a vm with its dependencies replaced (no sockets, no TV, no real files).
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const policy = require('../service/retry-policy.js');
const root = path.resolve(__dirname, '..');

function load(overrides) {
    const timers = [];
    const files = {};
    const fakeFs = {
        readFileSync: function (p, enc) { if (files[p] != null) return files[p]; if (String(p).indexOf(root) === 0) return fs.readFileSync(p, enc); throw new Error('ENOENT'); },
        writeFileSync: function (p, d) { files[p] = String(d); },
        appendFileSync: function (p, d) { files[p] = (files[p] || '') + String(d); },
        statSync: function (p) { if (files[p] == null) throw new Error('ENOENT'); return {size: Buffer.byteLength(files[p])}; },
        mkdirSync: function () {}, readdirSync: function () { return []; }, existsSync: function () { return false; },
        unlinkSync: function (p) { delete files[p]; }, symlinkSync: function () {},
        renameSync: function (a, b) { files[b] = files[a]; delete files[a]; }
    };
    let opts = null;
    const dependencies = Object.assign({
        fs: fakeFs,
        './root-preflight.js': {checkTarget: () => Promise.resolve({runtime: '3.1', source: 'detected'})},
        './root-preflight-capture.js': {createRunner: () => function () { return Promise.resolve(''); }},
        './sdb.js': {connect: () => new Promise(() => {}), close: () => {}, exec: () => new Promise(() => {})},
        './root-agent.js': {RootAgentServer: function (o) { opts = o; this.start = function (cb) { cb(4321); }; this.close = function () {}; this.log = []; }},
        './sdb-tunnel.js': {TunnelServer: function () { this.start = function (cb) { if (cb) cb(null, 26201); }; this.close = function () {}; }}
    }, overrides || {});
    const context = vm.createContext({module: {exports: {}},
        require: name => Object.prototype.hasOwnProperty.call(dependencies, name) ? dependencies[name]
            : name[0] === '.' ? require(path.join(root, 'service', name)) : require(name),
        __dirname: path.join(root, 'service'), Buffer, process, console,
        setTimeout: function (fn, ms) { const t = {fn, ms, cleared: false}; timers.push(t); return t; },
        clearTimeout: function (t) { if (t) t.cleared = true; }});
    vm.runInContext(fs.readFileSync(path.join(root, 'service/platform.js'), 'utf8'), context);
    return {context, provider: context.module.exports, timers, files, agentOptions: () => opts,
        sdb: dependencies['./sdb.js']};
}

function settle() { return new Promise(r => setImmediate(r)); }

(async function () {
    // --- pure policy -----------------------------------------------------------------------------------------
    assert.equal(policy.relaunchDelay(0), 8000);
    assert.equal(policy.relaunchDelay(1), 8000);
    assert.equal(policy.relaunchDelay(2), 16000);
    assert.equal(policy.relaunchDelay(3), 32000);
    assert.equal(policy.relaunchDelay(50), policy.MAX_MS, 'the delay stops growing at the ceiling');
    assert.equal(policy.callbackWait(0), 30000);
    assert.equal(policy.callbackWait(10), policy.MAX_MS);
    console.log('PASS retry delay doubles from 8 s up to a ceiling');
    // --- the agent secret: what the physmap TPK sends to fetch the diagnostic report ------------------------
    {
        const t = load({});
        assert.equal(t.provider.matchesAgentSecret('c2VjcmV0LXZhbHVl', 'c2VjcmV0LXZhbHVl'), true, 'the token from its own file is accepted');
        assert.equal(t.provider.matchesAgentSecret('c2VjcmV0LXZhbHVl', 'c2VjcmV0LXZhbHVl\n'), false, 'the trailing newline of the file is not part of it');
        assert.equal(t.provider.matchesAgentSecret('c2VjcmV0LXZhbHVl', 'c2VjcmV0LXZhbHVm'), false);
        assert.equal(t.provider.matchesAgentSecret('c2VjcmV0LXZhbHVl', 'c2VjcmV0'), false, 'a prefix is not enough');
        assert.equal(t.provider.matchesAgentSecret(null, 'x'), false);
        assert.equal(t.provider.matchesAgentSecret('x', null), false);
        assert.equal(typeof t.provider.agentSecret, 'function', 'the route asks this one, with the secret of this service life');
        assert.equal(t.provider.agentSecret('not-the-secret'), false);
        // The positive path, from the file the physmap TPK reads: the service writes the token on start, and what it holds
        // is exactly what the route accepts.
        process.env.VETRO_ROOT_BACKEND = 'physmap';
        const p = load({});
        delete process.env.VETRO_ROOT_BACKEND;
        assert.equal(p.provider.status().rootBackendDetection.backend, 'physmap', 'the env override selects the companion backend');
        p.provider.start();
        await settle(); await settle();
        const raw = p.files['/opt/usr/home/owner/share/vetro-physmap-agent.json'];
        assert.ok(raw, 'the token file is written when the backend starts');
        const secret = JSON.parse(String(raw)).secret;
        assert.equal(typeof secret, 'string');
        assert.equal(p.provider.agentSecret(secret), true, 'the secret in the token file is the one the route accepts');
        assert.equal(p.provider.agentSecret(secret + 'x'), false);
        assert.equal(p.provider.agentSecret(secret.slice(0, -1)), false);
        assert(!String(JSON.stringify(p.provider.status())).includes(secret), 'the secret never reaches the status');
        p.provider.stop();
        console.log('PASS the diagnostic report route accepts only the agent secret of this service life');
    }


    // --- bounded log -----------------------------------------------------------------------------------------
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-log-'));
    const log = path.join(dir, 'vetro.jsonl');
    const line = JSON.stringify({attempts: new Array(40).fill({phase: 'launch', err: 'x'.repeat(100)})}) + '\n';
    for (let i = 0; i < 400; i++) policy.appendBounded(fs, log, line);
    const size = fs.statSync(log).size;
    assert(size <= policy.LOG_MAX_BYTES, 'log stays under the cap, got ' + size);
    const text = fs.readFileSync(log, 'utf8');
    assert(text.endsWith(line), 'the newest line is kept');
    assert(text.split('\n').filter(Boolean).every(l => { JSON.parse(l); return true; }), 'every kept line is whole');
    assert.equal(policy.appendBounded({statSync() { throw new Error('x'); }, appendFileSync() { throw new Error('disk full'); }}, '/nope', 'a\n'), false, 'a failing disk never throws');
    console.log('PASS the diagnostic log is bounded and keeps whole lines');

    // --- launching flag --------------------------------------------------------------------------------------
    {
        const t = load();
        let rejectConnect;
        Object.assign(t.sdb, {connect: () => new Promise((resolve, reject) => { rejectConnect = reject; }), close: () => {}, exec: () => new Promise(() => {})});
        t.provider.start();
        await settle();
        assert.equal(t.context.launching, true, 'a launch is waiting for the SDB handshake');
        // The agent of an earlier attempt connects while this handshake is still pending...
        t.context.agentConnected = true;
        // ...and the handshake then fails.
        const error = new Error('refused'); error.code = 'sdbRefused';
        rejectConnect(error);
        await settle();
        assert.equal(t.context.launching, false, 'launching must be released, or the agent is never relaunched after a later disconnect');
        console.log('PASS the launching flag is released when the agent connects during a failing handshake');
    }

    // --- agent connect releases a launch in progress ---------------------------------------------------------
    {
        const t = load();
        Object.assign(t.sdb, {connect: () => new Promise(() => {}), close: () => {}, exec: () => new Promise(() => {})});
        t.provider.start();
        await settle();
        assert.equal(t.context.launching, true);
        t.agentOptions().onConnect({identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}}});
        assert.equal(t.context.launching, false, 'a connected agent means the launch is over');
        console.log('PASS a connected agent ends the launch in progress');
    }

    // --- backoff ---------------------------------------------------------------------------------------------
    {
        const t = load();
        Object.assign(t.sdb, {connect: () => { const e = new Error('refused'); e.code = 'sdbRefused'; return Promise.reject(e); }, close: () => {}, exec: () => new Promise(() => {})});
        t.provider.start();
        const delays = [];
        for (let i = 0; i < 6; i++) {
            await settle(); await settle();
            const pending = t.timers.filter(x => !x.cleared && x.ms >= 8000 && !x.fired);
            const timer = pending[pending.length - 1];
            delays.push(timer.ms);
            timer.fired = true; timer.cleared = true;
            timer.fn();
        }
        assert.equal(delays[0], 8000);
        assert(delays[2] > delays[0] && delays[5] > delays[2], 'retries slow down while the same failure repeats: ' + delays.join(','));
        assert(delays[5] <= policy.MAX_MS);
        // Every failure writes the adapter state to disk: that writing is bounded too.
        const logged = Object.keys(t.files).filter(f => /vetro\.jsonl$/.test(f));
        assert(logged.length > 0);
        logged.forEach(f => assert(Buffer.byteLength(t.files[f]) <= policy.LOG_MAX_BYTES));
        console.log('PASS repeated launch failures back off (' + delays.join(' ms, ') + ' ms)');
    }

    // --- the TV screen cuts a backoff wait short --------------------------------------------------------------
    // After a few failures the next attempt can be minutes away; opening Vetro on the TV starts it at once, at most every 20 s,
    // never while a launch is running, and without forgetting the failures.
    {
        const t = load();
        let connects = 0, hang = false;
        Object.assign(t.sdb, {connect: () => { connects++; if (hang) return new Promise(() => {}); const e = new Error('refused'); e.code = 'sdbRefused'; return Promise.reject(e); }});
        t.provider.start();
        for (let i = 0; i < 3; i++) {
            await settle(); await settle();
            const timer = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 8000).pop();
            timer.fired = true; timer.cleared = true; timer.fn();
        }
        await settle(); await settle();
        const waiting = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 8000).pop();
        assert(waiting && waiting.ms > 8000, 'a backed-off relaunch is waiting');
        const failures = t.context.launchFailures, before = connects;
        hang = true;
        assert.equal(t.provider.retryNow(), true, 'a waiting relaunch starts now');
        await settle();
        assert.equal(connects, before + 1, 'one attempt, at once');
        assert.equal(waiting.cleared, true, 'the backoff timer is dropped');
        assert.equal(t.context.launchFailures, failures, 'the failure count is kept');
        assert.equal(t.provider.retryNow(), false, 'not while that launch runs');
        hang = false;
        assert.equal(t.provider.retryNow(), false, 'and not twice within 20 s');
        console.log('PASS the TV screen starts a waiting root launch at once, without resetting the backoff');
    }

    // --- a TV where the agent can never start: the files written by persist() stay bounded -------------------
    {
        const t = load();
        Object.assign(t.sdb, {connect: () => { const e = new Error('refused ' + 'x'.repeat(200)); e.code = 'sdbRefused'; return Promise.reject(e); }});
        t.provider.start();
        let written = 0;
        for (let i = 0; i < 150; i++) {
            await settle(); await settle();
            const timer = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 8000).pop();
            timer.fired = true; timer.cleared = true;
            timer.fn();
        }
        const logged = Object.keys(t.files).filter(f => /vetro\.jsonl$/.test(f));
        assert.equal(logged.length, 2, 'both the flash and the tmpfs log are written');
        logged.forEach(f => {
            assert(Buffer.byteLength(t.files[f]) <= policy.LOG_MAX_BYTES, f + ' grew to ' + Buffer.byteLength(t.files[f]));
            written += t.files[f].length;
            t.files[f].split('\n').filter(Boolean).forEach(l => JSON.parse(l));
        });
        assert(JSON.stringify(t.provider.status()).length * 150 > policy.LOG_MAX_BYTES, 'the run wrote more than the cap in total');
        console.log('PASS 150 failed launches leave both log files under ' + policy.LOG_MAX_BYTES + ' bytes with whole lines');
    }

    // --- the real sequence: connect during a failing handshake, disconnect, relaunch ------------------------
    {
        const t = load();
        let connects = 0;
        let rejectFirst;
        Object.assign(t.sdb, {connect: () => { connects++; return connects === 1 ? new Promise((resolve, reject) => { rejectFirst = reject; }) : new Promise(() => {}); }});
        t.provider.start();
        await settle();
        assert.equal(connects, 1);
        const identity = {identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}}};
        t.agentOptions().onConnect(identity);
        const error = new Error('refused'); error.code = 'sdbRefused';
        rejectFirst(error);
        await settle();
        t.agentOptions().onClose();
        const timer = t.timers.filter(x => !x.cleared && x.ms === 8000).pop();
        assert(timer, 'a disconnect schedules a relaunch');
        timer.fn();
        await settle();
        assert.equal(connects, 2, 'the agent is relaunched after the disconnect');
        console.log('PASS the agent is relaunched after a disconnect that followed a failing handshake');
    }

    // --- wake: the loss of an agent that had been up for a while --------------------------------------------
    // The TV stops sdbd at standby (the agent ends with it) and starts it again at wake. While the handshake is refused it is
    // tried every 2 s, without growing the backoff and without writing the same failure to the log again; the first connect
    // after it records how long the recovery took (awake time, attempts, stages), in memory only.
    {
        const t = load();
        let refuse = false, connects = 0;
        let answer = false;
        Object.assign(t.sdb, {connect: () => { connects++; if (refuse) { const e = new Error('refused'); e.code = 'sdbRefused'; return Promise.reject(e); } return answer ? Promise.resolve({}) : new Promise(() => {}); }});
        const events = [];
        t.provider.onAgent(up => events.push(up));
        t.provider.start();
        await settle();
        const identity = {identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}}};
        t.agentOptions().onConnect(identity);
        assert.ok(t.provider.status().timing.firstConnect, 'the first connect of the run is timed');
        t.context.state.agent.at = Date.now() - 60000;          // connected a minute ago
        refuse = true;
        t.agentOptions().onClose();
        const log = () => (t.files['/tmp/vetro.jsonl'] || '').split('\n').filter(Boolean).length;
        const delays = [];
        let lines = null;
        for (let i = 0; i < 6; i++) {
            const timer = t.timers.filter(x => !x.cleared && !x.fired && x.ms < 30000).pop();
            assert(timer, 'a relaunch is armed');
            delays.push(timer.ms);
            timer.fired = true; timer.cleared = true; timer.fn();
            await settle(); await settle();
            if (i === 1) lines = log();
        }
        assert.deepEqual(delays, [2000, 2000, 2000, 2000, 2000, 2000], 'refused handshakes after a stable loss are retried every 2 s: ' + delays);
        assert.equal(t.context.launchFailures, 0, 'and do not grow the backoff');
        assert.equal(log(), lines, 'the same refusal is not written again and again');
        refuse = false; answer = true;
        const timer = t.timers.filter(x => !x.cleared && !x.fired && x.ms === 2000).pop();
        timer.fired = true; timer.cleared = true; timer.fn();
        for (let i = 0; i < 6; i++) await settle();
        t.agentOptions().onConnect(identity);
        const reconnect = t.provider.status().timing.reconnect;
        assert.equal(typeof reconnect.awakeMs, 'number'); assert.ok(reconnect.attempts >= 7, 'attempts counted: ' + reconnect.attempts);
        assert.ok(reconnect.connectedFor >= 60000, 'how long the lost agent had been up: ' + reconnect.connectedFor); assert.equal(typeof reconnect.stages.handshakeMs, 'number', 'stages of the attempt that connected: ' + JSON.stringify(reconnect.stages));
        assert.deepEqual(events, [true, false, true], 'the service is told when the agent comes and goes');
        assert.equal(JSON.parse(t.files['/tmp/vetro.jsonl'].trim().split('\n').pop()).timing, undefined, 'the timing never goes to the log files');
        // An agent that dies right after connecting keeps the normal backoff (no fast loop).
        t.context.state.agent.at = Date.now();
        t.agentOptions().onClose();
        assert(t.timers.filter(x => !x.cleared && !x.fired).some(x => x.ms === 8000), 'a short-lived agent is relaunched after the usual 8 s');
        console.log('PASS wake: after a stable agent is lost, refused handshakes are retried every 2 s, uncounted and logged once; the recovery is timed in memory');
    }

    // --- callback timeouts back off, and the counter resets on connect and on stop ------------------------
    {
        const t = load();
        Object.assign(t.sdb, {connect: () => Promise.resolve({}), exec: () => Promise.resolve('')});
        t.provider.start();
        const waits = [];
        for (let i = 0; i < 7; i++) {
            await settle(); await settle();
            const timer = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 30000).pop();
            assert(timer, 'a callback wait is armed');
            waits.push(timer.ms);
            timer.fired = true; timer.cleared = true;
            timer.fn();
        }
        assert.equal(waits[0], 30000);
        assert(waits[6] > 30000 && waits[6] <= policy.MAX_MS && waits[6] >= waits[3], 'callback wait follows the delay once it passes 30 s: ' + waits.join(','));
        assert(t.context.launchFailures >= 7, 'every callback timeout counts as a failure');
        t.agentOptions().onConnect({identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}}});
        assert.equal(t.context.launchFailures, 0, 'a connected agent resets the failure count');
        t.context.launchFailures = 5;
        t.provider.stop();
        assert.equal(t.context.launchFailures, 0, 'stop() resets the failure count');
        console.log('PASS callback timeouts back off (' + waits.join(' ms, ') + ' ms); the counter resets on connect and stop');
    }

    // --- the tunnel's port still held by an older Vetro --------------------------------------------------------
    {
        let busy = true, made = 0, closed = 0;
        const t = load({'./sdb-tunnel.js': {TunnelServer: function () {
            made++;
            this.start = function (cb) { if (busy) { const e = new Error('listen EADDRINUSE'); e.code = 'EADDRINUSE'; cb(e); } else cb(null, 26201); };
            this.close = function () { closed++; };
        }}});
        t.provider.start();
        await settle();
        assert.equal(t.provider.status().sdbTunnel.listening, false, 'the port is held: no tunnel yet');
        const retry = () => t.timers.filter(x => !x.cleared && x.ms === 5000).pop();
        assert.ok(retry(), 'another try is armed');
        const first = retry(); first.cleared = true; first.fn();
        assert.equal(t.provider.status().sdbTunnel.listening, false);
        assert.equal(made, 2, 'a new listener for each try');
        busy = false;
        const second = retry(); second.cleared = true; second.fn();
        assert.equal(t.provider.status().sdbTunnel.listening, true, 'the tunnel is up once the older Vetro let the port go');
        assert.equal(retry(), undefined, 'and nothing is armed any more');
        t.provider.stop();
        // An error that is not "in use" is not tried again.
        const u = load({'./sdb-tunnel.js': {TunnelServer: function () { this.start = function (cb) { cb(new Error('invalid tunnel port')); }; this.close = function () {}; }}});
        u.provider.start();
        await settle();
        assert.equal(u.timers.filter(x => !x.cleared && x.ms === 5000).length, 0);
        u.provider.stop();
        console.log('PASS the SDB tunnel tries its port again while an older Vetro still holds it');
    }
    // --- the 1722 archive preflight failure falls back to vddebugmenu once --------------------------------
    {
        const t = load({
            './root-preflight.js': {checkTarget: () => { const e = new Error('preflight capture failed'); e.code = 'preflight-failed'; return Promise.reject(e); }},
            './sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: () => Promise.resolve('')},
            './vddebugmenu.js': {run: () => new Promise(() => {})}
        });
        t.context.state.rootBackendDetection = {backend: 'sdb-archive', source: 'stored-probe', platformVersion: '6.5'};
        t.provider.start();
        await settle(); await settle();
        const status = t.provider.status();
        assert.equal(status.rooting.backend, 'vddebugmenu', 'the archive preflight failure switches to the vddebugmenu backend');
        assert.equal(status.rootBackendDetection.source, 'archive-fallback', 'the switch is recorded as the fallback');
        assert.equal(status.rootBackendDetection.platformVersion, '6.5');
        assert.equal(t.context.state.preparedRuntime, '3.1', 'the 6.5 agent is the netcoreapp3.1 payload, not net6');
        assert(status.bootstrapLog.some(x => x.event === 'step-preflight' && /fallback/.test(x.detail)), 'the fallback is in the bootstrap log');
        t.provider.stop();
        console.log('PASS the 1722 archive preflight failure falls back to vddebugmenu once with the 3.1 payload');
    }

    // --- no readable Tizen version: the debug-menu fallback is refused, and the report says so ---------------
    {
        const t = load({
            './root-preflight.js': {checkTarget: () => { const e = new Error('preflight capture failed'); e.code = 'preflight-failed'; return Promise.reject(e); }},
            './sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: () => Promise.resolve('')},
            './vddebugmenu.js': {run: () => new Promise(() => {})}
        });
        t.context.state.rootBackendDetection = {backend: 'sdb-archive', source: 'legacy-default', platformVersion: null};
        t.provider.start();
        await settle(); await settle();
        const status = t.provider.status();
        assert.equal(status.rooting.backend, 'sdb-archive', 'an unknown Tizen version keeps the archive route');
        assert.equal(status.rootBackendDetection.declined, 'platform-unknown', 'and the detection records why the debug menu was never tried');
        t.provider.stop();
        console.log('PASS an unknown platform version is recorded instead of switching to the debug menu blind');
    }

    // --- the .NET dev gate (Smart Monitor, factory Local Set 0) falls back to vddebugmenu once ------------------
    {
        const gate = '###############.NET Development is not supproted on the connected device model#################\n';
        let appinstalls = 0;
        const t = load({
            './root-preflight.js': {checkTarget: () => Promise.resolve({runtime: '6.0', source: 'detected'})},
            './sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: (_client, command) => {
                if (/appinstall tpk/.test(command)) { appinstalls++; return Promise.resolve(gate); }
                return Promise.resolve('');
            }},
            './vddebugmenu.js': {run: () => new Promise(() => {})}
        });
        t.context.state.rootBackendDetection = {backend: 'sdb-archive', source: 'stored-probe', platformVersion: '9.0'};
        t.provider.start();
        for (let i = 0; i < 10; i++) await settle();
        const status = t.provider.status();
        assert.equal(status.rooting.backend, 'vddebugmenu', 'the .NET dev gate switches to the vddebugmenu backend');
        assert.equal(status.rootBackendDetection.source, 'archive-gate', 'the switch is recorded as the gate fallback');
        assert.equal(status.rootBackendDetection.platformVersion, '9.0');
        assert(status.bootstrapLog.some(x => x.event === 'step-archive-gate' && /fallback/.test(x.detail)), 'the gate fallback is in the bootstrap log');
        assert.equal(appinstalls, 1, 'the archive injection is not retried after the gate');
        t.provider.stop();
        console.log('PASS the .NET dev gate falls back to vddebugmenu once');
    }

    // --- the debug-menu fallback tries the one-shot profile after paced fails on Tizen 6-9 ---------------
    {
        const calls = [];
        const t = load({
            './root-preflight.js': {checkTarget: () => Promise.resolve({runtime: '3.1', source: 'detected'})},
            './sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: () => Promise.resolve('')},
            './vddebugmenu.js': {run: (_client, _cmd, options) => {
                calls.push(!!options.paced);
                const e = new Error('menu desync'); e.code = 'vddebugDesync';
                return Promise.reject(e);
            }}
        });
        t.provider.setRootBackend('vddebugmenu', '6.5');
        t.context.state.rootBackendDetection = {backend: 'vddebugmenu', source: 'archive-fallback', platformVersion: '6.5'};
        t.provider.start();
        for (let i = 0; i < 5; i++) await settle();
        assert.deepEqual(calls, [true], 'the fallback starts with the paced profile');
        const wait = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 30000).pop();
        assert.ok(wait, 'a callback wait is armed after the menu failure');
        wait.fired = true; wait.cleared = true; wait.fn();
        for (let i = 0; i < 5; i++) await settle();
        assert.deepEqual(calls.slice(0, 2), [true, false], 'after a vddebug failure the next attempt uses generic');
        t.provider.stop();
        console.log('PASS the debug-menu fallback tries the generic profile after a paced failure');
    }

    // Package installation rejects parent-directory segments before opening SDB and closes a dispatched session.
    {
        const client = {};
        let connected = 0, closed = 0;
        const failed = new Error('install failed');
        const t = load({'./sdb.js': {
            connect: () => { connected++; return Promise.resolve(client); },
            exec: (_client, command) => {
                assert.equal(_client, client);
                if (command.endsWith('/failed.wgt')) return Promise.reject(failed);
                assert.ok(command.endsWith('/Vetro..test.wgt'));
                return Promise.resolve('installed');
            },
            close: connection => { assert.equal(connection, client); closed++; }
        }});
        await assert.rejects(t.provider.install('vetrotvapp', '/tmp/../Vetro.wgt'), /invalid package ID or WGT path/);
        assert.equal(connected, 0, 'invalid paths never reach SDB');
        assert.equal(await t.provider.install('vetrotvapp', '/tmp/Vetro..test.wgt'), 'installed');
        await assert.rejects(t.provider.install('vetrotvapp', '/tmp/failed.wgt'), error => error === failed && error.submitted === null);
        assert.equal(closed, 2);
        console.log('PASS package install rejects path traversal and closes SDB after success or failure');
    }

    // --- slow dispatch pending past callbackWait never starts a concurrent attempt -----------------------
    {
        let connects = 0, execs = 0, resolveFirstExec;
        const t = load({
            './sdb.js': {
                connect: () => { connects++; return Promise.resolve({}); },
                close: () => {},
                exec: () => {
                    execs++;
                    return execs === 1 ? new Promise(resolve => { resolveFirstExec = resolve; }) : new Promise(() => {});
                }
            }
        });
        t.provider.start();
        for (let i = 0; i < 6; i++) await settle();
        assert.equal(connects, 1);
        assert.equal(execs, 1);
        assert.equal(t.context.launching, true, 'launching stays true while dispatch is pending');
        const timer = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 30000).pop();
        assert(timer, 'callback timer is armed');
        timer.fired = true;
        timer.fn();
        await settle();
        assert.equal(t.context.launching, true, 'callback timeout must not clear launching while dispatch is still pending');
        assert.equal(connects, 1, 'no second SDB connect while first dispatch is in flight');
        assert.equal(execs, 1, 'no second dispatch while first dispatch is in flight');
        assert.equal(t.context.launchFailures, 0, 'failure counter waits until the in-flight dispatch settles');
        assert.equal(t.provider.retryNow(), false, 'retryNow refuses to overlap an in-flight dispatch');
        // Once the slow dispatch finally settles without an agent callback, the deferred timeout retry runs.
        resolveFirstExec('late');
        for (let i = 0; i < 6; i++) await settle();
        assert.equal(t.context.launchFailures, 1, 'deferred callback timeout counts once dispatch settles');
        assert.equal(connects, 2, 'retry starts after the first dispatch settles');
        assert.equal(execs, 2, 'second dispatch runs only after the first settled');
        const secondTimer = t.context.callbackTimer;
        assert.ok(secondTimer && !secondTimer.cleared, 'callbackTimer is tracked for the new attempt');
        t.provider.stop();
        assert.equal(secondTimer.cleared, true, 'stop() cancels callbackTimer');
        assert.equal(t.context.callbackTimer, null);
        console.log('PASS slow dispatch pending past callbackWait holds launching lock until dispatch settles');
    }

    // --- callbackTimer cleared on onConnect and pre-listen agentServer error resets state.running --------
    {
        const t = load({
            './sdb.js': { connect: () => Promise.resolve({}), close: () => {}, exec: () => Promise.resolve('ok') }
        });
        t.provider.start();
        for (let i = 0; i < 6; i++) await settle();
        const cbTimer = t.context.callbackTimer;
        assert.ok(cbTimer && !cbTimer.cleared, 'callbackTimer tracked while awaiting callback');
        t.agentOptions().onConnect({identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}}});
        assert.equal(cbTimer.cleared, true, 'onConnect cancels callbackTimer');
        assert.equal(t.context.callbackTimer, null);
        t.provider.stop();

        // Pre-listen server error (e.g. EADDRINUSE before listen callback) must not leave state.running stuck true.
        let starts = 0;
        const u = load({
            './root-agent.js': { RootAgentServer: function (o) {
                this.start = function (cb) {
                    starts++;
                    if (starts === 1) { o.onClose(new Error('listen EADDRINUSE')); return; }
                    cb(4321);
                };
                this.close = function () {};
                this.log = [];
            }}
        });
        u.provider.start();
        await settle();
        assert.equal(u.provider.status().running, false, 'pre-listen error resets state.running to false');
        assert.equal(u.provider.status().rooting.failure.code, 'agent-disconnected');
        u.provider.start();
        await settle();
        assert.equal(starts, 2, 'a subsequent start() can proceed after a pre-listen error');
        assert.equal(u.provider.status().running, true);
        u.provider.stop();
        console.log('PASS callbackTimer cancels on connect and pre-listen server errors reset state.running');
    }

    // --- the launch lock is released on every way a dispatch can end ----------------------------------------
    // Answer, error, the dispatch's own timeout after the callback wait expired, and a dispatch that never settles at all (the
    // guard): each frees the lock, and a callback wait that expired meanwhile retries exactly once, after the dispatch.
    {
        const connected = () => ({identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}}});
        const cases = {
            answer: () => Promise.resolve('done'),
            error: () => { const e = new Error('stream error'); e.code = 'sdbStreamError'; return Promise.reject(e); },
        };
        for (const name of Object.keys(cases)) {
            const t = load({'./sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: cases[name]}});
            t.provider.start();
            for (let i = 0; i < 6; i++) await settle();
            assert.equal(t.context.launching, false, name + ': the lock is released when the dispatch ends');
            assert.ok(t.context.callbackTimer, name + ': the callback wait is armed');
            t.provider.stop();
        }
        // The dispatch's own timeout fires after the callback wait expired: one retry, after it.
        {
            let connects = 0, execs = 0, rejectFirst;
            const t = load({'./sdb.js': {connect: () => { connects++; return Promise.resolve({}); }, close: () => {},
                exec: () => { execs++; return execs === 1 ? new Promise((_, reject) => { rejectFirst = reject; }) : new Promise(() => {}); }}});
            t.provider.start();
            for (let i = 0; i < 6; i++) await settle();
            const wait = t.context.callbackTimer;
            wait.fired = true; wait.fn();
            assert.equal(connects, 1, 'the expired wait does not start a launch while the dispatch runs');
            const e = new Error('timeout: appinstall'); e.code = 'sdbTimeout';
            rejectFirst(e);
            for (let i = 0; i < 8; i++) await settle();
            assert.equal(connects, 2, 'one retry once the dispatch timed out');
            assert.equal(t.context.launchFailures, 1);
            assert.equal(t.provider.status().rooting.failure.code, 'sdbTimeout', 'the dispatch error is kept, not replaced by agent-timeout');
            t.provider.stop();
        }
        // A dispatch that never settles: the guard gives it up, closes its SDB connection and releases the lock.
        {
            let connects = 0, closed = 0;
            const t = load({'./sdb.js': {connect: () => { connects++; return Promise.resolve({id: connects}); }, close: () => { closed++; },
                exec: () => new Promise(() => {})}});
            t.provider.start();
            for (let i = 0; i < 6; i++) await settle();
            const guard = t.timers.filter(x => !x.cleared && !x.fired && x.ms === t.context.DISPATCH_GUARD_MS).pop();
            assert.ok(guard, 'a guard is armed for the dispatch');
            assert.ok(guard.ms > 60000, 'after the dispatch\'s own 60 s timeout');
            const wait = t.context.callbackTimer;
            wait.fired = true; wait.fn();
            assert.equal(t.context.launching, true);
            const before = closed;
            guard.fired = true; guard.fn();
            for (let i = 0; i < 8; i++) await settle();
            assert.ok(closed > before, 'the hung SDB connection is closed');
            assert.equal(connects, 2, 'the deferred retry runs once the guard released the lock');
            assert.equal(t.context.launchFailures, 1);
            assert.equal(t.provider.status().rooting.failure.code, 'sdbTimeout');
            assert.equal(t.provider.retryNow(), false, 'and the new attempt holds the lock in turn');
            t.provider.stop();
        }
        // A guard that fires after the agent connected, or after a stop, does nothing.
        {
            const t = load({'./sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: () => new Promise(() => {})}});
            t.provider.start();
            for (let i = 0; i < 6; i++) await settle();
            const guard = t.timers.filter(x => !x.cleared && !x.fired && x.ms === t.context.DISPATCH_GUARD_MS).pop();
            t.agentOptions().onConnect(connected());
            guard.fn();
            assert.equal(t.provider.status().rooting.failure, null, 'a connected agent is not reported as a failed launch');
            t.provider.stop();
        }
        console.log('PASS the launch lock is released on answer, error, timeout and a dispatch that never settles, with one retry after it');
    }

    // --- an agent listener that cannot open is tried again, and stop() cancels that -------------------------
    {
        let starts = 0, fail = 3;
        const t = load({'./root-agent.js': {RootAgentServer: function (o) {
            this.start = function (cb) { starts++; if (fail-- > 0) { o.onClose(new Error('listen EADDRINUSE')); return; } cb(26202); };
            this.close = function () {}; this.log = [];
        }}});
        t.provider.start();
        await settle();
        assert.equal(t.provider.status().running, false);
        for (let i = 0; i < 3; i++) {
            const retry = t.timers.filter(x => !x.cleared && !x.fired && x.ms === 5000).pop();
            assert.ok(retry, 'a new start is armed after the listener failed (' + (i + 1) + ')');
            retry.fired = true; retry.fn();
            await settle();
        }
        assert.equal(starts, 4, 'the listener is opened again until it works');
        assert.equal(t.provider.status().running, true);
        assert.equal(t.provider.status().agentPort, 26202, 'the launch uses the port that opened');
        t.provider.stop();
        // stop() cancels a pending retry.
        const u = load({'./root-agent.js': {RootAgentServer: function (o) {
            this.start = function () { o.onClose(new Error('listen EADDRINUSE')); }; this.close = function () {}; this.log = [];
        }}});
        u.provider.start();
        await settle();
        const pending = u.timers.filter(x => !x.cleared && !x.fired && x.ms === 5000).pop();
        assert.ok(pending);
        u.provider.stop();
        assert.equal(pending.cleared, true, 'stop() cancels the retry');
        // A listener that never opens is not tried for ever.
        u.provider.start();
        await settle();
        let tries = 0;
        for (;;) {
            const next = u.timers.filter(x => !x.cleared && !x.fired && x.ms === 5000).pop();
            if (!next) break;
            next.fired = true; next.fn(); await settle();
            if (++tries > 100) break;
        }
        assert.ok(tries <= 24, 'the retries stop after two minutes: ' + tries);
        console.log('PASS an agent listener that cannot open is tried again for two minutes; stop() cancels it');
    }

    // --- the chain: sdb archive fails, the debug menu fails, the companion package is the last step ---------------
    // (#223 #319 #389 #397 #411, 0.7.7) Three routes in the order a TV can use them: the SDB archive, then the debug menu
    // (paced, then one-shot), then the companion TPK. Each handover is recorded on the detection, and an operator who pinned
    // the backend with VETRO_ROOT_BACKEND keeps it, refusals included.
    {
        // 1) The archive preflight fails and the menu refuses the task name: the chain ends on the companion package.
        {
            let runs = 0, closes = 0;
            const t = load({
                './root-preflight.js': {checkTarget: () => { const e = new Error('preflight capture failed'); e.code = 'preflight-failed'; return Promise.reject(e); }},
                './sdb.js': {connect: () => Promise.resolve({}), close: () => { closes++; }, exec: () => Promise.resolve('')},
                './vddebugmenu.js': {run: () => { runs++; const e = new Error('vddebugmenu refused the task name'); e.code = 'vddebugTaskRefused'; return Promise.reject(e); }}
            });
            t.context.state.rootBackendDetection = {backend: 'sdb-archive', source: 'stored-probe', platformVersion: '6.5'};
            t.provider.start();
            for (let i = 0; i < 16; i++) await settle();
            const s = t.provider.status();
            assert.equal(runs, 1, 'the menu is opened once');
            assert.equal(s.rooting.backend, 'physmap', 'the chain ends on the companion package');
            assert.equal(s.rootBackendDetection.source, 'vddebug-fallback', 'the handover is recorded as the menu fallback');
            assert.equal(s.unsupported, false, 'the route is not marked unusable any more');
            assert(s.bootstrapLog.some(x => x.event === 'step-vddebug-menu' && /companion TPK/.test(x.detail)), 'the handover is in the bootstrap log');
            assert.equal(t.context.relaunchTimer, null, 'the companion backend arms no SDB relaunch');
            assert.equal(t.context.callbackTimer, null, 'and no callback wait');
            assert.equal(closes > 0, true, 'the SDB connection is let go');
            t.provider.stop();
        }
        // 2) The menu answers nothing twice (paced, then one-shot): same end, with the profile that died on record.
        {
            let runs = 0;
            const t = load({
                './root-preflight.js': {checkTarget: () => Promise.resolve({runtime: '3.1', source: 'detected'})},
                './sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: () => Promise.resolve('')},
                './vddebugmenu.js': {run: () => { runs++; const e = new Error('menu desync'); e.code = 'vddebugDesync'; return Promise.reject(e); }}
            });
            t.provider.setRootBackend('vddebugmenu', '6.5');
            t.context.state.rootBackendDetection = {backend: 'vddebugmenu', source: 'archive-fallback', platformVersion: '6.5'};
            t.provider.start();
            for (let i = 0; i < 6; i++) await settle();
            assert.equal(runs, 1, 'the paced profile goes first');
            const wait = t.timers.filter(x => !x.cleared && !x.fired && x.ms >= 30000).pop();
            assert.ok(wait, 'a callback wait is armed after the menu failure');
            wait.fired = true; wait.cleared = true; wait.fn();
            for (let i = 0; i < 10; i++) await settle();
            assert.ok(runs >= 2, 'the one-shot profile is tried');
            const s = t.provider.status();
            assert.equal(s.rooting.backend, 'physmap', 'both profiles failed: the chain ends on the companion package');
            assert.equal(s.rootBackendDetection.source, 'vddebug-fallback');
            assert(s.bootstrapLog.some(x => x.event === 'step-vddebug-menu' && /one-shot/.test(x.detail)), 'the line names the profile that gave up');
            t.provider.stop();
        }
        // 3) A pinned backend keeps its own behaviour: whoever set VETRO_ROOT_BACKEND gets the refusal, not the package.
        {
            process.env.VETRO_ROOT_BACKEND = 'vddebugmenu';
            const t = load({
                './sdb.js': {connect: () => Promise.resolve({}), close: () => {}, exec: () => Promise.resolve('')},
                './vddebugmenu.js': {run: () => { const e = new Error('vddebugmenu refused the task name'); e.code = 'vddebugTaskRefused'; return Promise.reject(e); }}
            });
            delete process.env.VETRO_ROOT_BACKEND;
            assert.equal(t.provider.status().rootBackendDetection.source, 'environment', 'the override is what chose');
            t.provider.start();
            for (let i = 0; i < 14; i++) await settle();
            const s = t.provider.status();
            assert.equal(s.rooting.backend, 'vddebugmenu', 'a chosen backend is not moved');
            assert.equal(s.unsupported, true);
            assert.equal(s.rooting.phase, 'unsupported');
            assert.deepEqual(JSON.parse(JSON.stringify(s.rooting.failure)), {stage: 'launch-command', code: 'vddebugTaskRefused'});
            assert.equal(s.rootBackendDetection.declined, 'chosen', 'and the report says why the chain stopped there');
            assert.equal(t.context.relaunchTimer, null, 'no relaunch armed');
            t.provider.stop();
        }
        console.log('PASS sdb archive fails, the debug menu fails, and the companion TPK is the last step');
    }

    // --- ROOT-07: per-boot SDB preflight cache (invalidated on archive failure/stop) + post-connect /tmp/s-* sweep ---
    {
        let preflightCalls = 0, sdbConnects = 0, sdbExecs = 0, rootCleanCmds = [];
        const tmpDirs = ['s-0123456789abcdef', 's-fedcba9876543210', 'not-a-gate'];
        let rmdirShouldFail = false;
        const removedGates = [];
        const t = load({
            fs: {
                readFileSync: (p, enc) => { if (String(p).indexOf(root) === 0) return fs.readFileSync(p, enc); throw new Error('ENOENT'); },
                writeFileSync: () => {}, appendFileSync: () => {},
                statSync: () => { throw new Error('ENOENT'); },
                mkdirSync: () => {}, existsSync: () => false, unlinkSync: () => {}, symlinkSync: () => {},
                readdirSync: p => p === '/tmp' ? tmpDirs.slice() : [],
                rmdirSync: p => { if (rmdirShouldFail) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; } removedGates.push(p); const i = tmpDirs.indexOf(path.basename(p)); if (i >= 0) tmpDirs.splice(i, 1); }
            },
            './root-preflight.js': {checkTarget: () => { preflightCalls++; return Promise.resolve({runtime: '3.1', source: 'detected'}); }},
            './sdb.js': {connect: () => { sdbConnects++; return Promise.resolve({}); }, close: () => {}, exec: () => { sdbExecs++; return Promise.resolve('ok'); }}
        });
        // Verify buildInjection NEVER deletes its own /tmp/s-<gate> (deduplication invariant!)
        const inj = t.context.buildInjection('echo hi');
        const b64m = /%s\$\{IFS\}([A-Za-z0-9+/=]+)/.exec(inj);
        assert.ok(b64m, 'buildInjection produces base64 payload');
        const decodedInj = Buffer.from(b64m[1], 'base64').toString('utf8');
        assert.ok(decodedInj.includes('/bin/mkdir /tmp/s-'), 'buildInjection creates gate dir');
        assert.ok(!decodedInj.includes('rmdir') && !decodedInj.includes('rm -'), 'ROOT-07: buildInjection NEVER removes /tmp/s-<gate>');

        // Boot attempt 1: preflight runs once
        t.provider.start();
        for (let i = 0; i < 8; i++) await settle();
        assert.equal(preflightCalls, 1, 'initial boot runs SDB preflight');
        assert.equal(t.provider.status().preflight.source, 'detected');
        // Connect agent -> sweeps /tmp/s-* gates cleanly
        t.agentOptions().onConnect({identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}},
            execute: cmd => { rootCleanCmds.push(cmd); return Promise.resolve({exit_code: 0}); }});
        assert.deepEqual(removedGates.sort(), ['/tmp/s-0123456789abcdef', '/tmp/s-fedcba9876543210'], 'onConnect sweeps only s-<16hex> dirs');
        assert.equal(rootCleanCmds.length, 0, 'no root command needed when rmdirSync cleared all gates');

        // Simulate wake from standby (disconnect -> relaunch): preflight MUST be served from cache!
        t.agentOptions().onClose();
        const wakeTimer = t.timers.filter(x => !x.cleared && !x.fired && x.ms === 8000).pop();
        wakeTimer.fired = true; wakeTimer.cleared = true; wakeTimer.fn();
        for (let i = 0; i < 8; i++) await settle();
        assert.equal(preflightCalls, 1, 'ROOT-07: wake relaunch skips SDB preflight using cached assessment');
        assert.equal(t.provider.status().preflight.source, 'cached');

        // Simulate callback timeout (archive launch failure): invalidates cachedPreflight so retry re-runs checkTarget!
        const cbWait = t.context.callbackTimer;
        cbWait.fired = true; cbWait.fn();
        for (let i = 0; i < 8; i++) await settle();
        assert.equal(preflightCalls, 2, 'ROOT-07: archive launch failure invalidates preflight cache and re-probes');

        // Root-owned /tmp/s-* gate fallback after agentConnected
        tmpDirs.push('s-aaaa1111bbbb2222');
        rmdirShouldFail = true;
        t.agentOptions().onConnect({identity: {pid: 2, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}},
            execute: cmd => { rootCleanCmds.push(cmd); return Promise.resolve({exit_code: 0}); }});
        assert.equal(rootCleanCmds.length, 1, 'root rmdir fallback runs after agentConnected when rmdirSync hits EPERM');
        assert.ok(!rootCleanCmds[0].includes('\\'), 'root cleanup command is 100% backslash-free');
        t.provider.stop();
        assert.equal(t.context.cachedPreflight, null, 'stop() clears cachedPreflight');
        console.log('PASS ROOT-07: SDB preflight cached across wake, invalidated on failure/stop, and stale /tmp/s-* swept only post-connect');
    }

    // --- ROOT-07: per-boot SDB preflight cache (invalidated on archive failure/stop) + post-connect /tmp/s-* sweep ---
    {
        let preflightCalls = 0, sdbConnects = 0, sdbExecs = 0, rootCleanCmds = [];
        const tmpDirs = ['s-0123456789abcdef', 's-fedcba9876543210', 'not-a-gate'];
        let rmdirShouldFail = false;
        const removedGates = [];
        const t = load({
            fs: {
                readFileSync: (p, enc) => { if (String(p).indexOf(root) === 0) return fs.readFileSync(p, enc); throw new Error('ENOENT'); },
                writeFileSync: () => {}, appendFileSync: () => {},
                statSync: () => { throw new Error('ENOENT'); },
                mkdirSync: () => {}, existsSync: () => false, unlinkSync: () => {}, symlinkSync: () => {},
                readdirSync: p => p === '/tmp' ? tmpDirs.slice() : [],
                rmdirSync: p => { if (rmdirShouldFail) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; } removedGates.push(p); const i = tmpDirs.indexOf(path.basename(p)); if (i >= 0) tmpDirs.splice(i, 1); }
            },
            './root-preflight.js': {checkTarget: () => { preflightCalls++; return Promise.resolve({runtime: '3.1', source: 'detected'}); }},
            './sdb.js': {connect: () => { sdbConnects++; return Promise.resolve({}); }, close: () => {}, exec: () => { sdbExecs++; return Promise.resolve('ok'); }}
        });
        // Verify buildInjection NEVER deletes its own /tmp/s-<gate> (deduplication invariant!)
        const inj = t.context.buildInjection('echo hi');
        const b64m = /%s\$\{IFS\}([A-Za-z0-9+/=]+)/.exec(inj);
        assert.ok(b64m, 'buildInjection produces base64 payload');
        const decodedInj = Buffer.from(b64m[1], 'base64').toString('utf8');
        assert.ok(decodedInj.includes('/bin/mkdir /tmp/s-'), 'buildInjection creates gate dir');
        assert.ok(!decodedInj.includes('rmdir') && !decodedInj.includes('rm -'), 'ROOT-07: buildInjection NEVER removes /tmp/s-<gate>');

        // Boot attempt 1: preflight runs once
        t.provider.start();
        for (let i = 0; i < 8; i++) await settle();
        assert.equal(preflightCalls, 1, 'initial boot runs SDB preflight');
        assert.equal(t.provider.status().preflight.source, 'detected');
        // Connect agent -> sweeps /tmp/s-* gates cleanly
        t.agentOptions().onConnect({identity: {pid: 1, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}},
            execute: cmd => { rootCleanCmds.push(cmd); return Promise.resolve({exit_code: 0}); }});
        assert.deepEqual(removedGates.sort(), ['/tmp/s-0123456789abcdef', '/tmp/s-fedcba9876543210'], 'onConnect sweeps only s-<16hex> dirs');
        assert.equal(rootCleanCmds.length, 0, 'no root command needed when rmdirSync cleared all gates');

        // Simulate wake from standby (disconnect -> relaunch): preflight MUST be served from cache!
        t.agentOptions().onClose();
        const wakeTimer = t.timers.filter(x => !x.cleared && !x.fired && x.ms === 8000).pop();
        wakeTimer.fired = true; wakeTimer.cleared = true; wakeTimer.fn();
        for (let i = 0; i < 8; i++) await settle();
        assert.equal(preflightCalls, 1, 'ROOT-07: wake relaunch skips SDB preflight using cached assessment');
        assert.equal(t.provider.status().preflight.source, 'cached');

        // Simulate callback timeout (archive launch failure): invalidates cachedPreflight so retry re-runs checkTarget!
        const cbWait = t.context.callbackTimer;
        cbWait.fired = true; cbWait.fn();
        for (let i = 0; i < 8; i++) await settle();
        assert.equal(preflightCalls, 2, 'ROOT-07: archive launch failure invalidates preflight cache and re-probes');

        // Root-owned /tmp/s-* gate fallback after agentConnected
        tmpDirs.push('s-aaaa1111bbbb2222');
        rmdirShouldFail = true;
        t.agentOptions().onConnect({identity: {pid: 2, uid: 0, gid: 0, cap_eff: '0', smack: ''}, _socket: {destroy() {}},
            execute: cmd => { rootCleanCmds.push(cmd); return Promise.resolve({exit_code: 0}); }});
        assert.equal(rootCleanCmds.length, 1, 'root rmdir fallback runs after agentConnected when rmdirSync hits EPERM');
        assert.ok(!rootCleanCmds[0].includes('\\'), 'root cleanup command is 100% backslash-free');
        t.provider.stop();
        assert.equal(t.context.cachedPreflight, null, 'stop() clears cachedPreflight');
        console.log('PASS ROOT-07: SDB preflight cached across wake, invalidated on failure/stop, and stale /tmp/s-* swept only post-connect');
    }

})().catch(e => { console.error(e); process.exit(1); });
