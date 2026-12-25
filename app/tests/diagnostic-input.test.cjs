'use strict';
// The input section of the diagnostic export, read by the service itself: which kind of remote the interception holds, and how many other
// remotes with keys it leaves to Samsung. A 2021 TV with its IR remote held and the Bluetooth Smart Remote beside it: the Smart Remote's
// Vol shows Samsung's bar, its Guide opens Samsung's guide over Vetro's.
require('./short-report-waits.cjs');
const assert = require('assert').strict;

const KEYED = {'event0': '1000 0 0 4', 'event2': '1c000 0 0 0 4', 'event4': '1c000 0 0 0 4', 'event5': '1c000 0 0 0 4', 'event18': '1c000 0 0 0 4'};
const fs = {readFileSync: function (file) {
    const m = /^\/sys\/class\/input\/(event\d+)\/device\/capabilities\/key$/.exec(file);
    if (m) { if (KEYED[m[1]]) return KEYED[m[1]] + '\n'; throw Error('ENOENT'); }
    return '';
}};
const service = require('./service-harness.cjs')(require('path').resolve(__dirname, '..'), {dependencies: {fs: fs}});
const commands = [];
service.context.agentExecute = function (cmd) { commands.push(cmd); return Promise.reject(Error('not in this test')); };
service.context.inventoryNodes = [
    {name: 'sdp-mcirb', node: '/dev/input/event0', selectable: true, bus: '0019'},
    {name: 'wt61p807 rc device', node: '/dev/input/event2', selectable: true, bus: '0006'},
    {name: 'Smart Control', node: '/dev/input/event4', selectable: true, bus: '0006'},
    {name: 'Smart Control 2016', node: '/dev/input/event5', selectable: true, bus: '0005'},
    {name: 'Smart Control 2016', node: '/dev/input/event18', selectable: true, pointer: true, bus: '0005'},
    // Vetro's own copy of the held remote and a node without keys: not remotes.
    {name: 'vetro-forwarded-remote', node: '/dev/input/event19', selectable: false, bus: '0006'},
    {name: 'gpio-keys', node: '/dev/input/event7', selectable: true, bus: '0019'}
];
require('vm').runInContext(`
remapStore.input={enabled:true,auto:false,device:'wt61p807 rc device',node:'/dev/input/event2'};
physical.inventory=function(){return Promise.resolve(inventoryNodes);};
physical.status=function(){return {policy:held?{mode:'filter',device:'wt61p807 rc device',node:'/dev/input/event2',connected:true}:{mode:'off',connected:false},events:[],error:null};};
var held=true;
`, service.context);

function request() {
    return new Promise(resolve => {
        const res = {setHeader() {}, writeHead(code) { res.code = code; }, end: text => resolve(JSON.parse(text))};
        service.router({method: 'GET', url: '/diagnostics/download', headers: {}}, res);
    });
}

