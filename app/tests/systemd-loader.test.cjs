'use strict';
// The loader route for busctl and systemctl (#558): a checked copy of the library, and a prelude with which the root shell
// decides. A fake TV: folders under a temporary root, a fake loader that prints how it was called, and the real /bin/sh.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path');
const child = require('child_process');
const lib = require('../service/systemd-lib.js');
const Monitor = require('../service/system-monitor.js').Monitor;
const Store = require('../service/tv-settings.js').Store;
const NAME = 'libsystemd-shared-244.so';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-sysd-'));
const dir = path.join(root, 'sysd'), file = path.join(dir, NAME);
const loader = path.join(root, 'ld-linux.so.3');
process.umask(18);

// The prelude with the TV's fixed paths moved under the temporary root.
function onTv(text) {
  return text.split('/usr/lib/systemd/').join(root + '/usr/lib/systemd/').split(' /lib/systemd/').join(' ' + root + '/lib/systemd/')
    .split('/usr/bin/busctl').join(root + '/bin/busctl').split('/usr/bin/systemctl').join(root + '/bin/systemctl')
    .split('/run/dbus/').join(root + '/run/dbus/').split('-e /sys/fs/kdbus/').join('-e ' + root + '/sys/fs/kdbus/')
    .split('/run/systemd/system').join(root + '/run/systemd/system');
}
function sh(text) {
  const r = child.spawnSync('/bin/sh', ['-c', onTv(text)], {encoding: 'utf8', env: {PATH: root + '/bin:' + process.env.PATH}});
  return {code: r.status, out: r.stdout.trim(), err: r.stderr.trim()};
}
function exe(name, body) { fs.mkdirSync(path.dirname(name), {recursive: true}); fs.writeFileSync(name, '#!/bin/sh\n' + body + '\n'); fs.chmodSync(name, 493); }

