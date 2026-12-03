'use strict';
// Paced mode: one line per prompt. This is the fallback for TVs whose top menu
// eats a line of the one-shot batch and exits (#397, firmware 1740). The fake
// stream replays the menu's own titles (never the echoed input) so the test
// proves the waits are satisfied by real prompts, not by the echo.
const assert = require('assert');
const EventEmitter = require('events');
const vd = require('../service/vddebugmenu.js');

function make() {
  const stream = new EventEmitter();
  stream.writes = [];
  stream.closed = false;
  stream.write = (data, cb) => { stream.writes.push(String(data)); if (cb) cb(); };
  stream.close = () => { stream.closed = true; };
  return stream;
}

function client(stream) {
  return {createStream(service) {
    assert.strictEqual(service, 'shell:0 hyperuart_vddebugmenu');
    setImmediate(() => stream.emit('open'));
    return stream;
  }};
}

function tick(n) { return new Promise(r => setTimeout(r, n)); }

// 1. Happy path: the menu answers each prompt in turn; the run waits for the
//    submenu titles, walks 94 -> 7 -> 1 -> task and resolves on the marker.
async function happy() {
  const stream = make();
  const p = vd.run(client(stream), 'cat /tmp/vetro/l.sh|/bin/sh', {timeout: 4000, paced: true});
  await tick(20);
  assert.strictEqual(stream.writes.length, 1, 'only the password line is sent before the first prompt');
  assert.ok(stream.writes[0].indexOf('20089999') === 0);
  await tick(20);
  assert.strictEqual(stream.writes.length, 1, 'still waiting: the password was echoed but no menu yet');
  stream.emit('data', Buffer.from('20089999\n[ VDTizen Debug Menu ]\nPlease Select a menu >> '));
  await tick(20);
  assert.strictEqual(stream.writes[1], '94\n', '94 follows the top menu');
  stream.emit('data', Buffer.from('94\n====================================\n Logging Framework Menu(TizenCore) \n'));
  await tick(20);
  assert.strictEqual(stream.writes[2], '7\n');
  stream.emit('data', Buffer.from('7\n Dlog ByPass List Menu \n'));
  await tick(20);
  assert.strictEqual(stream.writes[3], '1\n');
  stream.emit('data', Buffer.from('1\nPlease Select TASK NAME : '));
  await tick(20);
  assert.ok(stream.writes[4].indexOf('x;pkill -f dlogd_sdb;#') === 0, 'kill dlogd_sdb after the first task prompt');
  stream.emit('data', Buffer.from('x;pkill -f dlogd_sdb;#\n Dlog ByPass List Menu \n'));
  await tick(20);
  assert.strictEqual(stream.writes[5], '1\n', 'register again');
  stream.emit('data', Buffer.from('1\nPlease Select TASK NAME : '));
  await tick(20);
  const task = stream.writes[6];
  assert.ok(task.indexOf('x;echo VB') === 0 && task.indexOf(';cat /tmp/vetro/l.sh|/bin/sh;echo VE') >= 0 && task.indexOf(';echo VD') >= 0);
  const done = task.match(/echo (VD[0-9a-f]+);#/)[1];
  const end = task.match(/echo (VE[0-9a-f]+);echo/)[1];
  stream.emit('data', Buffer.from(end + '\n'));
  stream.emit('data', Buffer.from(done + '\n'));
  const out = await p;
  assert.ok(out.indexOf(done) >= 0, 'resolves with the output once the done marker line arrives');
  assert.ok(stream.closed);
}

// 2. Desync: the menu never reaches the submenu (the #397 symptom). The step
//    wait expires with vddebugDesync naming the step, instead of a 60 s timeout
//    with no clue where it stopped.
async function desync() {
  const stream = make();
  const p = vd.run(client(stream), 'id', {timeout: 4000, paced: true, stepTimeout: 60});
  await tick(20);
  stream.emit('data', Buffer.from('20089999\n[ VDTizen Debug Menu ]\nPlease Select a menu >> '));
  await tick(40);
  // no "Logging Framework Menu" ever arrives
  let err;
  try { await p; } catch (e) { err = e; }
  assert.ok(err, 'the run rejects');
  assert.strictEqual(err.code, 'vddebugDesync');
  assert.strictEqual(err.step, 'logging');
  assert.ok(stream.closed);
}

// 3. The wait uses the bytes since the step was sent: a menu title from an
//    earlier stage (e.g. "Dlog ByPass List Menu" seen once) must not satisfy a
//    later wait for the same title (it is printed again after the kill step).
async function noStaleMatch() {
  const stream = make();
  const p = vd.run(client(stream), 'id', {timeout: 4000, paced: true, stepTimeout: 200});
  await tick(20);
  stream.emit('data', Buffer.from('20089999\n[ VDTizen Debug Menu ]\nPlease Select a menu >> '));
  await tick(20);
  stream.emit('data', Buffer.from('94\n Logging Framework Menu(TizenCore) \n'));
  await tick(20);
  assert.strictEqual(stream.writes[2], '7\n');
  stream.emit('data', Buffer.from('7\n Dlog ByPass List Menu \n'));
  await tick(20);
  assert.strictEqual(stream.writes[3], '1\n');
  stream.emit('data', Buffer.from('1\nPlease Select TASK NAME : '));
  await tick(20);
  // The kill step waits for the submenu again; the title printed earlier must
  // not count. If it did, step 5 would fire at once and write the wrong line.
  assert.strictEqual(stream.writes.length, 5);
  stream.emit('data', Buffer.from('x;pkill -f dlogd_sdb;#\n'));
  await tick(80);
  assert.strictEqual(stream.writes.length, 5, 'still waiting for a fresh Dlog ByPass List Menu');
  let err;
  try { await p; } catch (e) { err = e; }
  assert.strictEqual(err && err.step, 'kill-dlog');
}

(async () => {
  await happy();
  await desync();
  await noStaleMatch();
  console.log('PASS vddebugmenu paced: prompt-synced steps, desync names the step, no stale-title match');
})().catch(e => { console.error(e.stack); process.exit(1); });