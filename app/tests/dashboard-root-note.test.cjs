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

// physmap, package inventory confirms absence: the card says how to install it.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: false, stale: false}, rootBackendDetection: {source: 'firmware', platformVersion: '6.5'}, rooting: {backend: 'physmap', phase: 'agent-callback'}, agent: {connected: false}});
assert.equal(note().hidden, false, 'the note is shown');
assert.match(note().className, /need/, 'it asks for something');
assert.match(title(), /needs Vetro Root Companion/);
assert.match(text(), /Tizen 6\.5/, 'the Tizen version it turned on is named');
assert.match(text(), /no SDB route, so root comes from Vetro Root Companion/);
assert.equal((steps().match(/<li>/g) || []).length, 4, 'four steps, install to green card');
assert.match(steps(), /Apps2Samsung/);
assert.match(steps(), /search for <strong>Vetro Root Companion<\/strong> and download and install it from the catalog/);
assert.doesNotMatch(steps(), /build folder|VetroPhysmapPersist|unsigned/);
assert.match(steps(), /COLD REBOOT REQUIRED: unplug the TV from the wall for 10 seconds/, 'the cold start is spelled out, and only when the screen asks for it');
assert.match(steps(), /normal restart is not enough/);
assert.match(steps(), /If this card is still yellow, send the report/);

// Restore shares the package ID but is not the install Companion; say so explicitly.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: false, variant: 'restore', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /Vetro Root Companion Restore, not the install Companion/);
assert.match(steps(), /Apps2Samsung/);

// Legacy labels are shown as the name the TV actually exposes.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, variant: 'install', label: 'Vetro Physmap Persist', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /Vetro Physmap Persist is installed/);
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: false, variant: 'restore', label: 'Vetro Physmap Restore', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /Vetro Physmap Restore, not the install Companion/);

// An ambiguous package-only result never becomes a confirmed install or absence.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: null, variant: 'unknown', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /If it is already installed, open it; otherwise install it from Apps2Samsung/);
assert.doesNotMatch(text(), /current package inventory does not show it/);

// A stale Restore label is also described as last-seen evidence, not as the root app.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: null, variant: 'restore', stale: true}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /last app inventory identified Vetro Root Companion Restore/);
assert.match(text(), /do not use Restore for root/);

// physmap with a failure and a confirmed install: do not send anyone to install it again.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: false}, rootBackendDetection: {source: 'firmware', platformVersion: '6.5'}, rooting: {backend: 'physmap', phase: 'error', failure: {code: 'physmapMmap'}}, agent: {connected: false}});
assert.match(title(), /installed, but root is not connected/, 'a failure is not a missing package');
assert.match(text(), /Vetro Root Companion is installed/);
assert.match(text(), /Do not install it again/);
assert.doesNotMatch(text(), /Until it is installed/, 'it does not ask for an install that already happened');
assert.equal((steps().match(/<li>/g) || []).length, 3, 'three steps: read the screen, download, send');
assert.match(steps(), /line under NEXT/, 'the package screen is where the answer is');
assert.match(steps(), /bundle\.zip/);

// physmap, installed but never opened (or waiting after a reboot): open it, do not reinstall it.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: false}, rooting: {backend: 'physmap', phase: 'agent-callback'}, agent: {connected: false}});
assert.match(title(), /installed, waiting for it/);
assert.match(text(), /agent is not connected yet/);
assert.match(text(), /Do not install it again/);
assert.doesNotMatch(steps(), /Apps2Samsung/);
assert.match(steps(), /Open <strong>Vetro Root Companion<\/strong>/);
assert.match(steps(), /Only if its screen says COLD REBOOT REQUIRED/);

// No current inventory: never claim absence, and make the install step conditional.
sandbox.renderRootNote({mode: 'tv-integration', rooting: {backend: 'physmap', phase: 'agent-callback'}, agent: {connected: false}});
assert.match(text(), /If it is already installed, open it; otherwise install it from Apps2Samsung/);
assert.match(steps(), /If it is already installed, skip this step/);

