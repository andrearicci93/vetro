'use strict';
// Quick settings redraws after every answer that comes in while the dashboard opens. Each redraw works out the state of a
// switch group once: the "is it on this TV" filters and the switch itself share that one answer, and nothing of it is kept
// for the next redraw, so a newer app list or newer markers are always what the page shows.
const assert = require('assert').strict, vm = require('vm');
const GROUPS = require('../service/quick-settings.js').GROUPS;
const html = require('../service/dashboard.js')();
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };

// About 400 apps: every component of the switch groups, tracking and voice ones found by area, and ordinary apps.
function inventory() {
  const apps = [], seen = new Set();
  const add = a => { if (!seen.has(a.appId)) { seen.add(a.appId); apps.push(Object.assign({show: true, onboot: false, autorestart: false, area: 'other', role: 'optional', version: '1.0', origin: 'preload'}, a)); } };
  GROUPS.forEach(g => (g.ids || []).forEach((id, i) => add({appId: id, packageId: id, name: id, disabled: g.section === 'voice' || i % 2 === 1})));
  for (let k = 0; k < 20; k++) add({appId: 'com.example.track' + k, packageId: 'com.example.track' + k, name: 'Track ' + k, disabled: false, area: 'tracking', show: false});
  for (let k = 0; apps.length < 400; k++) add({appId: 'org.example.app' + k, packageId: 'org.example.app' + k, name: 'Example ' + k, disabled: k % 9 === 0});
  return apps;
}

// Every request waits until the test answers it, so the order of the answers (and failures) is the test's choice.
function load() {
  const nodes = {}, pending = [];
  const el = id => nodes[id] || (nodes[id] = {id, value: '', hidden: /^quickPanel-(?!general)/.test(id), textContent: '', innerHTML: '', disabled: false, dataset: {}, focus() { focused = id; }, firstChild: null});
  let focused = null;
  const sandbox = {document: {getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}}, console,
    setTimeout() { return 1; }, clearTimeout() {}, setInterval() {},
    fetch: url => new Promise(resolve => pending.push({url: url.split('?')[0], resolve}))};
  vm.runInNewContext(script, sandbox);
  return {sandbox, el, pending, focused: () => focused};
}
function answer(t, url, data, fail) {
  const i = t.pending.findIndex(p => p.url === url);
  assert.ok(i >= 0, url + ' was asked');
  const p = t.pending.splice(i, 1)[0];
  p.resolve(fail ? {ok: false, status: 500, json: async () => ({error: fail})} : {ok: true, json: async () => data});
}
const SECTIONS = ['quickMemory', 'quickApps', 'quickTracking', 'quickVoice', 'quickStorage', 'quickControl', 'quickExperimental', 'quickKeep'];
const drawn = () => GROUPS.filter(g => g.section !== 'home');

