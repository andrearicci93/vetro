'use strict';
// MQTT key events in the service: a listen-only helper runs while the setting is on (and only then), and a press is sent once,
// by the interception when it holds the remote, else by the listen-only helper.
const assert = require('assert').strict, path = require('path');
const load = require('./service-harness.cjs'), root = path.resolve(__dirname, '..');
const mqtt = require('../service/mqtt-bridge.js');
let disk = JSON.stringify({rules: [], input: {enabled: false}});
const helpers = [], sent = [];
class Bridge {
    constructor(execute, onEvent) { this.onEvent = onEvent; this.current = {mode: 'off', connected: false}; helpers.push(this); }
    inventory() { return Promise.resolve([{name: 'Smart Control 2016', node: '/dev/input/event9', unique: true, selectable: true}]); }
    status() { return {policy: this.current, events: [], error: null}; }
    stop() { this.current = {mode: 'off', connected: false}; }
    async start(device, mode, tokens) { this.current = {mode, connected: true, device, tokens}; return this.status(); }
}
function FakeMqtt() { this.config = null; this.event = () => {}; this.start = () => {}; this.setTopics = () => {}; this.channelCommandTopic = () => 'x'; this.backlightCommandTopic = () => 'y';
    this.status = () => ({}); this.configure = c => { this.config = c; }; this.publishKey = e => { sent.push(e.code); }; }
const timers = [];
const service = load(root, {dependencies: {
    fs: {readFileSync: p => p.endsWith('vetro-remap.json') ? disk : '', writeFileSync: (p, s) => { disk = s; }, renameSync() {}, unlinkSync() {}},
    './physical-input.js': {Bridge},
    './mqtt-bridge.js': Object.assign({}, mqtt, {MqttBridge: FakeMqtt}),
    './platform.js': {start() {}, status: () => ({agent: {connected: true}}), execute: () => Promise.resolve({exit_code: 0, stdout: ''})}
}, setInterval: fn => { timers.push(fn); return {unref() {}}; }});
const tick = async () => { timers.forEach(fn => fn()); for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const c = service.context, physical = c.physical;
const down = code => ({type: 1, code, action: 'down', decision: 'native'});
(async () => {
    await tick();
    assert.equal(helpers.length, 1, 'setting off: no extra helper is started');
    c.bridge.config = mqtt.validateConfig({host: 'broker', keyEvents: {mode: 'all'}});
    await tick();
    const observer = helpers[1];
    assert.ok(observer, 'setting on: a helper is started');
    assert.equal(observer.current.mode, 'observe', 'listen-only: the remote is never grabbed for this');
    assert.deepEqual(Array.from(observer.current.tokens), []);
    observer.onEvent(down(103));
    assert.deepEqual(sent, [103], 'the listen-only helper sends the press');
    physical.current = {mode: 'observe', connected: true};   // the Remapper listening: the observer already sends, no second copy
    physical.onEvent(down(108));
    physical.current = {mode: 'filter', connected: true};    // interception: the observer reads nothing (grab), the interception sends
    physical.onEvent(down(28));
    assert.deepEqual(sent, [103, 28]);
    c.bridge.config = Object.assign({}, c.bridge.config, {enabled: false});
    await tick();
    assert.equal(observer.current.mode, 'off', 'MQTT off: the helper is stopped');
    console.log('PASS MQTT key events service: helper only while on, listen-only, one message per press');
})().catch(e => { console.error(e); process.exit(1); });
