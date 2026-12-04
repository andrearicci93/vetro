'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { AppReinstall, parseWasCatalog, parseBackupSql, pickCapturedPackage } = require('../service/app-reinstall.js');

const hex = s => Buffer.from(s, 'utf8').toString('hex');
const decodeWrap = cmd => {
  const m = /^echo (\S+) \| base64 -d \| sh$/.exec(cmd);
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : cmd;
};

(async () => {
  // 1. Catalog parser: hex decoding (with | and \n in title), packgeId typo, requires[], web tizenId vs reverse-DNS
  const r15 = JSON.stringify({
    rsp: {
      apps: [
        {
          id: '3201711015089',
          tizenId: 'com.samsung.tv.csfs',
          packageId: 'com.samsung.tv.csfs',
          title: 'Smart|Hub\nApp',
          version: '3.5',
          requires: [{ id: '3202410037302', version: '1.3', packgeId: 'com.samsung.tv.coba.homeversion' }]
        },
        { id: '3201907018807', tizenId: 'MCmYXNxgcu.DisneyPlus', title: 'Disney+' },
        { id: '3202006020920', tizenId: 'com.samsung.tv.music-flex', title: 'Music Flex' },
        { id: '9999999999999', packageId: 'vetrotvapp', title: 'Vetro' }
      ]
    }
  });
  const catOut = [
    ['W', hex('3201801015606'), hex('com.samsung.tv.mybixby'), hex('com.samsung.tv.mybixby'), hex('My|Bixby\nUI')].join('|'),
    ['C', 'RESERVED_15', hex(r15)].join('|'),
    ['C', 'RESERVED_11', hex('20252100002:25emanual2,20242100002:23emanual2')].join('|')
  ].join('\n');
  const cat = parseWasCatalog(catOut);
  assert.equal(cat['com.samsung.tv.mybixby'].storeId, '3201801015606');
  assert.equal(cat['com.samsung.tv.mybixby'].title, 'My|Bixby\nUI');
  assert.equal(cat['com.samsung.tv.coba.homeversion'].storeId, '3202410037302', 'handles Samsung packgeId typo in requires[]');
  assert.equal(cat['MCmYXNxgcu'].storeId, '3201907018807', 'strips 10-char web app prefix only');
  assert.equal(cat['com.samsung.tv.music-flex'].storeId, '3202006020920', 'preserves full reverse-DNS id');
  assert.equal(cat['25emanual2'].storeId, '20252100002');
  assert.equal(cat.vetrotvapp, undefined, 'Vetro itself is excluded');

  // 2. Backup SQL parser (home-cleanup widgetinfo-*.sql)
  const bak = parseBackupSql('widgetinfo-com.samsung.tv.bixby-prov.sql',
    "INSERT INTO widgetinfo VALUES('3202009021817',0,0,0,0,0,0,0,0,0,'com.samsung.tv.bixby-prov','tpk','Bixby Prov');");
  assert.deepEqual(bak, { packageId: 'com.samsung.tv.bixby-prov', storeId: '3202009021817', title: 'Bixby Prov', source: 'backup-sql' });

  // 3. Capture picker: prefers non-.bak, falls back to .tpk.bak/.wgt.bak, ignores icons and non-ZIP
  assert.equal(pickCapturedPackage([
    'CAP:/cap/10_3202208028184.icons.img|49152|68737173',
    'CAP:/cap/11_3202208028184.tpk.bak|14971880|504b0304'
  ]).path, '/cap/11_3202208028184.tpk.bak', 'falls back to .tpk.bak when rename unlinked fast');
  assert.equal(pickCapturedPackage([
    'CAP:/cap/11_320.tpk.bak|500|504b0304',
    'CAP:/cap/12_320.tpk|400|504b0304'
  ]).path, '/cap/12_320.tpk', 'prefers non-.bak when both exist');

  // Setup temp workspace simulating appDir/native/WasStore.dll + share store
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-reinstall-test-'));
  const appDir = path.join(tmp, 'app');
  const nativeDir = path.join(appDir, 'native');
  const backupDir = path.join(tmp, 'backups');
  const storePath = path.join(tmp, 'vetro-removed-apps.json');
  fs.mkdirSync(nativeDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  try {
    // 4. Probe fail-closed when helper missing or disconnected
    const noDll = new AppReinstall({ appDir, storePath, backupDir, execute: async () => ({ exit_code: 0, stdout: '' }) });
    assert.deepEqual(await noDll.probe(true), { supported: false, reason: 'helper-missing', structSize: 0, supportedSizes: [132] });

    fs.writeFileSync(path.join(nativeDir, 'WasStore.dll'), 'dummy');
    const noRoot = new AppReinstall({ appDir, storePath, backupDir, agentConnected: () => false, execute: async () => ({ exit_code: 0, stdout: '' }) });
    assert.deepEqual(await noRoot.probe(true), { supported: false, reason: 'no-root', structSize: 0, supportedSizes: [132] });

    // ABI mismatch fails closed
    let probeOutput = '{"supported":false,"reason":"abi-mismatch","structSize":140,"supportedSizes":[132]}';
    const abiBad = new AppReinstall({
      appDir, storePath, backupDir,
      execute: async cmd => {
        const sh = decodeWrap(cmd);
        if (/--unit=vetro-reinstall-probe/.test(sh)) return { exit_code: 0, stdout: 'LAUNCH_RC=0\n' };
        if (/is-active vetro-reinstall-probe/.test(sh)) return { exit_code: 0, stdout: 'ACT=inactive\n' + probeOutput + '\n' };
        return { exit_code: 0, stdout: '' };
      }
    });
    const badRes = await abiBad.probe(true);
    assert.equal(badRes.supported, false);
    assert.equal(badRes.reason, 'abi-mismatch');
    assert.equal(badRes.structSize, 140);

    // 5. Full working flow (Path A, Path B with .tpk.bak, package-mismatch, low-storage, keep-removed unlock)
    let installedPkgs = [];
    let krState = { packages: ['com.samsung.tv.ambient-sound'], storeIds: {}, calls: [] };
    const fakeKeepRemoved = {
      busy: null,
      read: () => ({ enabled: true, packages: krState.packages.slice(), storeIds: krState.storeIds }),
      list: () => krState.packages.slice(),
      change: (act, pkgs) => {
        krState.calls.push(act + ':' + pkgs.join(','));
        if (act === 'remove') krState.packages = krState.packages.filter(p => !pkgs.includes(p));
        if (act === 'add') pkgs.forEach(p => { if (!krState.packages.includes(p)) krState.packages.push(p); });
      },
      check: async () => { krState.calls.push('check'); return { source: { error: null } }; },
      sync: async () => { krState.calls.push('sync'); return { ok: true }; }
    };

    let scenario = 'pathB';
    let cleaned = false;
    let freeKb = 500000;
    const executedScripts = [];
    const svc = new AppReinstall({
      appDir, storePath, backupDir,
      keepRemoved: fakeKeepRemoved,
      pollIntervalMs: 1,
      installPollMs: 1,
      downloadTimeoutSec: 5,
      installTimeoutSec: 5,
      execute: async cmd => {
        const sh = decodeWrap(cmd);
        executedScripts.push(sh);
        assert.ok(!/\$\{[A-Za-z_]/.test(sh), 'never emit ${var} syntax inside root shell scripts: ' + sh);
        if (/--unit=vetro-reinstall-probe/.test(sh)) return { exit_code: 0, stdout: 'LAUNCH_RC=0\n' };
        if (/is-active vetro-reinstall-probe/.test(sh)) return { exit_code: 0, stdout: 'ACT=inactive\n{"supported":true,"reason":null,"structSize":132,"supportedSizes":[132]}\n' };
        if (/WASConfigTable/.test(sh)) return { exit_code: 0, stdout: catOut };
        if (/df -kP/.test(sh)) return { exit_code: 0, stdout: String(freeKb) + '\n' };
        if (/--unit=vetro-reinstall-was/.test(sh)) {
          if (scenario === 'pathA') installedPkgs.push('25emanual2');
          return { exit_code: 0, stdout: 'CAP_DIR=/opt/usr/home/owner/share/tmp/vetro-reinstall/12345\n' };
        }
        if (/is-active vetro-reinstall-was/.test(sh)) return { exit_code: 0, stdout: 'ACT=inactive\nCALL_RC|0\nEXIT|0\n' };
        if (/for f in .*\/\*; do/.test(sh)) {
          if (installedPkgs.includes('25emanual2')) return { exit_code: 0, stdout: 'PKG_ROW=25emanual2\n' };
          if (scenario === 'netFail') return { exit_code: 0, stdout: 'PKG_ROW=\n' };
          return { exit_code: 0, stdout: 'PKG_ROW=\nCAP:/cap/9_3202006020920.tpk.bak|987654|504b0304\n' };
        }
        if (/--inspect-pkg/.test(sh)) {
          if (scenario === 'mismatch') return { exit_code: 0, stdout: '{"ok":true,"type":"tpk","packageId":"com.wrong.pkg","version":"1.0"}\n' };
          return { exit_code: 0, stdout: '{"ok":true,"type":"tpk","packageId":"com.samsung.tv.music-flex","version":"2.0"}\n' };
        }
        if (/--unit=vetro-reinstall-inst/.test(sh)) {
          installedPkgs.push('com.samsung.tv.music-flex');
          return { exit_code: 0, stdout: '' };
        }
        if (/is-active vetro-reinstall-inst/.test(sh)) {
          return { exit_code: 0, stdout: 'ACT=inactive|ROW=' + (installedPkgs.includes('com.samsung.tv.music-flex') ? 'com.samsung.tv.music-flex' : '') + '\n' };
        }
        if (/rm -rf '?\/opt\/usr\/home\/owner\/share\/tmp\/vetro-reinstall/.test(sh)) cleaned = true;
        return { exit_code: 0, stdout: '' };
      }
    });

    // Learn & record removed only when recorded explicitly; skip user-installed sideloaded apps without a Store ID
    assert.equal(await svc.learn('nuvio.sideload.app', { packageId: 'nuvio.sideload.app', name: 'Nuvio TV', origin: 'installed', system: false, preload: false }), null);
    const preloadLearned = await svc.learn('com.samsung.tv.preload-only', { packageId: 'com.samsung.tv.preload-only', name: 'Preload Only', origin: 'preinstalled', system: false, preload: true });
    assert.ok(preloadLearned && preloadLearned.storeId === null);
    const learned = await svc.learn('com.samsung.tv.music-flex', { packageId: 'com.samsung.tv.music-flex', name: 'Music Flex' });
    assert.equal(learned.storeId, '3202006020920');
    svc.recordRemoved(learned);
    svc.recordRemoved({ packageId: 'com.sideload.custom', title: 'Custom App', storeId: null });

    const sum = await svc.summary([{ packageId: 'com.samsung.tv.mybixby' }]);
    assert.equal(sum.supported, true);
    assert.equal(sum.removed.length, 3, 'includes 2 recorded + 1 keep-removed entry');
    assert.equal(sum.removed.find(r => r.packageId === 'com.sideload.custom').canReinstall, false);
    assert.equal(sum.removed.find(r => r.packageId === 'com.samsung.tv.music-flex').canReinstall, true);
    assert.ok(sum.catalogMissing.some(c => c.packageId === '25emanual2'));
    assert.equal(sum.knownStorePackages['com.samsung.tv.mybixby'], true);

    // Reject protected Vetro app
    await assert.rejects(svc.start('vetrotvapp', { inventory: async () => ({ apps: [] }) }), e => e.code === 'invalid-package');

    // Low storage abort before background job
    freeKb = 1024;
    await assert.rejects(svc.start('com.samsung.tv.music-flex', { inventory: async () => ({ apps: [] }) }), e => e.code === 'low-storage');
    freeKb = 500000;

    // Path B success (including .tpk.bak capture)
    let busyHeld = false, installedHookCount = 0;
    const startB = await svc.start('com.samsung.tv.music-flex', {
      acquireBusy: () => { if (busyHeld) return false; busyHeld = true; return true; },
      releaseBusy: () => { busyHeld = false; },
      inventory: async () => ({ apps: installedPkgs.map(p => ({ packageId: p })) }),
      onInstalled: () => { installedHookCount++; }
    });
    assert.equal(startB.started, true);
    await svc._bgPromise;
    assert.equal(svc.status().job.ok, true);
    assert.equal(svc.status().job.method, 'pkgcmd');
    assert.equal(busyHeld, false, 'debloatBusy released');
    assert.equal(installedHookCount, 1);
    assert.equal(svc.readStore().items['com.samsung.tv.music-flex'], undefined, 'removed from history after reinstall');

    // Path A success (25emanual2 installed natively by webappservice)
    scenario = 'pathA';
    const startA = await svc.start('25emanual2', {
      acquireBusy: () => !busyHeld && (busyHeld = true),
      releaseBusy: () => { busyHeld = false; },
      inventory: async () => ({ apps: installedPkgs.map(p => ({ packageId: p })) }),
      onInstalled: () => { installedHookCount++; }
    });
    assert.equal(startA.started, true);
    await svc._bgPromise;
    assert.equal(svc.status().job.ok, true);
    assert.equal(svc.status().job.method, 'was');
    assert.equal(busyHeld, false);

    // Package mismatch aborts cleanly and cleans up
    installedPkgs = [];
    scenario = 'mismatch';
    cleaned = false;
    await svc.start('com.samsung.tv.music-flex', {
      acquireBusy: () => !busyHeld && (busyHeld = true),
      releaseBusy: () => { busyHeld = false; },
      inventory: async () => ({ apps: [] })
    });
    await svc._bgPromise;
    assert.equal(svc.status().job.ok, false);
    assert.equal(svc.status().job.code, 'package-mismatch');
    assert.equal(cleaned, true);
    assert.equal(busyHeld, false);

    // keep-removed is unlocked automatically before download if present, and restored on failure
    krState.packages.push('com.samsung.tv.music-flex');
    krState.calls = [];
    scenario = 'mismatch';
    await svc.start('com.samsung.tv.music-flex', {
      acquireBusy: () => !busyHeld && (busyHeld = true),
      releaseBusy: () => { busyHeld = false; },
      inventory: async () => ({ apps: [] })
    });
    await svc._bgPromise;
    assert.equal(svc.status().job.ok, false);
    assert.deepEqual(krState.calls, ['remove:com.samsung.tv.music-flex', 'check', 'add:com.samsung.tv.music-flex', 'sync'],
      'failed reinstall restores package to keep-removed');

    krState.calls = [];
    scenario = 'pathB';
    await svc.start('com.samsung.tv.music-flex', {
      acquireBusy: () => !busyHeld && (busyHeld = true),
      releaseBusy: () => { busyHeld = false; },
      inventory: async () => ({ apps: [] })
    });
    await svc._bgPromise;
    assert.deepEqual(krState.calls, ['remove:com.samsung.tv.music-flex', 'check']);

    // Security & cleanup assertions on generated shell scripts
    assert.ok(!executedScripts.some(s => /chmod\s+777/.test(s)), 'never uses chmod 777');
    assert.ok(!executedScripts.some(s => /for f in \$?\(find/.test(s)), 'never uses word-splitting for f in $(find ...)');
    assert.ok(executedScripts.some(s => s.includes('-print 2>/dev/null | while IFS= read -r f; do')), 'uses safe find -print | while IFS= read -r f');
    assert.ok(executedScripts.some(s => s.includes('/opt/share/webappservice/temp/.vetro-cap-')), 'cleanupTv always removes fallback .vetro-cap-* dir');
    assert.ok(require('../service/restore.js').ERASE_SCRIPT.includes('.vetro-cap-*'), 'ERASE_SCRIPT cleans .vetro-cap-* in WAS_TEMP');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 6. Dashboard UI checks: hides Reinstall when unsupported, shows Reinstall + exact 1-clause No Store ID hint when supported
  const html = require('../service/dashboard.js')();
  const nodes = {};
  const node = id => nodes[id] || (nodes[id] = { id, value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, dataset: {}, focus() {}, setAttribute() {}, querySelectorAll: () => [], querySelector: () => null, closest: () => null, addEventListener() {} });
  const doc = { getElementById: node, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, hidden: false };
  const sb = {
    document: doc, console, setTimeout() { return 1; }, clearTimeout() {}, setInterval() { return 1; }, clearInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    fetch: async url => {
      if (url.startsWith('/apps')) return { ok: true, json: async () => ({ apps: [] }) };
      if (url === '/status') return { ok: true, json: async () => ({ agent: { connected: true }, mode: 'root', app: { version: '0.7.3' } }) };
      if (url === '/keep-removed') return { ok: true, json: async () => ({ enabled: true, packages: ['com.custom.sideload'], last: null, history: [] }) };
      if (url === '/quick/uninstall') return { ok: true, json: async () => ({ items: [{ id: 'tvplus', label: 'Samsung TV Plus', appId: 'com.samsung.tv.tvplus', packages: [{ packageId: 'com.samsung.tv.tvplus' }, { packageId: 'com.samsung.tv.tvPlusDeeplinker' }] }] }) };
      if (url === '/reinstall') return { ok: true, json: async () => ({ supported: true, reason: null, structSize: 132, removed: [{ packageId: 'com.samsung.tv.music-flex', title: 'Music Flex', storeId: '3202006020920', canReinstall: true }, { packageId: 'com.custom.sideload', title: 'Custom App', storeId: null, canReinstall: false }], catalogMissing: [{ packageId: '25emanual2', title: 'e-Manual', storeId: '20252100002', canReinstall: true }], knownStorePackages: { 'com.samsung.tv.tvplus': true }, job: null }) };
      return { ok: true, json: async () => ({}) };
    }
  };
  vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sb);

  sb.quickData.keep = { enabled: true, packages: ['com.custom.sideload'], last: null, history: [] };
  sb.quickData.reinstall = { supported: false, reason: 'helper-missing', removed: [{ packageId: 'a', storeId: '1' }], catalogMissing: [{ packageId: 'b', storeId: '2' }], knownStorePackages: {}, job: null };
  sb.renderQuick();
  assert.ok(!/data-reinstall-pkg/.test(node('quickKeep').innerHTML), 'hides Reinstall UI when unsupported');
  assert.equal(sb.packageReinstallHint(['com.any']), '', 'no false warning when unsupported');

  sb.quickData.reinstall = { supported: true, reason: null, removed: [{ packageId: 'com.samsung.tv.music-flex', title: 'Music Flex', storeId: '3202006020920', canReinstall: true }, { packageId: 'com.custom.sideload', title: 'Custom App', storeId: null, canReinstall: false }], catalogMissing: [{ packageId: '25emanual2', title: 'e-Manual', storeId: '20252100002', canReinstall: true }], knownStorePackages: { 'com.samsung.tv.tvplus': true }, job: null };
  sb.renderQuick();
  assert.match(node('quickKeep').innerHTML, /data-reinstall-pkg="com\.samsung\.tv\.music-flex"/);
  assert.match(node('quickKeep').innerHTML, /Other missing Samsung apps \(1\)/);
  assert.match(node('quickKeep').innerHTML, /No Store ID/);
  assert.equal(sb.packageReinstallHint(['com.samsung.tv.tvplus']), ' You can reinstall it later from Removed apps.');
  const noStoreHint = sb.packageReinstallHint(['com.samsung.tv.tvplus', 'com.samsung.tv.tvPlusDeeplinker']);
  assert.equal(noStoreHint, ' No Store ID — cannot be restored in one click.', 'exact 1-clause warning when any package lacks Store ID');
  assert.ok(!/Disable/i.test(noStoreHint), 'never includes second Disable clause');

  console.log('PASS app-reinstall: catalog/backup parsers, capture priority, probe, Path A/B, security guards, and UI gating');
})().catch(e => { console.error(e); process.exit(1); });
