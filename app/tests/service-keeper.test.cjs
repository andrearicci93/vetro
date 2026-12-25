'use strict';
// Start Vetro again when it stops: the real loop in a real sh, with fake TV commands. The fake sleep plays the script of each case, one
// step per round, by writing what /proc/net/tcp shows. Nothing here was tried on a TV.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path');
const {spawnSync} = require('child_process');
const {ServiceKeeper, loop, wrap, UNIT, MAX_TRIES} = require('../service/service-keeper.js');

const real = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-service-keeper-'));
const dir = real.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/');           // the shell's name for the folder
// Git's sh on Windows sees the drive as /c; on Linux and macOS the folder is what it is.
const sh = process.platform === 'win32' ? '/' + real[0].toLowerCase() + dir : dir;
const at = n => path.join(real, n), read = n => fs.existsSync(at(n)) ? fs.readFileSync(at(n), 'utf8') : '';
fs.mkdirSync(at('bin')); fs.mkdirSync(at('proc/net'), {recursive: true}); fs.mkdirSync(at('update'));
const command = (name, body) => fs.writeFileSync(at('bin/' + name), '#!/bin/sh\n' + body + '\n', {mode: 0o755});

// rounds: a letter per round, u = the service listens, d = it does not. The loop ends when they are used up (sleep fails).
command('sleep', `[ "$1" = 8 ] && exit 0
r=$(cat ${sh}/rounds); [ -n "$r" ] || exit 1
rest="\${r#?}"; c="\${r%"$rest"}"; printf %s "$rest" > ${sh}/rounds; echo x >> ${sh}/count
echo "  sl  local_address rem_address   st" > ${sh}/proc/net/tcp
echo "   0: 0100007F:1FA3 0100007F:9C40 01 00000000:00000000" >> ${sh}/proc/net/tcp
[ "$c" = u ] && echo "   1: 00000000:1FA3 00000000:0000 0A 00000000:00000000" >> ${sh}/proc/net/tcp
exit 0`);
command('app_launcher', `case "$1" in
-S) [ -f ${sh}/stub ] && echo "vetrotvapp.svc (4321)"; exit 0 ;;
-k) rm -f ${sh}/stub ;;
esac
echo "$(($(wc -l < ${sh}/count))) $*" >> ${sh}/calls`);
command('sqlite3', `cat ${sh}/registered`);
command('systemctl', `cat ${sh}/system`);

function play(rounds, o) {
  o = o || {};
  ['calls', 'count', 'stub', 'starts', 'update/pending.json'].forEach(n => fs.rmSync(at(n), {force: true}));
  fs.writeFileSync(at('rounds'), rounds); fs.writeFileSync(at('count'), '');
  fs.writeFileSync(at('choice.json'), o.choice || '{"on":true}');
  fs.writeFileSync(at('registered'), o.registered === undefined ? '1' : o.registered);
  fs.writeFileSync(at('system'), o.system || 'running');
  if (o.calls) fs.writeFileSync(at('calls'), o.calls);
  if (o.stub) fs.writeFileSync(at('stub'), '');
  if (o.pending) fs.writeFileSync(at('update/pending.json'), '{}');
  const text = loop({file: sh + '/choice.json', updateDir: sh + '/update', countFile: sh + '/starts', proc: sh + '/proc', port: 8099});
  const r = spawnSync('sh', ['-c', 'PATH=' + sh + '/bin:$PATH; export PATH; ' + wrap(text)], {encoding: 'utf8', timeout: 110000});
  assert.equal(r.stderr, '');
  return {calls: read('calls').split('\n').filter(Boolean), starts: read('starts').trim(), left: read('rounds')};
}

