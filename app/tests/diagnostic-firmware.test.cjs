'use strict';
// The firmware section of the diagnostic export: the script the service sends to the TV, run by a real shell against fake vconftool,
// busctl and readlink, and what the report keeps of it. Plus the tuner's log lines and the launcher's new event shapes.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const {execFileSync} = require('child_process');
const report = require('../service/diagnostic-report.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-fwdiag-'));
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
// A Tizen 9 TV booted into tv-viewer with Samsung's Home picture still set, sound on optical, the guides cleared by the boot.
const vconf = {
    'db/appfw/is_root_cold_boot': '1 (Int32)', 'db/appfw/home_appid': 'com.samsung.tv.csfs (String)', 'db/menu/smart_hub/ontvsetting/auto_start': '0 (Int32)',
    'db/menu/app_booting': '0 (Int32)', 'memory/volt/firstscreen_state': '1 (Int32)', 'memory/eden/show_status': 'none (String)',
    'memory/appfw/current_fullscreen_appid': 'org.tizen.netflix-app (String)', 'memory/avoc/home_shown': '1 (Int32)',
    'file/private/sound/feature/SpeakerSelection': '1 (Int32)', 'memory/pm/state': '1 (Int32)', 'db/menu/system/auto_protection_time': '2 (Int32)',
    'memory/volume-app/key_guide_status': '0 (Bool)', 'memory/tv-viewer/key_guide_status': '1 (Bool)', 'db/btapp/oob_status': '5 (Int32)',
    'db/menu/settings_menu_guide': '1 (Bool)', 'memory/tv-viewer/ext_volume': '-1 (Int32)', 'db/mbr/activityindex': '0 (Int32)',
    'memory/org.tizen.bt-settings-external-controller/ext_bt_spp_spdif_status': '0 (Int32)',
    // Escaped for the fake's echo "...": the real vconftool prints the JSON as it is.
    'db/mbr-daemon/mbr-activity': '[{\\"ActivityName\\":\\"Soundbar\\",\\"BrandName\\":\\"Acme\\",\\"AudioSource\\":3,\\"SendIRType\\":\\"4\\",\\"DeviceType\\":1,\\"ActivityMode\\":0}] (String)'
};
fs.writeFileSync(path.join(bin, 'vconftool'), '#!/bin/sh\ncase "$2" in\n' +
    Object.keys(vconf).map(k => '  ' + k + ') echo "' + k + ', value = ' + vconf[k] + '";;').join('\n') + '\n  *) exit 1;;\nesac\n', {mode: 0o755});
fs.writeFileSync(path.join(bin, 'busctl'), '#!/bin/sh\necho "ii 327705 0"\n', {mode: 0o755});
fs.writeFileSync(path.join(bin, 'readlink'), '#!/bin/sh\necho /usr/share/dotnet/shared/Microsoft.NETCore.App/6.0.9/\n', {mode: 0o755});
fs.writeFileSync(path.join(bin, 'dotnet'), '#!/bin/sh\ncase "$1:$2" in\n  */TvState.dll:--otn-support) echo 0;;\n  *) exit 1;;\nesac\n', {mode: 0o755});

