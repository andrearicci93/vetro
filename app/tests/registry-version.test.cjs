'use strict';
// The version the TV has on record for Vetro (package manager row + web app registry row) follows the running version, so TV-Store,
// Apps2Samsung and Samsung's Apps menu stop offering an update that a self-update already installed. Run against real sqlite files.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const reg = require('../service/registry-version.js');
const { Updater } = require('../service/updater.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-regver-'));
const pkg = path.join(tmp, 'pkg.db'), was = path.join(tmp, 'was.db');
const sql = (db, s) => cp.execFileSync('sqlite3', [db, s]).toString().trim();
function world(opts) {
    opts = opts || {};
    [pkg, was].forEach(f => { try { fs.chmodSync(f, 0o644); fs.unlinkSync(f); } catch (e) { /* none */ } });
    sql(pkg, 'CREATE TABLE package_info(package TEXT PRIMARY KEY, package_version TEXT);' +
        "INSERT INTO package_info VALUES('other','1.0.0');" + (opts.noPkg ? '' : "INSERT INTO package_info VALUES('vetrotvapp','" + (opts.pkg || '0.7.1') + "');"));
    sql(was, 'CREATE TABLE widgetinfo(id TEXT, pkgname TEXT, tizen_id TEXT, version TEXT);' +
        "INSERT INTO widgetinfo VALUES('x','other','o.o','1.0.0');" + (opts.noWas ? '' : "INSERT INTO widgetinfo VALUES('v','vetrotvapp','vetrotvapp.app','" + (opts.was || '0.7.1') + "');"));
}
function executor() {
    return async function (cmd) {
        const b64 = /^echo (\S+) \| base64 -d \| sh$/.exec(cmd);
        const r = cp.spawnSync('sh', ['-c', Buffer.from(b64[1], 'base64').toString()], { encoding: 'utf8' });
        return { exit_code: r.status, stdout: r.stdout, stderr: r.stderr, timed_out: false };
    };
}
const opts = { pkgDb: pkg, wasDb: was };
const pkgVer = () => sql(pkg, "SELECT package_version FROM package_info WHERE package='vetrotvapp'");
const wasVer = () => sql(was, "SELECT version FROM widgetinfo WHERE pkgname='vetrotvapp'");

(async function () {
    // Both rows follow the running version; other packages are untouched.
    world();
    let r = await reg.sync(executor(), '0.7.3', opts);
    assert.equal(r.ok, true); assert.equal(r.changed, true);
    assert.deepEqual(r.before, { pkgmgr: '0.7.1', registry: '0.7.1' }); assert.deepEqual(r.after, { pkgmgr: '0.7.3', registry: '0.7.3' });
    assert.equal(pkgVer(), '0.7.3'); assert.equal(wasVer(), '0.7.3');
    assert.equal(sql(pkg, "SELECT package_version FROM package_info WHERE package='other'"), '1.0.0');
    assert.equal(sql(was, "SELECT version FROM widgetinfo WHERE pkgname='other'"), '1.0.0');

    // Already right: nothing to change, still ok.
    r = await reg.sync(executor(), '0.7.3', opts);
    assert.equal(r.ok, true); assert.equal(r.changed, false);

    // A Go back writes the older number back.
    r = await reg.sync(executor(), '0.7.2', opts);
    assert.equal(r.ok, true); assert.equal(pkgVer(), '0.7.2'); assert.equal(wasVer(), '0.7.2');

    // One of the two rows already right, the other not.
    world({ pkg: '0.7.3', was: '0.7.0' });
    r = await reg.sync(executor(), '0.7.3', opts);
    assert.equal(r.ok, true); assert.equal(r.changed, true); assert.equal(wasVer(), '0.7.3');

    // A row that does not exist is not created; the other one is still fixed.
    world({ noWas: true });
    r = await reg.sync(executor(), '0.7.3', opts);
    assert.equal(r.ok, true); assert.equal(r.after.registry, null); assert.equal(pkgVer(), '0.7.3');
    assert.equal(sql(was, "SELECT count(*) FROM widgetinfo WHERE pkgname='vetrotvapp'"), '0');
    world({ noPkg: true, noWas: true });
    r = await reg.sync(executor(), '0.7.3', opts);
    assert.equal(r.ok, false); assert.match(r.error, /not in the registry/);

    // A write that fails (read-only database) is reported, never thrown, and the version is not claimed.
    world(); fs.chmodSync(was, 0o444); fs.chmodSync(pkg, 0o444);
    r = await reg.sync(executor(), '0.7.3', opts);
    if (process.getuid && process.getuid() !== 0) { assert.equal(r.ok, false); assert.match(r.error, /still says another version/); }
    world();

    // The root shell failing, and nonsense coming back, are reported, never thrown.
    assert.equal((await reg.sync(async () => { throw new Error('agent gone'); }, '0.7.3', opts)).error, 'agent gone');
    assert.equal((await reg.sync(async () => ({ exit_code: 1, stderr: 'nope', stdout: '' }), '0.7.3', opts)).ok, false);
    assert.equal((await reg.sync(async () => ({ exit_code: 0, stdout: 'garbage' }), '0.7.3', opts)).ok, false);

    // Nothing unsafe gets into the script.
    for (const bad of ["0.7.3'; rm -rf /; '", '0.7', '', null, '0.7.3 ', 'v0.7.3']) assert.equal((await reg.sync(executor(), bad, opts)).ok, false);
    assert.equal((await reg.sync(executor(), '0.7.3', { pkgDb: "/tmp/a'b.db", wasDb: was })).ok, false);
    assert.equal((await reg.sync(null, '0.7.3', opts)).ok, false);

    // The Updater keeps the last result for the dashboard.
    world();
    const u = new Updater({ installDir: '/tmp/x-inst', workDir: '/tmp/x-work', buildInfo: { version: '0.7.4' }, execute: executor() });
    assert.equal(u.status().registry, null);
    const res = await u.syncRegistry({ sync: (exec, v) => reg.sync(exec, v, opts) });
    assert.equal(res.ok, true); assert.equal(u.status().registry.ok, true); assert.equal(u.status().registry.version, '0.7.4');
    assert.equal(pkgVer(), '0.7.4');

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('registry-version: ok');
})().catch(e => { console.error(e); process.exit(1); });
