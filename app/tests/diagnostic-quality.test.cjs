'use strict';
const assert = require('assert');
const report = require('../service/diagnostic-report');
const execError = require('../service/exec-error');
(async () => {
  const secret = 'PRIVATE_SENTINEL@example.com';
  const coded = (code, extra) => Object.assign(new Error(secret), {code}, extra);
  // A reader failure exports a code from a fixed list, never the error text.
  const d = await report.collect({
    startup: () => Promise.reject(execError.failed({timed_out: true}, secret)),
    monitor: () => Promise.reject(execError.failed({exit_code: 127}, secret)),
    privacy: () => Promise.reject(Object.assign(new Error(secret), {code: secret})),
    hbbtv: () => Promise.reject(coded('no-root-agent')),
    catalog: () => Promise.reject(Object.assign(new Error(secret), {exitCode: 99999})),
    dns: () => new Promise(() => {}),
    // The root agent's own refusals (agent gone after a timed-out command, its queue full) come out as codes, not 'error'.
    firmware: () => Promise.reject(coded('no-root-agent')),
    quickWins: () => Promise.reject(coded('agent-busy'))
  }, 50);
  assert(!JSON.stringify(d).includes(secret));
  assert.deepStrictEqual(d.sections.startup, {status: 'unavailable', reason: 'command-timeout'});
  assert.deepStrictEqual(d.sections.monitor, {status: 'unavailable', reason: 'command-missing', exitCode: 127});
  // 127 is "command not found", not a command that ran and failed: the difference is what tells a reader the
  // TV lacks the tool instead of the command being wrong. Anything else keeps the old code.
  const ex = require('../service/exec-error');
  assert.equal(ex.failed({exit_code: 127}, 'x').code, 'command-missing');
  assert.equal(ex.failed({exit_code: 1}, 'x').code, 'command-failed');
  assert.equal(ex.failed({exit_code: 127, timed_out: true}, 'x').code, 'command-timeout');
  assert.ok(ex.CODES.indexOf('command-missing') >= 0, 'the new code is in the vocabulary the report validates');
  assert.equal(d.sections.privacy.reason, 'error');
  assert.equal(d.sections.hbbtv.reason, 'no-root-agent');
  assert.deepStrictEqual(d.sections.catalog, {status: 'unavailable', reason: 'error'});
  assert.deepStrictEqual(d.sections.dns, {status: 'timeout', reason: 'report-deadline'});
  assert.equal(d.sections.mqtt.reason, 'no-reader');
  assert.equal(d.sections.firmware.reason, 'no-root-agent');
  assert.equal(d.sections.quickWins.reason, 'agent-busy');

  // A root read that starts late is not missing data: firmware and factoryTest wait behind the startup listing in the
  // agent's queue, so each gets twice the base budget. At 260 ms against a 200 ms base they must still arrive, and
  // before this they were dropped whole on 1722 TVs (X22UD, BU8000 reports).
  const lateRoot = await report.collect({
    firmware: () => new Promise(r => setTimeout(() => r({front: 'com.samsung.tv.csfs'}), 260)),
    factoryTest: () => new Promise(r => setTimeout(() => r({present: true}), 260))
  }, 200);
  assert.equal(lateRoot.sections.firmware.status, 'ok', 'firmware gets twice the base budget');
  assert.equal(lateRoot.sections.firmware.data.front, 'samsung-home', 'the late facts are projected as usual');
  assert.equal(lateRoot.sections.factoryTest.status, 'ok', 'factoryTest gets twice the base budget');

  // Every merged deadline multiplier stays distinct: two-times sections arrive after 260 ms against a 200 ms base,
  // components (3x), startup and firmwareKey (4x) arrive after 450 ms. They run together, so this adds one delay, not ten.
  const delayed = (ms, value) => () => new Promise(r => setTimeout(() => r(value), ms));
  const budgets = await report.collect({
    settings: delayed(260, {items: []}), launcher: delayed(260, {}), input: delayed(260, {}),
    tuner: delayed(260, {}), quickWins: delayed(260, {}), firmware: delayed(260, {}), factoryTest: delayed(260, {}),
    components: delayed(450, {}), startup: delayed(450, []),
    firmwareKey: delayed(450, {bytes: 416, source: 'swu-ta', format: 'raw'})
  }, 200, {keyhash: true});
  ['settings', 'launcher', 'input', 'tuner', 'quickWins', 'firmware', 'factoryTest', 'components', 'startup', 'firmwareKey'].forEach(name => {
    assert.equal(budgets.sections[name].status, 'ok', name + ' keeps its merged report deadline');
  });

  // Projections: kernel threads counted, idle networks and dead fields dropped, provenance labelled.
  const now = Math.floor(Date.now() / 1000);
  const full = await report.collect({
    device: () => ({model: 'M', firmware: 'F', receivedAt: now - 7200}),
    probe: () => ({probe: {}, receivedAt: now}),
    settings: () => ({items: [{id: 'backlight', value: 3, writable: true, access: 'verified'}, {id: 'blurReduction', value: 2, writable: true, access: 'firmware', probe: 'confirmed', readOnlyReason: 'secret text'}], api: {status: 'ok', methods: 223, raw: 'x'}}),
    catalog: () => ({items: [{id: 'anynet+(hdmicec)', group: null, runtimeAvailability: 'x', readable: true}, {id: 'http://x.test/a'}]}),
    monitor: () => ({processes: [{name: 'kworker/0:1', kernel: true, rssBytes: 0}, {name: 'tv-viewer', kernel: false, rssBytes: 5}], telemetry: {}}),
    network: () => ({services: [{type: 'wifi', state: 'idle', autoConnect: false}, {type: 'wifi', state: 'ready', autoConnect: true}]})
  }, 50);
  assert.equal(full.sections.device.data.source, 'widget-probe');
  assert.equal(full.sections.device.data.probeAgeMinutes, 120);
  assert.equal(full.sections.probe.data.probeAgeMinutes, 0);
  assert.equal(full.sections.settings.data.items[0].access, 'implemented');
  assert.deepEqual(full.sections.settings.data.items[1], {id: 'blurReduction', value: 2, writable: true, access: 'firmware', probe: 'confirmed', available: true});
  assert.deepEqual(full.sections.settings.data.api, {status: 'ok', methods: 223});
  assert.equal(full.sections.catalog.data.items[0].id, 'anynet+(hdmicec)');
  assert.equal(full.sections.catalog.data.items[1].id, null);
  assert(!('runtimeAvailability' in full.sections.catalog.data.items[0]));
  assert.equal(full.sections.monitor.data.kernelThreadCount, 1);
  assert.deepStrictEqual(full.sections.monitor.data.processes.map(p => p.name), ['tv-viewer']);
  assert.equal(full.sections.network.data.services.length, 1);
  assert.equal(full.sections.network.data.services[0].state, 'ready');
  assert('sourceDirty' in full);

  const root = report.projectors.platform({rooting: {backend: 'sdb-archive', phase: 'retrying',
    failure: {stage: 'sdb-handshake', code: 'sdbClosed', message: secret}, secret}});
  assert.deepStrictEqual(root.rooting, {backend: 'sdb-archive', phase: 'retrying', failure: {stage: 'sdb-handshake', code: 'sdbClosed'}});
  // The alternative root path after a failed archive preflight (#319) keeps its name in the report.
  assert.deepStrictEqual(report.projectors.platform({rooting: {backend: 'vddebugmenu', phase: 'preparing', failure: null}}).rooting,
    {backend: 'vddebugmenu', phase: 'preparing', failure: null});
  assert(!JSON.stringify(root).includes(secret));
  const fallback = report.projectors.platform({rooting: {backend: 'vddebugmenu', phase: 'preparing'}, secret});
  assert.deepStrictEqual(fallback.rooting, {backend: 'vddebugmenu', phase: 'preparing', failure: null});
  assert(!JSON.stringify(fallback).includes(secret));
  const poisoned = report.projectors.platform({rooting: {backend: secret, phase: secret, failure: {stage: secret, code: secret}}});
  assert.deepStrictEqual(poisoned.rooting, {backend: null, phase: null, failure: {stage: null, code: null}});
  assert.deepStrictEqual(report.projectors.platform({}).rooting, {backend: null, phase: null, failure: null});
  const preflight = report.projectors.platform({preflight: {runtime: '6.0', path: secret},
    rooting: {phase: 'preflight', failure: {stage: 'preflight', code: 'runtime-unsupported', output: secret}}});
  assert.equal(preflight.rootRuntime, '6.0');
  assert.equal(preflight.rooting.phase, 'preflight');
  assert.deepStrictEqual(preflight.rooting.failure, {stage: 'preflight', code: 'runtime-unsupported'});
  assert(!JSON.stringify(preflight).includes(secret));
  assert.equal(report.projectors.platform({preflight: {runtime: secret}}).rootRuntime, null);
  const lastAttempt = report.projectors.platform({
    bootstrap: {step: 'vddebugmenu', status: 'dispatching', detail: secret},
    rootBackendDetection: {backend: 'vddebugmenu', source: 'archive-fallback', platformVersion: secret},
    vdProfile: 'paced'
  });
  assert.deepStrictEqual(lastAttempt.bootstrap, {step: 'vddebugmenu', status: 'dispatching'});
  assert.deepStrictEqual(lastAttempt.rootBackendDetection, {source: 'archive-fallback', platformVersion: null, declined: null});
  assert.equal(lastAttempt.vdProfile, 'paced');
  assert(!JSON.stringify(lastAttempt).includes(secret));
  assert.deepStrictEqual(report.projectors.platform({rootBackendDetection: {source: secret}, vdProfile: secret}).rootBackendDetection, {source: null, platformVersion: null, declined: null});
  // The platform version is what the handover to the debug menu turns on, so it is kept (digits and dots only)
  // together with the fixed word saying why the handover did not happen.
  assert.deepStrictEqual(report.projectors.platform({rootBackendDetection: {source: 'legacy-default', platformVersion: '6.5', declined: 'platform-unknown'}}).rootBackendDetection,
    {source: 'legacy-default', platformVersion: '6.5', declined: 'platform-unknown'});
  assert.equal(report.projectors.platform({rootBackendDetection: {platformVersion: '6.5 '}}).rootBackendDetection.platformVersion, null);
  assert.equal(report.projectors.platform({rootBackendDetection: {declined: secret}}).rootBackendDetection.declined, null);
  // The .NET host the launcher runs on (dotnet.js facts) and the dock's own control execs: fixed words, numbers and a short
  // directory name, so a report says why the dock did not start without carrying a path or a command line.
  const hostData = report.projectors.launcher({
    host: {route: 'media', refused: 'EPERM', loaders: ['no-x', 'ENOENT', secret], media: ['x', 'no-x']},
    hostFacts: {dyn: 126, ldroute: 126, media: 0, mediaDir: 'vprobe', text: secret}
  });
  assert.deepStrictEqual(hostData.host, {route: 'media', refused: 'EPERM', loaders: ['no-x', 'ENOENT', null], media: ['x', 'no-x']});
  assert.deepStrictEqual(hostData.hostFacts, {dyn: 126, ldroute: 126, media: 0, mediaDir: 'vprobe'});
  assert(!JSON.stringify(hostData).includes(secret));
  assert.equal(report.projectors.launcher({host: {route: secret, refused: secret, loaders: secret}}).host.route, null);
  assert.deepStrictEqual(report.projectors.launcher({hostFacts: {dyn: secret, mediaDir: secret}}).hostFacts,
    {dyn: null, ldroute: null, media: null, mediaDir: null});
  // The systemd library on /dev/shm: a symlink to the TV's own copy after 0.7.7, a plain file before.
  const sysd = report.projectors.firmware({libShm: '1', libShmKind: 'symlink'}).systemd;
  assert.equal(sysd.libShm, true);
  assert.equal(sysd.libShmKind, 'symlink');
  assert.equal(report.projectors.firmware({libShmKind: secret}).systemd.libShmKind, null);
  // The route busctl and systemctl took, as fixed words: the command line itself never reaches the report.
  const routed = report.projectors.firmware({sdRoute: 'loader', sdStaged: '1', busCallRc: '0', systemctlBusRc: '1',
    sdLoader: 'env DBUS_SYSTEM_BUS_ADDRESS=kernel:path=/sys/fs/kdbus/0-system/bus /lib/ld-linux.so.3 --library-path /dev/shm/vetro-sysd'}).systemd;
  assert.deepStrictEqual([routed.route, routed.copyStaged, routed.loader, routed.kdbusAddress, routed.busCallRc, routed.systemctlBusRc],
    ['loader', true, 'ld-linux.so.3', true, 0, 1]);
  const plain = report.projectors.firmware({sdRoute: 'path', sdStaged: '0', sdLoader: 'none'}).systemd;
  assert.deepStrictEqual([plain.route, plain.copyStaged, plain.loader, plain.kdbusAddress], ['path', false, null, false]);
  const odd = report.projectors.firmware({sdRoute: secret, sdLoader: secret, busCallRc: secret}).systemd;
  assert.deepStrictEqual([odd.route, odd.loader, odd.busCallRc], [null, null, null]);
  assert.equal(report.projectors.platform({vdProfile: secret}).vdProfile, null);
  // The root channel: why each agent was lost, late answers and busy refusals; numbers and fixed words only.
  const channel = report.projectors.platform({timing: {losses: 2}, channel: {lateAnswers: 3, lateMaxMs: 12400, busyRefusals: 1,
    drops: [{at: Date.now() - 61000, reason: 'command-timeout', timeoutMs: 15000, command: secret}, {at: Date.now(), reason: secret}, {at: Date.now(), reason: 'frame-too-large'}]}}).rootChannel;
  assert.deepStrictEqual(channel, {losses: 2, lateAnswers: 3, lateMaxSeconds: 12, busyRefusals: 1,
    drops: [{reason: 'command-timeout', agoSeconds: 61, timeoutSeconds: 15}, {reason: null, agoSeconds: 0, timeoutSeconds: null}, {reason: 'frame-too-large', agoSeconds: 0, timeoutSeconds: null}]});
  assert.deepStrictEqual(report.projectors.platform({}).rootChannel, {losses: null, lateAnswers: null, lateMaxSeconds: null, busyRefusals: null, drops: []});
  const olderInventory = report.projectors.inventory({dependenciesAvailable: false, apps: [{appId: 'old.app', dependencies: null, dependents: null}]});
  assert.equal(olderInventory.registryAvailable, true);
  assert.equal(olderInventory.dependenciesAvailable, false);
  assert.equal(olderInventory.apps[0].dependencies, null);

  // Two samples: the second is forced; a failing or late second sample falls back to the first.
  const calls = [];
  const ok = await report.twoSamples(force => { calls.push(force); return Promise.resolve({n: calls.length}); }, 5, 10000);
  assert.deepStrictEqual(calls, [false, true]);
  assert.equal(ok.n, 2);
  const failed = await report.twoSamples(force => force ? Promise.reject(new Error('x')) : Promise.resolve({n: 1}), 5, 10000);
  assert.equal(failed.n, 1);
  const late = await report.twoSamples(force => force ? new Promise(() => {}) : Promise.resolve({n: 1}), 5, 3010);
  assert.equal(late.n, 1);
  const noRoom = [];
  await report.twoSamples(force => { noRoom.push(force); return Promise.resolve({}); }, 5, 100);
  assert.deepStrictEqual(noRoom, [false]);
  console.log('PASS diagnostic quality: failure codes, provenance, noise filtering and second-sample fallback');
})().catch(e => { console.error(e); process.exit(1); });
