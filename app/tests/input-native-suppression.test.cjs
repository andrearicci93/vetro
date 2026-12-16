'use strict';
// Targeted tests for native-key TCP/libvconf suppression in filter mode, dynamic NATIVE control, and legacy DLL compatibility.
const assert = require('assert').strict;
const crypto = require('crypto');
const EventEmitter = require('events');
const fs = require('fs');
const net = require('net');
const path = require('path');

const load = require('./service-harness.cjs');
const pi = require('../service/physical-input.js');
const mqttMod = require('../service/mqtt-bridge.js');
const root = path.resolve(__dirname, '..');
const repoRoot = path.resolve(root, '..');
const settle = () => new Promise(r => setImmediate(r));

(async () => {
    // 1. normalizeNativeReport validation
    assert.equal(pi.normalizeNativeReport(undefined), 'all');
    assert.equal(pi.normalizeNativeReport('all'), 'all');
    assert.equal(pi.normalizeNativeReport(' all '), 'all');
    assert.equal(pi.normalizeNativeReport('none'), 'none');
    assert.equal(pi.normalizeNativeReport(' none '), 'none');
    assert.equal(pi.normalizeNativeReport(false), 'none');
    assert.equal(pi.normalizeNativeReport([]), 'none');
    assert.equal(pi.normalizeNativeReport([0]), '0');
    assert.equal(pi.normalizeNativeReport([103, 28, 103]), '28,103');
    assert.equal(pi.normalizeNativeReport(' 103 , 28 '), '28,103');
    assert.throws(() => pi.normalizeNativeReport('bad'), /native report/);
    assert.throws(() => pi.normalizeNativeReport([768]), /native report/);

    // 2. Real loopback TCP protocol test for physical-input.Bridge:
    //    - new helper (AUTH with 10th field "ctl"): dynamic NATIVE control frames with valid HMAC + mid-connect/mid-inventory race sync
    //    - legacy helper (9-field AUTH without "ctl"): 0 bytes written on setNativeReport() (no unexpected-data crash)
    //    - observe mode: never sets VETRO_INPUT_NATIVE or writes NATIVE frames
    const inventory = 'N: Name="Smart Control"\nP: Phys=\nH: Handlers=event4\n';
    const b64 = s => Buffer.from(s).toString('base64');
    const sign = (secret, nonce, payload) => crypto.createHmac('sha256', secret).update(nonce).update(Buffer.from([0])).update(payload).digest('hex');

    async function runBridgeSession(opts) {
        let peerSocket = null, peerSecret = null, peerNonce = null, launchCmd = null;
        const hostFrames = [];
        const waiters = [];
        let resolveConnect;
        const connectedP = new Promise(r => { resolveConnect = r; });
        function waitForFrames(count, timeoutMs) {
            if (hostFrames.length >= count) return Promise.resolve();
            return new Promise(resolve => {
                const timer = setTimeout(() => resolve(), timeoutMs || 500);
                waiters.push({ count, resolve: () => { clearTimeout(timer); resolve(); } });
            });
        }
        const bridge = new pi.Bridge(cmd => {
            if (cmd.indexOf('cat /proc/bus/input/devices') === 0) {
                if (opts.onInventory) opts.onInventory(bridge);
                return Promise.resolve({ exit_code: 0, stdout: inventory });
            }
            launchCmd = cmd;
            peerSecret = Buffer.from(/printf %s '([^']+)'/.exec(cmd)[1], 'base64');
            const port = Number(/'127.0.0.1' '(\d+)'/.exec(cmd)[1]);
            peerSocket = net.connect(port, '127.0.0.1');
            peerSocket.on('error', () => {});
            let buf = '', gotHello = false;
            peerSocket.on('data', chunk => {
                buf += chunk.toString('utf8');
                let nl;
                while ((nl = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
                    if (!gotHello) {
                        gotHello = true;
                        peerNonce = Buffer.from(line.split('\t')[1], 'hex');
                        if (opts.onHello) opts.onHello(bridge);
                        const fields = ['AUTH', '123', '0', '0', b64('Smart Control'), b64('/dev/input/event4'), b64('evdev'), b64('TV'), opts.mode];
                        if (opts.ctl) fields.push('ctl');
                        const payload = fields.join('\t');
                        peerSocket.write(payload + '\t' + sign(peerSecret, peerNonce, payload) + '\n');
                        resolveConnect();
                    } else {
                        hostFrames.push(line);
                        for (let i = waiters.length - 1; i >= 0; i--) {
                            if (hostFrames.length >= waiters[i].count) { const w = waiters.splice(i, 1)[0]; w.resolve(); }
                        }
                    }
                }
            });
            return Promise.resolve({ exit_code: 0 });
        }, () => {});
        await bridge.start('Smart Control', opts.mode, opts.tokens, null, opts.startOpts);
        await connectedP;
        return {
            bridge, launchCmd, hostFrames, waitForFrames,
            verifyFrame(line, expectedSeq, expectedSpec) {
                const last = line.lastIndexOf('\t');
                const payload = line.slice(0, last), mac = line.slice(last + 1);
                assert.equal(mac, sign(peerSecret, peerNonce, payload), 'valid HMAC on NATIVE control frame');
                assert.equal(payload, 'NATIVE\t' + expectedSeq + '\t' + expectedSpec);
            },
            close() { bridge.stop(); if (peerSocket) peerSocket.destroy(); }
        };
    }

    // Case 1: New helper with ctl capability + dynamic toggles (none -> selected -> all -> none)
    const sNew = await runBridgeSession({ mode: 'filter', tokens: ['67'], ctl: true, startOpts: { nativeReport: 'none' } });
    try {
        assert.ok(sNew.launchCmd.includes('VETRO_INPUT_NATIVE=none nohup /usr/bin/dotnet'), 'filter launch passes VETRO_INPUT_NATIVE env var');
        assert.equal(sNew.bridge.setNativeReport('none'), true, 'unchanged policy is a no-op');
        assert.equal(sNew.bridge.setNativeReport([103, 28]), true);
        assert.equal(sNew.bridge.setNativeReport('all'), true);
        assert.equal(sNew.bridge.setNativeReport('none'), true);
        await sNew.waitForFrames(3, 500);
        assert.equal(sNew.hostFrames.length, 3, 'exact 3 NATIVE frames sent (unchanged no-op skipped)');
        sNew.verifyFrame(sNew.hostFrames[0], 1, '28,103');
        sNew.verifyFrame(sNew.hostFrames[1], 2, 'all');
        sNew.verifyFrame(sNew.hostFrames[2], 3, 'none');
    } finally { sNew.close(); }

    // Case 2: Mid-connect race (policy changed while helper was connecting -> synced right on AUTH)
    const sRace = await runBridgeSession({
        mode: 'filter', tokens: ['67'], ctl: true, startOpts: { nativeReport: 'none' },
        onHello(bridge) { bridge.setNativeReport([103]); }
    });
    try {
        await sRace.waitForFrames(1, 500);
        assert.equal(sRace.hostFrames.length, 1, 'mid-connect policy update flushed immediately after AUTH');
        sRace.verifyFrame(sRace.hostFrames[0], 1, '103');
    } finally { sRace.close(); }

    // Case 2b: Mid-inventory race (setNativeReport called before inventory() resolves -> helper launches with updated spec)
    const sInvRace = await runBridgeSession({
        mode: 'filter', tokens: ['67'], ctl: true, startOpts: { nativeReport: 'none' },
        onInventory(bridge) { bridge.setNativeReport('all'); }
    });
    try {
        assert.ok(sInvRace.launchCmd.includes('VETRO_INPUT_NATIVE=all nohup /usr/bin/dotnet'), 'mid-inventory policy update used directly at launch');
        await new Promise(r => setTimeout(r, 40));
        assert.equal(sInvRace.hostFrames.length, 0, 'no redundant post-AUTH NATIVE frame needed when launched with updated spec');
    } finally { sInvRace.close(); }

    // Case 3: Legacy DLL (9-field AUTH without ctl) -> zero bytes written to socket on setNativeReport
    const sLegacy = await runBridgeSession({ mode: 'filter', tokens: ['67'], ctl: false, startOpts: { nativeReport: 'none' } });
    try {
        assert.equal(sLegacy.bridge.setNativeReport('all'), false, 'legacy helper returns false without writing');
        assert.equal(sLegacy.bridge.setNativeReport([103]), false);
        await new Promise(r => setTimeout(r, 40));
        assert.equal(sLegacy.hostFrames.length, 0, 'legacy helper receives 0 control bytes');
    } finally { sLegacy.close(); }

    // Case 4: Observe mode never passes VETRO_INPUT_NATIVE and never writes NATIVE frames
    const sObs = await runBridgeSession({ mode: 'observe', tokens: [], ctl: true });
    try {
        assert.equal(sObs.launchCmd.includes('VETRO_INPUT_NATIVE='), false, 'observe launch omits VETRO_INPUT_NATIVE');
        assert.equal(sObs.bridge.setNativeReport('none'), false, 'observe mode ignores native suppression');
        await new Promise(r => setTimeout(r, 40));
        assert.equal(sObs.hostFrames.length, 0);
    } finally { sObs.close(); }

    // 3. End-to-end service wiring in app/service/main.js
    const startedFilters = [], nativeUpdates = [];
    let mqttDisk = null;
    class SpyBridge {
        constructor(ex, onEv, hooks) { this.onEvent = onEv; this.hooks = hooks || {}; this.current = { mode: 'off', connected: false }; this.lastNative = null; }
        inventory() { return Promise.resolve([{ name: 'Smart Control', node: '/dev/input/event5', unique: true, selectable: true }]); }
        status() { return { policy: this.current, events: [], error: null }; }
        stop() { this.current = { mode: 'off', connected: false }; }
        retire() { this.stop(); }
        async start(dev, mode, tokens, list, opts) {
            this.current = { mode, connected: true, device: 'Smart Control', node: dev, blocked: mode === 'filter' ? tokens : [] };
            this.lastNative = opts && opts.nativeReport;
            startedFilters.push({ mode, dev, nativeReport: this.lastNative });
            if (this.hooks.onConnect) this.hooks.onConnect(this.status());
            return this.status();
        }
        setNativeReport(policy) {
            const spec = pi.normalizeNativeReport(policy);
            if (this.current.mode === 'filter' && this.current.connected && this.lastNative !== spec) {
                this.lastNative = spec;
                nativeUpdates.push(spec);
            }
            return true;
        }
    }
    const remapRules = [
        { id: 'physical_226', enabled: true, trigger: { type: 'physical', value: '226' }, actions: [{ type: 'launch', appId: 'app.single' }] },
        { id: 'double_226', enabled: true, trigger: { type: 'double', value: '226' }, actions: [{ type: 'launch', appId: 'app.double' }] }
    ];
    const remapFile = JSON.stringify({
        rules: [remapRules[0]],
        gestures: [remapRules[1]],
        input: { enabled: true, all: true, device: 'Smart Control', node: '/dev/input/event5' }
    });
    let clockNow = 10000;
    const gTimers = [];
    const svc2 = load(root, {
        dependencies: {
            fs: {
                readFileSync: p => {
                    const s = String(p).replace(/\\/g, '/');
                    if (s.endsWith('vetro-remap.json')) return remapFile;
                    if (s.endsWith('vetro-mqtt.json') && mqttDisk) return mqttDisk;
                    throw new Error('ENOENT');
                },
                writeFileSync: (p, d) => { if (String(p).includes('vetro-mqtt')) mqttDisk = String(d); },
                chmodSync() {}, renameSync() {}, unlinkSync() {}, existsSync: () => false
            },
            './updater.js': { Updater: function () { this.pending = () => null; this.status = () => ({}); this.notePid = () => {}; }, packagePort: () => null },
            './physical-input.js': Object.assign({}, pi, { Bridge: SpyBridge }),
            './mqtt-bridge.js': Object.assign({}, mqttMod, {
                MqttBridge: function () {
                    this.config = null; this.connected = false; this.start = () => {}; this.setTopics = () => {};
                    this.status = () => ({}); this.event = () => {}; this.channelCommandTopic = () => 'x';
                    this.configure = c => { this.config = c; }; this.publishKey = () => false;
                }
            }),
            './platform.js': { start() {}, onAgent() {}, status: () => ({ agent: { connected: true } }), execute: () => Promise.resolve({ exit_code: 0, stdout: '' }) }
        },
        setInterval: () => ({ unref() {} }),
        setTimeout: (fn, ms) => { const t = { fn, at: clockNow + ms, cleared: false, unref() {} }; gTimers.push(t); return t; },
        clearTimeout: t => { if (t) t.cleared = true; }
    });
    const postJson = (url, body) => new Promise(resolve => {
        const req = new EventEmitter(); req.method = 'POST'; req.url = url; req.headers = {};
        const res = { headers: {}, setHeader() {}, writeHead(code) { this.code = code; }, end(s) { resolve({ code: this.code || 200, body: JSON.parse(s) }); } };
        svc2.router(req, res);
        req.emit('data', Buffer.from(JSON.stringify(body)));
        req.emit('end');
    });

    svc2.context.restoreInput();
    await settle(); await settle();
    assert.equal(startedFilters.length, 1);
    assert.equal(startedFilters[0].nativeReport, 'none', 'filter starts with nativeReport=none when MQTT keyEvents is OFF');

    assert.equal((await postJson('/mqtt', { host: 'broker.local', keyEvents: { mode: 'all' } })).code, 200);
    assert.equal((await postJson('/mqtt', { host: 'broker.local', keyEvents: { mode: 'selected', keys: [103, 28] } })).code, 200);
    assert.equal((await postJson('/mqtt', { host: 'broker.local', keyEvents: { mode: 'off', keys: [] } })).code, 200);
    assert.deepEqual(nativeUpdates, ['all', '28,103', 'none'], 'POST /mqtt dynamically switches nativeReport all -> 28,103 -> none');

    nativeUpdates.length = 0;
    svc2.context.physical.onEvent({ type: 1, code: 226, action: 'down', decision: 'blocked', node: '/dev/input/event5' });
    assert.deepEqual(nativeUpdates, ['all'], 'pending gesture widens nativeReport to all');
    svc2.context.physical.onEvent({ type: 1, code: 226, action: 'up', decision: 'blocked', node: '/dev/input/event5' });
    assert.deepEqual(nativeUpdates, ['all'], 'gap phase keeps nativeReport=all so native key can interrupt in order');
    svc2.context.physical.onEvent({ type: 1, code: 103, action: 'down', decision: 'native', node: '/dev/input/event5' });
    assert.deepEqual(nativeUpdates, ['all', 'none'], 'gesture decision immediately restores nativeReport=none');

    // Malformed manual /tmp/vetro-mqtt.json keyEvents falls back safely to 'all'; key code 0 preserved
    nativeUpdates.length = 0;
    svc2.context.bridge.config = { enabled: true, host: 'broker.local', keyEvents: { mode: 'selected', keys: [999] } };
    assert.equal(svc2.context.desiredNativeReport(), 'all', 'invalid selected keys fall back safely to all');
    svc2.context.syncNativeReport();
    assert.deepEqual(nativeUpdates, ['all']);
    svc2.context.bridge.config = { enabled: true, host: 'broker.local', keyEvents: { mode: 'selected', keys: 'bad' } };
    assert.equal(svc2.context.desiredNativeReport(), 'all', 'non-array selected keys fall back safely to all');
    svc2.context.bridge.config = { enabled: true, host: 'broker.local', keyEvents: { mode: 'selected', keys: [0, 103] } };
    assert.equal(svc2.context.desiredNativeReport(), '0,103', 'key code 0 is preserved as a valid evdev code');
    svc2.context.syncNativeReport();
    assert.deepEqual(nativeUpdates, ['all', '0,103']);
    svc2.context.bridge.config = { enabled: true, host: 'broker.local', keyEvents: { mode: 'off', keys: [] } };
    svc2.context.syncNativeReport();
    assert.deepEqual(nativeUpdates, ['all', '0,103', 'none']);

    const csSrc = fs.readFileSync(path.join(repoRoot, 'rooting', 'payload', 'SamsungTvRemoteInputAgent.cs'), 'utf8');
    assert.ok(csSrc.includes('VETRO_INPUT_NATIVE') && csSrc.includes('ShouldEmitEvent(') && csSrc.includes('ReadControlSocket('));
    assert.ok(csSrc.indexOf('ShouldEmitEvent(') < csSrc.indexOf('EventJson('), 'EventJson/libvconf gated behind ShouldEmitEvent');

    console.log('PASS input-native-suppression: filter suppression, dynamic NATIVE control, gestures, and legacy DLL compat');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
