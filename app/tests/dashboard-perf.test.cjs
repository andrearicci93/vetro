'use strict';
// The two web pages do no work that changes nothing: the dashboard reads only what the Quick settings tab on screen shows (and
// not twice in 30 s), writes a section only when its markup changed, keeps the launcher's preview while its switches redraw,
// and its timers stop while their page is not shown; the TV page moves the focus by changing two tile classes.
const assert = require('assert').strict, vm = require('vm'), fs = require('fs'), path = require('path');
const html = require('../service/dashboard.js')();
const tick = () => new Promise(r => setImmediate(r));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };

// ---- dashboard -------------------------------------------------------------------------------------------------------
const nodes = {}, writes = {};
function node(id) {
  const n = {id, value: '', hidden: true, textContent: '', disabled: false, focus() {}, setAttribute() {}, querySelectorAll: () => [], querySelector: () => null, _h: '', firstChild: {}};
  Object.defineProperty(n, 'innerHTML', {configurable: true, get() { return this._h; }, set(v) { writes[id] = (writes[id] || 0) + 1; this._h = v; this.firstChild = {}; }});
  return n;
}
const el = id => nodes[id] || (nodes[id] = node(id));
const calls = [], intervals = [];
let failLeftovers = 0, dock = {installed: true, enabled: false, running: false, mode: 'off', entries: [{key: 'app:org.tizen.netflix-app', slug: 'netflix', label: 'Netflix', appId: 'org.tizen.netflix-app', system: false}], apps: null, log: ''};
const doc = {getElementById: el, querySelectorAll: s => { doc.asked.push(s); return []; }, querySelector: () => null, addEventListener() {}, hidden: false, asked: []};
const sandbox = {document: doc, console, setTimeout() { return 1; }, clearTimeout() {}, setInterval(f, ms) { intervals.push({f, ms}); return intervals.length; }, localStorage: {getItem: () => null, setItem() {}},
  fetch: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null; calls.push(url + (body ? ' POST' : '')); let data = {};
    if (url.startsWith('/apps')) data = {apps: [{appId: 'org.tizen.netflix-app', packageId: 'org.tizen.netflix-app', name: 'Netflix', show: true, disabled: false, area: 'other', role: 'optional'}], summary: {total: 1}, source: 'package registry + public probe'};
    else if (url === '/status') data = {agent: {connected: true}, mode: 'root', app: {version: '9.9.9'}};
    else if (url === '/leftovers' && failLeftovers-- > 0) return {ok: false, status: 500, json: async () => ({error: 'busy'})};
    else if (url === '/leftovers') data = {files: [], packageBytes: 0, storageBefore: {availableBytes: 1}, errors: [], extras: [], extraKinds: {}};
    else if (url === '/wins') data = {ts: 1, wins: {firmware: {status: 'off', value: 1}, multiscreen: {status: 'on'}, ambient: {status: 'off'}, telemetry: {status: 'off'}, airplay: {status: 'off'}}};
    else if (url === '/hbbtv') data = {value: 19, off: true, canRestore: true};
    else if (url === '/dns') data = {enabled: false, applied: false, domains: [], resolvers: []};
    else if (url === '/keep-removed') data = {enabled: false, packages: [], last: null, history: []};
    else if (url === '/reinstall') data = {supported: false, reason: 'helper-missing', structSize: 0, removed: [], catalogMissing: [], knownStorePackages: {}, job: null};
    else if (url === '/pairing-mode') data = {enabled: true, mode: 'manual'};
    else if (url === '/sdb-access') data = {available: true, enabled: false, active: false};
    else if (url === '/quick/uninstall') data = {items: []};
    else if (url === '/factory-test') data = {active: false};
    else if (url === '/dock' && body) { dock = Object.assign({}, dock, body.action === 'fixTizenTube' ? {fixTizenTube: body.on} : {noMotion: body.on}); data = dock; }
    else if (url === '/dock') data = dock;
    else if (url === '/tuner') data = {installed: true, enabled: false};
    else if (url === '/input') data = {devices: [], status: {policy: {mode: 'off'}, events: []}};
    else if (url === '/remap') data = {rules: []};
    else if (url === '/plugins') data = {plugins: []};
    return {ok: true, json: async () => data};
  }};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const since = n => calls.slice(n).filter(u => u !== '/status');

