'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const html = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const script = /<script>\s*([\s\S]*?)<\/script>/.exec(html)[1];

const GOOD = {version: '0.3.5', port: 8099, address: '192.168.1.42', root: {mode: 'tv-integration', connected: true},
  input: {enabled: false, connected: false}, launcher: {installed: true, enabled: true, running: true, failures: 0, hasError: false}, memory: {availableMb: 612}};

// screen: the /screen body (null: the service answers nothing); probeResponse: the /probe reply.
async function run(options) {
  const o = Object.assign({probeResponse: {ok: true, persisted: true}, screen: GOOD, failFetch: null, appVersion: '0.3.5', hangLaunch: false, pending: {code: null}}, options || {});
  const sent = [], timers = [], intervals = [], listeners = {}, windowListeners = {}, exits = [], launched = [], controlled = [];
  const screen = {innerHTML: ''}, stage = {style: {}};
  function XHR() {}
  XHR.prototype.open = function (method, url) { this.method = method; this.url = url; };
  XHR.prototype.setRequestHeader = function () {};
  XHR.prototype.send = function (body) {
    if (o.loopbackBlocked && /^http:\/\/127\.0\.0\.1/.test(this.url)) return this.onerror && this.onerror();   // The Frame 2025 (#122): the TV app cannot reach loopback
    if (o.refused && this.method === 'POST') { sent.push({method: this.method, url: this.url, body: JSON.parse(body)}); return this.onerror(); }   // preflight refused
    if (o.refused && /\/(status|screen)$/.test(this.url)) { sent.push({method: this.method, url: this.url}); this.status = o.refused.status; this.responseText = JSON.stringify(o.refused.body); return this.onload(); }
    if (o.pendingRefused && /\/auth\/pending$/.test(this.url)) { sent.push({method: this.method, url: this.url}); this.status = 403; this.responseText = JSON.stringify(o.pendingRefused); return this.onload(); }
    if (this.method === 'POST' && /\/screen\/control$/.test(this.url)) {
      const b = JSON.parse(body); sent.push({method: this.method, url: this.url, body: b});
      const r = o.controlReply ? o.controlReply(b) : {status: 200, data: {ok: true}};
      if (r === 'timeout') return this.ontimeout();
      this.status = r.status; this.responseText = JSON.stringify(r.data); return this.onload();
    }
    if (this.method === 'POST') {
      sent.push({method: this.method, url: this.url, body: JSON.parse(body)});
      this.status = 200; this.responseText = JSON.stringify(o.probeResponse); this.onload();
    } else {
      sent.push({method: this.method, url: this.url});
      if (/\/auth\/pending$/.test(this.url)) { this.status = 200; this.responseText = JSON.stringify(o.pending); return this.onload(); }
      if (/\/screen\/controls$/.test(this.url)) {
        if (!o.controls) return this.onerror();
        this.status = o.controlsStatus || 200; this.responseText = JSON.stringify(o.controls); return this.onload();
      }
      if (o.screen === null) return this.onerror();
      this.status = 200; this.responseText = JSON.stringify(o.screen); this.onload();
    }
  };
  function WS() { setImmediate(() => this.onopen()); }
  WS.prototype.close = function () {};
  const context = {
    document: {readyState: o.readyState || 'complete', getElementById: id => id === 'stage' ? stage : screen, hidden: false, addEventListener: (n, f) => { listeners[n] = f; }},
    window: {a2sService: o.Service, innerWidth: 1920, innerHeight: 1080, addEventListener: (n, f) => { windowListeners[n] = f; }},
    XMLHttpRequest: XHR, WebSocket: WS,
    fetch: async () => { if (o.failFetch && o.failFetch.n-- > 0) throw new Error('refused'); if (o.refused) return {status: o.refused.status, json: async () => o.refused.body}; return {status: 200}; },
    tizen: {
      tvinputdevice: {getSupportedKeys: () => [{name: 'VolumeUp'}]},
      ApplicationControl: function (operation) { this.operation = operation; },
      application: {launch: (id, ok, ko) => { launched.push(id); if (o.failLaunch) return ko(new Error(o.failLaunch)); if (!o.hangLaunch) ok(); },
        launchAppControl: (control, id, ok, ko) => { controlled.push([control.operation, id]); if (o.failAppControl) return ko(new Error(o.failAppControl)); ok(); }, getAppsInfo: (ok, ko) => { if (o.failApps) ko(new Error('denied')); else if (typeof o.hangApps === 'function') o.hangApps(ok); else if (o.apps) ok(o.apps); else if (!o.hangApps) ok([{id: 'vetrotvapp.app', packageId: 'vetrotvapp'}]); },
        getCurrentApplication: () => ({exit: () => exits.push(1), appInfo: {version: o.appVersion}})},
      package: {getPackagesInfo: ok => { if (o.hangPackages) return o.hangPackages(ok); ok([{id: 'vetrotvapp', version: '0.1.0'}]); }},
      systeminfo: {getPropertyValue: (name, ok) => { if (o.lan && name === 'WIFI_NETWORK') return ok({ipAddress: o.lan}); if (!o.hangBuild) ok({model: 'TV'}); }}
    }, webapis: {productinfo: {getModel: () => 'QE55Q80A', getFirmware: () => '2310.0'}},
    btoa: s => Buffer.from(s).toString('base64'), clearTimeout, clearInterval: () => {}, setInterval: (f, ms) => { intervals.push({f, ms}); return intervals.length; },
    setTimeout: (f, ms) => { if (ms === 1500) { setImmediate(f); return 0; } timers.push({f, ms}); return timers.length; }
  };
  vm.runInNewContext(script, context);   // its value is the page's run() promise, which a stuck call leaves pending
  // run() is not awaited by the page: let its promise chain settle.
  for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r));
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); };
  const r = {settle, intervals, sent, timers, exits, launched, controlled, listeners, windowListeners, screen, stage, context};
  // The tiles are the main view; the checks list and the support line are behind Details. Most checks below read those.
  if (o.details !== false) await openDetails(r);
  return r;
}
const key = (r, keyCode) => r.listeners.keydown({keyCode});
async function openDetails(r) {
  if (!/class="tiles"/.test(r.screen.innerHTML)) return;
  key(r, 40); key(r, 13);
  for (let i = 0; i < 5; i++) await new Promise(x => setImmediate(x));
}

