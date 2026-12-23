'use strict';
// Self-update: signature and manifest checks, port kept, nothing outside the allowed paths, and the generated root
// script run for real (sh) against a fake install folder: replace, confirm, watchdog rollback, manual rollback.
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const { Updater, verifyBundle, compare, okPath } = require('../service/updater.js');

const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
const otherKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
const info = obj => "'use strict';\nmodule.exports = " + JSON.stringify(obj) + ';\n';

function bundle(version, files, opts) {
    opts = opts || {};
    const manifest = { format: 'vetro-update', v: 1, version, shell: opts.shell || 1, files: {} }, body = {};
    Object.keys(files).forEach(n => { const b = Buffer.from(files[n]); manifest.files[n] = { sha256: sha(b), size: b.length }; body[n] = b.toString('base64'); });
    const text = JSON.stringify(manifest);
    const signature = crypto.sign('RSA-SHA256', Buffer.from(text), (opts.key || keys).privateKey).toString('base64');
    return JSON.stringify({ format: 'vetro-update', v: 1, manifest: text, signature, files: body });
}

// 1. paths and versions
assert.ok(okPath('service/main.js') && okPath('native/dock/tvlauncher-dotnet.dll') && okPath('index.html') && okPath('payload/SamsungTvRootAgent.dll') && okPath('payload/net6/SamsungTvRootAgent.dll'));
['config.xml', 'author-signature.xml', '../x', 'service/../x.js', 'service/sub/x.js', '/etc/passwd', 'native/../x', 'payload/../x', 'payload//x', 'payload/net6/', 'service/a b.js', 'native//x', 'native/x/'].forEach(n => assert.ok(!okPath(n), 'refused: ' + n));
assert.equal(compare('0.4.1', '0.4.0'), 1); assert.equal(compare('0.4.0', '0.4.0'), 0); assert.equal(compare('0.10.0', '0.9.9'), 1); assert.equal(compare('x', '0.1.0'), null);

// 2. verification
const good = bundle('0.4.1', { 'service/a.js': 'a', 'index.html': 'x 8099 y' });
assert.equal(verifyBundle(good, publicPem).manifest.version, '0.4.1');
assert.throws(() => verifyBundle(good, null), /no update signing key/);
assert.throws(() => verifyBundle(bundle('0.4.1', { 'service/a.js': 'a' }, { key: otherKeys }), publicPem), /not signed by the Vetro release key/);
const tampered = JSON.parse(good); tampered.files['service/a.js'] = Buffer.from('evil').toString('base64');
assert.throws(() => verifyBundle(JSON.stringify(tampered), publicPem), /does not match the signed manifest/);
const extra = JSON.parse(good); extra.files['service/b.js'] = Buffer.from('b').toString('base64');
assert.throws(() => verifyBundle(JSON.stringify(extra), publicPem), /not listed/);
const edited = JSON.parse(good); edited.manifest = edited.manifest.replace('0.4.1', '9.9.9');
assert.throws(() => verifyBundle(JSON.stringify(edited), publicPem), /not signed/);
assert.throws(() => verifyBundle(bundle('0.4.1', { 'config.xml': '<widget/>' }), publicPem), /Path not allowed/);
assert.throws(() => verifyBundle(bundle('0.4.1', { '../evil.js': 'x' }), publicPem), /Path not allowed|Invalid manifest/);
assert.throws(() => verifyBundle('{', publicPem), /invalid JSON/);