(async () => {
  await settle();
  // At start (Quick settings, General): the factory banner and General's three reads (SDB access sits in Essential settings), nothing of the other tabs, no shortcut list
  const QUICK = ['/factory-test', '/leftovers', '/wins', '/hbbtv', '/dns', '/keep-removed', '/reinstall', '/pairing-mode', '/sdb-access', '/quick/uninstall'];
  assert.deepEqual(calls.filter(u => QUICK.includes(u)).sort(), ['/factory-test', '/leftovers', '/sdb-access', '/wins'], 'the first page reads only what General shows');
  assert.ok(!calls.includes('/remap'), 'the shortcut list is read by the Remapper and Home Assistant pages, not at start');
  assert.equal(writes.appGrid, undefined, 'Quick settings does not build the hidden app table');
  sandbox.switchPanel('apps');
  assert.match(el('appGrid').innerHTML, /Netflix/);
  const component = sandbox.inventory[0];
  let reads = 0;
  const processes = Array.from({length: 40}, (_, index) => ({
    pid: index + 1, name: 'Player', cpuPercent: index ? null : 1.25, rssBytes: 1048576,
    get appId() { reads++; return index < 2 ? component.appId : 'other'; }
  }));
  sandbox.drawMonitor({processes, processCount: processes.length});
  assert.equal(writes.processRows, undefined, 'sampling in Apps leaves the hidden Processes table alone');
  assert.match(el('appGrid').innerHTML, /Running · 2.*1\.3%.*2 MiB/);
  reads = 0;
  el('appStatus').value = 'stopped'; sandbox.render();
  assert.equal(el('empty').hidden, false);
  assert.equal(reads, 0, 'filtering reuses the process sample without reading every process again');
  el('appStatus').value = 'all';
  sandbox.inventory = [component, {...component, appId: 'other'}];
  sandbox.render();
  assert.match(el('appGrid').innerHTML, /Running · 40.*1\.3%.*40 MiB/);
  assert.equal(reads, 0, 'a grouped app also reuses the process index');
  sandbox.inventory = [component];
  sandbox.switchPanel('processes');
  assert.match(el('processRows').innerHTML, /data-process="40"/);
  el('processSearch').value = 'player 40'; sandbox.renderProcesses();
  const filtered = el('processRows').innerHTML;
  el('appGrid').replaceChildren = function () { this.innerHTML = ''; this.firstChild = null; };
  sandbox.unpaint({type: 'change', target: el('processRows')});
  const beforeExit = calls.length;
  sandbox.switchPanel('quick'); await settle();
  for (const id of ['appGrid', 'processRows']) {
    assert.equal(el(id).innerHTML, '', id + ' drops hidden rows on exit');
    assert.equal(el(id).vetroHtml, null);
    assert.equal(el(id).vetroFirst, null);
  }
  sandbox.switchPanel('apps'); sandbox.switchPanel('processes');
  assert.match(el('appGrid').innerHTML, /Netflix.*Running · 2/);
  assert.equal(el('processRows').innerHTML, filtered, 'returning preserves the process search and sample');
  assert.deepEqual(since(beforeExit), [], 'reopening needs no new read');
  sandbox.drawMonitor({processes: [], processCount: 0});
  sandbox.switchPanel('apps');
  assert.match(el('appGrid').innerHTML, /Not running/);
  sandbox.switchPanel('quick'); await settle();
  el('appStatus').value = 'running'; sandbox.processAt -= 31000;
  const beforeLive = calls.length;
  sandbox.liveUntil = Date.now() + 60000; sandbox.switchPanel('apps');
  assert.deepEqual(since(beforeLive), ['/monitor'], 'the stale filter and live updates share one read');
  sandbox.liveUntil = 0; el('appStatus').value = 'all'; await settle();
  sandbox.switchPanel('quick'); await settle();
  // Each tab reads its own, once: what another tab read in the last 30 s is not asked again
  delete sandbox.quickReadAt.reinstall;
  const tabs = [['privacy', ['/dns']], ['voice', []], ['memory', ['/hbbtv']], ['uninstall', ['/quick/uninstall', '/keep-removed', '/reinstall']], ['developer', ['/pairing-mode']], ['general', []]];
  for (const [t, want] of tabs) { const n = calls.length; sandbox.showQuickTab(t); await settle(); assert.deepEqual(since(n).sort(), want.slice().sort(), 'the ' + t + ' tab reads ' + (want.join(' ') || 'nothing')); }
  let n = calls.length; sandbox.switchPanel('vetroui'); await settle(); n = calls.length; sandbox.switchPanel('quick'); await settle();
  assert.deepEqual(since(n), [], 'Quick settings opened again within 30 s asks the TV nothing');
  // Answers older than 30 s are read again; a failed read is read again at the next open
  Object.keys(sandbox.quickReadAt).forEach(k => { sandbox.quickReadAt[k] -= 31000; });
  failLeftovers = 1; n = calls.length; sandbox.switchPanel('quick'); await settle();
  assert.deepEqual(since(n).sort(), ['/factory-test', '/leftovers', '/sdb-access', '/wins'], 'old answers are read again');
  assert.match(el('quickStorage').innerHTML, /busy/, 'the failed read is said');
  n = calls.length; sandbox.switchPanel('quick'); await settle();
  assert.deepEqual(since(n), ['/leftovers'], 'only the failed read is asked again');
  // Restore forgets every answer: the tab on screen is read again at once
  n = calls.length; sandbox.loadQuick(true); await settle();
  assert.deepEqual(since(n).sort(), ['/factory-test', '/leftovers', '/sdb-access', '/wins']);

  // A section is written only when its markup changed
  const ids = ['quickStorage', 'quickControl', 'quickRestore', 'quickRemove', 'quickTracking', 'quickVoice', 'quickMemory', 'quickKeep', 'quickUninstall', 'quickPairing', 'quickSdb'];
  const count = () => Object.fromEntries(ids.map(id => [id, writes[id] || 0]));
  let w0 = count(); sandbox.renderQuick(); sandbox.renderPairingMode(); sandbox.renderSdbAccess(); await sandbox.loadWins(); await settle();
  assert.deepEqual(count(), w0, 'a redraw or a read that changes nothing writes no section');
  // A change or a click on a control inside a section makes its next redraw write it (the switch shows the state again)...
  sandbox.unpaint({type: 'change', target: {parentNode: el('quickMemory')}}); w0 = count(); sandbox.renderQuick();
  assert.deepEqual(Object.keys(count()).filter(k => count()[k] !== w0[k]), ['quickMemory'], 'only the section the user touched is written again');
  // ...opening a <details> (a click on its summary) does not: a background redraw leaves it open
  sandbox.unpaint({type: 'click', target: {closest: () => null, parentNode: el('quickMemory')}}); w0 = count(); sandbox.renderQuick();
  assert.deepEqual(count(), w0, 'a click outside the controls does not force a redraw');
  // A write by another path (textContent) is noticed: the next redraw writes again
  el('quickStorage').firstChild = {}; w0 = count(); sandbox.renderQuick(); assert.equal(count().quickStorage, w0.quickStorage + 1);

  // The launcher: the row (its pictures) is drawn once; a read that changes nothing does not draw it again, a switch draws Settings
  sandbox.switchPanel('vetroui'); await settle();
  const row = el('dockRow'), r0 = writes.dockRow;
  assert.ok(r0 >= 1 && /data-row-select="app:org.tizen.netflix-app"/.test(row.innerHTML), 'the row is drawn');
  await sandbox.loadDock(); await settle();
  assert.equal(writes.dockRow, r0, 'the same row is not drawn again');
  await el('dock').onchange({target: {dataset: {dockFix: ''}, checked: true}}); await settle();
  assert.ok(/data-dock-fix checked/.test(el('dockSettings').innerHTML), 'the switch is drawn with the new state');
  const r1 = writes.dockRow;
  dock = Object.assign({}, dock, {entries: dock.entries.concat([{key: 'app:yt', slug: 'youtube', label: 'YouTube', appId: 'yt', system: false}])});
  await sandbox.loadDock(); await settle();
  assert.ok(writes.dockRow > r1 && /data-row-select="app:yt"/.test(row.innerHTML), 'a new app in the row draws the row again');
  dock.allApps = dock.entries;
  sandbox.renderTiles();
  assert.equal(writes.dockApps, undefined, 'editing the row does not build All apps');
  sandbox.showDockTab('apps');
  assert.equal((el('dockApps').innerHTML.match(/On the row/g) || []).length, 2);
  sandbox.showDockTab('row');
  sandbox.rowDraft = ['app:yt']; sandbox.renderTiles();
  sandbox.showDockTab('apps');
  assert.equal((el('dockApps').innerHTML.match(/On the row/g) || []).length, 1, 'opening All apps uses the current draft');

  // Timers: the slideshows are looked at only on Vetro UI and while the page shows; the live countdown not while hidden
  const show = intervals.find(i => i.ms === 500), second = intervals.find(i => i.ms === 1000);
  sandbox.switchPanel('quick'); doc.asked = []; show.f(); assert.deepEqual(doc.asked, [], 'no slideshow work on another page');
  sandbox.switchPanel('vetroui'); doc.hidden = true; doc.asked = []; show.f(); assert.deepEqual(doc.asked, [], 'none while hidden');
  doc.hidden = false; show.f(); assert.deepEqual(doc.asked, ['.tshow'], 'on Vetro UI the slideshows move');
  sandbox.liveUntil = Date.now() + 60000; doc.hidden = true; el('sampleStatus').innerHTML = 'x'; const s0 = writes.sampleStatus; second.f();
  assert.equal(writes.sampleStatus, s0, 'the countdown is not drawn while the page is hidden');
  doc.hidden = false; second.f(); assert.equal(writes.sampleStatus, s0 + 1, 'and is drawn again when it shows');
  sandbox.liveUntil = 0;
  // The About photo is not in the markup: it is set when About opens
  assert.doesNotMatch(html, /<img[^>]*src="data:image\/jpeg/);

  // App icons: one the service does not have (it answers 404, which the browser does not keep) is asked for once, not at
  // every live sample that redraws the rows; icons that load stay; a new app list, or ICON_RETRY_MS, asks again.
  {
    sandbox.switchPanel('apps');
    const app = id => ({...component, appId: id, packageId: id, name: id, iconPath: true});
    sandbox.inventory = [app('org.tizen.netflix-app'), app('org.tizen.gone'), app('org.tizen.slow')];
    const asked = () => [...el('appGrid').innerHTML.matchAll(/\/apps\/icon\?appId=([^"&]+)/g)].map(m => decodeURIComponent(m[1])).sort();
    const sample = cpu => sandbox.drawMonitor({processes: [{pid: 1, name: 'Player', appId: 'org.tizen.netflix-app', cpuPercent: cpu, rssBytes: 1048576}], processCount: 1});
    const failed = (id, isConnected) => sandbox.iconGone({getAttribute: () => id, isConnected, remove() {}});
    sample(1);
    assert.deepEqual(asked(), ['org.tizen.gone', 'org.tizen.netflix-app', 'org.tizen.slow'], 'every icon is asked for at first');
    failed('org.tizen.gone', true);
    failed('org.tizen.slow', false);   // dropped by a redraw while it loaded: not a missing icon
    const seen = [];
    for (const cpu of [2, 3, 4]) { const before = writes.appGrid; sample(cpu); assert.ok(writes.appGrid > before, 'each sample redraws the rows'); seen.push(...asked()); }
    assert.equal(seen.filter(id => id === 'org.tizen.gone').length, 0, 'the missing icon is not asked for again in three samples');
    assert.equal(seen.filter(id => id === 'org.tizen.netflix-app').length, 3, 'an icon that loads keeps its picture');
    assert.equal(seen.filter(id => id === 'org.tizen.slow').length, 3, 'an interrupted load is not taken for a missing icon');
    sandbox.iconMissing.set('org.tizen.gone', Date.now() - sandbox.ICON_RETRY_MS);
    sample(5);
    assert.ok(asked().includes('org.tizen.gone'), 'after ICON_RETRY_MS it is asked for again');
    failed('org.tizen.gone', true); sample(6);
    assert.ok(!asked().includes('org.tizen.gone'));
    await sandbox.loadApps(true); await settle();
    assert.equal(sandbox.iconMissing.size, 0, 'a new app list forgets the misses');
    sandbox.inventory = [app('org.tizen.netflix-app'), app('org.tizen.gone')]; sample(7);
    assert.ok(asked().includes('org.tizen.gone'), 'and asks again');
    for (let i = 0; i < 1100; i++) failed('x' + i, true);
    assert.equal(sandbox.iconMissing.size, 1000, 'the list of misses is bounded');
    sandbox.iconMissing.clear(); sandbox.inventory = [component];
    sandbox.switchPanel('quick'); await settle();
  }
  // A live sample in Apps writes only the rows that changed; every other case writes the whole table as before.
  {
    let parses = 0;
    const table = () => {
      const t = {rows: [], ownerDocument: {createElement: table}, get firstChild() { return this.rows[0] || null; },
        replaceChild(fresh, old) { this.rows[this.rows.indexOf(old)] = fresh; },
        get innerHTML() { return this.rows.map(r => r.html).join(''); },
        set innerHTML(v) { parses++; this.rows = (v.match(/<tr[\s\S]*?<\/tr>/g) || []).map(html => ({html})); }};
      return t;
    };
    const box = table(), row = (n, v) => '<tr><td>' + n + '</td><td>' + v + '</td></tr>';
    const parts = v => Array.from({length: 10}, (_, i) => row(i, i < 3 ? v : 0));
    sandbox.paintRows(box, parts(1), []);
    assert.equal(parses, 1, 'the first write is the whole table');
    const kept = box.rows.slice();
    parses = 0; sandbox.paintRows(box, parts(2), []);
    assert.equal(parses, 1, 'one parse for the changed rows');
    assert.deepEqual(box.rows.map((r, i) => r === kept[i]), [false, false, false, true, true, true, true, true, true, true], 'only the three changed rows are new');
    assert.equal(box.innerHTML, parts(2).join(''), 'the table reads as a full write would');
    assert.equal(box.vetroHtml, 'rows', 'the joined markup is not kept a second time');
    parses = 0; assert.equal(sandbox.paintRows(box, parts(2), []), false, 'nothing changed: nothing written'); assert.equal(parses, 0);
    const most = Array.from({length: 10}, (_, i) => row(i, 9));
    sandbox.paintRows(box, most, []); assert.equal(box.rows.filter(r => kept.includes(r)).length, 0, 'most rows changed: the whole table is written');
    sandbox.paintRows(box, most.slice(0, 9), []); assert.equal(box.innerHTML, most.slice(0, 9).join(''), 'another row count: the whole table');
    const grouped = most.slice(0, 9); grouped[0] = row(0, 9) + row('0a', 1);
    sandbox.paintRows(box, grouped, []); assert.equal(box.rows.length, 10);
    const opened = box.rows.slice(), regrouped = grouped.slice(); regrouped[5] = row(5, 7);
    sandbox.paintRows(box, regrouped, []); assert.equal(box.rows.filter(r => opened.includes(r)).length, 0, 'an opened group (two rows for one entry): the whole table');
    const base = box.rows.slice(), touched = regrouped.slice(); sandbox.unpaint({type: 'change', target: {parentNode: box}});
    sandbox.paintRows(box, touched, []); assert.equal(box.rows.filter(r => base.includes(r)).length, 0, 'a control the user touched: the whole table');
    sandbox.releaseRows(box); assert.equal(box.vetroParts, null, 'leaving Apps also drops the row strings');
  }
  await tvPage();
  console.log('PASS page performance: Quick reads per tab and 30 s reuse, unchanged sections not written, launcher row kept, timers idle off-page and hidden, TV focus move changes two classes, two-row strip kept across focus changes');
})().catch(e => { console.error(e); process.exitCode = 1; });

// ---- TV page ---------------------------------------------------------------------------------------------------------
async function tvPage() {
  const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const script = /<script>\s*([\s\S]*?)<\/script>/.exec(page)[1];
  const count = {screen: 0, tileHtml: 0, tileClass: 0, hero: 0, pin: 0, diagClass: 0};
  // #screen with the main view's shape: hero, key hints, five tiles, the diagnostics strip, the toast.
  const pin = {hidden: true, _h: ''};
  Object.defineProperty(pin, 'innerHTML', {get() { return this._h; }, set(v) { count.pin++; this._h = v; }});
  const mk = () => { const t = {_c: ''}; Object.defineProperty(t, 'className', {get() { return this._c; }, set(v) { count.tileClass++; this._c = v; }}); Object.defineProperty(t, 'innerHTML', {get() { return ''; }, set() { count.tileHtml++; }}); return t; };
  const screen = {className: '', _h: '', children: null, firstChild: null};
  Object.defineProperty(screen, 'innerHTML', {get() { return this._h; }, set(v) {
    count.screen++; this._h = v; this.firstChild = {};
    if (!/class="tiles"/.test(v)) { this.children = []; return; }
    const tiles = [...v.matchAll(/<div class="(tile(?: [a-z ]+)?)">/g)].map(m => { const t = mk(); t._c = m[1]; return t; });
    const hero = {}; Object.defineProperty(hero, 'outerHTML', {set() { count.hero++; }});
    const diag = {_c: /<div class="(diag[^"]*)">/.exec(v)[1], children: [{}, {innerHTML: ''}, {innerHTML: ''}]};
    Object.defineProperty(diag, 'className', {get() { return this._c; }, set(x) { count.diagClass++; this._c = x; }});
    this.children = [hero, {lastChild: {innerHTML: ''}}, {children: tiles}, diag, {}];
  }});
  const intervals = [], listeners = {}, sent = [];
  function XHR() {}
  XHR.prototype.open = function (m, u) { this.method = m; this.url = u; };
  XHR.prototype.setRequestHeader = function () {};
  XHR.prototype.send = function () {
    sent.push(this.url); this.status = 200;
    this.responseText = JSON.stringify(/\/auth\/pending$/.test(this.url) ? {code: null} : /\/screen\/controls$/.test(this.url) ? {canControl: true, tiles: {launcher: {state: 'on'}, ui: {state: 'off'}, ads: {state: 'on'}, voice: {state: 'off'}}, update: {configured: true}} : this.method === 'POST' ? {ok: true} :
      {version: '0.5.1', port: 8099, address: '192.168.1.42', root: {mode: 'tv-integration', connected: true}, input: {enabled: false}, launcher: {installed: true, enabled: true, running: true, failures: 0}, memory: {availableMb: 600}});
    this.onload();
  };
  const context = {
    document: {readyState: 'complete', getElementById: id => id === 'pin' ? pin : id === 'stage' ? {style: {}} : id === 'toast' ? {style: {}} : screen, hidden: false, addEventListener: (n, f) => { listeners[n] = f; }},
    window: {innerWidth: 1920, innerHeight: 1080, addEventListener() {}}, XMLHttpRequest: XHR, WebSocket: function () { setImmediate(() => this.onerror()); },
    fetch: async () => ({status: 200}), tizen: {application: {launch: (id, ok) => ok(), getAppsInfo: ok => ok([]), getCurrentApplication: () => ({exit() {}, appInfo: {version: '0.5.1'}})}, package: {getPackagesInfo: ok => ok([])}, systeminfo: {getPropertyValue: (n, ok) => ok({})}, tvinputdevice: {getSupportedKeys: () => []}},
    webapis: {productinfo: {getModel: () => 'QE55Q80A', getFirmware: () => '2310.0'}}, btoa: s => Buffer.from(s).toString('base64'),
    clearTimeout() {}, clearInterval() {}, setInterval: (f, ms) => { intervals.push({f, ms}); return intervals.length; }, setTimeout: (f, ms) => { if (ms === 1500) setImmediate(f); return 0; }
  };
  vm.runInNewContext(script, context);
  for (let i = 0; i < 60; i++) await tick();
  assert.ok(/class="tiles"/.test(screen.innerHTML), 'the tiles are on screen');
  const key = k => listeners.keydown({keyCode: k});
  const base = Object.assign({}, count), tiles = () => screen.children[2].children;
  const originalParts = context.tileParts;
  let computed = 0, measurements = 0;
  context.tileParts = tile => { computed++; return originalParts(tile); };
  context.document.querySelector = () => { measurements++; return null; };
  key(39);
  assert.equal(computed, 0, 'a horizontal move does not generate tile markup');
  assert.equal(measurements, 0, 'the diagnostics layout is not measured on a horizontal move');
  assert.equal(count.screen, base.screen, 'Right writes no screen');
  assert.equal(count.tileHtml, base.tileHtml, 'and rebuilds no tile');
  assert.equal(count.tileClass - base.tileClass, 2, 'two tiles change class');
  assert.equal(count.hero, base.hero, 'the hero (logo, address) stays');
  assert.deepEqual(tiles().slice(0, 2).map(t => t.className), ['tile', 'tile focus'], 'the focus moved one tile right');
  context.controls.tiles.ads.state = 'na'; context.render(context.lastScreen, false);
  key(37); assert.equal(tiles()[1].className, 'tile na');
  key(39); assert.equal(tiles()[1].className, 'tile focus na');
  context.render(context.lastScreen, false);
  assert.equal(tiles()[1].className, 'tile focus na', 'the next sample keeps the focus');
  key(39); key(39); key(39); key(40);
  assert.equal(count.screen, base.screen, 'down to the diagnostics strip: still no screen write');
  assert.match(screen.children[3].className, / focus$/, 'the strip has the focus');
  // The parts end where a full drawing would: draw it whole and compare the classes
  const now = tiles().map(t => t.className), strip = screen.children[3].className;
  context.mainDrawn = null; context.render(context.lastScreen, false);
  assert.equal(count.screen, base.screen + 1);
  assert.deepEqual([...screen.innerHTML.matchAll(/<div class="(tile(?: [a-z ]+)?)">/g)].map(m => m[1]), now, 'the tile classes equal a full drawing');
  assert.equal(/<div class="(diag[^"]*)">/.exec(screen.innerHTML)[1], strip);
  // The pairing check and the PIN countdown: nothing drawn when nothing changed, nothing done while hidden
  const poll = intervals.find(i => i.ms === 2000), pinTick = intervals.find(i => i.ms === 1000 && /paintPairing/.test(String(i.f)));
  const p0 = count.pin, x0 = sent.length; poll.f(); poll.f(); pinTick.f();
  assert.equal(count.pin, p0, 'no code waiting: the PIN slot is not written');
  context.document.hidden = true; poll.f(); pinTick.f();
  assert.equal(sent.length, x0 + 2, 'no pairing check while hidden');
  context.document.hidden = false;
  // A strip whose checks wrap to two rows keeps that class across a focus change: one class write per Up or Down, not a
  // write without it and another after a second layout. The wrap is still measured at every redraw: here the shorter hint
  // on the focused strip leaves the checks one row, and later they stop wrapping altogether.
  const bar = screen.children[3], chipsRow = bar.children[1];
  let rows = () => 68;
  Object.defineProperty(chipsRow, 'offsetHeight', {get: () => rows()});
  context.document.querySelector = sel => { measurements++; return sel === '#screen .diag' ? bar : null; };
  assert.match(bar.className, / focus$/, 'the strip has the focus');
  context.render(context.lastScreen, false);
  assert.match(bar.className, / focus two$/, 'two rows are measured');
  let w = count.diagClass, m = measurements;
  key(38);
  assert.equal(bar.className, 'diag  two', 'Up keeps the two rows');
  assert.equal(count.diagClass - w, 1, 'with one class write');
  assert.ok(measurements > m, 'and measures the strip again');
  w = count.diagClass; key(40);
  assert.equal(bar.className, 'diag  focus two');
  assert.equal(count.diagClass - w, 1, 'Down: one class write');
  rows = () => / focus/.test(bar._c) ? 34 : 68;
  key(38); key(40);
  assert.equal(bar.className, 'diag  focus', 'a strip that fits one row once it has the focus loses the class');
  key(38);
  assert.equal(bar.className, 'diag  two', 'and gets it back when the focus leaves');
  rows = () => 34; context.render(context.lastScreen, false);
  assert.equal(bar.className, 'diag ', 'checks that stop wrapping drop it');
  assert.equal(count.screen, base.screen + 1, 'none of this writes the screen');
}
