'use strict';
// The input section of the diagnostic export, read by the service itself: which kind of remote the interception holds, and how many other
// remotes with keys it leaves to Samsung. A 2021 TV with its IR remote held and the Bluetooth Smart Remote beside it: the Smart Remote's
// Vol shows Samsung's bar, its Guide opens Samsung's guide over Vetro's.
const assert = require('assert').strict;

const KEYED = {'event0': '1000 0 0 4', 'event2': '1c000 0 0 0 4', 'event4': '1c000 0 0 0 4', 'event5': '1c000 0 0 0 4', 'event18': '1c000 0 0 0 4'};
const fs = {readFileSync: function (file) {
    const m = /^\/sys\/class\/input\/(event\d+)\/device\/capabilities\/key$/.exec(file);
    if (m) { if (KEYED[m[1]]) return KEYED[m[1]] + '\n'; throw Error('ENOENT'); }
    return '';
}};
const service = require('./service-harness.cjs')(require('path').resolve(__dirname, '..'), {dependencies: {fs: fs}});
service.context.agentExecute = function () { return Promise.reject(Error('not in this test')); };
service.context.inventoryNodes = [
    {name: 'sdp-mcirb', node: '/dev/input/event0', selectable: true, bus: '0019'},
    {name: 'wt61p807 rc device', node: '/dev/input/event2', selectable: true, bus: '0006'},
    {name: 'Smart Control', node: '/dev/input/event4', selectable: true, bus: '0006'},
    {name: 'Smart Control 2016', node: '/dev/input/event5', selectable: true, bus: '0005'},
    {name: 'Smart Control 2016', node: '/dev/input/event18', selectable: true, bus: '0005'},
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
    console.log('PASS diagnostics input section: kind of remote held, other input nodes with keys and how many are Bluetooth');
})().catch(e => { console.error(e); process.exitCode = 1; });
