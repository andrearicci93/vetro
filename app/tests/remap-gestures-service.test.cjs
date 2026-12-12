'use strict';
// Double press and Hold in the service: saved and read back through /remap, kept under "gestures" on disk, the interception's keys
// unchanged, a key without a gesture still runs at once with no timer, and the detector cleared by every stop of the bridge.
const assert = require('assert').strict, path = require('path'), vm = require('vm'), EventEmitter = require('events');
const load = require('./service-harness.cjs'), root = path.resolve(__dirname, '..');
const {launchCommand} = require('../service/dock-catalog.js').hbbtvLink;
const control = require('../service/control.js'), tvState = require('../service/tv-state.js');
let power = '[memory] memory/pm/state = Int32: 1\n';

let disk = JSON.stringify({rules: [{id: 'physical_529', enabled: true, trigger: {type: 'physical', value: '529'}, actions: [{type: 'launch', appId: 'app.youtube'}]}], input: {enabled: false}});
let pending = null, now = 1000000;
const timers = [];
const fakeSetTimeout = (fn, ms) => { const t = {fn, at: now + ms, unref() {}}; timers.push(t); return t; };
const fakeClearTimeout = t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
const fsStub = {readFileSync: p => p.endsWith('vetro-remap.json') ? disk : '', writeFileSync: (p, s) => { pending = s; }, renameSync() { disk = pending; }, unlinkSync() { pending = null; }};
function boot() {
    const service = load(root, {listen: false, setInterval: () => ({unref() {}}), setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, dependencies: {fs: fsStub}});
    service.context.__now = () => now;
    vm.runInContext('Date.now = function () { return __now(); };', service.context);
    return service;
}
const service = boot(), c = service.context;
const commands = [];
c.agentExecute = async (command) => { if (command === tvState.POWER_READ) { commands.push('read'); return {exit_code: 0, stdout: power}; } commands.push(command === control.SCREEN_OFF_COMMAND ? 'screenoff' : command); return {exit_code: 0, stdout: 'i 0\n'}; };
c.inputLifecycleActive = true;
const ran = () => commands.splice(0).map(x => x.indexOf('app.') >= 0 ? x.match(/app\.[a-z]+/)[0] : x);
const settle = async () => { for (let i = 0; i < 6; i++) { await c.actionQueue; await new Promise(r => setImmediate(r)); } };
// Only the timers armed after start-up are driven, in time order.
let base = 0;
async function advance(ms) {
    const end = now + ms;
    for (;;) {
        const due = timers.slice(base).filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at; fakeClearTimeout(due); due.fn();
    }
    now = end; await settle();
}
const NODE = '/dev/input/event5';
const ev = (action, code, node) => c.physical.onEvent({type: 1, code, action, decision: 'blocked', node: node || NODE});
function request(method, url, body) {
    return new Promise(resolve => {
        const req = new EventEmitter(); req.method = method; req.url = url; req.headers = {};
        service.router(req, {setHeader() {}, writeHead(code) { this.code = code; }, end(s) { resolve({code: this.code || 200, body: JSON.parse(s)}); }});
        if (body !== undefined) { req.emit('data', Buffer.from(JSON.stringify(body))); }
        req.emit('end');
    });
}
const single = (code, appId, extra) => Object.assign({id: 'physical_' + code, enabled: true, trigger: {type: 'physical', value: code}, actions: [{type: 'launch', appId}]}, extra || {});
const gesture = (type, code, appId) => ({id: type + '_' + code, enabled: true, trigger: {type, value: code}, actions: [{type: 'launch', appId}]});