(async function () {
  assert.ok(html.includes("<script type=\"module\">import { Service } from 'wrt:service'; window.a2sService = Service;</script>"));
  // The classic script must wait for the later module before choosing a launcher.
  const deferred = await run({readyState: 'loading'}), started = [];
  assert.equal(deferred.launched.length, 0);
  assert.equal(deferred.sent.filter(s => s.method === 'POST').length, 0);
  deferred.context.window.a2sService = function (id) {
    this.start = () => { started.push(id); return Promise.resolve(); };
  };
  deferred.listeners.DOMContentLoaded();
  await deferred.settle();
  assert.deepEqual(started, ['vetrotvapp.svc']);
  assert.equal(deferred.launched.length, 0);
  assert.equal(deferred.sent.find(s => s.method === 'POST').body.probe.serviceLaunch.ok, true);
  const noReturn = await run({Service: function () { this.start = () => {}; }});
  assert.equal(noReturn.sent.find(s => s.method === 'POST').body.probe.serviceLaunch.ok, true);
  assert.equal(noReturn.launched.length, 0);
  assert.equal(noReturn.controlled.length, 0);
  // A start() that fails (#427) is followed by the service AppControl, then application.launch.
  const started427 = r => r.sent.find(s => s.method === 'POST').body.probe.serviceLaunch;
  const SERVICE = ['http://tizen.org/appcontrol/operation/service', 'vetrotvapp.svc'];
  for (const synchronous of [false, true]) {
    const Service = function () {
      this.start = () => { if (synchronous) throw new Error('refused <start>'); return Promise.reject(new Error('refused <start>')); };
    };
    const viaControl = await run({Service});
    assert.deepEqual(viaControl.controlled, [SERVICE]);
    assert.equal(viaControl.launched.length, 0);
    assert.equal(started427(viaControl).ok, true);
    const viaLaunch = await run({Service, failAppControl: 'no control'});
    assert.deepEqual(viaLaunch.launched, ['vetrotvapp.svc']);
    assert.equal(started427(viaLaunch).ok, true);
    const refused = await run({screen: null, Service, failAppControl: 'no control', failLaunch: 'no launch'});
    assert.equal(started427(refused).error, 'launch failed (wrt:service: refused <start>; appcontrol: no control; launch: no launch)');
    assert.ok(refused.screen.innerHTML.includes('launch failed (wrt:service: refused &lt;start&gt;; appcontrol: no control'));
  }
  // Missing/unsupported module on an older runtime leaves the legacy launcher available.
  const older = await run({readyState: 'loading'});
  older.listeners.DOMContentLoaded();
  await older.settle();
  assert.deepEqual(older.launched, ['vetrotvapp.svc']);
  assert.equal(older.controlled.length, 0);
  // Healthy TV: the probe report is still sent, and the screen says so.
  const good = await run();
  const posts = good.sent.filter(s => s.method === 'POST');
  // The steps run side by side: a first report once the model and the service answer are in (the TV remote probe is
  // still open here), then the verdict, then the one with the package list.
  assert.equal(posts.length, 3, 'widget must still POST its collected report');
  assert.ok(posts.every(p => p.url === 'http://127.0.0.1:8099/probe'));
  const verdict = posts.find(p => p.body.progress.partial === false).body;
  assert.equal(verdict.settings.model, 'QE55Q80A');
  assert.equal(verdict.apps[0].id, 'vetrotvapp.app');
  assert.equal(verdict.probe.serviceReach.ok, true);
  assert.equal(verdict.probe.packages, undefined, 'the package list is read after the verdict');
  assert.equal(verdict.progress.done, 9);
  // #101: with one step still open, a first report already names the TV and says which step is open.
  const slowApps = await run({hangApps: true});
  const partials = slowApps.sent.filter(s => s.method === 'POST' && s.body.progress.partial);
  assert.ok(partials[0].body.settings.model, 'the first report already names the TV');
  const early = partials[partials.length - 1].body;
  assert.equal(early.progress.partial, true);
  assert.equal(early.progress.done, 8);
  assert.equal(early.progress.of, 9);
  assert.equal(early.progress.next, 'apps', 'a report left behind says which step was still open');
  assert.equal(early.probe.apps, undefined, 'the app list is not read yet');
  assert.ok(slowApps.screen.textContent.startsWith('Checking 8 of 9 done \u00b7 Installed apps \u00b7 '), 'the open step is named');
  // One stuck step costs its own limit only: every other step has answered and been timed before it ends.
  const answered = Object.keys(early.probe).sort();
  assert.deepEqual(answered, ['remoteApi8001', 'serviceLaunch', 'serviceReach', 'supportedKeys', 'systeminfoBattery', 'tizenObject', 'webapisObject', 'productinfo'].sort());
  const last = posts[posts.length - 1].body;
  assert.equal(last.probe.packages.ok, true);
  assert.equal(last.packages[0].id, 'vetrotvapp', 'the package list goes out once it is read');
  assert.deepEqual(last.apps, verdict.apps, 'the final report still includes the app list');
  assert.equal(good.context.report.apps.length + good.context.report.packages.length, 0, 'the screen releases both lists');
  assert.equal(good.context.report.probe.apps.value, 1);
  assert.equal(good.context.report.probe.packages.value, 1);
  assert.deepEqual(good.launched, ['vetrotvapp.svc'], 'the page starts the background service itself');
  assert.ok(good.sent.some(s => s.method === 'GET' && s.url === 'http://127.0.0.1:8099/screen'));
  assert.ok(good.screen.innerHTML.includes('Running in the background'));
  assert.ok(good.screen.innerHTML.includes('You can close this screen: Vetro keeps running without it.'));
  assert.ok(good.screen.innerHTML.includes('http://192.168.1.42:8099'));
  assert.ok(good.screen.innerHTML.includes('QE55Q80A'), 'model comes from the TV itself');
  assert.ok(good.screen.innerHTML.includes('V0.3.5 &middot; QE55Q80A 2310.0 &middot; svc ok &middot; root ok'), 'the support line');
  assert.ok(!/class="c (bad|warn)/.test(good.screen.innerHTML));
  assert.match(good.stage.style.transform, /^scale\(1\)$/);

  // The sign-in code: the slot is hidden until a browser asks to pair, then shows the code and who asked.
  assert.ok(/id="pin" hidden/.test(good.screen.innerHTML), 'the PIN slot is reserved and hidden');
  assert.ok(good.sent.some(s => s.method === 'GET' && s.url === 'http://127.0.0.1:8099/auth/pending'), 'the screen asks the service for a pending code');
  assert.ok(good.intervals.some(t => t.ms === 2000), 'and keeps asking');
  const pinned = await run({pending: {code: '482913', name: 'Chrome on Mac', expiresIn: 95}});
  assert.ok(/id="pin">PIN<b>482 913<\/b><i>Chrome on Mac · 1:3[45]<\/i>/.test(pinned.screen.innerHTML), 'a pending code is shown in groups of three, with the name and the time it stays valid');
  assert.ok(pinned.intervals.some(t => t.ms === 1000), 'the countdown ticks every second, so a lost answer cannot leave a dead code on screen');

  // The page stays up while the user reads; Back leaves; OK checks again; idle leaves.
  assert.equal(good.exits.length, 0);
  assert.ok(!good.timers.some(t => t.ms === 5000), 'no more closing 5 seconds after the report');
  assert.ok(good.timers.some(t => t.ms === 300000), 'an idle screen closes itself');
  key(good, 13);
  for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r));
  assert.equal(good.sent.filter(s => s.method === 'POST').length, 6, 'OK runs the checks again (three reports each time)');
  const repeated = good.sent.filter(item => item.method === 'POST').pop().body;
  assert.deepEqual(repeated.apps, last.apps);
  assert.deepEqual(repeated.packages, last.packages);
  key(good, 10009);
  assert.equal(good.exits.length, 0, 'Back from the details goes to the tiles');
  assert.ok(/class="tiles"/.test(good.screen.innerHTML));
  key(good, 10009);
  assert.equal(good.exits.length, 1, 'Back on the tiles closes the screen');
  const idle = good.timers.filter(t => t.ms === 300000).pop();
  idle.f();
  assert.equal(good.exits.length, 2);

  // Errors are loud and say what to do.
  const root = await run({screen: Object.assign({}, GOOD, {root: {mode: 'app-only', connected: false}})});
  assert.ok(root.screen.innerHTML.includes('Running with limits'));
  assert.ok(!root.screen.innerHTML.includes('You can close this screen'), 'the all-clear is only said when everything is green');
  assert.ok(root.screen.innerHTML.includes('App-only package'));
  assert.ok(root.screen.innerHTML.includes('<em class="w">ROOT NO</em>'));
  // Root not connected: the screen asks for what the service saw (#99, #91, #75)
  const rootAs = async (reason, code) => (await run({screen: Object.assign({}, GOOD, {root: {mode: 'tv-integration', connected: false, reason, code: code || null}})})).screen.innerHTML;
  const old = await rootAs('unsupported');
  assert.ok(old.includes('Not available on this TV') && old.includes('Vetro works with app-only features') && old.includes('Reinstalling will not help'));
  assert.ok(!old.includes('reinstall the root package'), 'an old TV is not told to reinstall');
  assert.ok(old.includes('ROOT N/A old-tv') && old.includes('Running with limits'), 'a warning, not a failure');
  const firmwareRoot = await rootAs('firmware');
  assert.ok(firmwareRoot.includes('Not supported on this firmware') && firmwareRoot.includes('blocks the way Vetro gets root access') && firmwareRoot.includes('Restarting or reinstalling will not help'));
  assert.ok(!firmwareRoot.includes('too old') && !firmwareRoot.includes('reinstall the root package') && !firmwareRoot.includes('Press OK to try again'), 'a firmwareRoot firmware is not called old, and nothing to try is suggested');
  assert.ok(firmwareRoot.includes('ROOT N/A firmware') && firmwareRoot.includes('Running with limits'), 'a warning, not a failure');
  const sdbDown = await rootAs('sdb', 'sdbClosed');
  assert.ok(sdbDown.includes('Developer Mode is on and Host PC IP is 127.0.0.1') && sdbDown.includes('off at the wall'));
  assert.ok(sdbDown.includes('<em>ROOT DOWN sdbClosed</em>'), 'the connection code is in the support line');
  assert.ok((await rootAs('agent')).includes('ROOT DOWN agent'));
  assert.ok((await rootAs('starting')).includes('Press OK to try again now'));
  assert.ok((await rootAs('prepare')).includes('ROOT DOWN prepare'));
  assert.ok((await rootAs(undefined)).includes('Restart the TV. If it still fails, reinstall the root package.'), 'an older service: the old message');
  const failed = await run({screen: Object.assign({}, GOOD, {launcher: {installed: true, enabled: true, running: false, failures: 4, hasError: true}, memory: {availableMb: 148}})});
  assert.ok(failed.screen.innerHTML.includes('Needs attention'));
  assert.ok(failed.screen.innerHTML.includes('Failed to start'));
  assert.ok(failed.screen.innerHTML.includes('Tried 4 times'));
  assert.ok(failed.screen.innerHTML.includes('<em>LAUNCHER FAIL x4</em>'));
  assert.ok(failed.screen.innerHTML.includes('1 problem<'), 'the summary counts problems');
  assert.ok(failed.screen.innerHTML.includes('MEM 148M'));
  const mismatch = await run({appVersion: '0.5.1'});
  assert.ok(mismatch.screen.innerHTML.includes('Version differs'), 'a service older than the app (an old one still running after an install) is named');
  assert.ok(mismatch.screen.innerHTML.includes('SVC 0.3.5/APP 0.5.1'));
  // A TV that updated itself: the package (config.xml) keeps the version it was installed with, the service is newer. Not a problem.
  const selfUpdated = await run({appVersion: '0.3.2'});
  assert.ok(!selfUpdated.screen.innerHTML.includes('Version differs'), 'a service newer than the package is a self-update, not an old service');
  assert.ok(selfUpdated.screen.innerHTML.includes('svc ok'));
  assert.ok((await run({appVersion: '0.3.5'})).screen.innerHTML.includes('svc ok'), 'same version');
  assert.ok((await run({appVersion: '0.3.5-rc1'})).screen.innerHTML.includes('Version differs'), 'versions that are not x.y.z: any difference, as before');
  assert.ok((await run({appVersion: '0.3.10'})).screen.innerHTML.includes('Version differs'), 'compared as numbers, not as text');

  // Service down: the page still draws itself, with no invented facts.
  const down = await run({screen: null});
  assert.ok(down.screen.innerHTML.includes('Not responding'));
  assert.ok(down.screen.innerHTML.includes('Address unavailable'));
  assert.ok(down.screen.innerHTML.includes('SVC DOWN'));
  assert.ok(!down.screen.innerHTML.includes('You can close this screen'));
  assert.ok(down.screen.innerHTML.includes('QE55Q80A'), 'model and firmware come from the TV, not the service');

  // A service still starting is retried; a refused report keeps the page open for diagnosis.
  const slow = await run({failFetch: {n: 2}});
  assert.equal(slow.sent.find(s => s.method === 'POST').body.probe.serviceReach.ok, true);
  const bad = await run({probeResponse: {}});
  bad.context.document.hidden = true;
  bad.listeners.visibilitychange();
  assert.equal(bad.exits.length, 0, 'a rejected report is not a delivered one');
  const leaving = await run();
  leaving.context.document.hidden = true;
  leaving.listeners.visibilitychange();
  assert.equal(leaving.exits.length, 1, 'a delivered page leaves when the user goes elsewhere');
  // A Tizen call that never answers must not keep the screen on "Checking": its probe times out and the rest goes on.
  const hung = await run({hangLaunch: true});
  assert.ok(hung.screen.innerHTML.includes('Checking'), 'still waiting for the stuck call');
  const limit = hung.timers.find(t => t.ms === 8000);
  assert.ok(limit, 'every probe has a time limit');
  limit.f();
  await hung.settle();
  const report = hung.sent.find(s => s.method === 'POST').body;
  assert.equal(report.probe.serviceLaunch.ok, false);
  assert.ok(/no answer/.test(report.probe.serviceLaunch.error));
  assert.equal(report.probe.serviceReach.ok, true, 'the probes after the stuck one still run');
  assert.ok(!hung.screen.innerHTML.includes('Checking'), 'the screen leaves the waiting state');
  await openDetails(hung);
  assert.ok(hung.screen.innerHTML.includes('Running in the background'), 'a start call that never reports back does not matter once the service answers');
  assert.ok(!/slow serviceLaunch|SLOW serviceLaunch/.test(hung.screen.innerHTML));
  // A slow step Vetro does not need is named, but the TV stays green.
  const build = await run({hangBuild: true});
  build.timers.filter(t => t.ms === 8000).forEach(t => t.f());
  await build.settle();
  await openDetails(build);
  assert.ok(build.screen.innerHTML.includes('Running in the background'));
  assert.ok(build.screen.innerHTML.includes('slow: System info'));
  assert.ok(build.screen.innerHTML.includes('api ok, slow systeminfoBattery'));
  // While the checks run the screen says what it is doing: placeholders for each check, a turning ring, a step counter.
  const waiting = await run({hangLaunch: true});
  assert.ok(waiting.screen.innerHTML.includes('class="c wait"'), 'one placeholder per check while waiting');
  assert.ok(waiting.screen.innerHTML.includes('Root access'));
  assert.ok(waiting.screen.innerHTML.includes('Vetro is checking the TV'));
  assert.ok(waiting.screen.innerHTML.includes('Keep this screen open for 1&ndash;2 minutes'), 'the wait is announced');
  assert.equal(waiting.screen.textContent, 'Checking 7 of 9 done \u00b7 Starting the service \u00b7 0 s', 'how many are done, which is open and the seconds');
  assert.ok(waiting.intervals.some(t => t.ms === 1000), 'the seconds tick');
  assert.ok(!waiting.screen.innerHTML.includes('aria-label="OK"'), 'no OK key while OK does nothing (#104)');
  assert.ok((await run()).screen.innerHTML.includes('aria-label="OK"><svg'), 'and back once the checks are done');
  // A step stuck past the total limit: the screen gives its verdict anyway, and says which steps did not answer.
  const capped = await run({hangLaunch: true});
  capped.timers.find(t => t.ms === 100000).f();
  await capped.settle();
  await openDetails(capped);
  const cappedReport = capped.sent.find(s => s.method === 'POST' && s.body.progress.partial === false).body;
  assert.ok(/^skipped/.test(cappedReport.probe.serviceLaunch.error));
  assert.equal(cappedReport.progress.done, 7, 'the steps that did not depend on the stuck one are in');
  assert.ok(!capped.screen.innerHTML.includes('class="c wait"'), 'the verdict is drawn');
  assert.ok(capped.screen.innerHTML.includes('slow: Starting the service, Service answer'), 'the stuck step and the one that waited for it are named');
  assert.ok(capped.screen.innerHTML.includes('api ok, slow serviceLaunch/serviceReach'), 'and in the support line');
  // The service never answers: no early report (it would fail), and the reason is in the support line (#2).
  const unreachable = await run({screen: null, failFetch: {n: 99}});
  assert.equal(unreachable.sent.filter(s => s.method === 'POST').length, 2, 'only the verdict report and the package one are tried');
  assert.ok(unreachable.screen.innerHTML.includes('SVC DOWN (reach: refused)'));
  // The package list is slow: the verdict does not wait for it, then it is drawn when it times out.
  let latePackages;
  const pk = await run({hangPackages: callback => { latePackages = callback; }});
  assert.ok(pk.screen.innerHTML.includes('Running in the background'), 'the verdict is there before the package list');
  assert.ok(pk.screen.innerHTML.includes('package list: reading'));
  pk.timers.find(t => t.ms === 30000).f();
  await pk.settle();
  await openDetails(pk);
  assert.ok(pk.screen.innerHTML.includes('No answer in time: Package list.'));
  assert.ok(pk.screen.innerHTML.includes('API packages SLOW packages'));
  // A missing API is named as the person reads it on the TV; the support line keeps the short code.
  const nw = await run({failApps: true});
  await nw.settle(); await openDetails(nw);
  assert.ok(nw.screen.innerHTML.includes('Not available: Installed apps.') && nw.screen.innerHTML.includes('API apps'), 'step names on screen, codes in the support line');
  const pkLast = pk.sent.filter(s => s.method === 'POST').pop().body;
  assert.ok(/^no answer in 30 s/.test(pkLast.probe.packages.error), 'the report says so too');
  latePackages([{id: 'late'}]); await pk.settle();
  assert.equal(pk.context.report.packages.length, 0, 'a late callback cannot refill a finished report');
  // getAppsInfo answering after its 8 s limit. The step keeps its timeout (the verdict does not wait), but while the same
  // report has not gone out for the last time the answer is kept, so the package report hands the service the list and
  // not an empty one. Every report goes through the service's carry() as on the TV, starting from a stored valid list.
  const probeStore = require('../service/probe.js');
  const OLD = {probe: {apps: {ok: true, value: 1}, packages: {ok: true, value: 1}}, apps: [{id: 'old.app'}], packages: [{id: 'old'}]};
  const stored = r => r.sent.filter(s => s.method === 'POST' && /\/probe$/.test(s.url)).reduce((state, s) => probeStore.carry(state, JSON.parse(JSON.stringify(s.body))), OLD);
  const LATE = [{id: 'late.app', name: 'Late', packageId: 'late', show: true}];
  const expire = async r => { r.timers.filter(t => t.ms === 8000).forEach(t => t.f()); await r.settle(); };
  {
    let lateApps, latePk;
    const slow = await run({details: false, hangApps: cb => { lateApps = cb; }, hangPackages: cb => { latePk = cb; }});
    await expire(slow);
    const verdictPost = slow.sent.filter(s => s.method === 'POST').pop().body;
    assert.equal(verdictPost.progress.partial, false);
    assert.match(verdictPost.probe.apps.error, /^no answer in 8 s/, 'the step still ran out of time');
    lateApps(LATE); await slow.settle();
    assert.equal(slow.sent.filter(s => s.method === 'POST').length, 3, 'a late answer sends nothing by itself');
    latePk([{id: 'late', version: '1.0.0'}]); await slow.settle();
    const pkPost = slow.sent.filter(s => s.method === 'POST').pop().body;
    assert.deepEqual(pkPost.apps, LATE.map(a => ({id: a.id, name: a.name, packageId: a.packageId, show: a.show})), 'the package report carries the late list');
    assert.match(pkPost.probe.apps.error, /^no answer in 8 s/, 'and still says the step was slow');
    assert.equal(pkPost.probe.apps.late, 1, 'with how many apps came late');
    assert.deepEqual(stored(slow).apps.map(a => a.id), ['late.app'], 'the service ends with the late list, not an empty one');
    assert.equal(slow.context.report.apps.length + slow.context.report.packages.length, 0, 'both lists are released after that report');
  }
  {
    // After the last report has gone out the lists are released: an answer that late is dropped (as before 0.7.6) and
    // nothing is sent that would empty the package list on the service.
    let lateApps;
    const slow = await run({details: false, hangApps: cb => { lateApps = cb; }});
    await expire(slow);
    const n = slow.sent.filter(s => s.method === 'POST').length;
    lateApps(LATE); await slow.settle();
    assert.equal(slow.sent.filter(s => s.method === 'POST').length, n, 'nothing more is sent');
    assert.equal(slow.context.report.apps.length, 0, 'the released report is not refilled');
    assert.equal(slow.context.report.probe.apps.late, undefined);
  }
  {
    // An answer from the previous round of checks (OK pressed again) never reaches the new report.
    const callbacks = [];
    const twice = await run({details: false, hangApps: cb => { callbacks.push(cb); }});
    await expire(twice); await openDetails(twice);
    key(twice, 13); await twice.settle();
    assert.equal(callbacks.length, 2, 'the second round asks again');
    callbacks[0](LATE); await twice.settle();
    assert.equal(twice.context.report.apps.length, 0, 'the old answer is dropped');
    assert.equal(twice.context.report.probe.apps, undefined, 'and the new step is still open');
    callbacks[1]([{id: 'new.app', name: 'New', packageId: 'new', show: true}]); await twice.settle();
    const last = twice.sent.filter(s => s.method === 'POST').pop().body;
    assert.deepEqual(last.apps.map(a => a.id), ['new.app']);
    assert.deepEqual(last.probe.apps, {ok: true, value: 1});
  }
  {
    // No answer at all: the report says the step failed and carries no list; the service shows that (unchanged policy).
    const silent = await run({details: false, hangApps: true});
    await expire(silent);
    const last = silent.sent.filter(s => s.method === 'POST').pop().body;
    assert.match(last.probe.apps.error, /^no answer in 8 s/);
    assert.deepEqual(last.apps, []);
    assert.deepEqual(stored(silent).apps, [], 'a step that ran and failed is not hidden by older data');
    // A real empty list is a success with nothing in it.
    const none = await run({details: false, apps: []});
    const lastNone = none.sent.filter(s => s.method === 'POST').pop().body;
    assert.deepEqual(lastNone.probe.apps, {ok: true, value: 0});
    assert.deepEqual(stored(none).apps, []);
    // And the usual case: the list read in time is what the service keeps.
    const usual = await run({details: false});
    assert.deepEqual(stored(usual).apps.map(a => a.id), ['vetrotvapp.app']);
  }
  // Loopback blocked (The Frame 2025, #122): the page finds the TV's own address and uses it for the report and the pairing poll.
  const lan = await run({loopbackBlocked: true, lan: '192.168.1.42'});
  const lanPosts = lan.sent.filter(s => s.method === 'POST');
  assert.ok(lanPosts.length > 0 && lanPosts.every(s => s.url.indexOf('http://192.168.1.42:8099/') === 0), 'reports go to the TV address');
  assert.ok(lan.sent.some(s => /^http:\/\/192\.168\.1\.42:8099\/screen/.test(s.url)), 'and so does the screen');
  assert.equal(lan.sent.filter(s => /^http:\/\/127\.0\.0\.1/.test(s.url)).every(s => /\/status$/.test(s.url)), true, 'loopback is only asked once, with /status');
  assert.ok(lan.screen.innerHTML.includes('Running in the background'), 'the verdict is drawn as usual');
  // The same TV with no usable address: nothing is invented, the service is reported as down.
  const noLan = await run({loopbackBlocked: true});
  assert.ok(noLan.sent.every(s => !/^http:\/\/(?!127\.0\.0\.1)/.test(s.url)), 'no other address is tried');
  assert.ok(noLan.screen.innerHTML.includes('SVC DOWN'));
  // Loopback works: the LAN address is never used.
  const normal = await run({lan: '192.168.1.42'});
  // The one request that is not to the service is the page reading its own config.xml, for the port (package-port.test.cjs).
  assert.ok(normal.sent.filter(s => s.url !== 'config.xml').every(s => /^http:\/\/127\.0\.0\.1/.test(s.url)), 'loopback first, and enough');
  assert.equal(normal.sent.filter(s => s.url === 'config.xml').length, 1, 'config.xml is read once');
  assert.ok(!waiting.screen.innerHTML.includes('For support, read out') || !waiting.screen.innerHTML.includes('SVC'), 'no verdict while waiting');
  assert.ok(/<style>[\s\S]*@keyframes spin/.test(html), 'the waiting ring turns');
  // The service runs but refuses this page (0.5.0 on a Q8F, Tizen 9): the screen says so, with what the service saw.
  const seen = {address: '169.254.3.4', origin: 'file://', host: '127.0.0.1:8099'};
  const refusedPage = await run({refused: {status: 401, body: {error: 'Pair this device first', seen}}});
  assert.ok(refusedPage.screen.innerHTML.includes('Refused this screen'), 'not "Not answering"');
  assert.ok(refusedPage.screen.innerHTML.includes('HTTP 401 from 169.254.3.4 origin file://'));
  assert.ok(refusedPage.screen.innerHTML.includes('SVC REFUSED'));
  assert.ok(!refusedPage.screen.innerHTML.includes('Not responding'));
  assert.equal(refusedPage.sent.filter(s => /\/status$/.test(s.url)).length >= 1, true);
  // Loopback is silent and the TV's own address refuses the page: that refusal is kept while the address is looked for.
  const lanRefused = await run({loopbackBlocked: true, lan: '192.168.1.42', failFetch: {n: 99}, refused: {status: 401, body: {error: 'Pair this device first', seen}}});
  assert.ok(lanRefused.screen.innerHTML.includes('Refused this screen'), 'the LAN refusal is not lost');
  assert.ok(lanRefused.screen.innerHTML.includes('HTTP 401 from 169.254.3.4 origin file://'));
  // A browser waits for a code but the service will not give it to this screen: said on screen, never blank.
  const blocked = await run({pendingRefused: {error: 'TV apps only', pending: true, seen}});
  const poll = blocked.intervals.find(i => i.ms === 2000);
  poll.f(); await blocked.settle();
  assert.ok(blocked.screen.innerHTML.includes('The code cannot be shown on this screen (HTTP 403 from 169.254.3.4 origin file://)'));
  // No code waiting: nothing is shown.
  const noCode = await run({pendingRefused: {error: 'TV apps only', pending: false, seen}});
  noCode.intervals.find(i => i.ms === 2000).f(); await noCode.settle();
  assert.ok(!noCode.screen.innerHTML.includes('The code cannot be shown'));
  // ---- the quick controls (tiles) ---------------------------------------------------------------------------------
  const CONTROLS = {canControl: true, tiles: {launcher: {state: 'on', custom: false}, ads: {state: 'off'}, voice: {state: 'part', left: 3}},
    update: {configured: true, version: '0.5.1', busy: false, pending: false}};
  const clone = o => JSON.parse(JSON.stringify(o));
  const tilesOf = async options => run(Object.assign({details: false, controls: clone(CONTROLS)}, options || {}));
  const posted = r => r.sent.filter(s => s.method === 'POST' && /\/screen\/control$/.test(s.url)).map(s => s.body);
  let t = await tilesOf();
  assert.ok(/class="tiles"/.test(t.screen.innerHTML), 'the tiles are the first thing shown once the checks are done');
  assert.ok(t.sent.some(s => s.method === 'GET' && s.url === 'http://127.0.0.1:8099/screen/controls'), 'one read of the tile states');
  for (const title of ['Vetro launcher', 'Disable ads and viewing data', 'Disable all voice assistants', 'Update Vetro']) assert.ok(t.screen.innerHTML.includes(title), title);
  assert.ok(!t.screen.innerHTML.includes('Vetro UI') && (t.screen.innerHTML.match(/class="tile[ "]/g) || []).length === 4, 'four tiles: Vetro UI is switched in the dashboard, not here');
  assert.ok(t.screen.innerHTML.includes('class="sw on"') && t.screen.innerHTML.includes('class="sw part"') && t.screen.innerHTML.includes('class="sw off"'), 'on, partly and off');
  assert.ok(t.screen.innerHTML.includes('3 still on'), 'the voice tile says how many members still run');
  assert.ok(t.screen.innerHTML.includes('Check for update'));
  assert.ok(t.screen.innerHTML.includes('id="pin" hidden'), 'the sign-in code slot is still reserved');
  assert.ok(/<div class="diag "/.test(t.screen.innerHTML) && t.screen.innerHTML.includes('aria-label="Down"><svg') && t.screen.innerHTML.includes('</span>for details'));
  assert.ok(!t.screen.innerHTML.includes('For support, read out'), 'the support line is behind Details');
  assert.ok(!t.timers.some(x => x.ms === 5000 && false) && posted(t).length === 0, 'nothing is changed just by opening the screen');
  assert.ok(!/border-top|borderTop/.test(html.slice(html.indexOf('.tile{'), html.indexOf('.diag{'))), 'no coloured top edge on the rounded tiles');
  // Switching: the first tile asks for the opposite of what it shows, shows "Working" meanwhile, then what the service says.
  let pending;
  t = await tilesOf({controlReply: b => { pending = b; return {status: 200, data: {ok: true, tile: {state: 'off', custom: false}}}; }});
  key(t, 13);
  assert.deepEqual(posted(t), [{id: 'launcher', on: false}]);
  await t.settle();
  assert.ok(t.screen.innerHTML.includes('class="sw off"') && !t.screen.innerHTML.includes('Working'), 'the answer is drawn');
  assert.equal(t.context.toastText, 'Launcher off');
  // Moving: right over ads to voice, Down to Diagnostics, Up goes back to the tile it came from.
  key(t, 39); key(t, 39); key(t, 40); key(t, 38);
  key(t, 13);
  await t.settle();
  assert.deepEqual(posted(t).slice(1), [{id: 'voice', on: true}], 'a partly done switch is finished, not turned back');
  // Right stops at the last tile: a fourth Right on Update stays there.
  t = await tilesOf();
  key(t, 39); key(t, 39); key(t, 39); key(t, 39);
  assert.ok(/class="tile focus[^"]*"><div class="top"><div class="glyph"><svg[^>]*><circle cx="18" cy="18" r="14"/.test(t.screen.innerHTML), 'the focus is on Update');
  // The update tile: one press looks, the next arms it, the third installs. Moving away disarms.
  t = await tilesOf({controlReply: b => b.step === 'check' ? {status: 200, data: {ok: true, phase: 'found', version: '0.5.2'}} : {status: 200, data: {ok: true, phase: 'run', version: '0.5.2'}}});
  key(t, 39); key(t, 39); key(t, 39);
  key(t, 13); assert.ok(t.screen.innerHTML.includes('Checking'), 'looking is shown while it asks');
  await t.settle();
  assert.deepEqual(posted(t), [{id: 'update', step: 'check'}]);
  assert.ok(t.screen.innerHTML.includes('Update to 0.5.2') && t.screen.innerHTML.includes('Version 0.5.2 is ready'));
  key(t, 13); assert.ok(t.screen.innerHTML.includes('OK again to confirm'));
  key(t, 37); key(t, 39); assert.ok(t.screen.innerHTML.includes('Update to 0.5.2') && !t.screen.innerHTML.includes('OK again to confirm'), 'moving away takes the confirmation back');
  assert.equal(posted(t).length, 1, 'nothing installed');
  key(t, 13); key(t, 13); await t.settle();
  assert.deepEqual(posted(t).map(b => b.step), ['check', 'apply']);
  assert.ok(t.screen.innerHTML.includes('Updating'), 'the screen says Vetro restarts');
  assert.ok(t.timers.some(x => x.ms === 3000), 'and waits for the new version before reloading');
  // Nothing newer, a refusal and a timeout.
  t = await tilesOf({controlReply: () => ({status: 200, data: {ok: true, phase: 'none', version: '0.5.1'}})});
  key(t, 39); key(t, 39); key(t, 39); key(t, 13); await t.settle();
  assert.ok(t.screen.innerHTML.includes('You have the newest version') && t.screen.innerHTML.includes('Up to date'));
  t = await tilesOf({controlReply: () => ({status: 502, data: {ok: false, error: 'Could not reach GitHub: ENOTFOUND'}})});
  key(t, 39); key(t, 39); key(t, 39); key(t, 13); await t.settle();
  assert.equal(t.context.toastText, 'Could not reach GitHub: ENOTFOUND');
  assert.ok(t.screen.innerHTML.includes('Check for update'), 'the button is back so it can be tried again');
  t = await tilesOf({controlReply: () => 'timeout'});
  key(t, 13); await t.settle();
  assert.equal(t.context.toastText, 'The TV took too long to answer');
  assert.ok(!t.screen.innerHTML.includes('Working'), 'a tile never stays on Working once its call has ended');
  // A refused change says why and re-reads the real state.
  t = await tilesOf({controlReply: () => ({status: 409, data: {ok: false, error: 'App change already in progress'}})});
  key(t, 39); key(t, 13); await t.settle();
  assert.equal(t.context.toastText, 'App change already in progress');
  assert.ok(t.sent.filter(s => /\/screen\/controls$/.test(s.url)).length >= 2, 'the state is read again after a refusal');
  // This page is not recognised as the TV (Q8F): the tiles show, nothing is sent, and the screen says what to do.
  t = await tilesOf({controls: Object.assign(clone(CONTROLS), {canControl: false})});
  assert.ok(t.screen.innerHTML.includes('This page is not recognised as the TV') && t.screen.innerHTML.includes('class="tile na"'));
  key(t, 13); key(t, 39); key(t, 39); key(t, 39); key(t, 13);
  assert.equal(posted(t).length, 0, 'no request leaves from a page that may not change anything');
  assert.match(t.context.toastText, /Use the dashboard to change settings/);
  // The controls do not load: tiles are marked unavailable, the checks still show, nothing is sent.
  t = await tilesOf({controls: null});
  assert.ok(t.screen.innerHTML.includes('Unavailable') && t.screen.innerHTML.includes('Running in the background'));
  key(t, 13); assert.equal(posted(t).length, 0); assert.match(t.context.toastText, /did not load/);
  // A tile the TV cannot use says why.
  const na = clone(CONTROLS); na.tiles.ads = {state: 'na', why: 'Needs root access'};
  t = await tilesOf({controls: na});
  key(t, 39); key(t, 13);
  assert.equal(posted(t).length, 0); assert.equal(t.context.toastText, 'Not available: Needs root access');
  // A launcher that is on but not running is a problem tile, and OK tries again instead of turning it off.
  t = await tilesOf({screen: Object.assign({}, GOOD, {launcher: {installed: true, enabled: true, running: false, failures: 3, hasError: true}})});
  assert.ok(!t.screen.innerHTML.includes('PROBLEM') && t.screen.innerHTML.includes('Failed to start (tried 3 times). Press OK to try again.') && t.screen.innerHTML.includes('Not running'));
  key(t, 13); assert.deepEqual(posted(t), [{id: 'launcher', on: true}]);
  // The strip opens the details (checks list and support line); Back returns to the tiles; Back again closes.
  t = await tilesOf();
  key(t, 40); assert.ok(t.screen.innerHTML.includes('aria-label="OK"><svg') && t.screen.innerHTML.includes('</span></b>Details'));
  key(t, 13); assert.ok(t.screen.innerHTML.includes('For support, read out') && t.screen.innerHTML.includes('<div class="c">'));
  key(t, 10009); assert.ok(/class="tiles"/.test(t.screen.innerHTML) && t.exits.length === 0);
  key(t, 10009); assert.equal(t.exits.length, 1);
  // Service down: no tiles, the old screen with its reasons.
  t = await tilesOf({screen: null});
  assert.ok(!/class="tiles"/.test(t.screen.innerHTML) && t.screen.innerHTML.includes('Not responding'));
  // No literal port outside BASE, and ES5 only (no arrow functions, let/const, template strings or gap) in the page script.
  const code = /<script>\s*([\s\S]*?)<\/script>/.exec(html)[1];
  assert.ok(!/=>|\blet\b|\bconst\b|`/.test(code.replace(/'[^'\n]*'/g, "''").replace(/^\s*\/\/.*$/gm, '')), 'the TV page stays ES5');
  assert.ok(!/\bgap\s*:/.test(html), 'flex without gap');
  console.log('PASS TV screen: probe report kept, healthy/limited/failed/down/refused states, PIN slot hidden or blocked reason, Back/OK/idle');
})().catch(e => {console.error(e); process.exitCode = 1;});