// A TV with the compositor's blur: Tizen 9 style files (EFL 1.25.1, the blur client library, enlightenment with its blur strings), under a fake /usr.
const fx = path.join(dir, 'usr');
fs.mkdirSync(path.join(fx, 'lib'), {recursive: true}); fs.mkdirSync(path.join(fx, 'bin'));
fs.writeFileSync(path.join(fx, 'lib', 'libecore_wl2.so.1.25.1'), 'xx ecore_wl2_window_behind_blur_set yy ecore_wl2_window_background_blur_set zz');
fs.symlinkSync('libecore_wl2.so.1.25.1', path.join(fx, 'lib', 'libecore_wl2.so.1'));
fs.writeFileSync(path.join(fx, 'lib', 'libelementary.so.1'), 'elm_win_wl_window_get');
fs.writeFileSync(path.join(fx, 'lib', 'libwtz-blur-client.so.0.0.0'), 'client'); fs.symlinkSync('libwtz-blur-client.so.0.0.0', path.join(fx, 'lib', 'libwtz-blur-client.so.0'));
fs.writeFileSync(path.join(fx, 'lib', 'libwtz-blur-server.so.0.0.0'), 'server');
fs.writeFileSync(path.join(fx, 'bin', 'enlightenment'), 'wtz_blur_manager E_Blur_Rectangle:%p Create Blur Video Capture Start');
fs.writeFileSync(path.join(bin, 'sha256sum'), '#!/bin/sh\nshasum -a 256 "$@"\n', {mode: 0o755});
const service = require('./service-harness.cjs')(path.resolve(__dirname, '..'));
vm.runInContext(`
state={settings:{model:'Q65D'}};
inventory=function(){return Promise.resolve({apps:[]});};
tvSettings.read=function(){return Promise.resolve({items:[]});};
tvSettings.readNetwork=function(){return Promise.resolve({services:[]});};
menuSettings.load=function(){return Promise.resolve({items:[]});};
monitor.snapshot=function(){return Promise.resolve({processes:[]});};
monitor.startup=function(){return Promise.resolve([]);};
dnsFilter.status=function(){return Promise.resolve({enabled:false});};
privacy.read=function(){return Promise.resolve({});};
`, service.context);
service.context.agentExecute = function (command) {
    const m = /^echo (\S+) \| base64 -d \| sh$/.exec(command);
    if (!m) return Promise.reject(Error('not in this test'));
    const script = Buffer.from(m[1], 'base64').toString();
    if (script.indexOf('rootApp|') < 0) return Promise.reject(Error('not in this test'));
    assert.match(script, /DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 \/usr\/bin\/dotnet '[^']*TvState\.dll' --otn-support/);
    return Promise.resolve({exit_code: 0, stdout: execFileSync('/bin/sh', ['-c', script.replace('/usr/bin/dotnet ', 'dotnet ').split('/usr/lib').join(fx + '/lib').split('/usr/bin/enlightenment').join(fx + '/bin/enlightenment')], {env: {PATH: bin + ':/usr/bin:/bin'}}).toString()});
};
function request() {
    return new Promise(resolve => {
        const res = {setHeader() {}, writeHead(code) { res.code = code; }, end: text => resolve(JSON.parse(text))};
        service.router({method: 'GET', url: '/diagnostics/download', headers: {}}, res);
    });
}

