'use strict';
// Unit tests for PR 3: automatic OOM/resourced protection (protectVetro / onAgent)
// and optional Vetro CPU priority quick win (vetrocpu -> /sys/fs/cgroup/cpu/service).
const assert = require('assert').strict;
const cp = require('child_process');
const qw = require('../service/quick-wins.js');

function b64(cmd) { return Buffer.from(cmd.split(' ')[1], 'base64').toString('utf8'); }

function store(init) {
    let data = init ? JSON.stringify(init) : null;
    return {
        readFileSync() { if (data === null) throw Error('absent'); return data; },
        writeFileSync(f, t) { data = t; },
        renameSync() {},
        get data() { return data ? JSON.parse(data) : null; }
    };
}

function tv(start) {
    const s = Object.assign({
        cpuAvail: true,
        oomAvail: true,
        cgroups: {self: '/background', root: '/', dock: '/default', input: '/default'},
        oom: {self: {adj: 300, mcg: '/Apps', rcg: '/Apps', excluded: false}, wrt: {adj: 300, mcg: '/Apps', rcg: '/Apps', excluded: false}},
        failMoveOn: false,
        throwMoveOn: false,
        failMoveOff: false,
        unavailableAfterOff: false,
        partialMoveOn: false,
        calls: []
    }, start);
    const execute = async cmd => {
        const sh = b64(cmd);
        s.calls.push(sh);
        if (sh.includes('systemctl mask') || sh.includes('systemctl unmask')) {
            // Simulate systemd daemon-reload resetting manual cpu/service cgroup assignments back to /
            Object.keys(s.cgroups).forEach(r => { s.cgroups[r] = '/'; });
        }
        if (sh.includes('echo "AU|')) {
            const roles = Object.keys(s.cgroups);
            const vs = roles.filter(r => s.cgroups[r] === '/service' || s.cgroups[r].startsWith('/service/')).length;
            const vp = s.cpuAvail ? roles.map(r => 'VP|' + r + '|' + s.cgroups[r]).join('\n') : '';
            const vc = s.cpuAvail ? 'VC|1|' + vs + '|' + roles.length : 'VC|0|0|0';
            const oRoles = Object.keys(s.oom);
            const op = oRoles.filter(r => {
                const o = s.oom[r];
                const cgOk = o.mcg === '/' && o.rcg === '/';
                return cgOk && (o.hasRe === false ? o.adj <= -500 : o.excluded);
            }).length;
            const vo = s.oomAvail ? oRoles.map(r => 'VO|' + r + '|' + s.oom[r].adj + '|' + s.oom[r].mcg + '|' + s.oom[r].rcg + '|' + (s.oom[r].excluded ? '1' : '0')).join('\n') : '';
            const vm = s.oomAvail ? 'VM|1|' + op + '|' + oRoles.length : 'VM|0|0|0';
            return {exit_code: 0, stdout: 'AU|value = 0 (Int32)\n' + (vp ? vp + '\n' : '') + vc + '\n' + (vo ? vo + '\n' : '') + vm + '\n'};
        }
        if (sh.includes('echo "OOM|')) {
            if (sh.includes('ProcExclude si include')) {
                if (!s.failOomOff) {
                    Object.keys(s.oom).forEach(r => {
                        const incM = new RegExp('^\\s*' + r + '\\).*t_inc="(0|1)"', 'm').exec(sh);
                        const adjM = new RegExp('^\\s*' + r + '\\).*t_adj="(-?\\d+)"', 'm').exec(sh);
                        const mcgM = new RegExp('^\\s*' + r + '\\).*t_mcg="([^"]+)"', 'm').exec(sh);
                        const rcgM = new RegExp('^\\s*' + r + '\\).*t_rcg="([^"]+)"', 'm').exec(sh);
                        const hasPrev = !sh.includes('t_inc="1"\n  case');
                        const shouldInc = incM ? incM[1] === '1' : !hasPrev;
                        if (shouldInc) s.oom[r].excluded = false;
                        if (adjM) s.oom[r].adj = Number(adjM[1]);
                        else if (!hasPrev && s.oom[r].adj === -500) s.oom[r].adj = 0;
                        if (mcgM) s.oom[r].mcg = mcgM[1].replace('/sys/fs/cgroup/memory', '').replace('/cgroup.procs', '') || '/';
                        if (rcgM) s.oom[r].rcg = rcgM[1].replace('/sys/fs/cgroup/resourced', '').replace('/cgroup.procs', '') || '/';
                    });
                }
                return {exit_code: 0, stdout: 'OOM|0|' + Object.keys(s.oom).length + '\n'};
            }
            Object.keys(s.oom).forEach(r => {
                if (s.oom[r].adj > -500 && !s.oom[r].adjLocked) s.oom[r].adj = -500;
                s.oom[r].mcg = '/';
                s.oom[r].rcg = '/';
                s.oom[r].excluded = true;
            });
            return {exit_code: 0, stdout: 'OOM|' + Object.keys(s.oom).length + '|' + Object.keys(s.oom).length + '\n'};
        }
        if (sh.includes(qw.VETRO_CPU_SERVICE) && !sh.includes('echo "AU|') && !sh.includes('case "$role" in')) {
            if (s.throwMoveOn) return {exit_code: 1, timed_out: true, stdout: '', stderr: 'timed out'};
            if (!s.cpuAvail) return {exit_code: 2, stdout: ''};
            if (s.partialMoveOn) {
                s.cgroups.self = '/service';
            } else if (!s.failMoveOn) {
                Object.keys(s.cgroups).forEach(r => { s.cgroups[r] = '/service'; });
            }
            return {exit_code: 0, stdout: ''};
        }
        if (sh.includes('case "$role" in')) {
            if (s.unavailableAfterOff) {
                s.cpuAvail = false;
                return {exit_code: 0, stdout: ''};
            }
            if (!s.failMoveOff) {
                Object.keys(s.cgroups).forEach(r => {
                    const m = new RegExp('^\\s*' + r + '\\)\\s*t="([^"]+)"', 'm').exec(sh);
                    if (m) {
                        if (m[1] === qw.VETRO_CPU_ROOT) s.cgroups[r] = '/';
                        else {
                            const sub = m[1].replace('/sys/fs/cgroup/cpu', '').replace('/cgroup.procs', '');
                            s.cgroups[r] = sub || '/';
                        }
                    } else {
                        s.cgroups[r] = r === 'self' ? '/background' : r === 'root' ? '/' : '/default';
                    }
                });
            }
            return {exit_code: 0, stdout: ''};
        }
        return {exit_code: 0, stdout: ''};
    };
    return {s, execute};
}