// 3. applying, with the generated script run by a real shell. Asynchronously, so that the cases below, which run side by side,
// do not queue behind each other's scripts; the answer is the one the root agent gives (exit code, stdout, stderr).
function shell(script, bin) {
    return new Promise(resolve => {
        const child = cp.spawn('sh', ['-c', script], { env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH }) });
        const out = [], err = [];
        child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d));
        child.on('close', code => resolve({ exit_code: code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timed_out: false }));
    });
}
function fixture(version, extraInfo) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-upd-'));
    const install = path.join(root, 'wgt'), work = path.join(root, 'work'), bin = path.join(root, 'bin');
    fs.mkdirSync(path.join(install, 'service'), { recursive: true }); fs.mkdirSync(work); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(install, 'service', 'a.js'), 'old a');
    fs.writeFileSync(path.join(install, 'index.html'), "var BASE = 'http://127.0.0.1:9123';");
    // macOS has no sha256sum
    fs.writeFileSync(path.join(bin, 'sha256sum'), '#!/bin/sh\nif command -v shasum >/dev/null 2>&1; then exec shasum -a 256 "$@"; fi\nexec /usr/bin/sha256sum "$@"\n', { mode: 0o755 });
    // macOS has no setsid either
    fs.writeFileSync(path.join(bin, 'setsid'), '#!/bin/sh\nif command -v /usr/bin/setsid >/dev/null 2>&1; then exec /usr/bin/setsid "$@"; fi\nexec "$@"\n', { mode: 0o755 });
    const buildInfo = Object.assign({ version, shell: 1 }, extraInfo);
    const ran = [];
    const u = new Updater({ publicKey: publicPem, installDir: install, workDir: work, buildInfo, waitSeconds: 2,
        restartCommand: 'echo restarted >> ' + path.join(root, 'restarts'), dockStopCommand: 'echo dock-stopped >> ' + path.join(root, 'dockstops'),
        execute: script => { ran.push(script); return shell(script, bin); } });
    return { root, install, work, u, ran, read: n => fs.readFileSync(path.join(install, n), 'utf8') };
}
const wait = ms => new Promise(r => setTimeout(r, ms));

// The cases below share nothing but the bundles: each has its own fixture folder, Updater and fake commands, and the
// watchdogs and restarts they wait for are their own detached shells. They run side by side, so the suite takes as long as
// its slowest case, not the sum of their real waits; every wait and every assertion is the one it was when they ran in turn.
const next = bundle('0.4.1', { 'service/a.js': 'new a', 'service/b.js': 'new b', 'index.html': "var BASE = 'http://127.0.0.1:8099';", 'service/build-info.js': info({ version: '0.4.1', shell: 1 }) });
const withDock = bundle('0.4.1', { 'service/a.js': 'new a', 'native/dock/tvlauncher-dotnet.dll': 'new dock', 'native/dock/res/icons/x.png': 'png' });
// The new version's finish() against f's folders, as the service runs it after the restart.
const upDock = (f, restart, version) => {
    const x = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: version || '0.4.1', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
    return x.finish(restart);
};

