'use strict';
// Targeted tests for zero-overlap app/service optimizations:
// - SVC-08: direct Node /proc summary reads in system-monitor.js (0 root shells when storage cached + per-path EACCES fallback)
// - SVC-04: TTL cache eviction in system-monitor.js (streams & units) and menu-settings.js (catalog)
// - SVC-10: sqlite3 busy timeout + readable user-db guard in app-registry.js, and batched single sqlite3 invocation in home-cleanup.js
const assert = require('assert').strict;
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Monitor } = require('../service/system-monitor.js');
const { Catalog } = require('../service/menu-settings.js');
const registry = require('../service/app-registry.js');
const cleanup = require('../service/home-cleanup.js');
const loadService = require('./service-harness.cjs');

(async () => {
    // 1. SVC-08: direct Node /proc reads for scope=summary + per-path EACCES fallback
    {
        const procFiles = {
            '/proc/sys/kernel/random/boot_id': 'boot-direct-1\n',
            '/proc/stat': 'cpu 100 0 0 100 0 0 0 0\ncpu0 100 0 0 100 0 0 0 0\n',
            '/proc/meminfo': 'MemTotal: 2048000 kB\nMemAvailable: 1024000 kB\n',
            '/proc/net/dev': 'Inter-| Receive\n eth0: 500 0 0 0 0 0 0 0 200 0 0 0 0 0 0 0\n',
            '/proc/vmstat': 'pswpin 10\npswpout 5\npgmajfault 2\n',
            '/sys/block/zram0/mm_stat': '1000 500 600\n',
            '/sys/block/mmcblk0/stat': '1 0 100 0 1 0 200 0 0 50 0\n',
            '/sys/block/zram0/stat': '1 0 50 0 1 0 60 0 0 10 0\n',
            '/proc/uptime': '1234.5 500.0\n'
        };
        const execCmds = [];
        let denyMmc = false;
        const fakeFs = {
            readFileSync(p) {
                if (denyMmc && p === '/sys/block/mmcblk0/stat') { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; }
                if (Object.prototype.hasOwnProperty.call(procFiles, p)) return procFiles[p];
                const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e;
            }
        };
        const m = new Monitor(async cmd => {
            execCmds.push(cmd);
            let out = '';
            if (cmd.includes('df -k')) out += '__DISK__\n/dev/opt 1000 400 600 40% /opt\n';
            if (cmd.includes('mmcblk0')) out += '__BLOCK__\nmmcblk0 1 0 120 0 1 0 220 0 0 60 0\n';
            return { exit_code: 0, stdout: out };
        }, { directProc: true, fs: fakeFs });

        const s1 = await m.snapshot('summary');
        assert.equal(s1.scope, 'summary');
        assert.equal(s1.bootId, 'boot-direct-1');
        assert.equal(s1.storage.usedPercent, 40);
        assert.equal(execCmds.length, 1, 'first summary runs only df -k /opt for storage');
        assert.ok(!execCmds[0].includes('/proc/stat'), 'first summary reads /proc directly in Node');

        const s2 = await m.snapshot('summary', true);
        assert.equal(execCmds.length, 1, 'cached storage summary runs 0 root-agent commands');
        assert.equal(s2.memory.totalBytes, 2048000 * 1024);

        denyMmc = true;
        const s3 = await m.snapshot('summary', true);
        assert.equal(execCmds.length, 2, 'per-path EACCES falls back only for denied path');
        assert.ok(execCmds[1].includes('mmcblk0') && !execCmds[1].includes('/proc/stat'));
        assert.ok(s3.io.mmcblk0 && s3.io.zram0);

        const zramCmds = [];
        const zramFs = {
            readFileSync(p) {
                if (p === '/sys/block/zram0/mm_stat') { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; }
                return fakeFs.readFileSync(p);
            }
        };
        const mz = new Monitor(async cmd => {
            zramCmds.push(cmd);
            return { exit_code: 0, stdout: cmd.includes('df -k') ? '__DISK__\n/dev/opt 1000 400 600 40% /opt\n' : '__ZRAM__\n' };
        }, { directProc: true, fs: zramFs });
        await mz.snapshot('summary');
        const sz2 = await mz.snapshot('summary', true);
        assert.equal(zramCmds.length, 2);
        assert.ok(zramCmds[1].includes('/sys/block/zram0/mm_stat 2>/dev/null || true'));
        assert.equal(sz2.zram, null);
    }

    // 2. SVC-04: menu-settings & system-monitor TTL cache eviction
    {
        const timeouts = [];
        const realSetTimeout = global.setTimeout, realClearTimeout = global.clearTimeout;
        global.setTimeout = (fn, ms) => { const t = { fn, ms, cleared: false, unref() {} }; timeouts.push(t); return t; };
        global.clearTimeout = t => { if (t) t.cleared = true; };
        try {
            const cat = new Catalog(() => Promise.resolve({ exit_code: 0, stdout: JSON.stringify({ menuitems: { a: { data: { key: 'db/x', provider: 'vconf-dataprovider' } } }, menutree: {} }) }));
            await cat.load();
            assert.ok(cat.cache);
            const evict = timeouts.filter(t => !t.cleared && t.ms === 5 * 60 * 1000).pop();
            assert.ok(evict, 'menu-settings arms 5 min eviction timer');
            evict.fn();
            assert.equal(cat.cache, null, 'menu-settings evicts cache after TTL');

            const mon = new Monitor(cmd => {
                if (cmd.includes('systemctl list-units')) return Promise.resolve({ exit_code: 0, stdout: 'a.service loaded active running Test\n' });
                if (cmd.includes('AGE|')) return Promise.resolve({ exit_code: 0, stdout: 'AGE|1\na.service enabled\n' });
                return Promise.resolve({ exit_code: 0, stdout: '__BOOT__\nb1\n__CPU__\ncpu 10 0 10 80 0 0 0 0\n__MEM__\nMemTotal: 1000 kB\n__NET__\n__VM__\n__ZRAM__\n__BLOCK__\n__UPTIME__\n100\n__APPS__\n__PAGE__\n4096\n__PROC__\n1 (init) S 0 1 1 0 -1 4194560 0 0 0 0 1 1 0 0 20 0 1 0 1 1000 10\n' });
            });
            await mon.snapshot('full');
            assert.ok(mon.streams.full.cached && mon.streams.full.previous);
            const snapEvict = timeouts.filter(t => !t.cleared && t.ms === 65000).pop();
            assert.ok(snapEvict);
            snapEvict.fn();
            assert.equal(mon.streams.full.cached, null);
            assert.equal(mon.streams.full.previous, null);

            await mon.startup();
            assert.ok(mon.units);
            const unitEvict = timeouts.filter(t => !t.cleared && t.ms === 65000).pop();
            assert.ok(unitEvict);
            unitEvict.fn();
            assert.equal(mon.units, null);
        } finally {
            global.setTimeout = realSetTimeout;
            global.clearTimeout = realClearTimeout;
        }
    }

    // 3. SVC-10: app-registry sqlite3 timeout + user-db readable guard, and home-cleanup batched leftovers() sqlite3 query
    {
        const regCmds = [];
        await registry.one(async cmd => {
            regCmds.push(cmd);
            return { exit_code: 0, stdout: '\n__VETRO_USER__\n' };
        }, 'com.example.app');
        assert.equal(regCmds.length, 1);
        assert.ok(regCmds[0].includes('sqlite3 -readonly -cmd ".timeout 5000" /opt/dbspace/.pkgmgr_parser.db'), 'app-registry sets busy timeout');
        assert.ok(regCmds[0].includes('[ -r "$u" ] && sqlite3 -readonly -cmd ".timeout 5000" "$u"'), 'app-registry gates optional user db on readability');

        // Verify home-cleanup orphans() uses a single batched sqlite3 invocation (ATTACH $PKG + UNION) instead of 2*N+1 spawns
        let orphansScript = '';
        const resOrph = await cleanup.orphans(async cmd => {
            const b64 = /^echo (\S+) \| base64 -d \| sh$/.exec(cmd);
            if (b64) orphansScript = Buffer.from(b64[1], 'base64').toString();
            return { exit_code: 0, stdout: 'REGISTRY 6\nORPHAN 3201901017640\n' };
        }, {});
        assert.ok(orphansScript.includes('sqlite3 -bail -readonly -cmd ".timeout 5000"'), 'home-cleanup orphans batches with busy timeout');
        assert.ok(orphansScript.includes('UNION SELECT app_id FROM p.package_app_info'), 'home-cleanup orphans joins both DBs in one sqlite3 call');
        assert.deepEqual(resOrph.orphans, ['3201901017640']);

        // Run real sqlite3 + POSIX sh smoke check when available (Linux CI)
        const hasSh = process.platform !== 'win32' && cp.spawnSync('sh', ['-c', 'true']).status === 0;
        const hasSql = cp.spawnSync('sqlite3', ['-version']).status === 0;
        if (hasSh && hasSql) {
            const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-svc10-'));
            try {
                const was = path.join(tmp, 'was.db'), pkg = path.join(tmp, 'pkg.db'), home = path.join(tmp, 'csfs'), icons = path.join(tmp, 'icons');
                [home, icons].forEach(d => fs.mkdirSync(d));
                const runSql = (db, q) => { const r = cp.spawnSync('sqlite3', [db, q], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
                runSql(was, "CREATE TABLE widgetinfo(id TEXT PRIMARY KEY, title TEXT, tizen_id TEXT, pkgname TEXT, install_state INT); INSERT INTO widgetinfo VALUES('111299001912','YouTube','9Ur5IzDKqV.TizenYouTube','9Ur5IzDKqV',3),('k1','A','a.a','a',3),('k2','B','b.b','b',3),('k3','C','c.c','c',3),('k4','D','d.d','d',3);");
                runSql(pkg, "CREATE TABLE package_app_info(app_id TEXT, package TEXT); INSERT INTO package_app_info VALUES('9Ur5IzDKqV.TizenYouTube','9Ur5IzDKqV');");
                fs.writeFileSync(path.join(home, '.appLayerCache.1'), '1395\nd/webapp@111299001912\nd/webapp@3201901017640\nEOFCOBA\n');
                const execClean = async cmd => {
                    const b64 = /^echo (\S+) \| base64 -d \| sh$/.exec(cmd);
                    const r = cp.spawnSync('sh', ['-c', Buffer.from(b64[1], 'base64').toString()], { encoding: 'utf8' });
                    return { exit_code: r.status, stdout: r.stdout, stderr: r.stderr, timed_out: false };
                };
                const res = await cleanup.orphans(execClean, { homeDirs: [home], wasDb: was, pkgDb: pkg, iconRoot: icons });
                assert.deepEqual(res.orphans, ['3201901017640']);
            } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
        }
    }

    // 4. Verify app/service/main.js enables directProc on its live SystemMonitor instance
    {
        const svc = loadService(path.resolve(__dirname, '..'), {
            dependencies: {
                './updater.js': { Updater: function () { this.pending = () => null; this.status = () => ({}); this.notePid = () => {}; }, packagePort: () => null },
                './platform.js': { start() {}, onAgent() {}, status: () => ({ agent: { connected: false }, timing: {} }), execute: () => Promise.resolve({ exit_code: 0, stdout: '' }) }
            },
            setInterval: () => ({ unref() {} }),
            setTimeout: () => ({ unref() {} })
        });
        assert.equal(svc.context.monitor.directProc, true, 'main.js constructs SystemMonitor with directProc: true');
    }

    console.log('PASS service-proc-sqlite-caches: direct /proc summary, main.js wiring, TTL cache eviction, and sqlite3 batching/timeout');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