// The same loop with a service that listens for `run` rounds after every start and then ends. Gives the rounds of the starts.
function live(run, rounds) {
  const scripted = fs.readFileSync(at('bin/sleep'), 'utf8');
  command('sleep', `[ "$1" = 8 ] && exit 0
read -r n < ${sh}/round; n=$((n+1)); [ $n -le ${rounds} ] || exit 1; echo $n > ${sh}/round; echo x >> ${sh}/count
while read -r a x; do s=$a; done < ${sh}/calls; [ $((n-s)) -le ${run} ] && l=0A || l=01
echo "   0: 00000000:1FA3 00000000:0000 $l 00000000:00000000" > ${sh}/proc/net/tcp`);
  fs.writeFileSync(at('round'), '0\n');
  const calls = play('', {calls: '0 first run\n'}).calls.slice(1);
  fs.writeFileSync(at('bin/sleep'), scripted, {mode: 0o755});
  assert.equal(read('round').trim(), String(rounds), 'played to the end');
  return calls.map(c => parseInt(c, 10));
}

(async () => {
  // Answering: nothing is done. Gone for one look only (a restart of the service, an update): nothing either.
  assert.deepEqual(play('uuuuduuduu').calls, []);
  // Gone: the service part alone is started at the second look, and once.
  let r = play('uuddduuu');
  assert.deepEqual(r.calls, ['4 -s vetrotvapp.svc']); assert.equal(r.starts, '1');
  // The launcher was left behind without a service: it is ended first.
  assert.deepEqual(play('udd', {stub: true}).calls, ['3 -k vetrotvapp.svc', '3 -s vetrotvapp.svc']);
  // It does not come back: 5, 10, 20, 40 and 60 rounds between tries, and no more than MAX_TRIES.
  r = play('d'.repeat(205));
  assert.deepEqual(r.calls.map(c => parseInt(c, 10)), [2, 7, 17, 37, 77, 137]); assert.equal(r.calls.length, MAX_TRIES);
  // Up for half an hour: the count starts again.
  assert.deepEqual(play('dd' + 'u'.repeat(30) + 'dd' + 'd'.repeat(6)).calls.map(c => parseInt(c, 10)), [2, 34, 39]);
  // Up for ten minutes is enough, and it clears the wait of an earlier try too (the fourth one would hold until round 77). Nine is not.
  assert.deepEqual(play('d'.repeat(37) + 'u'.repeat(10) + 'dd').calls.map(c => parseInt(c, 10)), [2, 7, 17, 37, 49]);
  assert.deepEqual(play('d'.repeat(37) + 'u'.repeat(9) + 'ddd').calls.map(c => parseInt(c, 10)), [2, 7, 17, 37]);
  // 500 minutes with a service that ends 22 minutes after every start: started again every time, at the second look.
  assert.deepEqual(live(22, 500), Array.from({length: 20}, (_, i) => 24 * (i + 1)));
  // One that ends 3 minutes after every start: given up on after MAX_TRIES.
  assert.equal(live(3, 200).length, MAX_TRIES);
  // Up for less: the wait goes on, so a service that keeps ending is not started over and over.
  assert.deepEqual(play('dduudd').calls.length, 1);
  // An update that waits for its confirmation: left to the updater for six rounds.
  assert.deepEqual(play('d'.repeat(7), {pending: true}).calls, []);
  assert.deepEqual(play('d'.repeat(8), {pending: true}).calls, ['8 -s vetrotvapp.svc']);
  // Switched off, uninstalled or disabled, or the TV shutting down: the loop ends. A database that does not answer: it asks again.
  for (const o of [{choice: '{"on":false}'}, {registered: '0'}, {system: 'stopping'}]) {
    r = play('dddddd', o); assert.deepEqual(r.calls, []); assert.notEqual(r.left, '', 'ended before the last round');
  }
  r = play('dddddd', {registered: ''}); assert.deepEqual(r.calls, []); assert.equal(r.left, '');
  assert.throws(() => loop({file: '/a b', updateDir: '/u', countFile: '/c', port: 8099}), /Unsafe path/);

  // The switch. Off by default: no TV command. On: a unit of its own, with no $ for systemd to expand. Off: stopped.
  const sent = []; let state = 'inactive', down = false;
  const execute = c => { if (down) return Promise.reject(new Error('no agent')); sent.push(Buffer.from(c.split(' ')[1], 'base64').toString()); return Promise.resolve({exit_code: 0, stdout: 'K|' + state + '|2\n'}); };
  const file = at('switch.json');
  // The paths inside the loop are the TV's; the choice is written to a folder of this test.
  const keeper = new ServiceKeeper({execute, port: 8099}); keeper.loopText = () => loop({file: '/x/choice.json', updateDir: '/x/update', countFile: '/tmp/x', port: 8099}); keeper.file = file;
  assert.equal(keeper.chosen(), false); assert.equal(await keeper.tick(), null); assert.equal(sent.length, 0, 'off by default, and then no TV command');
  assert.deepEqual(await keeper.read(), {status: 'off', chosen: false, running: false, starts: 2});
  state = 'active';
  assert.equal((await keeper.apply(true)).status, 'on');
  const line = sent[1].split('\n').find(l => l.indexOf('systemd-run') >= 0);
  assert.ok(line.indexOf('--unit=' + UNIT) > 0 && line.indexOf('$') < 0 && /\/bin\/sh -c "echo \S+ \| base64 -d \| sh"/.test(line));
  assert.match(sent[1], /is-active .*!= active/s, 'a unit that runs is left alone');
  assert.equal((await keeper.tick()).status, 'on');
  down = true; assert.equal(await keeper.tick(), null, 'the timer never throws');
  await assert.rejects(keeper.apply(false)); assert.equal(keeper.chosen(), false, 'off is saved although the TV did not answer');
  down = false; state = 'inactive';
  assert.equal((await keeper.apply(false)).status, 'off'); assert.match(sent[sent.length - 1], /systemctl stop vetro-service-keeper\.service/);

  // The rest of Vetro: /wins shows it, POST /wins switches it, and Restore the TV finds it and turns it off.
  const switched = [];
  function Fake(deps) { this.port = deps.port; this.on = false; }
  Fake.prototype = {read() { return Promise.resolve({status: this.on ? 'on' : 'off', chosen: this.on, running: this.on, starts: 0}); },
    apply(on) { this.on = on; switched.push(on); return this.read(); }, tick() { return Promise.resolve(null); }};
  const service = require('./service-harness.cjs')(path.resolve(__dirname, '..'), {setInterval: () => ({unref() {}}), listen: false, dependencies: {
    './service-keeper.js': {ServiceKeeper: Fake, CHECK_MS: 600000},
    './platform.js': {start() {}, status: () => ({agent: {connected: false}}), execute: () => Promise.reject(new Error('no agent'))}
  }}), c = service.context;
  assert.equal(c.serviceKeeper().port, 8099);
  const answer = new Promise(resolve => { c.serveJson = (res, body) => resolve(body); });
  c.readJsonBody = (req, res, next) => next({id: 'servicekeeper', on: true});
  c.handleWins({}, {});
  assert.equal((await answer).status, 'on'); assert.deepEqual(switched, [true]);
  assert.equal((await c.withExtraWins({wins: {}})).wins.servicekeeper.status, 'on');
  const plan = await c.restoreTv().plan(), item = plan.items.find(i => i.id === 'service-keeper');
  assert.equal(item.state, 'changed');
  const ui = require('../service/dashboard.js')();
  assert.ok(ui.indexOf("winItem('servicekeeper')") > 0, 'the switch is on the Quick settings page');

  fs.rmSync(real, {recursive: true, force: true});
  console.log('PASS service keeper: starts the service part alone, waits longer each time, gives up, and ends with the switch, an uninstall or a shutdown');
})().catch(e => { console.error('FAIL service-keeper:', e); process.exit(1); });