const cases = {
    // not newer, same version, needs reinstall, unknown key; then success: files replaced, a new file added, the port kept,
    // old files backed up, watchdog stays quiet after confirm
    'checks, replace and confirm': async () => {
        const f = fixture('0.4.0', { port: 9123 });
        await assert.rejects(f.u.apply(bundle('0.4.0', { 'service/a.js': 'x' })), /not newer/);
        await assert.rejects(f.u.apply(bundle('0.3.0', { 'service/a.js': 'x' })), /not newer/);
        await assert.rejects(f.u.apply(bundle('0.5.0', { 'service/a.js': 'x' }, { shell: 2 })), /Apps2Samsung/);
        await assert.rejects(f.u.apply(bundle('0.5.0', { 'service/a.js': 'x' }), 'f'.repeat(64)), /SHA-256/);
        assert.equal(f.ran.length, 0, 'nothing runs when a check fails');
        assert.equal(f.u.check(bundle('0.4.1', { 'service/a.js': 'new a' })).changed, 1);

        // An apply whose script never runs (the TV busy, the agent gone) leaves no Go back list behind it
        {
            const g = fixture('0.4.0');
            const busy = new Updater({ publicKey: publicPem, installDir: g.install, workDir: g.work, buildInfo: { version: '0.4.0', shell: 1 }, execute: () => Promise.reject(new Error('The TV is busy')) });
            await assert.rejects(busy.apply(bundle('0.4.1', { 'service/a.js': 'new a' })), /busy/);
            assert.ok(!fs.existsSync(path.join(g.work, 'backup.json')), 'no backup list without the backup');
            assert.equal(busy.status().canRollBack, false);
        }
        const res = await f.u.apply(next, sha(Buffer.from(next)));
        assert.equal(res.ok, true); assert.equal(res.changed, 3, 'index.html is unchanged once the installed port is kept');
        assert.equal(f.read('service/a.js'), 'new a'); assert.equal(f.read('service/b.js'), 'new b');
        assert.equal(f.read('index.html'), "var BASE = 'http://127.0.0.1:9123';", 'the port chosen at install time survives');
        assert.match(f.read('service/build-info.js'), /"port":9123/);
        assert.equal(fs.readFileSync(path.join(f.work, 'backup', 'service', 'a.js'), 'utf8'), 'old a');
        assert.equal(f.u.status().pending.to, '0.4.1'); assert.equal(f.u.status().canRollBack, true);
        assert.equal(f.u.status().pendingExpired, false);
        assert.ok(!fs.readdirSync(path.join(f.install, 'service')).some(n => /\.vnew$/.test(n)), 'no temp copies left');
        // the new version starts and confirms itself; the watchdog then leaves the files alone
        const up = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.1', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        assert.equal(up.confirm().state, 'updated');
        await wait(3500);
        assert.equal(f.read('service/a.js'), 'new a', 'confirmed update is not rolled back');
        assert.ok(!fs.existsSync(path.join(f.work, 'rolled-back')));
        assert.equal(f.u.status().last.state, 'updated'); assert.equal(f.u.status().pending, null);
    },

    // a copy that fails half way (here "native" is a file, so native/dock/x.dll cannot be created, after index.html was
    // already replaced): the replaced files are put back at once and the apply reports the failure instead of leaving a mix
    'half-done copy undone': async () => {
        const f = fixture('0.4.0');
        fs.writeFileSync(path.join(f.install, 'native'), 'not a folder');
        await assert.rejects(f.u.apply(bundle('0.4.1', { 'icon.png': 'png', 'index.html': 'new html', 'native/dock/x.dll': 'dll', 'service/a.js': 'new a' })), /could not be replaced/);
        assert.equal(f.read('index.html'), "var BASE = 'http://127.0.0.1:9123';", 'a half-done copy is undone');
        assert.ok(!fs.existsSync(path.join(f.install, 'icon.png')), 'a file added before the failure is removed again');
        assert.equal(f.read('service/a.js'), 'old a');
        assert.ok(!fs.readdirSync(f.install).some(n => /\.vnew$/.test(n)), 'no temp copies left');
        assert.equal(f.u.status().pending, null, 'nothing waits for a confirmation that will never come');
        assert.equal(f.u.status().busy, false);
    },

    // failure to confirm: the watchdog puts the old files back, removes the added one and restarts
    'watchdog rollback': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(next);
        await wait(4500);
        assert.equal(f.read('service/a.js'), 'old a', 'rolled back');
        assert.ok(!fs.existsSync(path.join(f.install, 'service', 'b.js')), 'added file removed again');
        assert.ok(fs.existsSync(path.join(f.work, 'rolled-back')));
        assert.ok(fs.readFileSync(path.join(f.root, 'restarts'), 'utf8').split('\n').filter(Boolean).length >= 1);
        // the old version, started again, reports it
        const old = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.0', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        assert.equal(old.confirm().state, 'rolled-back');

        // nothing is written to disk and run as a file (the TV's UEP refuses unsigned script files)
        assert.ok(f.ran.length === 0 || f.ran.every(sc => !/\bsh "?\$?[A-Za-z_\/]*\.sh/.test(sc) && !/cat > /.test(sc)), 'no script file is created and run');
    },

    // staged file altered before the root script copies it: refused, nothing replaced
    'tampered staging refused': async () => {
        const f = fixture('0.4.0');
        const realExec = f.u.execute;
        f.u.execute = script => { fs.writeFileSync(path.join(f.work, 'staging', 'service', 'a.js'), 'tampered'); return realExec(script); };
        await assert.rejects(f.u.apply(bundle('0.4.1', { 'service/a.js': 'new a' })), /could not be replaced/);
        assert.equal(f.read('service/a.js'), 'old a');
        assert.equal(f.u.status().busy, false, 'a failed update can be tried again');
    },

    // #116: a second apply while the first still waits for its confirmation is refused and changes nothing
    'second apply while pending (#116)': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(next);
        const ranBefore = f.ran.length;
        await assert.rejects(f.u.apply(bundle('0.4.2', { 'service/a.js': 'newer a' })), /still waiting for its confirmation/);
        assert.equal(f.ran.length, ranBefore, 'no second root script');
        assert.equal(f.read('service/a.js'), 'new a', 'files of the first update untouched');
        assert.equal(f.u.status().pending.to, '0.4.1');
        // the record is on disk: a fresh instance after a service restart refuses too
        const again = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.0', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        await assert.rejects(again.apply(bundle('0.4.2', { 'service/a.js': 'newer a' })), err => err.code === 'pending');
        // a record left behind by a dead watchdog (older than the waiting time) does not block updates for ever
        const pendingFile = path.join(f.work, 'pending.json');
        const rec = JSON.parse(fs.readFileSync(pendingFile, 'utf8')); rec.at = Date.now() - 3600 * 1000; fs.writeFileSync(pendingFile, JSON.stringify(rec));
        assert.equal(again._pendingUpdate(), null);
        assert.equal(again.status().pendingExpired, true, 'the dashboard can distinguish stale records using TV time');
        assert.equal(again.status().pending.to, '0.4.1', 'preserve the record for diagnostics');
        // and the way out stays open: manual rollback is allowed while pending
        fs.writeFileSync(pendingFile, JSON.stringify({ from: '0.4.0', to: '0.4.1', dock: false, at: Date.now() }));
        await f.u.rollback();
        assert.equal(f.read('service/a.js'), 'old a');
    },

    'manual rollback': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(next);
        await f.u.rollback();
        assert.equal(f.read('service/a.js'), 'old a'); assert.ok(!fs.existsSync(path.join(f.install, 'service', 'b.js')));
        await assert.rejects(fixture('0.4.0').u.rollback(), /no previous version/);
    },

    // Go back after an update of the launcher, with the real launcher and tuner stop lines on a TV where they fail: their units are
    // transient, so `systemctl reset-failed` exits 1 once they are stopped, and a pid file can be missing. Go back must still write
    // its result and restart (on a Q80A, 2026-11-22, it stopped there under set -e with the files already put back).
    'Go back survives failed launcher stop': async () => {
        const f = fixture('0.4.0');
        const bin = path.join(f.root, 'bin');
        fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\ncase "$1" in reset-failed) exit 1;; is-active) echo inactive; exit 3;; esac\nexit 0\n', { mode: 0o755 });
        const stop = require('../service/dock.js').Dock.prototype.stopLines.call({}) + '\n' + require('../service/tuner.js').Tuner.prototype.stopLines.call({});
        const r0 = cp.spawnSync('sh', ['-e', '-c', stop], { env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH }), encoding: 'utf8' });
        assert.equal(r0.status, 0, 'the stop lines themselves survive set -e');
        const run = script => shell(script, bin);
        const u = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.0', shell: 1 }, waitSeconds: 2,
            restartCommand: 'echo restarted >> ' + path.join(f.root, 'restarts'), dockStopCommand: stop + '\nfalse', execute: run });
        await u.apply(bundle('0.4.1', { 'native/dock/x.dll': 'new dll', 'service/a.js': 'new a' }));
        new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.1', shell: 1 }, execute: run }).confirm();
        const back = await new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.1', shell: 1 },
            restartCommand: 'echo restarted >> ' + path.join(f.root, 'restarts'), dockStopCommand: stop + '\nfalse', execute: run }).rollback();
        assert.equal(back.ok, true, 'Go back is not stopped by a failed launcher stop');
        assert.equal(f.read('service/a.js'), 'old a');
        assert.equal(JSON.parse(fs.readFileSync(path.join(f.work, 'result.json'), 'utf8')).state, 'rolled-back', 'its result is written');
        await wait(4500);
        assert.ok(fs.existsSync(path.join(f.root, 'restarts')), 'and the service is restarted');
    },

    // Vetro installed again with another version in between (the update folder outlives an install): the saved files are
    // not this version's, so they are neither offered nor put back.
    'backup of another version': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(next);
        const other = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.5', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        assert.equal(other.status().canRollBack, false, 'a backup of another version is not offered');
        await assert.rejects(other.rollback(), err => err.code === 'other-backup');
        assert.equal(f.read('service/a.js'), 'new a', 'and nothing was touched');
        assert.equal(f.u.status().canRollBack, true, 'the version it was taken from still has it');
        const target = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.1', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        assert.equal(target.status().canRollBack, true, 'and so has the version it made way for');
        await f.u.rollback();
    },

    // PR #264 (reviewed on 0.7.1). A backup record whose version is not a plain x.y.z is refused: its `from` goes into a root shell line.
    'backup version quoted (#264)': async () => {
        const f = fixture('0.4.1');
        fs.mkdirSync(path.join(f.work, 'backup', 'service'), { recursive: true });
        fs.writeFileSync(path.join(f.work, 'backup', 'service', 'a.js'), 'old a');
        const mark = path.join(f.root, 'PWNED');
        fs.writeFileSync(path.join(f.work, 'backup.json'), JSON.stringify({ from: "0.4.0'; touch " + mark + "; echo '", to: '0.4.1', files: ['service/a.js'], added: [] }));
        assert.equal(f.u.status().canRollBack, false, 'a backup with a quote in its version is not offered');
        await assert.rejects(f.u.rollback());
        assert.ok(!fs.existsSync(mark), 'and nothing of it ran');
    },

    // Go back while the update still waits for its confirmation: the watchdog of that update stays quiet (no second restore, no
    // second restart), because Go back leaves ok-<version> behind.
    'Go back while pending keeps the watchdog quiet': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(next);
        await wait(300);
        await f.u.rollback();
        await wait(3200);
        const total = fs.readFileSync(path.join(f.root, 'restarts'), 'utf8').split('\n').filter(Boolean).length;
        assert.equal(total, 2, 'one restart for the update, one for Go back, none from the watchdog');
        assert.ok(!fs.existsSync(path.join(f.work, 'rolled-back')), 'and did not write its own rolled-back marker');
        assert.equal(f.read('service/a.js'), 'old a');
    },

    // The old code still runs after the restart (#296): its confirm() removes pending.json, and the watchdog must still put the files back.
    'old code confirming does not stop the watchdog (#296)': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(next);
        const oldCode = new Updater({ publicKey: publicPem, installDir: f.install, workDir: f.work, buildInfo: { version: '0.4.0', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        oldCode.confirm();
        await wait(3200);
        assert.equal(f.read('service/a.js'), 'old a', 'the watchdog still puts the files back when the old code answers');
    },

    // identical files: nothing to do, nothing run
    'identical files': async () => {
        const f = fixture('0.4.0');
        const same = await f.u.apply(bundle('0.4.1', { 'service/a.js': 'old a' }));
        assert.equal(same.changed, 0); assert.equal(f.ran.length, 0);
    },

    // the launcher is part of the update: its files are replaced, the dock is restarted by the new version,
    // and an update whose launcher will not start is not confirmed (so the watchdog puts everything back)
    'launcher that will not start is rolled back': async () => {
        const f = fixture('0.4.0');
        fs.mkdirSync(path.join(f.install, 'native', 'dock'), { recursive: true });
        fs.writeFileSync(path.join(f.install, 'native', 'dock', 'tvlauncher-dotnet.dll'), 'old dock');
        await f.u.apply(withDock);
        assert.equal(fs.readFileSync(path.join(f.install, 'native', 'dock', 'tvlauncher-dotnet.dll'), 'utf8'), 'new dock');
        assert.equal(f.u.status().pending.dock, true);
        let calls = 0;
        assert.equal(await upDock(f, () => { calls++; return Promise.reject(new Error('dock will not start')); }), null, 'a launcher that will not start leaves the update unconfirmed');
        assert.equal(calls, 1); assert.ok(!fs.existsSync(path.join(f.work, 'ok-0.4.1')));
        await wait(4500);   // the watchdog (2 s here) puts the old files back and stops the dock first
        assert.equal(fs.readFileSync(path.join(f.install, 'native', 'dock', 'tvlauncher-dotnet.dll'), 'utf8'), 'old dock');
        assert.ok(!fs.existsSync(path.join(f.install, 'native', 'dock', 'res', 'icons', 'x.png')));
        assert.match(fs.readFileSync(path.join(f.root, 'dockstops'), 'utf8'), /dock-stopped/);
    },
    // a good restart confirms and records what happened to the launcher
    'launcher restarted and recorded': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(withDock);
        const done = await upDock(f, () => Promise.resolve('restarted'));
        assert.equal(done.state, 'updated'); assert.equal(done.dock, 'restarted');
        assert.equal(f.u.status().last.dock, 'restarted');
    },
    // the tuner is a native part like the launcher: a change to its files is flagged the same way, so both are restarted afterwards
    'tuner change counts as native': async () => {
        const f = fixture('0.4.0');
        fs.mkdirSync(path.join(f.install, 'native', 'tuner'), { recursive: true });
        fs.writeFileSync(path.join(f.install, 'native', 'tuner', 'vetro-tuner.dll'), 'old tuner');
        await f.u.apply(bundle('0.4.1', { 'service/a.js': 'new a', 'native/tuner/vetro-tuner.dll': 'new tuner' }));
        assert.equal(f.u.status().pending.dock, true, 'a changed tuner file counts as a native change');
        assert.equal(fs.readFileSync(path.join(f.install, 'native', 'tuner', 'vetro-tuner.dll'), 'utf8'), 'new tuner');
    },
    // an update that leaves the launcher alone never restarts it or stops it
    'launcher left alone': async () => {
        const f = fixture('0.4.0');
        await f.u.apply(bundle('0.4.1', { 'service/a.js': 'new a' }));
        assert.equal(f.u.status().pending.dock, false);
        let calls = 0;
        assert.equal((await upDock(f, () => { calls++; return Promise.resolve('restarted'); })).state, 'updated'); assert.equal(calls, 0);
        await wait(2500);
        assert.ok(!fs.existsSync(path.join(f.root, 'dockstops')), 'the launcher is not stopped when its files did not change');
    },

    // #296: the result of an earlier update that did not start is not shown while a new one waits for its confirmation
    'apply clears the previous result (#296)': async () => {
        const f = fixture('0.4.0');
        fs.writeFileSync(path.join(f.work, 'result.json'), JSON.stringify({ state: 'rolled-back', from: '0.4.1', to: '0.4.0', at: 1 }));
        await f.u.apply(bundle('0.4.1', { 'service/a.js': 'new a' }));
        assert.equal(f.u.status().last, null, 'an apply clears the previous result');
        assert.equal(f.u.status().pending.to, '0.4.1');
    },

    // #296: the restart. Where the service runs in Samsung's shared wrt-service process, that process is ended (app_launcher
    // -k / -s alone keep the old code loaded), then the service is started; anywhere else, or without a valid pid, it is the
    // app_launcher restart measured on the Q80A. Run for real with a fake app_launcher, sleep and /proc.
    'shared wrt-service restart (#296)': async () => {
        const { restartLines } = require('../service/updater.js');
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-restart-'));
        const bin = path.join(root, 'bin'), proc = path.join(root, 'proc'), work = path.join(root, 'work'), log = path.join(root, 'log');
        fs.mkdirSync(bin); fs.mkdirSync(proc); fs.mkdirSync(work);
        fs.writeFileSync(path.join(bin, 'app_launcher'), '#!/bin/sh\necho "$*" >> ' + log + '\n', { mode: 0o755 });
        fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const host = cp.spawn('/bin/sh', ['-c', 'while :; do /bin/sleep 1; done'], { stdio: 'ignore' });
        const restart = (comm, pidText) => {
            fs.rmSync(log, { force: true });
            fs.rmSync(path.join(proc, String(host.pid)), { recursive: true, force: true });
            if (comm) { fs.mkdirSync(path.join(proc, String(host.pid))); fs.writeFileSync(path.join(proc, String(host.pid), 'comm'), comm + '\n'); }
            if (pidText === null) fs.rmSync(path.join(work, 'service.pid'), { force: true }); else fs.writeFileSync(path.join(work, 'service.pid'), pidText);
            cp.spawnSync('sh', ['-c', restartLines(work, proc)], { env: Object.assign({}, process.env, { PATH: bin + ':' + process.env.PATH }) });
            return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
        };
        const alive = () => { try { process.kill(host.pid, 0); return true; } catch (e) { return false; } };
        assert.deepEqual(restart('vetrotvapp.svc', host.pid + '\n'), ['-k vetrotvapp.svc', '-S', '-s vetrotvapp.svc'], 'own process: the Q80A restart');
        assert.ok(alive(), 'a process of its own is left to app_launcher');
        assert.deepEqual(restart('wrt-service', null), ['-k vetrotvapp.svc', '-S', '-s vetrotvapp.svc'], 'no pid written: the Q80A restart');
        assert.deepEqual(restart('wrt-service', host.pid + '; reboot'), ['-k vetrotvapp.svc', '-S', '-s vetrotvapp.svc'], 'a pid file that is not a number is ignored');
        assert.ok(alive());
        assert.deepEqual(restart('wrt-service', host.pid + '\n'), ['-k vetrotvapp.svc', '-s vetrotvapp.svc'], 'shared process: stopped, ended, started');
        await wait(200);
        assert.ok(!alive(), 'the wrt-service process that ran the service is ended');
        // the pid is written where the restart reads it
        const u = new Updater({ publicKey: publicPem, installDir: path.join(root, 'wgt'), workDir: path.join(root, 'work2'), buildInfo: { version: '0.4.0', shell: 1 }, execute: () => Promise.reject(new Error('unused')) });
        u.notePid(4242); u.notePid(0);
        assert.equal(fs.readFileSync(path.join(root, 'work2', 'service.pid'), 'utf8'), '4242\n');
        assert.match(u.restartCommand, /work2\/service\.pid/);
    }
};

(async () => {
    // The restart case runs alone: it checks with kill(pid, 0) that a child it ended is gone within 200 ms, and Node only
    // reaps that child when its event loop is free, not while the other cases block it in spawnSync.
    const label = name => e => { e.message = name + ': ' + e.message; throw e; };
    const alone = ['shared wrt-service restart (#296)'];
    await Promise.all(Object.keys(cases).filter(name => alone.indexOf(name) === -1).map(name => cases[name]().catch(label(name))));
    for (const name of alone) await cases[name]().catch(label(name));
    console.log('PASS updater: signature, manifest paths, port kept, replace + confirm, watchdog rollback, manual rollback, tampered staging refused, launcher restarted and rolled back with the update, shared wrt-service restart');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
