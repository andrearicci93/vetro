'use strict';
// Backup of one app's data. The scripts run for real, in sh with the real tar, on directories made here; only app_launcher and
// chsmack are stand-ins. So a hostile archive is refused by what would run on the TV, not by a check of the command's text.
const assert = require('assert').strict;
const fs = require('fs'), os = require('os'), path = require('path');
const {spawnSync, execFileSync} = require('child_process');
const EventEmitter = require('events');
const {AppBackup, parseName} = require('../service/app-backup.js');

// Names
['../x.tar.gz', '1700000000000-a/b.saved.tar.gz', "1700000000000-a';id;'.saved.tar.gz", '1700000000000-a..b.saved.tar.gz', '1700000000000-DemoApp001.tar.gz',
  '1700000000000-DemoApp001.saved.tar.gz\n', '', null, {}].forEach(n => assert.throws(() => parseName(n), /Invalid backup name/, String(n)));
assert.equal(parseName('1700000000000-org.demo.app.undo.tar.gz').packageId, 'org.demo.app');

const row = (packageId, over) => Object.assign({appId: packageId + '.Demo', packageId, name: packageId, show: true, system: false, removable: true, protected: false, disabled: false}, over);
const rows = [row('DemoApp001'), row('DemoApp001', {appId: 'DemoApp001.service', show: false}), row('OtherApp01'), row('SystemApp1', {system: true}), row('FixedApp01', {removable: false}),
  row('GuardedApp', {protected: true}), row('vetrotvapp', {appId: 'vetrotvapp.app'}), row('bad;id')];
const inventory = () => Promise.resolve({apps: rows});
assert.deepEqual(new AppBackup({inventory}).candidates(rows).map(a => a.packageId), ['DemoApp001', 'OtherApp01'], 'only apps Vetro may uninstall, never Vetro itself');