(async () => {
    // 1. parse(): VC and VP lines, including injection rejection
    const p1 = qw.parse('VP|self|/background\nVP|dock|/default\nVP|bad|/;rm -rf /\nVC|1|0|2');
    assert.deepEqual(p1.vetroCpu, {available: true, inService: 0, total: 2, cgroups: {self: '/background', dock: '/default'}});
    assert.deepEqual(qw.parse('VC|0|0|0').vetroCpu, {available: false, inService: 0, total: 0, cgroups: {}});
    assert.equal(qw.parse('VC|1|4|4\nVP|root|/service').vetroCpu.cgroups.root, '/service');

    // 2. readScript(): handles cpu, cpu,cpuacct, cpuacct,cpu, and Tizen 9 name=resourced_cgroup
    const rs = qw.readScript(16081);
    assert.ok(rs.includes('("," $2 ",") ~ /,cpu,/'), 'matches cpu regardless of controller order');
    assert.ok(rs.includes('$2 == "name=resourced_cgroup"'), 'matches Tizen 9 name=resourced_cgroup controller');

    // 3. oomProtectScript(): idempotent runtime_exclude check (including parent appinfo for child selfPid and numeric > 0 guard),
    //    busctl --timeout=3 -> dbus-send --print-reply fallback, fast kernel writes before D-Bus,
    //    no 200-fork /proc/[0-9]* loop, resourced & memory cgroups, unconditional oom_score_adj with safe numeric check
    const oom = qw.oomProtectScript(16081);
    assert.ok(oom.includes('runtime_exclude'), 'checks runtime_exclude to avoid refcount leak across reconnects');
    assert.ok(oom.includes('[ "$re" -gt 0 ] && already=1'), 'uses numeric > 0 guard on runtime_exclude');
    assert.ok(oom.includes('if [ $own -eq 0 ] && [ "$x" = "$SELF" ] && [ -n "$PP" ]; then'), 'checks parent appinfo for child selfPid');
    assert.ok(oom.includes('if [ $already -eq 1 ]; then'), 'skips ProcExclude when already excluded');
    assert.ok(oom.includes('elif command -v busctl >/dev/null 2>&1 && busctl --timeout=3 call org.tizen.resourced /Org/Tizen/ResourceD/Process org.tizen.resourced.process ProcExclude si exclude "$x" >/dev/null 2>&1; then'),
        'uses bounded 3 s timeout on busctl');
    assert.ok(oom.includes('elif command -v dbus-send >/dev/null 2>&1 && dbus-send --system --print-reply --reply-timeout=3000 --dest=org.tizen.resourced /Org/Tizen/ResourceD/Process org.tizen.resourced.process.ProcExclude "string:exclude" "int32:$x" >/dev/null 2>&1; then'),
        'falls back to dbus-send with --print-reply even if busctl exists and fails');
    assert.ok(oom.indexOf('/sys/fs/cgroup/resourced/cgroup.procs') < oom.indexOf('busctl --timeout=3'),
        'applies fast kernel cgroup/oom writes before potentially blocking D-Bus call');
    assert.ok(oom.includes('/sys/fs/cgroup/memory/cgroup.procs'));
    assert.ok(oom.includes('case "$pp" in ""|0|1|*[!0-9]*) pp="";; esac'));
    assert.ok(oom.includes('ps -eo pid,comm 2>/dev/null | awk \'$2 == "vetrotvapp.svc" { print $1 }\''), 'uses single ps+awk fallback instead of /proc/[0-9]* loop');
    assert.ok(!oom.includes('for p in /proc/[0-9]*'), 'must not fork per-PID in /proc/[0-9]*');
    assert.ok(oom.includes('if [ -w "/proc/$x/oom_score_adj" ]; then'), 'attempts oom_score_adj regardless of ProcExclude outcome');
    assert.ok(oom.includes('case "${cur#-}" in ""|*[!0-9]*) ;; *) [ "$cur" -gt -500 ] && echo -500 > "/proc/$x/oom_score_adj" 2>/dev/null;; esac'),
        'uses strict POSIX numeric guard for signed integers');

    // 4. vetroCpuScript(): process discovery (excluding --switch-source helper), sanitized restore (rejecting /service and /service/*),
    //    grep -q . instead of [ -s ] on cgroupfs, and root cgroup fallback if target write fails
    const cpuOn = qw.vetroCpuScript(16081, true);
    assert.ok(cpuOn.includes('ps -ww -eo pid,args'));
    assert.ok(cpuOn.includes('$1 == 16081'));
    assert.ok(cpuOn.includes('tvlauncher-dotnet\\.dll$/ && $0 !~ /--switch-source/'), 'ignores transient --switch-source helper');
    assert.ok(cpuOn.includes('SamsungTvRemoteInputAgent\\.dll'));
    assert.ok(cpuOn.includes('SamsungTvRootAgent\\.dll'));
    assert.ok(cpuOn.includes('vetro-tuner\\.dll'));
    const cpuOff = qw.vetroCpuScript(16081, false, {self: '/background', dock: '/default', input: '/service/sub', bad: '/;id', root: '/service'});
    assert.ok(cpuOff.includes('self) t="/sys/fs/cgroup/cpu/background/cgroup.procs" ;;'));
    assert.ok(cpuOff.includes('dock) t="/sys/fs/cgroup/cpu/default/cgroup.procs" ;;'));
    assert.ok(!cpuOff.includes(';id') && !cpuOff.includes('/service/cgroup.procs') && !cpuOff.includes('/service/sub'));
    assert.ok(!cpuOff.includes('[ -s /sys/fs/cgroup/cpu/'), 'must never use [ -s ] on cgroupfs virtual files (st_size == 0)');
    assert.ok(cpuOff.includes('grep -q . /sys/fs/cgroup/cpu/default/cgroup.procs 2>/dev/null'), 'uses grep -q . for cgroupfs occupancy check');
    assert.ok(cpuOff.includes('echo "$pid" > "$t" 2>/dev/null || echo "$pid" > "/sys/fs/cgroup/cpu/cgroup.procs" 2>/dev/null'),
        'falls back to root cpu cgroup if target write fails');

    // 4b. POSIX sh -n syntax check on generated shell scripts (when sh is available on PATH)
    const oomOff = qw.oomProtectScript(16081, false, {self: {adj: 300, mcg: '/Apps', rcg: '/Apps'}});
    assert.ok(oomOff.includes('ProcExclude si include "$x"'), 'undo calls ProcExclude si include');
    assert.ok(oomOff.includes('t_adj="300"'), 'undo restores captured oom_score_adj');
    assert.ok(oomOff.includes('/sys/fs/cgroup/memory/Apps/cgroup.procs'), 'undo restores memory cgroup');
    assert.ok(oomOff.includes('/sys/fs/cgroup/resourced/Apps/cgroup.procs'), 'undo restores resourced cgroup');
    for (const [name, script] of [['readScript', rs], ['oomProtectScript(on)', oom], ['oomProtectScript(off)', oomOff], ['vetroCpuScript(on)', cpuOn], ['vetroCpuScript(off)', cpuOff]]) {
        const chk = cp.spawnSync('sh', ['-n'], {input: script, encoding: 'utf8'});
        if (!chk.error) assert.equal(chk.status, 0, name + ' failed sh -n: ' + chk.stderr);
    }

    // 5. Unavailable TV: enable rejects 409; stale saved vetrocpu:true can still be cleanly cleared by disabling
    let t = tv({cpuAvail: false}), io = store();
    let w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    assert.equal((await w.read()).wins.vetrocpu.status, 'unavailable');
    await assert.rejects(w.apply('vetrocpu', true), e => e.statusCode === 409 && /Not on this TV/.test(e.message));
    await assert.rejects(w.apply('vetrocpu', false), e => e.statusCode === 409 && /Not on this TV/.test(e.message));
    io = store({vetrocpu: true, vetrocpuPrev: {self: '/background'}});
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    const cleared = await w.apply('vetrocpu', false);
    assert.equal(cleared.status, 'unavailable');
    assert.equal(io.data.vetrocpu, false);
    assert.deepEqual(io.data.vetrocpuPrev, {});

    // 6. On -> captures vetrocpuPrev, moves all to /service; Off failure preserves state; Off success verifies inService === 0 then clears
    t = tv(); io = store();
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve(), cpuRetryMs: 0});
    assert.equal((await w.read()).wins.vetrocpu.status, 'off');
    let r = await w.apply('vetrocpu', true);
    assert.equal(r.status, 'on');
    assert.equal(r.inService, 4);
    assert.equal(r.total, 4);
    assert.deepEqual(io.data.vetrocpuPrev, {self: '/background', root: '/', dock: '/default', input: '/default'});
    assert.deepEqual(t.s.cgroups, {self: '/service', root: '/service', dock: '/service', input: '/service'});

    // Partial state when a new process appears outside /service
    t.s.cgroups.tuner = '/default';
    assert.equal((await w.read()).wins.vetrocpu.status, 'partial');
    // ensureVetroCpu() immediately moves newly started processes into /service
    assert.equal(await w.ensureVetroCpu(), true);
    assert.equal(t.s.cgroups.tuner, '/service');
    assert.equal((await w.read()).wins.vetrocpu.status, 'on');
    delete t.s.cgroups.tuner;

    // Failed Off: processes remain in /service -> must reject AND preserve vetrocpu:true + vetrocpuPrev for retry
    t.s.failMoveOff = true;
    await assert.rejects(w.apply('vetrocpu', false), /did not move Vetro processes out/);
    assert.equal(io.data.vetrocpu, true, 'keeps vetrocpu=true when turn-off readback sees processes still in /service');
    assert.deepEqual(io.data.vetrocpuPrev, {self: '/background', root: '/', dock: '/default', input: '/default'}, 'preserves vetrocpuPrev for retry');
    t.s.failMoveOff = false;

    // Failed Off (unavailable readback): must also reject AND preserve vetrocpu:true + vetrocpuPrev
    t.s.unavailableAfterOff = true;
    await assert.rejects(w.apply('vetrocpu', false), /did not move Vetro processes out/);
    assert.equal(io.data.vetrocpu, true, 'keeps vetrocpu=true when turn-off readback is unavailable');
    assert.deepEqual(io.data.vetrocpuPrev, {self: '/background', root: '/', dock: '/default', input: '/default'});
    t.s.unavailableAfterOff = false;
    t.s.cpuAvail = true;

    // Successful Off: restores exact previous cgroups, verifies inService === 0, clears vetrocpu & vetrocpuPrev
    r = await w.apply('vetrocpu', false);
    assert.equal(r.status, 'off');
    assert.equal(r.inService, 0);
    assert.equal(io.data.vetrocpu, false);
    assert.deepEqual(io.data.vetrocpuPrev, {});
    assert.deepEqual(t.s.cgroups, {self: '/background', root: '/', dock: '/default', input: '/default'});
    assert.equal((await w.read()).wins.vetrocpu.status, 'off');

    // Repeated Off when already off is an idempotent no-op (never rewrites cgroups)
    const cpuMutBefore = t.s.calls.filter(c => c.includes('case "$role" in')).length;
    const cpuOffAgain = await w.apply('vetrocpu', false);
    assert.equal(cpuOffAgain.changed, false);
    assert.equal(cpuOffAgain.status, 'off');
    assert.equal(t.s.calls.filter(c => c.includes('case "$role" in')).length, cpuMutBefore, 'already-off vetrocpu does not run vetroCpuScript');

    // ensureVetroCpu() is a zero-command no-op when vetrocpu is off
    const callsBefore = t.s.calls.length;
    assert.equal(await w.ensureVetroCpu(), false);
    assert.equal(t.s.calls.length, callsBefore, 'no root command executed when vetrocpu is off');

    // 7. Failure to move any process (including command timeout/error) leaves vetrocpu false; partial move saves vetrocpu:true + prev
    t = tv({throwMoveOn: true}); io = store();
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    await assert.rejects(w.apply('vetrocpu', true));
    assert.equal(io.data, null, 'timeout/error during enable must not persist phantom vetrocpu=true');

    t = tv({failMoveOn: true}); io = store();
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    await assert.rejects(w.apply('vetrocpu', true), /did not move Vetro processes/);
    assert.equal(io.data, null, 'zero processes moved must not persist vetrocpu=true');

    t = tv({partialMoveOn: true}); io = store();
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    await assert.rejects(w.apply('vetrocpu', true), /Not every Vetro process moved/);
    assert.equal(io.data.vetrocpu, true);
    assert.equal(io.data.vetrocpuPrev.self, '/background');

    // 8. vetrooom is opt-in (off by default): onAgent(true) skips protectVetro when off; apply('vetrooom', true/false) captures and restores; onAgent(false) cancels pending retry
    t = tv(); io = store();
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve(), cpuRetryMs: 0, bootId: () => 'b1', skipAmbient: true});
    const protOff = await w.onAgent(true);
    assert.deepEqual(protOff, {ok: true, skipped: true, excluded: 0, total: 0}, 'vetrooom off by default: onAgent(true) does not touch resourced/oom_score_adj');
    assert.equal(t.s.calls.length, 0, 'zero commands executed when both vetrooom and vetrocpu are off');
    assert.deepEqual(await w.boot(null), [], 'boot() does nothing when vetrocpu and vetrooom are off');

    // Enabling vetrooom captures previous oom_score_adj, cgroups & excluded flags, applies protection, and disabling restores them cleanly
    assert.equal((await w.read()).wins.vetrooom.status, 'off');
    const oomOnRes = await w.apply('vetrooom', true);
    assert.equal(oomOnRes.status, 'on');
    assert.equal(oomOnRes.protected, 2);
    assert.equal(io.data.vetrooom, true);
    assert.deepEqual(io.data.vetrooomPrev, {
        self: {adj: 300, mcg: '/Apps', rcg: '/Apps', excluded: false},
        wrt: {adj: 300, mcg: '/Apps', rcg: '/Apps', excluded: false}
    });
    assert.equal(t.s.oom.self.adj, -500);
    assert.equal(t.s.oom.wrt.excluded, true);
    const oomOffRes = await w.apply('vetrooom', false);
    assert.equal(oomOffRes.status, 'off');
    assert.equal(io.data.vetrooom, false);
    assert.deepEqual(io.data.vetrooomPrev, {});
    assert.equal(t.s.oom.self.adj, 300);
    assert.equal(t.s.oom.self.mcg, '/Apps');
    assert.equal(t.s.oom.self.rcg, '/Apps');
    assert.equal(t.s.oom.wrt.excluded, false);

    // 8b. Realistic Tizen 9 (S90C) OOM state: self already -1000 & excluded=true, wrt 300 (kernel-clamped) in /Apps & excluded=true, svc -500 & excluded=false
    //     ON MUST succeed (wrt moves to / and svc gets excluded=true even when kernel keeps wrt adj=300);
    //     OFF MUST succeed even though self stays protected=1, MUST preserve Samsung's wrt excluded=true and svc adj=-500, and MUST restore wrt to /Apps
    t = tv({
        oom: {
            self: {adj: -1000, mcg: '/', rcg: '/', excluded: true},
            wrt: {adj: 300, adjLocked: true, mcg: '/', rcg: '/Apps', excluded: true},
            svc: {adj: -500, mcg: '/', rcg: '/', excluded: false}
        }
    });
    io = store();
    w = new qw.Wins(t.execute, {fs: io, pid: 3260, sleep: () => Promise.resolve()});
    assert.equal((await w.read()).wins.vetrooom.protected, 1);
    const t9On = await w.apply('vetrooom', true);
    assert.equal(t9On.status, 'on');
    assert.equal(t9On.protected, 3);
    assert.equal(t.s.oom.self.adj, -1000);
    assert.equal(t.s.oom.wrt.adj, 300, 'Tizen 9 kernel ignores negative oom_score_adj writes on wrt-service');
    assert.equal(t.s.oom.wrt.rcg, '/');
    assert.equal(t.s.oom.svc.excluded, true);
    // Failed OFF keeps vetrooom=true and vetrooomPrev intact for retry
    t.s.failOomOff = true;
    await assert.rejects(w.apply('vetrooom', false), /did not restore OOM protection/);
    assert.equal(io.data.vetrooom, true);
    assert.equal(io.data.vetrooomPrev.wrt.rcg, '/Apps');
    t.s.failOomOff = false;
    // Successful OFF restores exact original state without clobbering Samsung firmware defaults
    const t9Off = await w.apply('vetrooom', false);
    assert.equal(t9Off.status, 'off');
    assert.equal(t9Off.protected, 1, 'self naturally stays at -1000 + excluded=true');
    assert.equal(io.data.vetrooom, false);
    assert.deepEqual(io.data.vetrooomPrev, {});
    assert.equal(t.s.oom.self.adj, -1000);
    assert.equal(t.s.oom.wrt.adj, 300);
    assert.equal(t.s.oom.wrt.rcg, '/Apps');
    assert.equal(t.s.oom.wrt.excluded, true, 'preserves Samsung pre-existing wrt-service runtime_exclude');
    assert.equal(t.s.oom.svc.adj, -500, 'never clobbers pre-existing -500 adj to 0');
    assert.equal(t.s.oom.svc.excluded, false, 'calls ProcExclude include on svc which Vetro excluded');
    // Repeated OFF when already off (or stock TV where vetrooom was never enabled) is an idempotent no-op and never touches Samsung defaults
    const oomMutBefore = t.s.calls.filter(c => c.includes('echo "OOM|')).length;
    const t9OffAgain = await w.apply('vetrooom', false);
    assert.equal(t9OffAgain.changed, false);
    assert.equal(t9OffAgain.status, 'off');
    assert.equal(t9OffAgain.protected, 1);
    assert.equal(t.s.calls.filter(c => c.includes('echo "OOM|')).length, oomMutBefore, 'already-off vetrooom never invokes oomProtectScript');
    assert.equal(t.s.oom.wrt.excluded, true, 'repeated OFF still preserves Samsung factory wrt runtime_exclude');
    assert.equal(t.s.oom.svc.adj, -500, 'repeated OFF still preserves Samsung factory svc oom_score_adj');

    io = store({vetrocpu: true, vetrocpuPrev: {self: '/background'}, vetrooom: true});
    t = tv();
    let sleeps = 0;
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: async () => { sleeps++; }, cpuRetryMs: 5000, bootId: () => 'b2', skipAmbient: true});
    const protOn = await w.onAgent(true);
    assert.deepEqual(protOn, {ok: true, excluded: 2, total: 2}, 'onAgent(true) runs protectVetro when vetrooom is opted in');
    assert.equal(sleeps, 1, 'delayed retry ran once for SamsungTvRemoteInputAgent');
    assert.deepEqual(t.s.cgroups, {self: '/service', root: '/service', dock: '/service', input: '/service'});

    // onAgent(false) cancels pending delayed retry (e.g. TV enters standby before retry timer fires)
    t = tv();
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: async () => { await w.onAgent(false); }, cpuRetryMs: 5000});
    await w.onAgent(true);
    const serviceMoves = t.s.calls.filter(c => c.includes(qw.VETRO_CPU_SERVICE) && !c.includes('echo "AU|')).length;
    assert.equal(serviceMoves, 1, 'pending delayed retry cancelled by onAgent(false)');

    // boot() re-applies vetrocpu when chosen, even after bootFirmware/bootTelemetry mask passes reset cgroups
    t = tv();
    io = store({vetrocpu: true, vetrocpuPrev: {self: '/background'}, firmware: true, telemetry: true});
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve(), bootId: () => 'b3', skipAmbient: true});
    const did = await w.boot(null);
    assert.ok(did.includes('vetrocpu'));
    assert.deepEqual(t.s.cgroups, {self: '/service', root: '/service', dock: '/service', input: '/service'});

    // 9. Toggling telemetry/firmware/maskWin re-asserts vetrocpu when on, and skips when vetrocpu is off
    t = tv({cgroups: {self: '/service', root: '/service', dock: '/service', input: '/service'}});
    io = store({vetrocpu: true, vetrocpuPrev: {self: '/background'}});
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    await w.telemetry(false);
    assert.deepEqual(t.s.cgroups, {self: '/service', root: '/service', dock: '/service', input: '/service'}, 'telemetry() restores /service after daemon-reload');

    t = tv({cgroups: {self: '/background', root: '/', dock: '/default', input: '/default'}});
    io = store({vetrocpu: false});
    w = new qw.Wins(t.execute, {fs: io, pid: 16081, sleep: () => Promise.resolve()});
    const cpuCallsBefore = t.s.calls.filter(c => c.includes(qw.VETRO_CPU_SERVICE) && !c.includes('echo "AU|')).length;
    await w.telemetry(false);
    const cpuCallsAfter = t.s.calls.filter(c => c.includes(qw.VETRO_CPU_SERVICE) && !c.includes('echo "AU|')).length;
    assert.equal(cpuCallsAfter, cpuCallsBefore, 'telemetry() does not invoke vetroCpuScript when vetrocpu is off');

    console.log('PASS quick-wins vetro resources: OOM protection, cpu/service toggle, restore, ensureVetroCpu, onAgent, and boot');
})().catch(e => { console.error(e); process.exit(1); });
