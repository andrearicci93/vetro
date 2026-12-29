'use strict';
// How the service ends after an uncaught error, and what the next start remembers (service-end.js).
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path');
const {Worker} = require('worker_threads');
const {ServiceEnd} = require('../service/service-end.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-service-end-')), file = path.join(dir, 'run.json');
const wait = ms => new Promise(r => setTimeout(r, ms));

function make(o) {
  const calls = [];
  const end = new ServiceEnd(Object.assign({file, pid: 100, uptime: () => 1000, available: () => 800000, inWorker: () => false,
    runtimeExit: () => calls.push('runtime'), exit: code => calls.push('exit ' + code), exitWaitMs: 20}, o));
  return {end, calls};
}

// A small model of Samsung's host for web services (wrtjs service_manager.ts and service_runner.ts, tizen_6.5): the service runs in a
// worker, and only a stop through the runtime reaches the step that ends the launcher, whose death auto-restart follows.
function host(ending) {
  const module_ = JSON.stringify(path.resolve(__dirname, '../service/service-end.js'));
  const code = `
    const {parentPort} = require('worker_threads');
    const app = {onStop() { parentPort.postMessage('onStop'); }};
    const keep = setInterval(() => {}, 1000);
    global.tizen = {application: {getCurrentApplication: () => ({exit() {
      setTimeout(() => { app.onStop(); parentPort.postMessage('launcher ended'); clearInterval(keep); setTimeout(() => process.exit(0), 20); }, 20);
    }})}};
    process.on('uncaughtException', e => { ${ending === 'before' ? 'process.exit(1);' : `new (require(${module_}).ServiceEnd)({file: ${JSON.stringify(file + '.worker')}}).leave(e);`} });
    setTimeout(() => { throw new TypeError('a bug'); }, 10);`;
  return new Promise((resolve, reject) => {
    const seen = [], worker = new Worker(code, {eval: true});
    worker.on('message', m => seen.push(m));
    worker.on('error', reject);
    worker.on('exit', code => resolve({seen, code}));
  });
}

(async () => {
  // The reason for the change: a bare process.exit() in the worker never ends the launcher, so nothing starts the service again.
  assert.deepEqual((await host('before')).seen, [], 'process.exit() in a worker skips the runtime');
  assert.deepEqual((await host('now')).seen, ['onStop', 'launcher ended'], 'the runtime ends the service and its launcher');

  // In a process of its own: exit at once, the runtime is not asked.
  let t = make();
  t.end.start(); assert.equal(t.end.last, null, 'nothing is known at the first start');
  t.end.leave(new Error('x')); assert.deepEqual(t.calls, ['exit 1']);
  // In a worker: the runtime first, the exit only when it did not work in time, and once.
  t = make({inWorker: () => true});
  t.end.leave(new Error('x')); t.end.leave(new Error('y'));
  assert.deepEqual(t.calls, ['runtime']); await wait(60); assert.deepEqual(t.calls, ['runtime', 'exit 1']);
  // No runtime to ask (no tizen object): exit at once.
  t = make({inWorker: () => true, runtimeExit: () => { throw new Error('no Tizen runtime'); }});
  t.end.leave(new Error('x')); assert.deepEqual(t.calls, ['exit 1']);

  // What the next start reads. An error: class, code and place, never the message.
  fs.unlinkSync(file);
  let now = 1000; const clock = {uptime: () => now};
  t = make(clock); t.end.start(); now = 1600;
  const error = Object.assign(new TypeError('secret 192.0.2.7'), {code: 'ECONNRESET', stack: 'TypeError: secret 192.0.2.7\n    at f (/opt/usr/apps/vetrotvapp/res/wgt/service/mqtt-bridge.js:41:7)'});
  t.end.leave(error); t.end.note('stopped');
  assert.ok(!/secret|192/.test(fs.readFileSync(file, 'utf8')), 'the message is not kept');
  now = 1660; t = make(clock); t.end.start();
  assert.deepEqual(t.end.last, {how: 'error', error: 'TypeError', code: 'ECONNRESET', place: 'mqtt-bridge.js:41', ranSeconds: 600, downSeconds: 60, availableKiB: 800000, sameProcess: true},
    'the stop that follows an error does not replace it');
  // Ended from outside: nothing was noted, the last beat is what is known, and the process is another one.
  now = 1720; t.end.beat(); now = 2000;
  t = make(Object.assign({pid: 200}, clock)); t.end.start();
  assert.equal(t.end.last.how, 'unknown'); assert.equal(t.end.last.ranSeconds, 60); assert.equal(t.end.last.downSeconds, 280); assert.equal(t.end.last.sameProcess, false);
  // A stop by the runtime; a file of another start of the TV or a broken one says nothing; a file that cannot be written stops nothing.
  t.end.note('stopped'); now = 2010; t = make(clock); t.end.start(); assert.equal(t.end.last.how, 'stopped');
  now = 50; t = make(clock); t.end.start(); assert.equal(t.end.last, null, 'uptime went back: the TV was restarted');
  fs.writeFileSync(file, '{"started":'); t = make(clock); t.end.start(); assert.equal(t.end.last, null);
  t = make({file: path.join(dir, 'missing', 'run.json')}); t.end.start(); t.end.beat(); t.end.note('stopped');

  // main.js: the uncaught error, the runtime's stop and the signal all go through the module.
  const made = [];
  function Fake() { this.last = {how: 'stopped', ranSeconds: 5}; this.log = []; made.push(this); }
  Fake.prototype = {start() { this.log.push('start'); }, beat() {}, note(how) { this.log.push('note ' + how); }, leave(e) { this.log.push('leave ' + e.message); }};
  const before = process.listeners('uncaughtException');
  const service = require('./service-harness.cjs')(path.resolve(__dirname, '..'), {setInterval: () => ({unref() {}}), dependencies: {
    './service-end.js': {ServiceEnd: Fake, BEAT_MS: 60000},
    './platform.js': {start() {}, status: () => ({agent: {connected: false}}), execute: () => Promise.reject(new Error('no agent'))}
  }});
  const handler = process.listeners('uncaughtException').filter(f => before.indexOf(f) < 0)[0], quiet = console.error;
  console.error = () => {};
  try { handler(new Error('boom')); } finally { console.error = quiet; }
  service.lifecycle.onStop();
  assert.deepEqual(made[0].log, ['start', 'leave boom', 'note stopped']);

  fs.rmSync ? fs.rmSync(dir, {recursive: true, force: true}) : null;
  console.log('PASS service end: through the runtime in a worker, launcher ended, last end remembered without the message');
  process.exit(0);
})().catch(e => { console.error('FAIL service-end:', e); process.exit(1); });
