'use strict';
// Credit: the mechanism and this test come from zabique (https://github.com/zabique/vetro, branch fork/extras); the
// global switch, learn() and the Vetro-package rule are new here.
// Apps the user removed stay removed. At the source: their store ids go into webappservice's list of recommended
// apps the user uninstalled (WASConfigTable RESERVED_19), which its app sync skips. An app on the list that is installed
// again was installed by the user: check() takes it off the list and logs it, and never uninstalls anything.
const assert = require('assert').strict;
const fs = require('fs'), os = require('os'), path = require('path');
const M = require('../service/keep-removed.js');
const { KeepRemoved, installedScript, parseInstalled, clean, plan, parseSource, sourceWriteScript } = M;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-removed-'));
let n = 0;
const fresh = () => path.join(dir, 'list' + (++n) + '.json');

// List handling: ids are checked, Vetro itself can never be listed, duplicates collapse.
assert.deepEqual(clean(['org.tizen.primevideo', 'MCmYXNxgcu', 'MCmYXNxgcu']), ['org.tizen.primevideo', 'MCmYXNxgcu']);
assert.throws(() => clean(['x; reboot']), /Invalid package id/);
assert.throws(() => clean(['vetrotvapp']), /cannot be kept removed/);
assert.throws(() => clean(['vetrotvapp.svc']), /cannot be kept removed/, 'every Vetro app id');
assert.ok(installedScript(['a1', 'b.c']).includes("package IN ('a1','b.c')"));
assert.deepEqual(parseInstalled('I|org.tizen.primevideo|true|false\r\nI|lib-x|false|true\njunk\n'),
    [{ packageId: 'org.tizen.primevideo', removable: true, system: false }, { packageId: 'lib-x', removable: false, system: true }]);

// plan(): Samsung's own entries stay; listed ids join; only ids Vetro added leave when unlisted.
assert.deepEqual(plan(['111'], ['222', '333'], []), { want: ['111', '222', '333'], owned: ['222', '333'] });
assert.deepEqual(plan(['111', '222', '333'], ['222'], ['222', '333']), { want: ['111', '222'], owned: ['222'] });
assert.deepEqual(plan(['111', '222'], [], ['222']), { want: ['111'], owned: [] }, 'emptied list: Samsung entry 111 kept');
assert.deepEqual(plan(['111'], ['111'], []).owned, [], 'Samsung recorded it itself: not ours to take off later');
assert.deepEqual(parseSource('M|MCmYXNxgcu|3201901017640\r\nM|bad id|1\nC|3201511006428, 3201901017640,\n'),
    { map: { MCmYXNxgcu: '3201901017640' }, current: ['3201511006428', '3201901017640'] });
assert.deepEqual(parseSource('C|\n').current, [], 'an empty value is an empty list, not a failed read');
assert.throws(() => sourceWriteScript(["1');DROP TABLE x;--"]), /Unsafe/);
assert.ok(sourceWriteScript(['1', '2']).indexOf('vetro-webappservice.db.bak') < sourceWriteScript(['1', '2']).indexOf('INSERT OR REPLACE'), 'backup first');

// A fake TV: Samsung's rows (package -> store id), RESERVED_19, installed packages.
function tv(o) {
    const s = Object.assign({ rows: {}, reserved: '', installed: [], cmds: [], writes: 0 }, o);
    s.execute = async cmd => {
        s.cmds.push(cmd);
        if (cmd.startsWith('echo ')) {
            const sh = Buffer.from(cmd.split(' ')[1], 'base64').toString();
            if (sh.includes('INSERT OR REPLACE INTO WASConfigTable')) {
                s.reserved = /VALUES\('RESERVED_19','([^']*)'\)/.exec(sh)[1]; s.writes++;
                return { exit_code: 0, stdout: 'C|' + s.reserved + '\n' };
            }
            if (sh.includes('WASConfigTable')) {
                const lines = Object.keys(s.rows).filter(p => sh.includes("'" + p + "'")).map(p => 'M|' + p + '|' + s.rows[p]);
                return { exit_code: 0, stdout: lines.concat(['C|' + s.reserved]).join('\n') + '\n' };
            }
            const rows = s.installed.filter(p => sh.includes("'" + p.id + "'")).map(p => 'I|' + p.id + '|' + p.removable + '|' + p.system);
            return { exit_code: 0, stdout: rows.join('\n') + '\n' };
        }
        const m = /^pkgcmd -u -n (\S+)$/.exec(cmd);
        if (m) { s.installed = s.installed.filter(p => p.id !== m[1]); return { exit_code: m[1] === 'Stuck00001' ? 1 : 0, stdout: m[1] === 'Stuck00001' ? 'error -1' : 'ok' }; }
        return { exit_code: 1, stdout: '' };
    };
    return s;
}
const app = (id, removable = true, system = false) => ({ id, removable, system });