async function scripts() {
  const gnu = spawnSync('tar', ['--version']);
  if (process.platform !== 'linux' || !/GNU tar/.test(String(gnu.stdout))) return console.log('SKIP app backup scripts: need Linux and GNU tar');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-app-backup-'));
  try {
    const apps = path.join(base, 'apps'), root = path.join(base, 'backups'), bin = path.join(base, 'bin'), smack = path.join(base, 'smack');
    const data = id => path.join(apps, id, 'data'), put = (file, text) => { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, text); };
    const has = file => fs.existsSync(file), read = file => fs.readFileSync(file, 'utf8');
    fs.mkdirSync(bin); fs.mkdirSync(smack);
    // app_launcher: the apps named in $base/running run; -t stops one unless $base/stuck exists.
    fs.writeFileSync(path.join(bin, 'app_launcher'), '#!/bin/sh\nR="' + base + '/running"\ncase "$1" in -S) sed "s/$/ (123)/" "$R";; -t) echo "$2" >> "' + base + '/stopped"; [ -e "' + base + '/stuck" ] || { grep -vx "$2" "$R" > "$R.n"; mv "$R.n" "$R"; };; esac\n', {mode: 0o755});
    fs.writeFileSync(path.join(bin, 'chsmack'), '#!/bin/sh\n[ -e "' + base + '/nolabel" ] && exit 1\nif [ "$1" = -a ]; then echo "$2" >> "' + base + '/labels"; else echo "$1 access=\\"User::Pkg::DemoApp001\\""; fi\n', {mode: 0o755});
    fs.writeFileSync(path.join(base, 'running'), '');
    let clock = 1700000000000, before = null, count = 0;
    const execute = cmd => { count++; if (before) before(cmd); const r = spawnSync('sh', ['-c', cmd], {env: Object.assign({}, process.env, {PATH: bin + ':' + process.env.PATH}), encoding: 'utf8'});
      return Promise.resolve({exit_code: r.status, timed_out: false, stdout: r.stdout, stderr: r.stderr}); };
    const b = new AppBackup({execute, inventory, root, apps, smack, now: () => ++clock});
    const names = () => fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
    const clean = () => assert.ok(!has(path.join(apps, 'DemoApp001/.vetro-restore')), 'no work directory left');

    put(path.join(data('DemoApp001'), 'settings.json'), 'first'); put(path.join(data('DemoApp001'), '.hidden'), 'dot'); put(path.join(data('DemoApp001'), "db/it's a file"), 'quoted');
    put(path.join(data('DemoApp001'), 'GPUCache/big'), 'cache'); fs.symlinkSync('/etc/passwd', path.join(data('DemoApp001'), 'link'));
    put(path.join(apps, 'DemoApp001/res/program.js'), 'program v1'); put(path.join(data('OtherApp01'), 'settings.json'), 'other');

    // Save: data only, without caches, links or the program; private files; the app closed first.
    assert.deepEqual((await b.list()).backups, [], 'no directory yet is an empty list');
    fs.writeFileSync(path.join(base, 'running'), 'DemoApp001.Demo\n');
    const saved = (await b.create('DemoApp001')).backup;
    assert.equal(read(path.join(base, 'stopped')), 'DemoApp001.Demo\n');
    const members = execFileSync('tar', ['-tzf', path.join(root, saved.name)], {encoding: 'utf8'});
    assert.match(members, /DemoApp001\/data\/settings\.json/); assert.match(members, /\.hidden/); assert.doesNotMatch(members, /GPUCache|link|program/);
    assert.equal(fs.statSync(path.join(root, saved.name)).mode & 0o777, 0o600); assert.equal(fs.statSync(root).mode & 0o777, 0o700);
    assert.deepEqual(names(), [saved.name], 'no partial file left');

    // Restore: exactly the saved state, labels set, the program and the other app untouched, and an undo copy.
    put(path.join(data('DemoApp001'), 'settings.json'), 'second'); put(path.join(data('DemoApp001'), 'added-later'), 'x'); put(path.join(apps, 'DemoApp001/res/program.js'), 'program v2');
    const inode = fs.statSync(data('DemoApp001')).ino, done = await b.restore(saved.name);
    assert.equal(read(path.join(data('DemoApp001'), 'settings.json')), 'first'); assert.equal(read(path.join(data('DemoApp001'), "db/it's a file")), 'quoted');
    assert.equal(read(path.join(data('DemoApp001'), '.hidden')), 'dot'); assert.ok(!has(path.join(data('DemoApp001'), 'added-later')), 'old and new data are never mixed');
    assert.equal(fs.statSync(data('DemoApp001')).ino, inode, 'the data directory itself stays'); assert.match(read(path.join(base, 'labels')), /^User::Pkg::DemoApp001$/m);
    assert.equal(read(path.join(apps, 'DemoApp001/res/program.js')), 'program v2'); assert.equal(read(path.join(data('OtherApp01'), 'settings.json')), 'other'); clean();
    await b.restore(done.undo.name);
    assert.equal(read(path.join(data('DemoApp001'), 'settings.json')), 'second', 'the undo copy restores what was there'); clean();

    // Hostile or damaged archives change nothing.
    const src = path.join(base, 'src');
    put(path.join(src, 'DemoApp001/data/settings.json'), 'HOSTILE'); put(path.join(src, 'OtherApp01/data/settings.json'), 'HOSTILE'); put(path.join(src, 'DemoApp001/res/program.js'), 'HOSTILE');
    fs.mkdirSync(path.join(src, 'DemoApp001/links')); fs.symlinkSync('/etc', path.join(src, 'DemoApp001/links/out'));
    fs.linkSync(path.join(src, 'DemoApp001/data/settings.json'), path.join(src, 'DemoApp001/data/twin'));
    const hostile = (label, args, error) => ({label, args, error}), good = 'DemoApp001/data/settings.json';
    for (const h of [
      hostile('a second app', [good, 'OtherApp01/data/settings.json'], /outside this app/),
      hostile('the program', [good, 'DemoApp001/res/program.js'], /outside this app/),
      hostile('a parent path', ['-P', '--transform', 's,^OtherApp01,DemoApp001/data/../../OtherApp01,', good, 'OtherApp01/data/settings.json'], /outside this app/),
      hostile('an absolute path', ['-P', '--transform', 's,^OtherApp01,/OtherApp01,', good, 'OtherApp01/data/settings.json'], /outside this app/),
      hostile('a symbolic link', ['--transform', 's,links/,data/,', good, 'DemoApp001/links/out'], /links or special/),
      hostile('a hard link', [good, 'DemoApp001/data/twin'], /links or special/),
      hostile('another app only', ['OtherApp01/data/settings.json'], /outside this app/)]) {
      const name = (++clock) + '-DemoApp001.saved.tar.gz', kept = names().length;
      execFileSync('tar', ['-czf', path.join(root, name), '-C', src].concat(h.args), {stdio: ['ignore', 'ignore', 'ignore']});
      await assert.rejects(b.restore(name), h.error, h.label);
      assert.equal(read(path.join(data('DemoApp001'), 'settings.json')), 'second', h.label); assert.equal(read(path.join(data('OtherApp01'), 'settings.json')), 'other', h.label);
      assert.equal(read(path.join(apps, 'DemoApp001/res/program.js')), 'program v2', h.label); assert.equal(names().length, kept + 1, h.label); clean();
    }
    const cut = (++clock) + '-DemoApp001.saved.tar.gz'; fs.writeFileSync(path.join(root, cut), fs.readFileSync(path.join(root, saved.name)).slice(0, 90));
    await assert.rejects(b.restore(cut), /damaged/); clean();

    // No label, an app that does not stop, and an exchange that fails half way.
    fs.writeFileSync(path.join(base, 'nolabel'), ''); await assert.rejects(b.restore(saved.name), /access label/); fs.unlinkSync(path.join(base, 'nolabel')); clean();
    before = cmd => { if (/trap - EXIT/.test(cmd)) { fs.writeFileSync(path.join(base, 'running'), 'DemoApp001.Demo\n'); fs.writeFileSync(path.join(base, 'stuck'), ''); } };
    await assert.rejects(b.restore(saved.name), /still running/); fs.unlinkSync(path.join(base, 'stuck')); fs.writeFileSync(path.join(base, 'running'), ''); clean();
    // mv refuses the first unpacked file once.
    fs.writeFileSync(path.join(bin, 'mv'), '#!/bin/sh\ncase "$1" in */new/DemoApp001/data/settings.json) exit 1;; esac\nexec /bin/mv "$@"\n', {mode: 0o755}); before = null;
    await assert.rejects(b.restore(saved.name), /has its data back/); fs.unlinkSync(path.join(bin, 'mv')); clean();
    assert.equal(read(path.join(data('DemoApp001'), 'settings.json')), 'second'); assert.equal(read(path.join(data('DemoApp001'), '.hidden')), 'dot');
    // mv refuses one of the app's own files: some are already out, the others never left. All must be there afterwards.
    fs.writeFileSync(path.join(bin, 'mv'), '#!/bin/sh\ncase "$1" in */apps/DemoApp001/data/settings.json) exit 1;; esac\nexec /bin/mv "$@"\n', {mode: 0o755});
    await assert.rejects(b.restore(saved.name), /could not be moved/); fs.unlinkSync(path.join(bin, 'mv')); clean();
    assert.equal(read(path.join(data('DemoApp001'), 'settings.json')), 'second'); assert.equal(read(path.join(data('DemoApp001'), '.hidden')), 'dot');
    assert.equal(read(path.join(data('DemoApp001'), "db/it's a file")), 'quoted');

    // A link in place of the data directory, and packages Vetro may not change: no command at all for those.
    fs.renameSync(data('OtherApp01'), path.join(base, 'moved')); fs.symlinkSync(path.join(base, 'moved'), data('OtherApp01'));
    await assert.rejects(b.create('OtherApp01'), /no data directory/);
    const ran = count;
    for (const id of ['SystemApp1', 'FixedApp01', 'GuardedApp', 'vetrotvapp', 'bad;id', 'missing', undefined]) await assert.rejects(b.create(id), /not one Vetro may change/, String(id));
    await assert.rejects(b.restore('1700000000000-vetrotvapp.saved.tar.gz'), /not one Vetro may change/);
    assert.equal(count, ran);

    fs.writeFileSync(path.join(root, 'notes.tar.gz'), 'mine');
    const listed = (await b.list()).backups; assert.ok(listed.length && listed.every(x => x.packageId === 'DemoApp001' && x.size > 0) && !listed.some(x => x.name === 'notes.tar.gz'));
    await b.remove(saved.name); assert.ok(!names().includes(saved.name)); await assert.rejects(b.remove(saved.name), /not found/); await assert.rejects(b.remove('notes.tar.gz'), /Invalid backup name/);
  } finally { fs.rmSync(base, {recursive: true, force: true}); }
}

