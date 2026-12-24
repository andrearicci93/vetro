'use strict';
// The interception holds every remote and is saved as all:true with one of the remotes named as well, so that an older Vetro (0.7.5
// and earlier restore the one remote saved by name) still holds a remote after a Go back. The 0.7.6 test builds saved the remote
// "all", which an older Vetro could not find ("Saved physical remote is unavailable"): such a file is written again.
const assert = require('assert').strict, path = require('path'), EventEmitter = require('events');
const load = require('./service-harness.cjs'), root = path.resolve(__dirname, '..');
const mqtt = require('../service/mqtt-bridge.js');
// The Q80A's remotes: the TV's IR receiver, the Smart Control's IR path, the Smart Control on Bluetooth.
const devices = [
    {name: 'wt61p807 rc device', node: '/dev/input/event2', unique: true, selectable: true, bus: '0019'},
    {name: 'Smart Control', node: '/dev/input/event4', unique: true, selectable: true, bus: '0019'},
    {name: 'Smart Control 2016', node: '/dev/input/event5', unique: true, selectable: true, bus: '0005'}
];
const RULES = [{id: 'remote', enabled: true, trigger: {type: 'physical', value: '67'}, actions: [{type: 'launch', appId: 'example.app'}]}];
let disk, list = devices;
const helpers = [];
class Bridge {
    constructor(execute, onEvent) { this.onEvent = onEvent; this.current = {mode: 'off', connected: false}; helpers.push(this); }
    inventory() { return Promise.resolve(list); }
    status() { return {policy: this.current, events: [], error: null}; }
    stop() { this.current = {mode: 'off', connected: false}; }
    retire() { this.stop(); }
    async start(device, mode, tokens) { const d = list.find(x => x.node === device); this.current = {mode, connected: true, device: d && d.name, node: device, tokens}; return this.status(); }
}
function FakeMqtt() { this.config = null; this.event = () => {}; this.start = () => {}; this.setTopics = () => {}; this.channelCommandTopic = () => 'x'; this.backlightCommandTopic = () => 'y';
    this.status = () => ({}); this.configure = c => { this.config = c; }; this.publishKey = () => {}; }
function boot(input) {
    disk = JSON.stringify(Object.assign({rules: RULES}, input === undefined ? {} : {input}));
    const timers = [];
    const service = load(root, {dependencies: {
        fs: {readFileSync: p => p.endsWith('vetro-remap.json') ? disk : '', writeFileSync: (p, s) => { disk = s; }, renameSync() {}, unlinkSync() {}},
        './physical-input.js': {Bridge},
        './mqtt-bridge.js': Object.assign({}, mqtt, {MqttBridge: FakeMqtt}),
        './platform.js': {start() {}, status: () => ({agent: {connected: true}}), execute: () => Promise.resolve({exit_code: 0, stdout: ''})}
    }, setInterval: fn => { timers.push(fn); return {unref() {}}; }});
    service.tick = async () => { timers.forEach(fn => fn()); for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
    return service;
}
function post(service, body) {
    return new Promise(resolve => {
        const req = new EventEmitter(); req.method = 'POST'; req.url = '/input';
        service.router(req, {writeHead(code) { this.code = code; }, end(s) { resolve(JSON.parse(s)); }});
        req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end');
    });
}
const saved = () => JSON.parse(disk).input;
// What 0.7.5 (4694aa46 main.js restoreInput) restores from the saved setting: the remote of that name, the saved node among several.
// (Its key-capability read is left out: these remotes have one node each.)
function olderVetroRemote(pref, remotes) {
    if (!pref || pref.enabled !== true || typeof pref.device !== 'string') return null;
    const candidates = remotes.filter(d => d.selectable && d.name === pref.device);
    return candidates.length === 1 ? candidates[0] : candidates.find(d => d.node === pref.node) || null;
}

(async () => {
    // The Remapper's switch: every remote held, the Bluetooth remote named for an older Vetro.
    let service = boot(); await service.tick();
    assert.equal((await post(service, {device: devices[0].node, mode: 'filter'})).ok, true);
    assert.deepEqual(saved(), {enabled: true, all: true, device: 'Smart Control 2016', node: '/dev/input/event5'});
    assert.equal(olderVetroRemote(saved(), devices).node, '/dev/input/event5', 'an older Vetro finds the remote after a Go back');
    assert.equal(olderVetroRemote({enabled: true, device: 'all'}, devices), null, 'as it did not with the remote "all"');
    assert.equal(service.context.inputSnapshot().policy.device, 'all', 'the status still says every remote');

    // A remote chosen by an earlier Vetro stays the one named, while every remote is held.
    service = boot({enabled: true, device: 'Smart Control', node: '/dev/input/event4'}); await service.tick();
    assert.equal((await post(service, {device: devices[0].node, mode: 'filter'})).ok, true);
    assert.deepEqual(saved(), {enabled: true, all: true, device: 'Smart Control', node: '/dev/input/event4'});

    // No Bluetooth remote: the first one.
    list = devices.slice(0, 2);
    service = boot(); await service.tick();
    assert.equal((await post(service, {device: devices[0].node, mode: 'filter'})).ok, true);
    assert.deepEqual(saved(), {enabled: true, all: true, device: 'wt61p807 rc device', node: '/dev/input/event2'});
    list = devices;

    // A 0.7.6 test build's "all" is written again on the restore round, and every remote is held as before.
    helpers.length = 0;
    service = boot({enabled: true, device: 'all', auto: true}); await service.tick(); await service.tick();
    assert.deepEqual(saved(), {enabled: true, all: true, device: 'Smart Control 2016', node: '/dev/input/event5', auto: true});
    assert.deepEqual(helpers.filter(h => h.current.mode === 'filter').map(h => h.current.node).sort(), devices.map(d => d.node));
    const once = disk; await service.tick(); await service.tick();
    assert.equal(disk, once, 'written once, not on every round');

    // MQTT key events while every remote is held: no listen-only helper on the named remote (the interception's helpers send the keys).
    helpers.length = 0;
    service = boot({enabled: true, all: true, device: 'Smart Control 2016', node: '/dev/input/event5'}); await service.tick();
    service.context.bridge.config = mqtt.validateConfig({host: 'broker', keyEvents: {mode: 'all'}});
    await service.tick(); await service.tick();
    assert.equal(helpers.filter(h => h.current.mode === 'observe').length, 0, 'no listen-only helper');
    assert.equal(helpers.filter(h => h.current.mode === 'filter').length, 3);
    console.log('PASS every remote: saved with one remote named for an older Vetro, a test build\'s "all" written again, no key-event helper beside it');
})().catch(e => { console.error(e); process.exit(1); });