(async function () {
    // Empty list: nothing runs at all.
    let t = tv({});
    let k = new KeepRemoved(t.execute, { path: fresh() }); k.setEnabled(true);
    assert.deepEqual((await k.check()).allowed, []);
    assert.equal(t.cmds.length, 0);

    // The source fix: the listed apps' store ids join Samsung's own entry, once; the TV has nothing to undo.
    const p = fresh();
    t = tv({ rows: { MCmYXNxgcu: '3201901017640', 'org.tizen.primevideo': '3201910019365', 'org.tizen.netflix-app': '3201907018807' }, reserved: '3201712015358' });
    k = new KeepRemoved(t.execute, { path: p }); k.setEnabled(true);
    k.change('set', ['MCmYXNxgcu', 'org.tizen.primevideo']);
    let r = await k.check();
    assert.equal(t.reserved, '3201712015358,3201901017640,3201910019365');
    assert.deepEqual([r.source.changed, r.allowed, k.history()], [true, [], []]);
    r = await k.check();
    assert.deepEqual([r.source.changed, t.writes], [false, 1], 'no write while it is right');

    // Samsung drops an app's row: its id is remembered and stays in RESERVED_19.
    delete t.rows.MCmYXNxgcu;
    r = await k.check();
    assert.equal(t.reserved, '3201712015358,3201901017640,3201910019365');

    // Prime Video taken off the list: only Vetro's id for it leaves; Samsung's own entry and Disney+ stay.
    k.change('remove', ['org.tizen.primevideo']);
    await k.check();
    assert.equal(t.reserved, '3201712015358,3201901017640');
    // List emptied: Vetro's ids leave, Samsung's entry is never touched.
    k.change('set', []);
    await k.check();
    assert.equal(t.reserved, '3201712015358');
    r = await k.check();
    assert.equal(t.writes, 3, 'nothing left of ours: no more writes');

    // Installed again (Xbox from Samsung's store, 2026-12-17): the user wants it. It leaves the list, its store id leaves
    // RESERVED_19 (Samsung's own entry stays), nothing is uninstalled, and the history says so.
    t = tv({ rows: { GHI3a0zMSx: '3202203026799', MCmYXNxgcu: '3201901017640' }, reserved: '3201712015358' });
    k = new KeepRemoved(t.execute, { path: fresh(), now: () => 1234 }); k.setEnabled(true);
    k.change('set', ['GHI3a0zMSx', 'MCmYXNxgcu']);
    await k.check();
    assert.equal(t.reserved, '3201712015358,3202203026799,3201901017640');
    t.installed = [app('GHI3a0zMSx'), app('org.tizen.netflix-app')];
    r = await k.check();
    assert.deepEqual(r.allowed, ['GHI3a0zMSx']);
    assert.deepEqual(k.list(), ['MCmYXNxgcu']);
    assert.equal(t.reserved, '3201712015358,3201901017640', 'its id leaves Samsung\'s skip list in the same run');
    assert.deepEqual(k.history(), [{ at: 1234, allowed: ['GHI3a0zMSx'] }], 'kept across restarts');
    assert.ok(!t.cmds.some(c => c.startsWith('pkgcmd')), 'nothing is ever uninstalled');
    assert.ok(t.installed.some(x => x.id === 'GHI3a0zMSx'), 'the app the user installed stays');
    r = await k.check();
    assert.deepEqual([r.allowed, k.history().length], [[], 1], 'logged once');

    // A system or non-removable package that shows up again is let stay the same way.
    t = tv({ installed: [app('lib-core', false, true)] });
    k = new KeepRemoved(t.execute, { path: fresh() }); k.setEnabled(true);
    k.change('set', ['lib-core', 'Stuck00001']);
    r = await k.check();
    assert.deepEqual([r.allowed, k.list()], [['lib-core'], ['Stuck00001']]);
    assert.throws(() => k.change('wipe', []), /Unknown action/);

    // Package list unreadable: nothing leaves the list.
    t = tv({ rows: { MCmYXNxgcu: '3201901017640' } });
    const noPkg = async cmd => (Buffer.from(cmd.split(' ')[1] || '', 'base64').toString().includes('package_info') ? { exit_code: 1, stdout: '', stderr: 'db locked' } : t.execute(cmd));
    k = new KeepRemoved(noPkg, { path: fresh() }); k.setEnabled(true);
    k.change('set', ['MCmYXNxgcu']);
    r = await k.check();
    assert.deepEqual([r.allowed, r.error, k.list(), t.reserved], [[], 'db locked', ['MCmYXNxgcu'], '3201901017640']);

    // Registry unreadable: the source step reports it and writes nothing; a reinstalled app still leaves the list.
    t = tv({ installed: [app('org.tizen.primevideo')] });
    const broken = async cmd => (Buffer.from(cmd.split(' ')[1] || '', 'base64').toString().includes('WASConfigTable') ? { exit_code: 1, stdout: '' } : t.execute(cmd));
    k = new KeepRemoved(broken, { path: fresh() }); k.setEnabled(true);
    k.change('set', ['org.tizen.primevideo', 'MCmYXNxgcu']);
    r = await k.check();
    assert.equal(r.source.error, 'Samsung app registry unavailable');
    assert.deepEqual([r.allowed, t.writes, k.list()], [['org.tizen.primevideo'], 0, ['MCmYXNxgcu']]);

    // The switch is global: off, the list is kept but RESERVED_19 gets only Samsung's entries and nothing is touched.
    t = tv({ rows: { MCmYXNxgcu: '3201901017640' }, reserved: '3201712015358', installed: [app('MCmYXNxgcu')] });
    k = new KeepRemoved(t.execute, { path: fresh() });
    assert.equal(k.enabled(), true, 'on by default');
    k.setEnabled(false);
    k.change('set', ['MCmYXNxgcu']);
    r = await k.check();
    assert.deepEqual([t.reserved, r.allowed, t.writes, k.list()], ['3201712015358', [], 0, ['MCmYXNxgcu']], 'switched off: nothing happens');
    t.installed = [];
    k.setEnabled(true);
    r = await k.check();
    assert.deepEqual([t.reserved, r.allowed], ['3201712015358,3201901017640', []]);
    k.setEnabled(false);
    t.installed = [app('MCmYXNxgcu')];
    r = await k.check();
    assert.equal(t.reserved, '3201712015358', 'off: Vetro ids leave, Samsung entry stays');
    assert.deepEqual([r.allowed, k.list()], [[], ['MCmYXNxgcu']], 'off: list kept, nothing checked');
    t.installed = [];
    k.setEnabled(true);
    await k.check();
    assert.equal(t.reserved, '3201712015358,3201901017640', 'back on: the remembered store id is used');
    assert.throws(() => k.setEnabled('yes'), /Invalid state/);

    // learn(): the store id is read before the uninstall and survives Samsung dropping its row afterwards.
    t = tv({ rows: { 'org.tizen.primevideo': '3201910019365' }, reserved: '' });
    k = new KeepRemoved(t.execute, { path: fresh() }); k.setEnabled(false);
    assert.equal(await k.learn('org.tizen.primevideo'), false, 'off: nothing is read');
    assert.equal(t.cmds.length, 0);
    k.setEnabled(true);
    assert.equal(await k.learn('org.tizen.primevideo'), true);
    delete t.rows['org.tizen.primevideo'];
    k.change('add', ['org.tizen.primevideo']);
    await k.check();
    assert.equal(t.reserved, '3201910019365');
    assert.equal(await k.learn('vetrotvapp'), false, 'Vetro itself is never learned');
    assert.equal(await k.learn('x; reboot'), false);
    assert.deepEqual(Object.keys(k.summary()).sort(), ['enabled', 'history', 'last', 'packages']);

    // A switch-off that arrives while a run is in flight is not lost: the run after it takes Vetro's ids out again.
    t = tv({ rows: { MCmYXNxgcu: '3201901017640' }, reserved: '3201712015358' });
    k = new KeepRemoved(t.execute, { path: fresh() });
    k.change('set', ['MCmYXNxgcu']); k.setEnabled(true);
    const inFlight = k.check();
    k.setEnabled(false);
    await k.check();
    await inFlight;
    assert.equal(t.reserved, '3201712015358', 'owned ids left although the first run had written them');
    assert.deepEqual(k.state(), { enabled: false, owned: 0 });

    // Unchanged periodic idle check() does not rewrite the JSON file on disk.
    t = tv({ rows: { MCmYXNxgcu: '3201901017640' }, reserved: '3201712015358' });
    k = new KeepRemoved(t.execute, { path: fresh() }); k.setEnabled(true);
    k.change('set', ['MCmYXNxgcu']);
    await k.check();
    let diskWrites = 0;
    const origWrite = k.write;
    k.write = function (s) { diskWrites++; return origWrite.call(this, s); };
    r = await k.check();
    assert.equal(r.source.changed, false);
    assert.equal(diskWrites, 0, 'no disk write when storeIds and owned are unchanged');
    delete t.rows.MCmYXNxgcu;
    r = await k.check();
    assert.equal(r.source.changed, false);
    assert.equal(diskWrites, 0, 'no disk write when remembered storeId stays unchanged');

    // When RESERVED_19 already matches pl.want, still write if storeIds gains or updates an entry.
    t = tv({ rows: { MCmYXNxgcu: '3201901017640' }, reserved: '3201901017640' });
    k = new KeepRemoved(t.execute, { path: fresh() }); k.setEnabled(true);
    k.change('set', ['MCmYXNxgcu']);
    diskWrites = 0;
    const origWrite2 = k.write;
    k.write = function (s) { diskWrites++; return origWrite2.call(this, s); };
    r = await k.check();
    assert.deepEqual([r.source.changed, t.writes, diskWrites], [false, 0, 1]);
    assert.equal(k.read().storeIds.MCmYXNxgcu, '3201901017640');
    r = await k.check();
    assert.equal(diskWrites, 1, 'second check with same storeId skips disk write');
    t.rows.MCmYXNxgcu = '3201901017641';
    t.reserved = '3201901017641';
    r = await k.check();
    assert.deepEqual([r.source.changed, diskWrites], [false, 2]);
    assert.equal(k.read().storeIds.MCmYXNxgcu, '3201901017641');
    r = await k.check();
    assert.equal(diskWrites, 2, 'subsequent check after storeId update skips disk write');

    // When RESERVED_19 already matches pl.want, still write if owned changes.
    t = tv({ rows: { MCmYXNxgcu: '3201901017640' }, reserved: '3201712015358' });
    k = new KeepRemoved(t.execute, { path: fresh() }); k.setEnabled(true);
    k.change('set', ['MCmYXNxgcu']);
    await k.check();
    assert.equal(k.state().owned, 1);
    k.change('set', []);
    t.reserved = '3201712015358';
    diskWrites = 0;
    const origWrite3 = k.write;
    k.write = function (s) { diskWrites++; return origWrite3.call(this, s); };
    r = await k.check();
    assert.deepEqual([r.source.changed, diskWrites, k.state().owned], [false, 1, 0]);
    r = await k.check();
    assert.equal(diskWrites, 1, 'subsequent check after owned cleared skips disk write');

    console.log('PASS keep-removed: store ids recorded in RESERVED_19 (Samsung entries kept), an app installed again leaves the list and is never uninstalled, Vetro never listed');
})().catch(e => { console.error(e); process.exit(1); });