// Routes (service harness: no root agent)
const {router} = require('./service-harness.cjs')(path.resolve(__dirname, '..'));
function call(method, url, body) {
  return new Promise(resolve => { const r = new EventEmitter(); r.method = method; r.url = url; r.headers = {}; let status;
    router(r, {setHeader() {}, writeHead(n) { status = n; }, end(d) { resolve({status, body: JSON.parse(d)}); }});
    if (body !== undefined) { r.emit('data', Buffer.from(JSON.stringify(body))); r.emit('end'); } });
}
(async () => {
  await scripts();
  assert.equal((await call('POST', '/app-backup', {action: 'restore-all'})).status, 400);
  assert.equal((await call('POST', '/app-backup', {action: 'restore', name: '../x'})).status, 400);
  assert.equal((await call('GET', '/app-backup/download?name=..%2Fx.tar.gz')).status, 400);
  assert.equal((await call('GET', '/app-backup/download?name=1700000000000-DemoApp001.saved.tar.gz')).status, 404);
  assert.equal((await call('POST', '/app-backup/download', {})).status, 405);
  assert.equal((await call('GET', '/app-backup')).status, 503);
  console.log('PASS app backup: one app, data only, hostile archives refused, undo copy, put back after a failure, routes');
})().catch(e => { console.error(e); process.exitCode = 1; });