(async () => {
  // Nothing staged: every command stays as it was.
  assert.equal(lib.stage({dir, loaders: [path.join(root, 'none')]}), null, 'no loader, no route');
  assert.equal(fs.existsSync(dir), false, 'and nothing is written');
  assert.equal(lib.script('busctl list'), 'busctl list');
  assert.equal(lib.available(), false);

  // The first loader that exists is taken, and the copy is real, checked and 0755.
  exe(loader, 'echo "bus=$DBUS_SYSTEM_BUS_ADDRESS args=$*"');
  assert.deepEqual(lib.stage({dir, loaders: [path.join(root, 'none'), loader]}), {loader, dir});
  const st = fs.lstatSync(file);
  assert.ok(st.isFile() && !st.isSymbolicLink(), 'a real file');
  assert.equal(st.mode & 511, 493);
  assert.ok(fs.readFileSync(file).equals(fs.readFileSync(path.join(__dirname, '..', 'native', NAME))));
  const ino = st.ino;
  assert.ok(lib.stage({dir, loaders: [loader]})); assert.equal(fs.lstatSync(file).ino, ino, 'a good copy is kept');
  fs.writeFileSync(file, 'changed');
  assert.ok(lib.stage({dir, loaders: [loader]})); assert.equal(fs.readFileSync(file).length, 1663844, 'a wrong copy is replaced');

  // A wrong packaged library, and a folder somebody else could have prepared, are refused.
  const bad = path.join(root, 'bad.so'); fs.writeFileSync(bad, 'x'); fs.unlinkSync(file);
  assert.equal(lib.stage({dir, loaders: [loader], source: bad}), null); assert.equal(fs.existsSync(file), false);
  const open = path.join(root, 'open'); fs.mkdirSync(open); fs.chmodSync(open, 511);
  assert.equal(lib.stage({dir: open, loaders: [loader]}), null, 'a folder others can write');
  const link = path.join(root, 'link'); fs.symlinkSync(dir, link);
  assert.equal(lib.stage({dir: link, loaders: [loader]}), null, 'a symlink instead of the folder');

  assert.ok(lib.stage({dir, loaders: [loader]}));
  assert.equal(lib.script('app_launcher -S'), 'app_launcher -S', 'a script without them gets no prelude');
  exe(path.join(root, 'bin/busctl'), 'echo plain busctl "$@"');
  exe(path.join(root, 'bin/systemctl'), 'echo plain systemctl "$@"; [ "$1" != refuse ]');

  // The TV's own library is there: today's command, also for a library of another systemd version.
  fs.mkdirSync(path.join(root, 'usr/lib/systemd'), {recursive: true});
  for (const own of [NAME, 'libsystemd-shared-250.so']) {
    fs.writeFileSync(path.join(root, 'usr/lib/systemd', own), '');
    assert.equal(sh(lib.script('busctl status; echo ${VETRO_SYSTEMCTL:-systemctl}')).out, 'plain busctl status\nsystemctl');
    fs.unlinkSync(path.join(root, 'usr/lib/systemd', own));
  }
  // A symlink that leads nowhere is not a library.
  fs.symlinkSync(path.join(root, 'gone'), path.join(root, 'usr/lib/systemd', NAME));
  const LD = 'args=--library-path ' + dir + ' ' + root + '/bin/';
  assert.equal(sh(lib.script('busctl call a "b c"')).out, 'bus= ' + LD + 'busctl call a b c', 'no kdbus: no address');
  fs.mkdirSync(path.join(root, 'sys/fs/kdbus/0-system'), {recursive: true}); fs.writeFileSync(path.join(root, 'sys/fs/kdbus/0-system/bus'), '');
  const KBUS = 'bus=kernel:path=/sys/fs/kdbus/0-system/bus ';
  assert.equal(sh(lib.script('systemctl is-active x')).out, KBUS + LD + 'systemctl is-active x');
  assert.equal(sh(lib.script("sh -c '${VETRO_SYSTEMCTL:-systemctl} reboot'")).out, KBUS + LD + 'systemctl reboot', 'a child shell takes it from the variable');
  assert.equal(sh(lib.script('set -e\nx=$(busctl y)\necho "$x"')).out, KBUS + LD + 'busctl y', 'under set -e and in a substitution');
  // A bus socket: the program's own default address.
  await new Promise((done, fail) => {
    fs.mkdirSync(path.join(root, 'run/dbus'), {recursive: true});
    const server = require('net').createServer(); server.on('error', fail);
    server.listen(path.join(root, 'run/dbus/system_bus_socket'), () => {
      try { assert.equal(sh(lib.script('busctl z')).out, 'bus= ' + LD + 'busctl z'); } catch (e) { return fail(e); }
      server.close(done);
    });
  });
  // The exit code of the program is the script's, so 127 is still "command missing" and a failure is a failure.
  exe(loader, 'exit 127'); assert.equal(sh(lib.script('busctl q')).code, 127);

  // Settings: the same commands, with the prelude.
  const seen = [];
  await new Store(async cmd => { seen.push(cmd); return {exit_code: 127, stdout: '', stderr: ''}; }).read().then(() => assert.fail('should fail'), e => assert.equal(e.code, 'command-missing'));
  assert.ok(seen.every(c => c.indexOf('VETRO_SD=loader') === 0));

  // Startup: both lists come from the bus where systemctl cannot reach systemd.
  const units = {type: 'a(ssssssouso)', data: [[['hotel.service', 'Hotel\n mode', 'loaded', 'active', 'running', '', '/o', 0, '', '/']]]};
  const files = {type: 'a(ss)', data: [[['/usr/lib/systemd/system/hotel.service', 'disabled'], ['/etc/systemd/system/cold.service', 'static']]]};
  const cmds = [];
  const m = new Monitor(async cmd => { cmds.push(cmd); return {exit_code: 0, stdout: cmd.indexOf('AGE|') >= 0 ? 'AGE|5\n' + JSON.stringify(files) + '\n' : JSON.stringify(units) + '\n'}; });
  const list = await m.startup();
  assert.deepEqual(list.find(u => u.name === 'hotel.service'), {name: 'hotel.service', load: 'loaded', active: 'active', sub: 'running', description: 'Hotel mode', bootState: 'disabled'});
  assert.equal(list.find(u => u.name === 'cold.service').bootState, 'static');
  // Both commands, really run: the bus where /run/systemd/system is hidden, systemctl where it is not.
  exe(loader, 'echo "$*"');
  assert.match(sh(cmds[0]).out, /busctl --system --json=short call \S+ \S+ \S+ ListUnitsByPatterns asas 0 1 \*\.service$/);
  fs.mkdirSync(path.join(root, 'run/systemd/system'), {recursive: true});
  assert.match(sh(cmds[0]).out, /systemctl list-units --all --type=service/);
  await new Monitor(async () => ({exit_code: 0, stdout: '{"type"'})).startup().then(() => assert.fail('should fail'), e => assert.equal(e.code, 'incomplete', 'a cut reply is not an empty list'));
  console.log('PASS systemd loader route: checked copy, refused folders, the root shell decides, kdbus address, exit codes, settings and startup');
})().catch(e => { console.error(e); process.exitCode = 1; }).then(() => fs.rmSync(root, {recursive: true, force: true}));
