'use strict';
// Runs every *.test.cjs in its own Node process, several at a time. Each suite keeps its own process, its 60 s limit and
// its exit status; only the wall time changes. VETRO_TEST_JOBS=1 runs them one after another as before. A suite's output
// is printed in one piece when it ends, so parallel suites never interleave.
const fs = require('fs');
const os = require('os');
const path = require('path');
const spawn = require('child_process').spawn;

// Suites that wait on real timers (watchdogs, deadlines, retries) for most of their run start first, so the run is not left
// waiting on one of them at the end. Order only: a suite missing from this list still runs.
const SLOW_FIRST = ['youtube-flow.test.cjs', 'diagnostic-input.test.cjs', 'tvplus-leftovers.test.cjs', 'dock-shard.test.cjs',
  'diagnostic-http.test.cjs', 'input-switch-from-app.test.cjs', 'updater.test.cjs', 'stop-shell.test.cjs', 'quick-markers.test.cjs',
  'youtube-proxy.test.cjs', 'dock-card.test.cjs'];

function jobs() {
  const asked = parseInt(process.env.VETRO_TEST_JOBS, 10);
  if (asked > 0) return asked;
  // Most suites sleep on timers or wait on child shells: twice the cores keeps the CPUs busy without starving them.
  return Math.max(2, (os.cpus() || []).length * 2);
}

function order(names, slowFirst) {
  const rank = name => { const i = slowFirst.indexOf(name); return i === -1 ? slowFirst.length : i; };
  return names.slice().sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

function runSuite(dir, name, timeoutMs) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(dir, name)], {stdio: ['ignore', 'pipe', 'pipe']});
    const out = [];
    let timedOut = false;
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => out.push(d));
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', e => out.push(Buffer.from(e.message + '\n')));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({name, ok: code === 0 && !timedOut, code, signal, timedOut, ms: Date.now() - started, output: Buffer.concat(out).toString()});
    });
  });
}

// options: timeoutMs per suite (60 s here, 30 s for rooting/tests), slowFirst (names started first).
function run(dir, options) {
  const timeoutMs = options.timeoutMs, names = order(fs.readdirSync(dir).filter(name => name.endsWith('.test.cjs')), options.slowFirst || []);
  const started = Date.now();
  let next = 0, failed = null;
  function report(r) {
    process.stdout.write('\n' + r.name + ' (' + (r.ms / 1000).toFixed(1) + ' s)\n' + r.output);
    if (!r.ok && r.timedOut) console.error('timed out after ' + timeoutMs / 1000 + ' s');
  }
  function worker() {
    if (failed || next >= names.length) return Promise.resolve();
    return runSuite(dir, names[next++], timeoutMs).then(r => {
      report(r);
      if (!r.ok && !failed) failed = r;
      return worker();
    });
  }
  const pool = [];
  for (let i = 0; i < Math.min(jobs(), names.length); i++) pool.push(worker());
  return Promise.all(pool).then(() => {
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (failed) { console.error('\nFAIL ' + failed.name + ' (' + seconds + ' s)'); process.exit(1); }
    console.log('\nPASS ' + names.length + ' test suites in ' + seconds + ' s');
  });
}

if (require.main === module) run(__dirname, {timeoutMs: 60000, slowFirst: SLOW_FIRST});
module.exports = {run, order};