(async () => {
  const apps = inventory();
  assert.equal(apps.length, 400);
  const t = load(), sb = t.sandbox;
  // Count every state worked out, per group, from here on (the page calls quickState through its global name).
  const real = sb.quickState, asked = [];
  sb.quickState = function (g) { asked.push(g.id); return real.apply(this, arguments); };

  // Before the app list: no group state is worked out from an empty list twice, and the switches say the list is being read.
  asked.length = 0; sb.renderQuick();
  assert.equal(asked.length, new Set(asked).size, 'each group once per redraw, even with no apps');
  assert.match(t.el('quickVoice').innerHTML, /Reading apps…/);

  // The answers come in the reverse of the order they were asked, /leftovers fails, then the app list arrives last.
  await tick();
  answer(t, '/status', {agent: {connected: true}, mode: 'root', app: {version: '9.9.9'}});
  await tick();
  answer(t, '/leftovers', null, 'busy');
  answer(t, '/sdb-access', {available: true, enabled: false, active: false});
  answer(t, '/factory-test', {active: false});
  await tick();
  answer(t, '/wins', {ts: 1, wins: {firmware: {status: 'on', value: 0, masked: 9, units: 9}, ambient: {status: 'off'}, multiscreen: {status: 'on'}}, markers: {}});
  await tick();
  assert.match(t.el('quickStorage').innerHTML, /busy/, 'the failed read is said in General');
  assert.match(t.el('quickControl').innerHTML, /Done · updates are blocked/, '/wins fills General as soon as it comes');
  answer(t, '/apps', {apps, summary: {total: apps.length}, source: 'package registry + public probe'});
  await tick();
  assert.equal(sb.inventory.length, 400);

  // One redraw with the full list: every drawn group is worked out exactly once.
  asked.length = 0; sb.renderQuick();
  const ids = drawn().map(g => g.id).sort();
  assert.deepEqual(asked.slice().sort(), ids, 'one state per drawn group, no group twice');
  // The switches are the same as a group drawn by itself (groupItem working out its own state, as the launcher page does).
  const voice = GROUPS.filter(g => g.section === 'voice').map(g => sb.groupItem(g)).join('');
  assert.equal(t.el('quickVoice').innerHTML, voice);
  const appGroups = GROUPS.filter(g => g.section === 'apps' && real(g, apps).status !== 'unavailable');
  assert.equal(t.el('quickApps').innerHTML, appGroups.map(g => sb.groupItem(g, true)).join(''));
  assert.match(t.el('quickVoice').innerHTML, /data-quick-toggle="alexa" checked/, 'every Alexa component disabled: the switch is on');

  // Nothing is kept between redraws: a newer app list is drawn at the next redraw.
  const alexa = apps.find(a => a.appId === GROUPS.find(g => g.id === 'alexa').ids[0]);
  alexa.disabled = false; sb.renderQuick();
  assert.doesNotMatch(t.el('quickVoice').innerHTML, /data-quick-toggle="alexa" checked/, 'a component enabled again turns the switch off');
  assert.match(t.el('quickVoice').innerHTML, /Partly done · 1 of 4 components still enabled/);
  alexa.disabled = true; sb.renderQuick();
  assert.match(t.el('quickVoice').innerHTML, /data-quick-toggle="alexa" checked/);

  // Markers count for the switch and never hide a group: Gaming Hub (shown only where installed) with every component off but
  // its background service free to start is partly done, and still drawn.
  const hub = GROUPS.find(g => g.id === 'gaming-hub');
  hub.ids.forEach(id => { const a = apps.find(x => x.appId === id); if (a) a.disabled = true; });
  sb.quickData.markers = {[hub.markerUnits[0]]: {marker: 'x', present: false}};
  sb.renderQuick();
  assert.match(t.el('quickMemory').innerHTML, /data-quick-item="gaming-hub"[\s\S]*?Partly done · 1 background service can still start/);
  sb.quickData.markers = {[hub.markerUnits[0]]: {marker: 'x', present: true}};
  sb.renderQuick();
  assert.match(t.el('quickMemory').innerHTML, /data-quick-item="gaming-hub"[\s\S]*?Done · /);
  sb.quickData.markers = null;
  // A group shown only where installed and not on this TV is not drawn; an app group with no app here is not either.
  const vision = GROUPS.find(g => g.id === 'vision-ai'), kept = sb.inventory;
  sb.inventory = kept.filter(a => vision.ids.indexOf(a.appId) < 0 && a.appId !== 'org.tizen.netflix-app' && GROUPS.find(g => g.id === 'app-netflix').ids.indexOf(a.appId) < 0);
  sb.renderQuick();
  assert.doesNotMatch(t.el('quickMemory').innerHTML, /data-quick-item="vision-ai"/);
  assert.doesNotMatch(t.el('quickApps').innerHTML, /data-quick-toggle="app-netflix"/);
  sb.inventory = kept; sb.renderQuick();
  assert.match(t.el('quickMemory').innerHTML, /data-quick-item="vision-ai"/);
  assert.match(t.el('quickApps').innerHTML, /data-quick-toggle="app-netflix"/);

  // A confirmation and busy switches are drawn as before: the voice confirmation stays open across redraws, busy disables.
  sb.quickConfirm = 'google'; sb.renderQuick(); sb.renderQuick();
  assert.match(t.el('quickVoice').innerHTML, /data-quick-confirm="google"/);
  sb.quickBusy = true; sb.renderQuick();
  assert.match(t.el('quickVoice').innerHTML, /data-quick-toggle="bixby"[^>]* disabled/);
  sb.quickBusy = false; sb.quickConfirm = null; sb.renderQuick();
  assert.doesNotMatch(t.el('quickVoice').innerHTML, /data-quick-confirm/);

  // Every tab and back: the same sections, each group still worked out once per redraw.
  const before = Object.fromEntries(SECTIONS.map(id => [id, t.el(id).innerHTML]));
  for (const tab of ['privacy', 'voice', 'memory', 'uninstall', 'experimental', 'developer', 'general']) {
    sb.showQuickTab(tab);
    for (const p of t.pending.splice(0)) p.resolve({ok: false, status: 500, json: async () => ({error: 'offline test'})});
    await tick();
  }
  asked.length = 0; sb.renderQuick();
  assert.deepEqual(asked.slice().sort(), ids);
  // The reads of the tabs failed on purpose (HbbTV's card says so); the group switches are what they were.
  const groupsOnly = h => h.slice(h.indexOf('<div class="quick-item" data-quick-item="tvplus"'));
  assert.equal(groupsOnly(t.el('quickMemory').innerHTML), groupsOnly(before.quickMemory), 'the Disable groups unchanged after the round of tabs');
  for (const id of ['quickApps', 'quickTracking', 'quickVoice']) assert.equal(t.el(id).innerHTML, before[id], id + ' unchanged after the round of tabs');
  assert.equal(sb.quickTab, 'general');
  console.log('PASS dashboard Quick settings: one group state per redraw');
})().catch(e => { console.error(e); process.exit(1); });