(async () => {
    base = timers.length;
    const tokensBefore = JSON.stringify(c.inputTokens());

    // a key with no gesture: at once, and no timer
    ev('down', 529); await settle();
    assert.deepEqual(ran(), ['app.youtube']);
    assert.equal(timers.length - base, 0, 'no timer for a key without a gesture');

    // saved through /remap, refused where it does not belong
    const plain = JSON.parse(disk).rules;
    let r = await request('POST', '/remap', {rules: plain.concat([gesture('double', '226', 'app.double')])});
    assert.equal(r.code, 400); assert.match(r.body.error, /Single press/);
    r = await request('POST', '/remap', {rules: plain.concat([single('164', 'app.play'), gesture('hold', '164', 'app.bar')])});
    assert.equal(r.code, 400); assert.match(r.body.error, /only on the app keys/, 'Play/Pause keeps its Game Bar hold');
    const rules = plain.concat([single('226', 'app.single'), gesture('double', '226', 'app.double'), gesture('hold', '226', 'app.hold'),
        {id: 'physical_116', enabled: true, trigger: {type: 'physical', value: '116'}, actions: [{type: 'screenoff'}]}]);
    r = await request('POST', '/remap', {rules});
    assert.equal(r.code, 200); assert.equal(r.body.persisted, true);
    const saved = JSON.parse(disk);
    assert.deepEqual(saved.gestures.map(x => x.id), ['double_226', 'hold_226']);
    assert.deepEqual(saved.rules.map(x => x.id), ['physical_529', 'physical_226', 'physical_116']);
    assert.equal(saved.input.enabled, false, 'the rest of the file is kept');
    r = await request('GET', '/remap');
    assert.deepEqual(r.body.rules.map(x => x.id), ['physical_529', 'physical_226', 'double_226', 'hold_226', 'physical_116'], 'read back after the save');
    assert.deepEqual(JSON.parse(JSON.stringify(boot().context.remapStore.rules.map(x => x.id).sort())), ['double_226', 'hold_226', 'physical_116', 'physical_226', 'physical_529'], 'and after a restart');
    // the interception holds the same keys as without the gestures (plus 226 and 116, for their Single press rules)
    const withSingles = JSON.parse(JSON.stringify(c.inputTokens()));
    c.remapStore.rules = c.remapStore.rules.filter(x => x.trigger.type === 'physical');
    assert.deepEqual(JSON.parse(JSON.stringify(c.inputTokens())), withSingles, 'a gesture adds no key to the interception');
    assert.notEqual(JSON.stringify(withSingles), tokensBefore);
    r = await request('POST', '/remap', {rules}); assert.equal(r.code, 200);
    base = timers.length;

    // the HTTP run is not a way in
    r = await request('POST', '/remap/run', {type: 'double', value: '226'});
    assert.equal(r.code, 400);
    assert.deepEqual(ran(), []);

    // one tap: the Single press after the window
    ev('down', 226); await advance(80); ev('up', 226); await settle();
    assert.deepEqual(ran(), []);
    await advance(350);
    assert.deepEqual(ran(), ['app.single']);
    // two taps: the Double press at the second press, nothing else
    ev('down', 226); await advance(80); ev('up', 226); await advance(150); ev('down', 226); await settle();
    assert.deepEqual(ran(), ['app.double']);
    await advance(800); ev('up', 226); await advance(1000);
    assert.deepEqual(ran(), []);
    // held: the Hold, once
    ev('down', 226); await advance(699); assert.deepEqual(ran(), []);
    await advance(1); assert.deepEqual(ran(), ['app.hold']);
    ev('repeat', 226); await advance(500); ev('up', 226); await advance(1000);
    assert.deepEqual(ran(), []);
    // another key while 226 waits: 226's Single press first, then the other key's shortcut
    ev('down', 226); await advance(60); ev('up', 226); ev('down', 116); await settle();
    assert.deepEqual(ran(), ['app.single', 'screenoff']);
    await advance(1000); assert.deepEqual(ran(), []);

    // saving the rules while a press waits: it never runs
    ev('down', 226); await advance(60); ev('up', 226);
    assert.equal(c.pressGestures.pending().phase, 'gap');
    r = await request('POST', '/remap', {rules}); assert.equal(r.code, 200);
    assert.equal(c.pressGestures.pending(), null, 'cleared by the save, not only made harmless');
    await advance(1000); assert.deepEqual(ran(), []);
    // a remote lost while a press waits: same
    ev('down', 226);
    c.physicalHooks.onStop({connected: true, reason: 'gone'});
    await advance(2000); ev('up', 226); await advance(1000);
    assert.deepEqual(ran(), []);
    assert.equal(c.pressGestures.pending(), null);

    // deleting the Single press while its gestures remain is refused; deleting them together is fine
    r = await request('POST', '/remap', {rules: rules.filter(x => x.id !== 'physical_226')});
    assert.equal(r.code, 400);
    assert.ok(c.remapStore.rules.some(x => x.id === 'double_226'), 'nothing changed');
    r = await request('POST', '/remap', {rules: rules.filter(x => x.trigger.value !== '226')});
    assert.equal(r.code, 200); assert.equal(JSON.parse(disk).gestures, undefined, 'no empty key left on disk');
    ev('down', 226); await settle(); ev('up', 226); await advance(1000);
    assert.deepEqual(ran(), [], 'no rule on 226 any more');
    // a Single press that is Do nothing, and a Double press with a condition: the same handling as any shortcut
    r = await request('POST', '/remap', {rules: [{id: 'physical_560', enabled: true, trigger: {type: 'physical', value: '560'}, actions: [{type: 'none'}]},
        {id: 'double_560', enabled: true, trigger: {type: 'double', value: '560'}, actions: [{type: 'launch', appId: 'app.tvplus'}, {type: 'when', screen: 'on'}]}]});
    assert.equal(r.code, 200);
    ev('down', 560); await advance(60); ev('up', 560); await advance(400);
    assert.deepEqual(ran(), [], 'the key is off: its single press runs nothing, after the wait');
    ev('down', 560); await advance(60); ev('up', 560); await advance(100); ev('down', 560); await settle(); ev('up', 560);
    assert.deepEqual(ran(), ['read', 'app.tvplus'], 'the condition is read once, then the Double press runs');
    power = '[memory] memory/pm/state = Int32: 3\n';
    ev('down', 560); await advance(60); ev('up', 560); await advance(100); ev('down', 560); await settle(); ev('up', 560); await advance(1000);
    assert.deepEqual(ran(), ['read'], 'Picture Off: the Double press does not run, and nothing else does either');
    console.log('PASS remapper gestures service: /remap save and readback, disk key, same interception keys, no timer without a gesture, double/hold/order, cleared on save and on a lost remote, no orphans, Do nothing and conditions');
})().catch(e => { console.error(e); process.exitCode = 1; });