(async () => {
    const held = (await request()).sections.input;
    assert.equal(held.status, 'ok', JSON.stringify(held));
    assert.equal(held.data.connected, true);
    // The IR receiver held; four other nodes report keys (gpio-keys has none, Vetro's copy is not selectable), two of them Bluetooth.
    assert.equal(held.data.heldBus, 'virtual');
    assert.equal(held.data.unheldKeyNodes, 4);
    assert.equal(held.data.unheldBluetoothNodes, 2);
    // Nothing held: no kind, and every node with keys is left to Samsung.
    service.context.held = false;
    const off = (await request()).sections.input;
    assert.equal(off.status, 'ok', JSON.stringify(off));
    assert.equal(off.data.heldBus, null);
    assert.equal(off.data.unheldKeyNodes, 5);
    assert.equal(off.data.unheldBluetoothNodes, 2);
    // A remote's own name never reaches the export through these fields.
    assert.equal(JSON.stringify(held.data).indexOf('Smart Control'), -1);
    assert.equal(held.data.heldNodes, 1);
    assert.equal(off.data.heldNodes, 0, 'nothing held is 0, not left out');

    // Every remote held (one helper each): the IR receiver's two nodes and the Bluetooth key node. The Bluetooth pointer node and the
    // rc-empty receiver are left to the TV.
    function helper(node) { return {status: function () { return {policy: {mode: 'filter', device: 'x', node: node, connected: true}, events: [], error: null}; }}; }
    require('vm').runInContext(`held=true;physical.status=function(){return {policy:{mode:'filter',device:'wt61p807 rc device',node:'/dev/input/event2',connected:true},events:[],error:null};};
remapStore.input={enabled:true,device:'all'};`, service.context);
    service.context.extraInputs = [helper('/dev/input/event4'), helper('/dev/input/event5')];
    const all = (await request()).sections.input;
    assert.equal(all.status, 'ok', JSON.stringify(all));
    assert.equal(all.data.heldNodes, 3);
    assert.equal(all.data.heldBus, 'mixed', 'IR and Bluetooth nodes held');
    assert.equal(all.data.unheldKeyNodes, 2);
    assert.equal(all.data.unheldBluetoothNodes, 1);
    assert.equal(all.data.unheldPointerNodes, 1);
    assert.equal(all.data.sameNameCount, null, 'every remote: no one saved remote to look up');
    // Saved with one remote named for an older Vetro (main.js everyRemote): still every remote, not that one.
    require('vm').runInContext(`remapStore.input={enabled:true,all:true,device:'Smart Control 2016',node:'/dev/input/event5'};`, service.context);
    const named = (await request()).sections.input.data;
    assert.deepEqual([named.sameNameCount, named.savedPresent, named.savedNodePresent, named.heldNodes], [null, null, null, 3]);
    // Nodes of one kind: that kind. Every node with keys held: the counts read 0.
    service.context.extraInputs = [helper('/dev/input/event4')];
    assert.equal((await request()).sections.input.data.heldBus, 'virtual');
    service.context.extraInputs = ['/dev/input/event0', '/dev/input/event4', '/dev/input/event5', '/dev/input/event18'].map(helper);
    const every = (await request()).sections.input.data;
    assert.deepEqual([every.heldNodes, every.unheldKeyNodes, every.unheldBluetoothNodes, every.unheldPointerNodes], [5, 0, 0, 0]);
    service.context.extraInputs = [];

    // The helpers' logs, read by the command the service sends, run here in sh on a folder standing in for /tmp: one log per node, the
    // six newest only, the newest helper's exception last; the Remocon lines of a current log win over the previous helpers' logs.
    const os = require('os'), fsReal = require('fs'), path = require('path'), dir = fsReal.mkdtempSync(path.join(os.tmpdir(), 'vetro-input-logs-'));
    const command = commands.filter(function (c) { return c.indexOf('vetro-input-event') >= 0; }).pop();
    assert.ok(command, 'the diagnostics read the helpers\' logs');
    const at = Date.now() / 1000 - 1000;
    function log(name, text, age) { const f = path.join(dir, name); fsReal.writeFileSync(f, text); fsReal.utimesSync(f, at + age, at + age); }
    for (let i = 0; i < 7; i++) log('vetro-input-event' + (30 + i) + '.log', 'IOException: stale failure ' + i + '\n', i);
    log('vetro-input-event2.log', 'remocon phys: set\nIOException: older failure\n', 10);
    log('vetro-input-event5.log', 'remocon phys: unset errno 22\nremocon copy: marked\nInvalidOperationException: newest failure\nremocon subtype: set\n', 20);
    log('vetro-input-event5.prev.log', 'IOException: remote input device disconnected\nremocon phys: set other size\n', 30);
    const out = require('child_process').execFileSync('sh', ['-c', command.split('/tmp/vetro-input-').join(dir + '/vetro-input-')], {encoding: 'utf8'});
    const report = require('../service/diagnostic-report.js'), parts = report.parts(out);
    assert.equal(parts.length, 6, out);
    assert.equal(parts[0].indexOf('stale failure 0'), -1, 'only the six newest logs');
    assert.equal(parts[0].indexOf('stale failure 1'), -1);
    assert.ok(parts[0].indexOf('older failure') >= 0 && parts[0].indexOf('remocon') < 0);
    const projected = report.projectors.input({helperLog: parts[0], prevHelperLog: parts[1], remoconSubtype: parts[2], remoconPhys: parts[4], remoconCopy: parts[5]});
    assert.equal(projected.helperError, 'InvalidOperationException: newest failure', 'the newest helper\'s words come last');
    assert.equal(projected.prevHelperError, 'IOException: remote input device disconnected');
    // With one helper per remote their errors come joined (main.js fillFilter): the export names the first instead of "other".
    assert.equal(report.projectors.input({failure: 'input helper launch failed; input helper launch failed; input helper launch failed'}).failure, 'helper-launch-failed', 'several remotes that failed the same way');
    assert.equal(report.projectors.input({failure: 'input helper disconnected; original keys released'}).failure, 'helper-disconnected', 'a message with "; " of its own');
    assert.equal(report.projectors.input({failure: 'input helper disconnected; original keys released; input helper launch failed'}).failure, 'helper-disconnected');
    assert.equal(report.projectors.input({failure: 'something new; input helper launch failed'}).failure, 'other', 'an unknown first error stays other');
    assert.equal(report.projectors.input({failure: 'input helper launch failed twice; input helper launch failed'}).failure, 'other', 'only a whole known message names it');
    // The restore loop throws the same words with a capital letter (main.js restoreInput) as the Remapper's listen does lowercase: both
    // name the reason, so a report of a TV that holds nothing says no-remotes instead of the empty word other.
    assert.equal(report.projectors.input({failure: 'No physical remote devices found'}).failure, 'no-remotes', 'the capitalised form names it too');
    assert.equal(report.projectors.input({history: [{secondsAgo: 5, kind: 'failed', why: 'No physical remote devices found'}]}).history[0].event, 'failed no-remotes');
    assert.equal(parts[4], 'remocon phys: unset errno 22', 'a current helper\'s line wins over a newer .prev.log');
    assert.equal(parts[5], 'remocon copy: marked');
    // No log at all: every part empty, nothing read from the pipe.
    fsReal.rmSync(dir, {recursive: true});fsReal.mkdirSync(dir);
    assert.deepEqual(report.parts(require('child_process').execFileSync('sh', ['-c', command.split('/tmp/vetro-input-').join(dir + '/vetro-input-')], {encoding: 'utf8', input: 'remocon subtype: pipe\nremocon node: pipe\nremocon phys: pipe\nremocon copy: pipe\n'})), ['', '', '', '', '', '']);
    fsReal.rmSync(dir, {recursive: true});
    console.log('PASS diagnostics input section: nodes held and their kind (one or every remote), other input nodes with keys, Bluetooth and pointer counts, the helpers\' logs');
})().catch(e => { console.error(e); process.exitCode = 1; });
