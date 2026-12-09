'use strict';
// Firmware 1722.x / 1740.x (#223 #319 #389 #397 #411): the debug menu checks the task name and answers
// "[VDDEBUG] Invalid Task Name (contains forbidden characters)" instead of running it. The run must end at once with its own
// code (vddebugTaskRefused), in both profiles and across chunk boundaries, and an older menu's plain "Invalid Task Name" (a name
// too long, never seen in normal use) must not be taken for it. The fake stream replays the menu's text as the reporters saw it.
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
  return {createStream() { setImmediate(() => stream.emit('open')); return stream; }};
}
function tick(n) { return new Promise(r => setTimeout(r, n)); }
const REFUSED = '[VDDEBUG] Invalid Task Name (contains forbidden characters)';

async function walkToKill(stream) {
  await tick(20);
  stream.emit('data', Buffer.from('20089999\n[ VDTizen Debug Menu ]\nPlease Select a menu >> '));
  await tick(20);
  stream.emit('data', Buffer.from('94\n Logging Framework Menu(TizenCore) \n'));
  await tick(20);
  stream.emit('data', Buffer.from('7\n Dlog ByPass List Menu \n'));
  await tick(20);
  stream.emit('data', Buffer.from('1\nPlease Select TASK NAME : '));
  await tick(20);
  assert.ok(stream.writes[4].indexOf('x;pkill -f dlogd_sdb;#') === 0, 'the kill line was sent at the task prompt');
}

// 1. Paced (the Tizen 6-9 fallback): the first line at the task prompt is refused. The run stops there, well before the step
//    wait, and the task line with the launch command is never sent.
async function paced() {
  const stream = make();
  const started = Date.now();
  const p = vd.run(client(stream), 'cat /tmp/vetro/l.sh|/bin/sh', {timeout: 4000, paced: true, stepTimeout: 2000});
  await walkToKill(stream);
  stream.emit('data', Buffer.from('x;pkill -f dlogd_sdb;#\r\n' + REFUSED + '\r\n Dlog ByPass List Menu \r\n'));
  let err;
  try { await p; } catch (e) { err = e; }
  assert.ok(err, 'the run rejects');
  assert.strictEqual(err.code, 'vddebugTaskRefused');
  assert.ok(Date.now() - started < 1500, 'at once, not after the step wait');
  assert.strictEqual(stream.writes.length, 5, 'nothing is written after the refusal: ' + JSON.stringify(stream.writes.slice(5)));
  assert.ok(stream.closed, 'the menu stream is closed');
}

// 2. Generic (one-shot batch, Tizen 10): the refusal comes back in the output of the batch.
async function generic() {
  const stream = make();
  const p = vd.run(client(stream), 'id', {timeout: 4000, profile: 'generic'});
  await tick(20);
  assert.strictEqual(stream.writes.length, 1);
  stream.emit('data', Buffer.from('[ VDTizen Debug Menu ]\nPlease Select a menu >> \n Dlog ByPass List Menu \nPlease Select TASK NAME : \n'));
  stream.emit('data', Buffer.from(REFUSED + '\n'));
  let err;
  try { await p; } catch (e) { err = e; }
  assert.strictEqual(err && err.code, 'vddebugTaskRefused');
}

// 3. The answer split across two chunks is still recognised.
async function split() {
  const stream = make();
  const p = vd.run(client(stream), 'id', {timeout: 4000, profile: 'generic'});
  await tick(20);
  stream.emit('data', Buffer.from('Please Select TASK NAME : [VDDEBUG] Invalid Task Na'));
  stream.emit('data', Buffer.from('me (contains forbidden characters)\n'));
  let err;
  try { await p; } catch (e) { err = e; }
  assert.strictEqual(err && err.code, 'vddebugTaskRefused');
}

// 4. An older menu (1720, Q80A 2310, Tizen 9 and 10 dumps) has only the plain "[VDDEBUG] Invalid Task Name": that is not this
//    firmware's refusal, and the run goes on to its usual end (here the step wait).
async function olderMenu() {
  const stream = make();
  const p = vd.run(client(stream), 'id', {timeout: 4000, paced: true, stepTimeout: 80});
  await walkToKill(stream);
  stream.emit('data', Buffer.from('[VDDEBUG] Invalid Task Name\n'));
  let err;
  try { await p; } catch (e) { err = e; }
  assert.strictEqual(err && err.code, 'vddebugDesync', 'got ' + (err && err.code));
}

(async () => {
  await paced();
  await generic();
  await split();
  await olderMenu();
  assert.strictEqual(vd.TASK_REFUSED, 'Invalid Task Name (contains forbidden characters)');
  console.log('PASS vddebugmenu: the 1722/1740 task-name refusal ends the run at once with vddebugTaskRefused (paced, generic, split); an older menu\'s plain message does not');
})().catch(e => { console.error(e.stack); process.exit(1); });