(async () => {
    try {
        const r = await request();
        const f = r.sections.firmware;
        assert.equal(f.status, 'ok', JSON.stringify(f));
        const d = f.data;
        assert.equal(d.rootApp, false, 'this Mac has no get_root_app');
        assert.equal(d.otnSupport, false, 'OTN Off remains distinguishable from an unavailable read');
        assert.equal(d.rootColdBoot, 1); assert.equal(d.homeApp, 'com.samsung.tv.csfs'); assert.equal(d.autoStart, 0); assert.equal(d.appBooting, 0);
        assert.equal(d.firstscreenState, 1); assert.equal(d.showStatus, 'none');
        assert.equal(d.front, 'other', 'the app in front is a kind, never its id');
        assert.ok(JSON.stringify(r).indexOf('netflix') < 0, 'no app id of the user anywhere in the report');
        assert.equal(d.homeShown, 1); assert.equal(d.pictureMode, 327705); assert.equal(d.pictureModeResult, 0);
        assert.equal(d.speakerSelection, 1, 'optical'); assert.equal(d.extVolume, -1, 'an IR Vol+ sent since boot');
        assert.deepEqual(d.mbr, {daemon: false, activityIndex: 0, spdifStatus: 0, activities: {bytes: d.mbr.activities && d.mbr.activities.bytes, count: 1, sendIrTypes: [4], audioSources: [3], deviceTypes: [1], activityModes: [0]}});
        assert.ok(JSON.stringify(r).indexOf('Acme') < 0 && JSON.stringify(r).indexOf('Soundbar') < 0, 'no activity or brand name'); assert.equal(d.displayState, 1); assert.equal(d.autoProtection, 2); assert.equal(d.screensaverOn, null);
        assert.equal(JSON.stringify(d.keyGuides), JSON.stringify({volume: false, viewer: true, viewerDb: null, settingsMenuGuide: true, oobStatus: 5}));
        assert.equal(d.dotnetRuntime, '6.0.9'); assert.equal(d.inputHelpers, 0); assert.ok(d.uptimeMinutes === null || Number.isInteger(d.uptimeMinutes), 'minutes, or nothing without /proc');
        // Quick boot's facts, read on this computer: no parseinfo.sh, none of the four markers.
        assert.equal(d.boot.hookKind, 'missing'); assert.equal(d.boot.hookBytes, null); assert.equal(d.boot.hookSha, null); assert.equal(d.boot.vendorBackup, false);
        assert.deepEqual(d.boot.markers, [false, false, false, false]);
        // No systemd on a Mac: nothing. A Linux runner with systemd has real target times: then only whole milliseconds by known name.
        assert.ok(d.boot.targetsMs === null || Object.keys(d.boot.targetsMs).every(k => ['basic', 'graphical', 'delayed'].includes(k) && Number.isInteger(d.boot.targetsMs[k])),
            JSON.stringify(d.boot.targetsMs));
        // The facts as a TV with the hook in place and the boot done reports them, then odd values.
        const b = report.projectors.firmware({bootingStatus: '1', qbHookKind: 'ours', qbHookSize: '1520', qbHookSha: 'a'.repeat(64), qbBackup: '1', qbBackupSha: 'B'.repeat(64),
            qbMarkers: '1111', qbTargets: 'basic=7490,graphical=35100,delayed=49000'}).boot;
        assert.deepEqual(b, {bootingStatus: 1, hookKind: 'ours', hookBytes: 1520, hookSha: 'a'.repeat(64), vendorBackup: true, vendorSha: null, markers: [true, true, true, true],
            targetsMs: {basic: 7490, graphical: 35100, delayed: 49000}}, 'a sha is lower-case hex of 64 characters, nothing else');
        const o = report.projectors.firmware({bootingStatus: '3', qbHookKind: '/etc/passwd', qbHookSize: '-5', qbHookSha: 'x', qbBackup: 'maybe', qbMarkers: '12', qbTargets: 'basic=1;rm,graphical=2'}).boot;
        assert.deepEqual(o, {bootingStatus: 3, hookKind: null, hookBytes: null, hookSha: null, vendorBackup: null, vendorSha: null, markers: null, targetsMs: null});
        assert.equal(report.projectors.firmware({qbTargets: 'graphical=35100'}).boot.targetsMs.graphical, 35100);
        // A TV rooted with Physmap Persist has that TPK's boot hook in the slot: ours, but not this feature's,
        // and the installer must not write over it. "other" made a rooted tester's TV read as if a stranger had
        // taken the hook (QA55S95BAKXXV, T-PTMUABC-1722.1, 2026-12-21, hook sha acf09bbe…).
        assert.equal(report.projectors.firmware({qbHookKind: 'physmap', qbHookSize: '25715'}).boot.hookKind, 'physmap');
        assert.equal(report.projectors.firmware({qbHookKind: 'dispatcher'}).boot.hookKind, 'dispatcher');
        assert.equal(report.projectors.firmware({qbHookKind: 'tizenforge'}).boot.hookKind, 'tizenforge');
        const hookScript = require('../service/quick-wins.js').bootFactsScript();
        assert.ok(hookScript.indexOf('VETRO_UPDATE_LOCK_HOOK') < hookScript.indexOf('VETRO_PERSIST_ROOT_HOOK')
            && hookScript.indexOf('VETRO_PERSIST_ROOT_HOOK') < hookScript.indexOf('k=known'),
            'this feature\'s hook is recognised first, the physmap one second, the vendor sha after both');
        // The projector on its own: hostile or odd values become null or a fixed word.
        const p = report.projectors.firmware({homeApp: 'evil;rm', front: 'com.samsung.tv.csfs', showStatus: '<x>', pictureMode: 'ii 1 2 3', speakerSelection: '1e9', extVolume: 'soundbar',
            netcoreapp: '/etc/passwd', rootApp: 'yes', inputHelpers: '-1', otnSupport: '/home/owner/private'});
        assert.equal(p.homeApp, 'other'); assert.equal(p.front, 'samsung-home'); assert.equal(p.showStatus, 'other'); assert.equal(p.pictureMode, null);
        assert.equal(p.speakerSelection, null); assert.equal(p.extVolume, null); assert.equal(report.projectors.firmware({extVolume: 'True'}).extVolume, true); assert.equal(p.dotnetRuntime, null); assert.equal(p.rootApp, null); assert.equal(p.inputHelpers, null);
        assert.equal(p.otnSupport, null);
        assert.equal(report.projectors.firmware({otnSupport: '1'}).otnSupport, true);
        assert.equal(report.projectors.firmware({}).otnSupport, null);
        assert.equal(report.projectors.firmware({front: 'vetrotvapp.app'}).front, 'vetro');
        assert.equal(report.projectors.firmware({front: 'org.tizen.tv-viewer'}).front, 'tv-viewer');

        // The compositor's blur, read from the fake files: yes/no and the build's hashes, never a path.
        const c = d.compositor;
        assert.equal(c.eflVersion, '1.25.1'); assert.match(c.wl2Sha, /^[0-9a-f]{64}$/); assert.match(c.enlightenmentSha, /^[0-9a-f]{64}$/); assert.match(c.blurClientSha, /^[0-9a-f]{64}$/);
        assert.deepEqual([c.wl2BehindBlur, c.wl2BackgroundBlur, c.elmWlWindowGet, c.blurClientLib, c.blurServerLib, c.blurProtocol, c.blurRectangle, c.blurVideoCapture],
            [true, true, true, true, true, true, true, true]);
        assert.ok(c.blurClients === null || Number.isInteger(c.blurClients), 'a count, or nothing without /proc');
        assert.ok(JSON.stringify(c).indexOf(fx) < 0 && JSON.stringify(c).indexOf('/usr') < 0, 'no path');
        // A firmware without it (Tizen 6): the lines are no, the hashes of the libraries that exist stay.
        const none = report.projectors.firmware({eflWl2: '/usr/lib/libecore_wl2.so.1.25.1', wl2Sha: 'c'.repeat(64), wl2BehindBlur: '0', wl2BackgroundBlur: '0', elmWlWindowGet: '1',
            blurClientLib: '0', blurServerLib: '0', blurClientSha: '', blurProtocol: '0', blurRectangle: '0', blurVideoCapture: '0', blurClients: '0'}).compositor;
        assert.deepEqual(none, {eflVersion: '1.25.1', wl2Sha: 'c'.repeat(64), enlightenmentSha: null, wl2BehindBlur: false, wl2BackgroundBlur: false, elmWlWindowGet: true,
            blurClientLib: false, blurServerLib: false, blurClientSha: null, blurProtocol: false, blurRectangle: false, blurVideoCapture: false, blurClients: 0});
        // Hostile or odd values become null.
        const bad = report.projectors.firmware({eflWl2: '/home/owner/libx.so', wl2Sha: 'zz', wl2BehindBlur: 'yes', blurClients: '-3', blurProtocol: '/etc/passwd', enlightenmentSha: 'A'.repeat(64)}).compositor;
        assert.deepEqual([bad.eflVersion, bad.wl2Sha, bad.wl2BehindBlur, bad.blurClients, bad.blurProtocol, bad.enlightenmentSha], [null, null, null, null, null, null]);
        assert.equal(report.projectors.firmware({}).compositor.eflVersion, null);

        // The tuner's log: fixed shapes, the channel name cut, an exception's message cut.
        const ev = report.projectors.tuner({tunerLog: [
            '+24ms start pid=4321 resident', '+33ms elm_init start', '+136ms elm_init done',
            '+507ms tvs: current r=1 [connect=62 total=290] -> 1 Rai 1',
            '+535ms tvs: client /usr/share/dotnet.tizen/framework/Tizen.TV.Broadcast.TVService.dll 1.3.15.0',
            '+10535ms tvs: no answer from the TV service after 10 s',
            '+600ms tvs worker: System.ArgumentException: Object of type System.Int32 cannot be converted /home/owner/x',
            '+700ms tvs: something private /home/owner/secret', 'garbage'
        ].join('\n')}).events;
        assert.deepEqual(ev.map(e => e.line), ['start pid=4321 resident', 'elm_init start', 'elm_init done', 'tvs: current r=1 [connect=62 total=290]',
            'tvs: client /usr/share/dotnet.tizen/framework/Tizen.TV.Broadcast.TVService.dll 1.3.15.0', 'tvs: no answer from the TV service after 10 s',
            'tvs worker: System.ArgumentException']);
        assert.equal(ev[2].ms, 136);
        assert.ok(JSON.stringify(ev).indexOf('Rai') < 0 && JSON.stringify(ev).indexOf('/home/') < 0, 'no channel name, no home path');
        // Its window and the last show / takeover lines, and its threads (S95B: which thread stops, and where).
        const tw = report.projectors.tuner({tunerLog: ['+500ms window up engine=wayland_egl', '+900ms takeover: org.tizen.tv-viewer status first -> 3 (tuner hidden)',
            "+901ms not shown: no channel list yet, Samsung's live TV keeps the screen", '+950ms shown', '+960ms takeover: failed /home/owner/x',
            '+970ms resume: not on live TV (status 3, tv input True)'].join('\n'),
            tunerThreads: ['vetro-tuner.dll|D|mali_ioctl|__switch_to mali_kbase_ioctl /home/x', 'tvs|S|futex_wait_queue_me|', '.NET ThreadPool|S|0|', 'bad|name|Q|', '/home/x|S|f|', 'junk'].join('\n')});
        assert.deepEqual(tw.events.map(e => e.line), ['window up engine=wayland_egl', 'takeover: org.tizen.tv-viewer status first -> 3 (tuner hidden)',
            "not shown: no channel list yet, Samsung's live TV keeps the screen", 'shown', 'resume: not on live TV (status 3, tv input True)']);
        assert.deepEqual(tw.threads, [{name: 'vetro-tuner.dll', state: 'D', wait: 'mali_ioctl', stack: ['__switch_to', 'mali_kbase_ioctl']},
            {name: 'tvs', state: 'S', wait: 'futex_wait_queue_me', stack: null}, {name: '.NET ThreadPool', state: 'S', wait: null, stack: null}]);
        assert.deepEqual(report.projectors.tuner({}).threads, []);

        // The launcher's new shapes: the Samsung Home pill and the screen off; other launches (app ids of the user) stay out.
        const lv = report.projectors.launcher({keyLog: ['10:00:00.000 launch com.samsung.tv.csfs rc=0', '10:00:01.000 screen: off ok',
            '10:00:02.000 launch org.tizen.netflix-app rc=0', '10:00:03.000 launch 5exPmCT0nz.svtplay via HbbTV request 42 ms', '10:00:04.000 launch via HbbTV failed: 5exPmCT0nz.svtplay',
            '10:00:05.000 home: claim granted', '10:00:05.500 home: window keys on', '10:00:06.000 home: claimed press from the window', '10:00:07.000 home claim: EntryPointNotFoundException /opt/x'].join('\n'), bootTimeline: {serviceStart: 95.2, shownAtPowerOn: 140.1, secret: 'x'}});
        assert.deepEqual(lv.events, ['launch com.samsung.tv.csfs rc=0', 'screen: off ok', 'launch via HbbTV request 42 ms', 'launch via HbbTV failed',
            'home: claim granted', 'home: window keys on', 'home: claimed press from the window'], 'the Home claim (#184) in fixed words; its exception text stays out');
        assert.ok(JSON.stringify(lv).indexOf('svtplay') < 0, 'the HbbTV launches keep no app id');
        assert.equal(JSON.stringify(lv.bootTimeline), JSON.stringify({serviceStart: 95.2, agentSeen: null, shownAtPowerOn: 140.1}));
        // The Audio card's switches by output name; a Bluetooth address or a free error text never passes.
        const out = report.projectors.launcher({keyLog: ['10:00:00.000 outputs: UseTv TV speakers ok', '10:00:01.000 outputs: UseExternal Optical ok',
            '10:00:02.000 outputs: UseExternal Optical refused (rc -22)', '10:00:03.000 outputs: Connect AA:BB:CC:DD:EE:FF ok',
            '10:00:04.000 outputs: UseExternal Optical refused (/home/owner/x)'].join('\n')}).events;
        assert.deepEqual(out, ['outputs: UseTv TV speakers ok', 'outputs: UseExternal Optical ok', 'outputs: UseExternal Optical refused (rc -22)']);
        // The launcher's openings and their timings: fixed names and numbers; anything else is dropped.
        const op = report.projectors.launcher({openLog: ['10:00:00.000 perf open home: frames=14 key to first tick ms=180.2 to first frame ms=231.0 to last frame ms=512.7 handler ms=95.4 interval ms max=61.3',
            '10:00:05.000 perf open control center: frames=9 key to first tick ms=40.0 to first frame ms=60.5 to last frame ms=300.1 handler ms=12.0 interval ms max=40.2',
            '10:00:06.000 perf open /home/owner: frames=1 key to first tick ms=1.0 to first frame ms=1.0 to last frame ms=1.0 handler ms=1.0 interval ms max=1.0', 'garbage'].join('\n')}).openings;
        assert.deepEqual(JSON.parse(JSON.stringify(op)), [{what: 'home', frames: 14, firstFrameMs: 231, lastFrameMs: 512.7, handlerMs: 95.4, maxGapMs: 61.3},
            {what: 'control center', frames: 9, firstFrameMs: 60.5, lastFrameMs: 300.1, handlerMs: 12, maxGapMs: 40.2}]);

        // Input: the keyed same-name nodes and whether the saved node is still there.
        const inp = report.projectors.input({keyedSameNameCount: 2, savedNodePresent: false});
        assert.equal(inp.keyedSameNameCount, 2); assert.equal(inp.savedNodePresent, false);
        console.log('PASS diagnostics firmware section: root app, Home and its picture mode, sound output, screen saver, key guides, runtime, helpers; tuner and launcher events');
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
})().catch(e => { console.error(e); process.exitCode = 1; });
