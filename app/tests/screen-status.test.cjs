'use strict';
const assert = require('assert').strict;
const screen = require('../service/screen-status.js');

assert.equal(screen.address({lo: [{family: 'IPv4', internal: true, address: '127.0.0.1'}],
  wlan0: [{family: 'IPv6', internal: false, address: 'fe80::1'}, {family: 'IPv4', internal: false, address: '192.168.1.42'}]}), '192.168.1.42');
assert.equal(screen.address({lo: [{family: 'IPv4', internal: true, address: '127.0.0.1'}]}), null, 'loopback is not an address to open');
assert.equal(screen.address(undefined), null);
assert.equal(screen.availableMb('MemTotal:  1900000 kB\nMemAvailable:  626688 kB\n'), 612);
assert.equal(screen.availableMb('MemTotal: 1 kB'), null);
assert.equal(screen.availableMb(null), null);

const out = screen.build({version: '0.3.5', port: 8099, platform: {mode: 'tv-integration', agent: {connected: true}},
  input: {policy: {connected: true}, preference: {enabled: true}}, launcher: {installed: true, enabled: true, running: false, failures: 4, error: true},
  meminfo: 'MemAvailable: 153600 kB\n', interfaces: {}});
assert.deepEqual(out, {version: '0.3.5', port: 8099, address: null, root: {mode: 'tv-integration', connected: true},
  input: {enabled: true, connected: true, restarting: false, dropping: false}, launcher: {installed: true, enabled: true, running: false, failures: 4, hasError: true}, memory: {availableMb: 150}});
// A start of the bridge under way: "Reconnecting" on the TV screen, never while it holds the remote (Q70C photos, 2026-11-19).
const again = p => screen.build({version: '0.7.0', port: 8099, platform: {mode: 'tv-integration', agent: {connected: true}}, input: p, launcher: {}, meminfo: null, interfaces: {}}).input;
assert.deepEqual(again({policy: {connected: false}, preference: {enabled: true}, restarting: true}), {enabled: true, connected: false, restarting: true, dropping: false});
assert.equal(again({policy: {connected: false}, preference: {enabled: true}, dropping: true}).dropping, true, 'a helper lost again and again is reported');
assert.equal(again({policy: {connected: true}, preference: {enabled: true}, dropping: true}).dropping, false, 'not while it holds the remote');
assert.equal(again({policy: {connected: true}, preference: {enabled: true}, restarting: true}).restarting, false);
assert.equal(again({policy: {connected: false}, preference: {enabled: true}}).restarting, false);

const bare = screen.build({version: '0.3.5', port: 8099, platform: {mode: 'app-only', agent: {connected: false}}, input: {}, launcher: {}, meminfo: null, interfaces: {}});
assert.equal(bare.root.connected, false);
assert.equal(bare.launcher.running, null, 'a launcher that was not checked is unknown, not stopped');
assert.equal(bare.memory.availableMb, null);
assert.ok(!('pin' in bare), 'the sign-in code is not part of /screen: the screen reads /auth/pending itself');
assert.ok(Object.keys(out.launcher).every(k => ['boolean', 'number'].includes(typeof out.launcher[k]) || out.launcher[k] === null), 'no error text or log leaves the service');
// Why root is not connected (#99, #91, #75)
const why = p => screen.rootReason(Object.assign({mode: 'tv-integration', agent: {connected: false}}, p));
assert.equal(screen.rootReason({mode: 'tv-integration', agent: {connected: true}}), null, 'connected: nothing to explain');
assert.equal(screen.rootReason({mode: 'app-only', agent: {connected: false}}), null, 'the app-only package has its own message');
assert.deepEqual(why({unsupported: true, prepareError: 'root agent needs Node 10.12+ (this runtime has v4.4.3)'}), {reason: 'unsupported', code: null});
// 1722.x / 1740.x: the firmware refuses the debug-menu route; the screen must not call the TV too old.
assert.deepEqual(why({unsupported: true, rooting: {phase: 'unsupported', failure: {stage: 'launch-command', code: 'vddebugTaskRefused'}},
    attempts: [{phase: 'launch', connect: 'ok'}, {phase: 'launch', connect: 'fail:sdbClosed'}]}), {reason: 'firmware', code: null});
assert.deepEqual(why({unsupported: true, rooting: {failure: {stage: 'preparation', code: 'platformUnsupported'}}}), {reason: 'unsupported', code: null});
assert.deepEqual(why({rooting: {failure: {stage: 'launch-command', code: 'vddebugTaskRefused'}}}), {reason: 'starting', code: null}, 'only a route marked unusable is a verdict');
assert.deepEqual(why({prepareError: 'EACCES'}), {reason: 'prepare', code: null});
assert.deepEqual(why({}), {reason: 'starting', code: null}, 'no attempt yet');
assert.deepEqual(why({attempts: [{phase: 'launch'}]}), {reason: 'starting', code: null}, 'one launch in flight');
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'ok'}]}), {reason: 'starting', code: null}, 'one launch, the agent may still call back');
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'ok'}, {phase: 'launch', connect: 'ok'}]}), {reason: 'agent', code: null});
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'ok'}, {phase: 'launch', connect: 'fail:sdbClosed', err: 'closed before handshake'}]}), {reason: 'sdb', code: 'sdbClosed'});
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'ok'}, {phase: 'launch', connect: 'fail:sdbRefused'}, {phase: 'agent-connected'}]}), {reason: 'sdb', code: 'sdbRefused'}, 'the last launch counts');
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'fail:sdbRefused'}]}), {reason: 'starting', code: null}, 'one refusal right after a start is not a verdict');
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'fail:preflight-failed'}, {phase: 'launch', connect: 'fail:preflight-failed'}]}), {reason: 'sdb', code: 'preflight-failed'}, 'a failed preflight is a verdict, not Connecting forever');
assert.deepEqual(why({attempts: [{phase: 'launch', connect: 'fail:<b>x</b>'}, {phase: 'launch', connect: 'fail:<b>x</b>'}]}), {reason: 'starting', code: null}, 'a code of the wrong shape is not passed on');
const down = screen.build({version: '0.5.0', port: 8099, platform: {mode: 'tv-integration', agent: {connected: false}, attempts: [{phase: 'launch', connect: 'fail:sdbClosed'}, {phase: 'launch', connect: 'fail:sdbClosed', err: 'secret text'}]}, input: {}, launcher: {}, meminfo: null, interfaces: {}});
assert.deepEqual(down.root, {mode: 'tv-integration', connected: false, reason: 'sdb', code: 'sdbClosed'});
assert.ok(!JSON.stringify(down).includes('secret text'), 'no error text leaves the service');
console.log('PASS TV screen status: address, memory, root (and why it is not connected), input and launcher facts, nothing else');
