'use strict';
const assert = require('assert').strict;
const cp = require('child_process');
const qw = require('../service/quick-wins.js');
const backup = require('../service/settings-backup.js');

function store() {
    let data = null;
    return {
        readFileSync() { if (data === null) throw Error('absent'); return data; },
        writeFileSync(f, t) { data = t; },
        renameSync() {},
        get data() { return data; }
    };
}

function fakeTv(opts) {
    const s = Object.assign({
        available: true,
        mounted: false,
        vetroMount: false,
        entries: false,
        active: true,
        thirdPartyMount: false,
        applyFails: false,
        mountSticks: false,
        dropMountOnRead: false,
        dropEntriesOnRead: false,
        dropActiveOnRead: false,
        omitRcOnRead: false,
        omitRcAfterMutate: false,
        mutated: false,
        applyGate: null,
        applyRuns: 0,
        removeRuns: 0,
        calls: []
    }, opts);
    const execute = async (cmd) => {
        const sh = Buffer.from(cmd.split(' ')[1], 'base64').toString();
        s.calls.push(sh);
        if (sh.includes('echo "AU|')) {
            if (s.omitRcOnRead || (s.omitRcAfterMutate && s.mutated)) {
                return {exit_code: 0, stdout: 'AU|value = 1 (Int32)\n'};
            }
            const avail = s.available ? 1 : 0;
            const m = s.thirdPartyMount || s.mounted ? 1 : 0;
            const v = s.vetroMount ? 1 : 0;
            const e = s.entries ? 1 : 0;
            const a = s.active ? 'active' : 'inactive';
            return {exit_code: 0, stdout: 'AU|value = 1 (Int32)\nRC|' + avail + '|' + m + '|' + v + '|' + e + '|' + a + '\n'};
        }
        if (sh.includes('VETRO_RECLAIMD_APPLY')) {
            s.applyRuns++;
            if (s.applyGate) await s.applyGate();
            s.mutated = true;
            if (s.thirdPartyMount) return {exit_code: 1, stdout: '', stderr: 'block_list managed by another component'};
            if (s.applyFails) return {exit_code: 1, stdout: '', stderr: 'mount failed'};
            s.mounted = !s.dropMountOnRead;
            s.vetroMount = !s.dropMountOnRead;
            s.entries = !s.dropEntriesOnRead;
            s.active = !s.dropActiveOnRead;
            return {exit_code: 0, stdout: ''};
        }
        if (sh.includes('VETRO_RECLAIMD_REMOVE')) {
            s.removeRuns++;
            s.mutated = true;
            if (!s.mountSticks) {
                s.vetroMount = false;
                if (!s.thirdPartyMount) s.mounted = false;
                s.entries = false;
                if (s.available) s.active = true;
            }
            return {exit_code: 0, stdout: ''};
        }
        return {exit_code: 0, stdout: ''};
    };
    return {s, execute};
}

const noWait = () => Promise.resolve();

