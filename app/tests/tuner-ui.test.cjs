'use strict';
// The Vetro TV Tuner page: navigation, the static help (keys and previews), and the confirm flow of its two switches.
const assert = require('assert').strict, vm = require('vm');
const html = require('../service/dashboard.js')();
const page = require('../service/tuner-page.js');

// 1. Navigation and static content.
assert.match(html, /<button type="button" role="tab" id="utab-tuner" data-ui-tab="tuner"[^>]*>Live TV<\/button>/, 'the tuner is the Live TV tab of Vetro UI');
assert.match(html, /<section id="vetroui" hidden>[\s\S]*<div id="uiPanel-tuner"[^>]*hidden><div id="tuner" class="stack">/);
assert.equal(page.KEYS.length, 5, 'the five main keys: CH, OK, Guide, Left, Right');
assert.match(page.KEYS[2][0], /Guide \/ EPG/, 'guide help names Guide / EPG rather than Up');
assert.ok(!page.KEYS.some(k => /rkey-pad-up/.test(k[0])), 'Up is not advertised as a Vetro opening shortcut');
page.KEYS.forEach(function (k) { assert.ok(html.indexOf(k[1]) >= 0, 'key help on the page: ' + k[1].slice(0, 30)); });
assert.match(page.KEYS[3][1], /^Audio track; then Down for subtitles/, 'Left switches the audio and opens the toast where Down switches subtitles');
assert.match(page.KEYS[4][1], /^Channel pad/, 'Right opens the Channel pad');
const slides = page.slides(), previews = slides.map(s => s.svg).join('');
assert.match(slides[1].keys, /Guide \/ EPG/, 'Live TV guide preview shows Guide / EPG');
assert.doesNotMatch(html, /title:'TV guide',keys:remoteKey\('pad-up'/, 'overview does not advertise Up for the guide');
assert.equal((previews.match(/<svg class="tuner-screen"/g) || []).length, 6, 'six screens: banner, guide, channel list, number pad, info panel, audio');
assert.equal((previews.match(/<svg class="tuner-screen"[^>]*role="img" aria-label="[^"]{20,}/g) || []).length, 6, 'each preview has a text alternative');
assert.doesNotMatch(previews, /<script|onload=|href="http/, 'previews are inert, self-contained pictures');
assert.ok(html.indexOf('var TUNER_SLIDES=' + JSON.stringify(slides)) >= 0, 'the slides are in the page script');
assert.match(page.guide(true), /<svg x="0" y="346" width="1920" height="616" overflow="hidden"><g class="tg-scroll">/, 'the slideshow guide scrolls inside a window of seven rows');
assert.doesNotMatch(page.guide(true), / id="/, 'no ids: the same guide is on the page twice');
// The guide's footer shows the remote's keys as pictures, like the task manager's (GuideScene.Footer in the tuner): no key named in words.
['Watch', 'Time', 'Channel', 'Page', 'Close'].forEach(w => assert.ok(page.guide(true).indexOf('>' + w + '</text>') >= 0, 'guide footer word: ' + w));
assert.doesNotMatch(page.guide(true), />(OK|Left \/ Right|Up \/ Down|CH \+ \/ -|Back)\s+(Watch|Time|Channel|Page|Close)/, 'the guide footer no longer spells the keys');
['pad-ok', 'pad-left', 'pad-right', 'pad-up', 'pad-down', 'rocker-ch-both', 'back'].forEach(k => assert.ok(page.guide(true).indexOf(require('../service/remote-icons.js').icons[k].slice(60, 160)) >= 0, 'guide footer key picture: ' + k));
assert.ok(html.indexOf(page.keysMarkup()) >= 0, 'the key table is on the page');
assert.doesNotMatch(page.css, /border-top(-color)?\s*:\s*[^;]*(var\(--(accent|ok|warn|danger))/, 'no coloured top border on a rounded card');

// 2. Behaviour in the page script.
const nodes = {};
const el = id => nodes[id] || (nodes[id] = {id, value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, focus() {}});
const calls = [];
let tuner = {installed: true, supported: true, enabled: false, running: false, samsungTunerFound: true, failures: 0, log: ''};
const sandbox = {document: {getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}}, console, setTimeout() { return 1; }, clearTimeout() {}, setInterval() {},
    fetch: async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        calls.push({url, body});
        let data = {};
        if (url === '/tuner' && !body) data = tuner;
        else if (url === '/tuner') {
            if (body.action === 'enable') tuner = Object.assign({}, tuner, {enabled: true, running: true});
            if (body.action === 'disable') tuner = Object.assign({}, tuner, {enabled: false, running: false});
            data = tuner;
        } else if (url.startsWith('/apps')) data = {apps: [], summary: {total: 0}};
        else if (url === '/remap') data = {rules: []};
        return {ok: true, json: async () => data};
    }};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const tick = () => new Promise(r => setImmediate(r));
const click = (target) => sandbox.$('tuner').onclick({target: {closest: () => ({dataset: target})}});
const change = (dataset, checked) => { const x = {dataset, checked}; sandbox.$('tuner').onchange({target: x}); return x; };

(async () => {
    await tick(); await tick();
    assert.ok(!calls.some(c => c.url === '/tuner'), 'the tuner is not read until its tab is opened');
    sandbox.switchPanel('tuner'); await tick(); await tick();
    assert.equal(sandbox.currentPanel, 'vetroui'); assert.equal(sandbox.uiTab, 'tuner');
    let body = el('tunerBody').innerHTML;
    assert.match(body, /Vetro TV Tuner/); assert.match(body, /state-chip[^>]*>Off</);
    assert.match(body, /data-tuner-switch[^>]*aria-label="Vetro TV Tuner"/);
    assert.doesNotMatch(body, /Show tuner now/, 'nothing to show while off');

    // Turning it on asks first and does nothing until confirmed.
    const before = calls.length;
    const sw = change({tunerSwitch: ''}, true);
    assert.equal(sw.checked, false, 'the switch does not flip before the confirmation');
    assert.equal(calls.length, before, 'no request yet');
    body = el('tunerBody').innerHTML;
    assert.match(body, /Turn on Vetro TV Tuner\?/); assert.match(body, /covers the TV input only/);
    click({tunerCancel: ''});
    assert.doesNotMatch(el('tunerBody').innerHTML, /Turn on Vetro TV Tuner\?/, 'Cancel closes the question');
    assert.equal(calls.length, before);
    change({tunerSwitch: ''}, true);
    await click({tunerConfirm: ''}); await tick(); await tick();
    assert.deepEqual(calls.filter(c => c.url === '/tuner' && c.body).map(c => c.body), [{action: 'enable'}]);
    body = el('tunerBody').innerHTML;
    assert.match(body, /On · running/); assert.match(body, /Show tuner now/);

    // Samsung's app is not closed behind the tuner (the TV starts it again at once): no such option on the page.
    assert.doesNotMatch(el('tunerBody').innerHTML, /Close Samsung/);

    // Turning the tuner off needs no question.
    await change({tunerSwitch: ''}, false); await tick(); await tick();
    assert.equal(calls.filter(c => c.body && c.body.action === 'disable').length, 1);
    assert.match(el('tunerBody').innerHTML, /state-chip[^>]*>Off</);

    // A TV that cannot run it: the switch is disabled and the reason is shown, Samsung's tuner is left alone.
    tuner = Object.assign({}, tuner, {supported: false, enabled: false, unsupportedReason: 'This TV has no .NET runtime.'});
    await click({tunerReload: ''}); await tick(); await tick();
    body = el('tunerBody').innerHTML;
    assert.match(body, /This TV has no \.NET runtime\./); assert.doesNotMatch(body, /stays as it is/);
    assert.match(body, /data-tuner-switch[^>]* disabled/);
    console.log('PASS Vetro TV Tuner page: entry, keys, previews, confirm flow, unsupported TV');
})().catch(e => { console.error(e); process.exit(1); });
