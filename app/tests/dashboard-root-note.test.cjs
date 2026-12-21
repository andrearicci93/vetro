'use strict';
// The dashboard says whether this TV needs the companion TPK at all, and what to do about it. Four routes, four answers:
// physmap (package), vddebugmenu, sdb-archive, and an app-only build that must stay quiet.
const assert = require('assert').strict, vm = require('vm');
const html = require('../service/dashboard.js')();
const nodes = {};
const el = id => nodes[id] || (nodes[id] = {value: '', hidden: true, innerHTML: '', textContent: '', className: '', focus() {}});
const sandbox = {
    document: {getElementById: el, querySelectorAll: () => [], addEventListener() {}, hidden: false},
    console, setInterval() {}, setTimeout() {}, clearTimeout() {},
    // The page starts its own reads on load; answer them in the shapes it expects so nothing throws in the background.
    fetch: async url => ({ok: true, json: async () => url.startsWith('/apps') ? {apps: [], summary: {total: 0}}
        : url === '/remap' ? {rules: []}
        : url === '/input' ? {devices: [], status: {policy: {mode: 'off'}, events: []}}
        : url.startsWith('/monitor') ? {scope: 'summary', ts: Date.now(), cpu: {cores: []}, memory: {}, network: []}
        : {}})
};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const note = () => el('rootNote');
const title = () => el('rootNoteTitle').textContent;
const text = () => el('rootNoteText').textContent;
const steps = () => el('rootNoteSteps').innerHTML;

// physmap, agent not connected: the card says the package is what is missing and how to install it.
sandbox.renderRootNote({mode: 'tv-integration', rootBackendDetection: {source: 'firmware', platformVersion: '6.5'}, rooting: {backend: 'physmap', phase: 'agent-callback'}, agent: {connected: false}});
assert.equal(note().hidden, false, 'the note is shown');
assert.match(note().className, /need/, 'it asks for something');
assert.match(title(), /needs Vetro Root Companion/);
assert.match(text(), /Tizen 6\.5/, 'the Tizen version it turned on is named');
assert.match(text(), /no SDB route, so root comes from Vetro Root Companion/);
assert.equal((steps().match(/<li>/g) || []).length, 4, 'four steps, install to green card');
assert.match(steps(), /VetroPhysmapPersist/);
assert.match(steps(), /COLD REBOOT REQUIRED: unplug the TV from the wall for 10 seconds/, 'the cold start is spelled out, and only when the screen asks for it');
assert.match(steps(), /normal restart is not enough/);
assert.match(steps(), /If this card is still yellow, send the report/);

// physmap with a failure: the package is installed and it tried, so do not send anyone to install it again.
sandbox.renderRootNote({mode: 'tv-integration', rootBackendDetection: {source: 'firmware', platformVersion: '6.5'}, rooting: {backend: 'physmap', phase: 'error', failure: {code: 'physmapMmap'}}, agent: {connected: false}});
assert.match(title(), /started and stopped/, 'a failure is not a missing package');
assert.match(text(), /installed on this TV and it tried/);
assert.doesNotMatch(text(), /Until it is installed/, 'it does not ask for an install that already happened');
assert.equal((steps().match(/<li>/g) || []).length, 3, 'three steps: read the screen, download, send');
assert.match(steps(), /line under NEXT/, 'the package screen is where the answer is');
assert.match(steps(), /bundle\.zip/);

// physmap, connected: nothing left to do.
sandbox.renderRootNote({mode: 'tv-integration', rooting: {backend: 'physmap'}, agent: {connected: true, uid: 0}});
assert.match(note().className, /ok/);
assert.match(title(), /active through the companion TPK/);
assert.equal(steps(), '', 'green needs no steps');

// vddebugmenu: no package on this firmware, and the report's own word says why the menu was not tried.
sandbox.renderRootNote({mode: 'tv-integration', rootBackendDetection: {declined: 'platform-unknown'}, rooting: {backend: 'vddebugmenu', failure: {code: 'preflight-failed'}}, agent: {connected: false}});
assert.match(title(), /no TPK on this firmware/);
assert.match(text(), /Tizen version could not be read/);
assert.match(text(), /Last failure: preflight-failed/);
assert.equal((steps().match(/<li>/g) || []).length, 3);

sandbox.renderRootNote({mode: 'tv-integration', rootBackendDetection: {declined: 'platform-outside-window'}, rooting: {backend: 'vddebugmenu'}, agent: {connected: false}});
assert.match(text(), /outside 6 to 9/);

// sdb-archive: no package either.
sandbox.renderRootNote({mode: 'tv-integration', rooting: {backend: 'sdb-archive'}, agent: {connected: false}});
assert.match(title(), /SDB is used here/);

// app-only: no root at all, so the card stays out of the way.
sandbox.renderRootNote({mode: 'app-only', rooting: {backend: null}, agent: {connected: false}});
assert.equal(note().hidden, true);

// Whatever the TV reports stays text: the prose goes in through textContent and the steps are fixed HTML, so a firmware
// string cannot become markup.
sandbox.renderRootNote({mode: 'tv-integration', rootBackendDetection: {platformVersion: '<img src=x onerror=alert(1)>'}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /<img src=x/, 'the value is kept as text');
assert.ok(!/onerror/.test(steps()), 'no TV value reaches the fixed step markup');
assert.ok(!/onerror/.test(title()));

console.log('PASS the dashboard says whether this TV needs the companion TPK, and how to get it');