(async () => {
    // 1. Parser
    assert.equal(qw.parse('AU|value = 1 (Int32)').reclaimd, null, 'missing RC line parses as null');
    assert.deepEqual(qw.parse('RC|1|1|1|1|active\r').reclaimd, {available: true, mounted: true, vetroMount: true, entries: true, active: true});
    assert.deepEqual(qw.parse('RC|1|1|0|0|active').reclaimd, {available: true, mounted: true, vetroMount: false, entries: false, active: true});
    assert.deepEqual(qw.parse('RC|0|0|0|0|').reclaimd, {available: false, mounted: false, vetroMount: false, entries: false, active: false});
    assert.deepEqual(qw.parse('RC|1|0|0|0|inactive').reclaimd, {available: true, mounted: false, vetroMount: false, entries: false, active: false});

    // 2. State machine truth table
    assert.deepEqual(qw.reclaimdState({reclaimd: false}, {reclaimd: null}), {status: 'unknown'});
    assert.deepEqual(qw.reclaimdState({reclaimd: false}, {reclaimd: {available: false, mounted: false, vetroMount: false, entries: false, active: false}}), {status: 'unavailable'});
    assert.deepEqual(qw.reclaimdState({reclaimd: false}, {reclaimd: {available: true, mounted: false, vetroMount: false, entries: false, active: false}}), {status: 'unavailable'}, 'inactive reclaimd when off and unmounted is unavailable');
    assert.equal(qw.reclaimdState({reclaimd: false}, {reclaimd: {available: true, mounted: false, vetroMount: false, entries: false, active: true}}).status, 'off');
    assert.equal(qw.reclaimdState({reclaimd: false}, {reclaimd: {available: true, mounted: true, vetroMount: true, entries: true, active: true}}).status, 'partial', 'leftover Vetro mount while off reads partial');
    assert.equal(qw.reclaimdState({reclaimd: true}, {reclaimd: {available: true, mounted: true, vetroMount: true, entries: true, active: true}}).status, 'on');
    assert.equal(qw.reclaimdState({reclaimd: true}, {reclaimd: {available: true, mounted: false, vetroMount: false, entries: false, active: true}}).status, 'partial');
    assert.equal(qw.reclaimdState({reclaimd: true}, {reclaimd: {available: true, mounted: true, vetroMount: true, entries: false, active: true}}).status, 'partial');
    assert.equal(qw.reclaimdState({reclaimd: true}, {reclaimd: {available: true, mounted: true, vetroMount: true, entries: true, active: false}}).status, 'partial');

    // 3. Generated scripts hygiene
    const applySh = qw.reclaimdApplyScript();
    const removeSh = qw.reclaimdRemoveScript();
    assert.ok(applySh.includes('nsenter -t 1 -m -- /bin/sh -e'), 'apply runs inside PID 1 mount namespace');
    assert.ok(applySh.includes('TMP="$STAGING.tmp.$$"'), 'apply uses PID-scoped staging temp file');
    assert.ok(applySh.includes('mount --bind "$STAGING" "$TARGET" || { rm -f "$STAGING"; exit 1; }'), 'apply cleans staging file if bind mount fails');
    assert.ok(applySh.includes('[ -d /sys/fs/smackfs ] && command -v chsmack'), 'apply guards chsmack on SMACK kernel presence');
    assert.ok(applySh.includes('chsmack -a "$lbl" "$TMP"'), 'apply preserves SMACK label with "_" fallback');
    assert.deepEqual(qw.RECLAIMD_ENTRIES, ['tvlauncher-dotn 0', 'SamsungTvRemote 0', 'SamsungTvRootAg 0', 'enlightenment 0']);
    assert.ok(applySh.includes('tvlauncher-dotn 0') && applySh.includes('SamsungTvRemote 0') && applySh.includes('SamsungTvRootAg 0') && applySh.includes('enlightenment 0'), 'apply includes launcher, remote bridge, root agent, and compositor comms');
    assert.ok(applySh.includes("printf '%s\\n' 'tvlauncher-dotn 0' 'SamsungTvRemote 0' 'SamsungTvRootAg 0' 'enlightenment 0' >> \"$TMP\""), 'apply writes each entry on its own line via printf %s\\n');
    assert.ok(qw.RECLAIMD_READ.includes('SamsungTvRootAg') && qw.RECLAIMD_READ.includes('enlightenment') && qw.RECLAIMD_READ.includes('e0&&e1&&e2&&e3'), 'read probe checks all four entries');
    assert.ok(applySh.includes('systemctl restart --no-block reclaimd.service'), 'apply restarts reclaimd non-blocking');
    assert.ok(applySh.includes('block_list managed by another component'), 'apply refuses third-party mount');
    assert.ok(applySh.includes('*"|1")'), 'apply case quotes literal pipe so it does not match every state');
    assert.ok(applySh.includes('trap \'rm -f "$TMP"\' EXIT'), 'apply cleans up staging temp file on failure');
    assert.ok(!applySh.includes('--value'), 'apply avoids systemd --value flag for older Tizen compatibility');
    assert.ok(removeSh.includes('nsenter -t 1 -m -- /bin/sh -e'), 'remove runs inside PID 1 mount namespace');
    assert.ok(removeSh.includes('top=($4 ~ /\\/vetro-reclaimd-block_list(\\/\\/deleted)?$/)'), 'remove only unmounts when Vetro mount is topmost');
    assert.ok(removeSh.includes('active|activating|reloading)'), 'remove restarts reclaimd if active, activating, or reloading');
    assert.ok(!qw.RECLAIMD_READ.includes('--value'), 'read probe avoids systemd --value flag');

    // Verify POSIX sh syntax and block_list generation/check logic when sh is available (Linux CI / Git Bash)
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const shBin = process.platform === 'win32'
        ? (fs.existsSync('C:\\Program Files\\Git\\bin\\sh.exe') ? 'C:\\Program Files\\Git\\bin\\sh.exe' : null)
        : '/bin/sh';
    if (shBin) {
        for (const [name, script] of [['read', qw.RECLAIMD_READ], ['apply', applySh], ['remove', removeSh]]) {
            const res = cp.spawnSync(shBin, ['-n'], {input: script, encoding: 'utf8'});
            assert.equal(res.status, 0, name + ' script must pass sh -n: ' + (res.stderr || ''));
        }
        // Run the exact awk filter + printf append + read/apply checks against a realistic Samsung block_list
        const filterLine = applySh.split('\n').find(l => l.startsWith("awk '{sub(/\\r$/,\"\");if(!($1=="));
        const printfLine = applySh.split('\n').find(l => l.startsWith("printf '%s\\n'"));
        const checkAwk = qw.RECLAIMD_READ.match(/awk '([^']+)' \/proc\/self\/mountinfo/)[1];
        const fastCheckAwk = applySh.match(/if awk '([^']+)' "\$TARGET"; then/)[1];
        assert.ok(filterLine && printfLine && checkAwk && fastCheckAwk, 'expected filter, printf, read awk, and fast-path awk snippets in generated scripts');
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-reclaimd-test-'));
        try {
            const targetPath = path.join(tmpDir, 'block_list');
            const outPath = path.join(tmpDir, 'out');
            const mountinfoPath = path.join(tmpDir, 'mountinfo');
            // Include trailing space (as on Samsung S90C), CRLF (both 1- and 2-field), and pre-existing entries to verify dedup
            fs.writeFileSync(targetPath, 'systemd 1\nreclaimd 0 \nfirst_screen 0\r\nSamsungTvRootAg\r\nenlightenment 1\n');
            fs.writeFileSync(mountinfoPath, '183 20 0:21 /vetro-reclaimd-block_list /etc/reclaimd/block_list rw,nosuid,nodev - tmpfs tmpfs rw\n');
            const genRes = cp.spawnSync(shBin, ['-e', '-c', 'TARGET="$1"; TMP="$2"\n' + filterLine + '\n' + printfLine, '_', targetPath, outPath], {encoding: 'utf8'});
            assert.equal(genRes.status, 0, 'generated filter+printf failed: ' + (genRes.stderr || ''));
            const generated = fs.readFileSync(outPath, 'utf8');
            assert.ok(!generated.includes('\\n'), 'generated block_list must not contain literal \\n');
            assert.ok(!generated.includes('\r'), 'generated block_list must strip CR bytes from CRLF vendor lines');
            const lines = generated.trimEnd().split('\n');
            assert.deepEqual(lines, [
                'systemd 1',
                'reclaimd 0 ',
                'first_screen 0',
                'tvlauncher-dotn 0',
                'SamsungTvRemote 0',
                'SamsungTvRootAg 0',
                'enlightenment 0'
            ], 'generated block_list preserves vendor entries, deduplicates existing comms, and puts each Vetro entry on its own line');
            const chkFull = cp.spawnSync(shBin, ['-e', '-c', "awk '" + checkAwk + "' \"$1\" \"$2\"", '_', mountinfoPath, outPath], {encoding: 'utf8'});
            assert.equal(chkFull.status, 0, 'check awk failed: ' + (chkFull.stderr || ''));
            assert.equal(chkFull.stdout.trim(), '1|1|1|1', 'read awk confirms mount + all 4 entries');
            const fastFull = cp.spawnSync(shBin, ['-e', '-c', "awk '" + fastCheckAwk + "' \"$1\"", '_', outPath], {encoding: 'utf8'});
            assert.equal(fastFull.status, 0, 'apply fast-path awk succeeds when all 4 entries match');
            // Removing any single entry must flip entries bit to 0 and fail fast-path check
            for (const entry of qw.RECLAIMD_ENTRIES) {
                const partialPath = path.join(tmpDir, 'partial');
                fs.writeFileSync(partialPath, lines.filter(l => l !== entry).join('\n') + '\n');
                const chkPart = cp.spawnSync(shBin, ['-e', '-c', "awk '" + checkAwk + "' \"$1\" \"$2\"", '_', mountinfoPath, partialPath], {encoding: 'utf8'});
                assert.equal(chkPart.status, 0);
                assert.equal(chkPart.stdout.trim(), '1|1|1|0', 'missing "' + entry + '" must report entries=0');
                const fastPart = cp.spawnSync(shBin, ['-e', '-c', "awk '" + fastCheckAwk + "' \"$1\"", '_', partialPath], {encoding: 'utf8'});
                assert.notEqual(fastPart.status, 0, 'fast-path awk must reject file missing "' + entry + '"');
            }
            // A conflicting later override (e.g. enlightenment 1 after enlightenment 0) must flip entries bit to 0 and fail fast-path check
            const conflictPath = path.join(tmpDir, 'conflict');
            fs.writeFileSync(conflictPath, generated + 'enlightenment 1\n');
            const chkConf = cp.spawnSync(shBin, ['-e', '-c', "awk '" + checkAwk + "' \"$1\" \"$2\"", '_', mountinfoPath, conflictPath], {encoding: 'utf8'});
            assert.equal(chkConf.status, 0);
            assert.equal(chkConf.stdout.trim(), '1|1|1|0', 'conflicting override must report entries=0');
            const fastConf = cp.spawnSync(shBin, ['-e', '-c', "awk '" + fastCheckAwk + "' \"$1\"", '_', conflictPath], {encoding: 'utf8'});
            assert.notEqual(fastConf.status, 0, 'fast-path awk must reject conflicting override');
        } finally {
            fs.rmSync(tmpDir, {recursive: true, force: true});
        }
    }

    // 4. Happy path ON / idempotent ON / OFF / idempotent OFF
    let t = fakeTv(), io = store(), w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => 'boot-1'});
    assert.equal((await w.read()).wins.reclaimd.status, 'off');
    let r = await w.apply('reclaimd', true);
    assert.deepEqual(r, {id: 'reclaimd', changed: true, status: 'on'});
    assert.equal(t.s.applyRuns, 1);
    assert.equal(JSON.parse(io.data).reclaimd, true);
    assert.equal(JSON.parse(io.data).reclaimdBoot, 'boot-1#' + qw.RECLAIMD_REV);
    assert.equal((await w.read()).wins.reclaimd.status, 'on');
    r = await w.apply('reclaimd', true);
    assert.deepEqual(r, {id: 'reclaimd', changed: false, status: 'on'});
    assert.equal(t.s.applyRuns, 1, 'idempotent ON does not restart reclaimd');
    r = await w.apply('reclaimd', false);
    assert.deepEqual(r, {id: 'reclaimd', changed: true, status: 'off'});
    assert.equal(t.s.removeRuns, 1);
    assert.equal(JSON.parse(io.data).reclaimd, false);
    assert.equal(JSON.parse(io.data).reclaimdBoot, null);
    r = await w.apply('reclaimd', false);
    assert.deepEqual(r, {id: 'reclaimd', changed: false, status: 'off'});
    assert.equal(t.s.removeRuns, 1, 'idempotent OFF does not run remove');

    // 5. Unavailable TV
    t = fakeTv({available: false}); io = store(); w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    assert.equal((await w.read()).wins.reclaimd.status, 'unavailable');
    await assert.rejects(w.apply('reclaimd', true), e => e.statusCode === 409 && /Not on this TV/.test(e.message));
    assert.equal(io.data, null, 'failed unavailable apply does not persist choice');
    assert.equal((await w.apply('reclaimd', false)).changed, false);

    // 6. Third-party mount refused and preserved
    t = fakeTv({thirdPartyMount: true}); io = store(); w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    await assert.rejects(w.apply('reclaimd', true), /block_list managed by another component.*previous state restored/);
    assert.equal(JSON.parse(io.data).reclaimd, false);
    assert.equal(t.s.thirdPartyMount, true);
    assert.equal(t.s.mounted, false);

    // 7. Readback failure triggers rollback
    t = fakeTv({dropActiveOnRead: true}); io = store(); w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    await assert.rejects(w.apply('reclaimd', true), /reclaimd did not become active after restart · previous state restored/);
    assert.equal(t.s.removeRuns, 1, 'rollback unmounts after failed readback');
    assert.equal(t.s.vetroMount, false);
    assert.equal(JSON.parse(io.data).reclaimd, false);

    // 8. Rollback failure reported honestly
    t = fakeTv({dropEntriesOnRead: true, mountSticks: true}); io = store(); w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    await assert.rejects(w.apply('reclaimd', true), /missing Vetro entries · restore not confirmed/);
    assert.equal(JSON.parse(io.data).reclaimd, false);

    // 9. OFF failure keeps truthful error
    t = fakeTv({mounted: true, vetroMount: true, entries: true, mountSticks: true}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: 'boot-1'}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    await assert.rejects(w.apply('reclaimd', false), /did not unmount/);
    assert.equal((await w.read()).wins.reclaimd.status, 'partial', 'stuck mount still surfaces as partial for Restore');

    // 10. Boot pass: applies once per boot, skips same boot, re-applies on new boot
    let curBoot = 'boot-a';
    t = fakeTv(); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: null}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => curBoot, skipAmbient: true});
    let did = await w.boot(null);
    assert.deepEqual(did, ['reclaimd']);
    assert.equal(t.s.applyRuns, 1);
    assert.equal(JSON.parse(io.data).reclaimdBoot, 'boot-a#' + qw.RECLAIMD_REV);
    did = await w.boot(null);
    assert.deepEqual(did, [], 'same boot skips reclaimd re-apply');
    assert.equal(t.s.applyRuns, 1);
    curBoot = 'boot-b';
    t.s.mounted = false; t.s.vetroMount = false; t.s.entries = false;
    did = await w.boot(null);
    assert.deepEqual(did, ['reclaimd'], 'new boot re-applies reclaimd bind mount');
    assert.equal(t.s.applyRuns, 2);
    assert.equal(JSON.parse(io.data).reclaimdBoot, 'boot-b#' + qw.RECLAIMD_REV);

    // 11. Boot pass failure does not reject boot() or save bootId
    t = fakeTv({applyFails: true}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: null}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => 'boot-fail', skipAmbient: true});
    did = await w.boot(null);
    assert.deepEqual(did, []);
    assert.equal(JSON.parse(io.data).reclaimdBoot, null);

    // 12. Settings backup plan includes reclaimd win
    const cur = backup.build({appVersion: '0.7.3', root: true, wins: {reclaimd: false}});
    const want = backup.parse(JSON.stringify(backup.build({appVersion: '0.7.3', root: true, wins: {reclaimd: true}})));
    const planned = backup.plan(want, Object.assign(cur, {root: true}));
    const rcStep = planned.steps.find(s => s.path === '/wins' && s.body && s.body.id === 'reclaimd');
    assert.ok(rcStep && rcStep.body.on === true && rcStep.root === true, 'settings-backup plans root /wins reclaimd step');

    // 13. Race: user toggles OFF while bootReclaimd() is in-flight -> waits, then cleanly unmounts with no leftover mount
    let releaseBoot;
    const bootGate = new Promise(res => { releaseBoot = res; });
    t = fakeTv({applyGate: () => bootGate}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: null}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => 'boot-race', skipAmbient: true});
    const bootP = w.boot(null);
    await new Promise(res => setImmediate(res));
    assert.equal(t.s.applyRuns, 1, 'bootReclaimd is in-flight');
    const offP = w.apply('reclaimd', false);
    await new Promise(res => setImmediate(res));
    assert.equal(t.s.removeRuns, 0, 'apply(false) waits for in-flight bootReclaimd before removing');
    releaseBoot();
    const [bootDid, offRes] = await Promise.all([bootP, offP]);
    assert.deepEqual(bootDid, [], 'bootReclaimd yields to concurrent user toggle');
    assert.deepEqual(offRes, {id: 'reclaimd', changed: true, status: 'off'});
    assert.equal(t.s.vetroMount, false, 'no leftover bind mount after boot/OFF race');
    assert.equal(JSON.parse(io.data).reclaimd, false);
    assert.equal(JSON.parse(io.data).reclaimdBoot, null);

    // 14. bootReclaimd readback verification: if reclaimd fails to become active, rolls back and does not record bootId
    t = fakeTv({dropActiveOnRead: true}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: null}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => 'boot-inactive', skipAmbient: true});
    did = await w.boot(null);
    assert.deepEqual(did, [], 'failed readback on boot does not report reclaimd done');
    assert.equal(t.s.removeRuns, 1, 'bootReclaimd rolls back mount when reclaimd is inactive');
    assert.equal(t.s.vetroMount, false);
    assert.equal(JSON.parse(io.data).reclaimdBoot, null);

    // 15. OFF with unreadable post-remove readback rejects instead of succeeding silently
    t = fakeTv({mounted: true, vetroMount: true, entries: true, omitRcAfterMutate: true}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: 'boot-1'}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    await assert.rejects(w.apply('reclaimd', false), /reclaimd state could not be read/);

    // 16. ON rollback with unreadable readback reports "restore not confirmed" (not "previous state restored")
    t = fakeTv({applyFails: true, omitRcAfterMutate: true}); io = store();
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait});
    await assert.rejects(w.apply('reclaimd', true), /restore not confirmed/);

    // 17. Same-boot upgrade refreshes an older revision mount without requiring a TV reboot or toggle
    t = fakeTv({mounted: true, vetroMount: true, entries: false, active: true}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: 'boot-up'}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => 'boot-up', skipAmbient: true});
    assert.equal((await w.read()).wins.reclaimd.status, 'partial', 'stale entry list reads partial before boot upgrade');
    did = await w.boot(null);
    assert.deepEqual(did, ['reclaimd'], 'bootReclaimd upgrades unversioned/older reclaimdBoot on the same boot');
    assert.equal(t.s.applyRuns, 1);
    assert.equal(JSON.parse(io.data).reclaimdBoot, 'boot-up#' + qw.RECLAIMD_REV);
    assert.equal((await w.read()).wins.reclaimd.status, 'on');
    did = await w.boot(null);
    assert.deepEqual(did, [], 'subsequent boot() on same boot and revision skips re-apply');
    assert.equal(t.s.applyRuns, 1);

    // 18. Idempotent ON normalizes stale/unversioned reclaimdBoot so a subsequent boot() skips unnecessary restart
    t = fakeTv({mounted: true, vetroMount: true, entries: true, active: true}); io = store();
    io.writeFileSync('x', JSON.stringify({reclaimd: true, reclaimdBoot: 'boot-norm'}));
    w = new qw.Wins(t.execute, {fs: io, sleep: noWait, bootId: () => 'boot-norm', skipAmbient: true});
    r = await w.apply('reclaimd', true);
    assert.deepEqual(r, {id: 'reclaimd', changed: false, status: 'on'});
    assert.equal(t.s.applyRuns, 0);
    assert.equal(JSON.parse(io.data).reclaimdBoot, 'boot-norm#' + qw.RECLAIMD_REV);
    did = await w.boot(null);
    assert.deepEqual(did, [], 'normalized reclaimdBoot prevents redundant bootReclaimd restart');
    assert.equal(t.s.applyRuns, 0);

    console.log('PASS quick-wins-reclaimd');
})().catch((e) => { console.error(e); process.exitCode = 1; });