// A stale positive is reported as last-seen evidence, not as a current fact.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: true}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(title(), /waiting for Vetro Root Companion/);
assert.doesNotMatch(title(), /Companion is installed, waiting/);
assert.match(text(), /last TV inventory saw Vetro Root Companion installed/);
assert.match(text(), /If it is still installed, do not install it again/);

// A failure without presence evidence must not invent “the package started”.
sandbox.renderRootNote({mode: 'tv-integration', rooting: {backend: 'physmap', failure: {code: 'agent-disconnected'}}, agent: {connected: false}});
assert.match(title(), /route did not connect/);
assert.match(text(), /has not confirmed it is installed/);
assert.doesNotMatch(text(), /package is installed on this TV and it tried/);

// physmap, connected with the install variant confirmed: nothing left to do.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, variant: 'install', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: true, uid: 0}});
assert.match(note().className, /ok/);
assert.match(title(), /active through the companion TPK/);
assert.equal(steps(), '', 'green needs no steps');

// Connected but variant-unknown never claims that the TPK itself is proven.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: null, variant: 'unknown', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: true, uid: 0}});
assert.match(title(), /active through the companion route/);
assert.match(text(), /package variant is not confirmed/);

// Connected with Restore current does not call Restore the root TPK.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: false, variant: 'restore', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: true, uid: 0}});
assert.match(title(), /Restore is not the install Companion/);
assert.doesNotMatch(title(), /active through the companion TPK/);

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

// A redundant Companion install on an SDB TV is named, without sending the user to Apps2Samsung again.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: false}, rooting: {backend: 'sdb-archive'}, agent: {connected: false}});
assert.match(title(), /SDB is used here; Companion is already installed/);
assert.match(text(), /do not need to reinstall or open Companion for this route/);
assert.doesNotMatch(steps(), /Apps2Samsung/);
assert.match(steps(), /Developer Mode/);

// The same redundant install with root already connected is green and needs no action.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: false}, rooting: {backend: 'vddebugmenu'}, agent: {connected: true, uid: 0}});
assert.match(note().className, /ok/);
assert.match(title(), /no Companion install needed/);
assert.equal(steps(), '');

// An unknown route never hides a confirmed redundant install.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: false}, rooting: {backend: null}, agent: {connected: false}});
assert.equal(note().hidden, false);
assert.match(title(), /route unknown; Companion is already installed/);
assert.match(text(), /Do not reinstall Companion/);

// An unknown route with root already connected is green, not a request for more work.
sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: true, stale: false}, rooting: {backend: null}, agent: {connected: true, uid: 0}});
assert.match(note().className, /ok/);
assert.match(title(), /no Companion install needed/);
assert.equal(steps(), '');

// app-only: no root at all, so the card stays out of the way even if Companion is present.
sandbox.renderRootNote({mode: 'app-only', companion: {installed: true, stale: false}, rooting: {backend: null}, agent: {connected: false}});
assert.equal(note().hidden, true);

// Whatever the TV reports stays text: the prose goes in through textContent and the steps are fixed HTML, so a firmware
// string cannot become markup.
sandbox.renderRootNote({mode: 'tv-integration', rootBackendDetection: {platformVersion: '<img src=x onerror=alert(1)>'}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /<img src=x/, 'the value is kept as text');
assert.ok(!/onerror/.test(steps()), 'no TV value reaches the fixed step markup');
assert.ok(!/onerror/.test(title()));

sandbox.renderRootNote({mode: 'tv-integration', companion: {installed: false, variant: 'restore', label: '<img src=x onerror=alert(1)>', stale: false}, rooting: {backend: 'physmap'}, agent: {connected: false}});
assert.match(text(), /<img src=x/, 'a probe label is also kept as text');
assert.ok(!/onerror/.test(steps()), 'a probe label never reaches fixed step markup');
assert.ok(!/onerror/.test(title()));

console.log('PASS the dashboard says whether this TV needs the companion TPK, and how to get it');
