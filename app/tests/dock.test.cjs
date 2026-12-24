'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const dockModule = require('../service/dock.js');
const {Dock} = dockModule;

const hex = s => Buffer.from(s).toString('hex');
const HOME_DATA = [
    'F|csfs', 'O|d/webapp@aaa',
    'R|' + hex('aaa') + '|' + hex('Netflix') + '|' + hex('org.tizen.netflix-app') + '|0',
    'I|aaa|/opt/share/webappservice/apps_icon/all/aaa/224x224.png'
].join('\n');

function fixture(options) {
    options = options || {};
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-dock-'));
    const dir = path.join(tmp, 'dock');
    if (options.installed !== false) {
        fs.mkdirSync(path.join(dir, 'res'), {recursive: true});
        fs.writeFileSync(path.join(dir, 'tvlauncher-dotnet.dll'), 'x');
        fs.writeFileSync(path.join(dir, 'res', 'glass_tile.png'), 'x');
    }
    const tv = {autorun: options.autorun == null ? 1 : options.autorun, running: options.running === true, scripts: [], neverStarts: options.neverStarts === true, csfs: true, clock: 1000000,
        homeData: options.homeData == null ? HOME_DATA : options.homeData, log: options.log || '', facts: options.facts || ''};
    const execute = async function (cmd) {
        tv.scripts.push(cmd);
        if (/^app_launcher -k /.test(cmd)) { tv.csfs = false; return {exit_code: 0, stdout: ''}; }
        const script = /^echo \S+ \| base64 -d \| sh$/.test(cmd) ? Buffer.from(cmd.split(' ')[1], 'base64').toString() : cmd;   // the running check goes unwrapped
        // Samsung's Home closed by the launcher's script (closeHomeOnce, Close idle Samsung Home): not while it is on screen
        if (script.includes('current_fullscreen_appid') && script.includes('app_launcher -k')) {
            if (tv.fullscreenHome) return {exit_code: 0, stdout: 'fg\n'};
            const was = tv.csfs; tv.csfs = false; return {exit_code: 0, stdout: was ? 'closed:csfs\n' : 'off\n'};
        }
        if (script.includes('vconftool set') && script.includes('auto_start')) { tv.autorun = +/auto_start (\d)/.exec(script)[1]; return {exit_code: 0, stdout: ''}; }
        if (script.includes('vconftool get') && script.includes('auto_start')) return {exit_code: 0, stdout: 'db/menu/smart_hub/ontvsetting/auto_start, value = ' + tv.autorun + ' (Int32)\n'};
        if (script.includes('.appLayerCache')) return {exit_code: 0, stdout: tv.homeData};
        if (script.includes('setsid nohup')) {
            tv.started = script; tv.running = !tv.neverStarts;
            const before = options.previousLine && script.includes('tail -n 1 /home/owner/tvlauncher.log') ? 'previous=' + options.previousLine + '\n' : '';
            return {exit_code: 0, stdout: before + 'started\n'};
        }
        if (script.includes('kill -9') && !script.includes('echo "dock=')) { tv.running = false; tv.stopped = (tv.stopped || 0) + 1; return {exit_code: 0, stdout: ''}; }
        if (script.includes('get_root_app')) { tv.powerOnShows = (tv.powerOnShows || 0) + 1; return {exit_code: 0, stdout: tv.rootApp ? 'shown\n' : ''}; }
        if (tv.facts && script.includes('vetro-facts')) return {exit_code: 0, stdout: tv.facts + '\n'};
        if (script.includes('echo "dock=')) return {exit_code: 0, stdout: (tv.running ? 'dock=' + (tv.pid || 4242) : 'dock=') + '\nhome=' + (tv.csfs ? 1 : 0) + '\nlog:\n' + tv.log + '\n'};
        throw new Error('unexpected command: ' + script);
    };
    const dock = new Dock({execute: execute, dir: dir, stateFile: path.join(tmp, 'state.json'), appsFile: path.join(tmp, 'apps.tsv'),
        sleep: async ms => { tv.clock += ms; }, now: () => tv.clock});
    return {dock, tv, tmp};
}

(async function () {
    // Not in the package: nothing to run, nothing touched.
    let f = fixture({installed: false});
    assert.equal((await f.dock.status()).installed, false);
    await assert.rejects(f.dock.enable(), /not in this Vetro package/);
    assert.equal(f.tv.scripts.length, 1, 'only the status probe ran');

    // Switching on: app list first, then the dock, then the setting, then Samsung's Home is closed.
    f = fixture();
    let s = await f.dock.status();
    assert.equal(s.enabled, false);
    assert.equal(s.running, false);
    s = await f.dock.enable();
    assert.equal(s.enabled, true);
    assert.equal(s.running, true);
    assert.equal(s.apps.count, 1);
    assert.ok(fs.existsSync(f.dock.inputsFile), 'generated Sources list saved next to app data');
    assert.ok(f.tv.started.includes("--inputs '" + f.dock.inputsFile + "'"), 'native dock uses the generated Sources list');
    assert.deepEqual(f.dock.inputEntries().map(e => e.source), [0, 13, 14, 15, 16], 'Sources preview uses the same ordered list');
    assert.equal(fs.readFileSync(path.join(f.tmp, 'apps.tsv'), 'utf8').split('\n')[1],
        'netflix\tNetflix\torg.tizen.netflix-app\t\t/opt/share/webappservice/apps_icon/all/aaa/224x224.png\t\t\tapp:org.tizen.netflix-app', 'the list the dock reads');
    assert.ok(fs.existsSync(f.dock.allAppsFile), 'the All apps list is saved next to it');
    assert.ok(/tvlauncher-dotnet\.dll --apps '[^']+apps\.tsv' --inputs '[^']+inputs\.tsv'( --all-apps '[^']+allapps\.tsv')? --hidden --claim-home( --service-port \d+)? --home-code 63 --kill-on-home com\.samsung\.tv\.csfs,com\.samsung\.tv\.home\.sidebar,com\.samsung\.tv\.home\.media/.test(f.tv.started),
        'the verified dock command line: ' + f.tv.started);
    assert.ok(f.tv.started.includes('TVLAUNCHER_DIR=/home/owner') && f.tv.started.includes('WAYLAND_DISPLAY=wayland-0') && f.tv.started.includes('setsid nohup /usr/bin/dotnet'));
    assert.ok(f.tv.started.indexOf('kill -9') < f.tv.started.indexOf('setsid'), 'a previous dock is stopped before the new one starts');
    assert.ok(/tr "\\0" " " < \/proc\/\$p\/cmdline/.test(f.tv.started) && f.tv.started.includes('grep -q tvlauncher-dotnet.dll'), 'only a pid that is our dll is killed');
    assert.ok(/systemd-run --unit=vetro-dock --collect -p WorkingDirectory=.*-p KillSignal=SIGKILL -p Nice=-10 .* -p Restart=on-failure -p RestartSec=200ms .*\/usr\/bin\/env HOME=\/home\/owner .*\/usr\/bin\/dotnet tvlauncher-dotnet\.dll/.test(f.tv.started),
        'the dock runs as its own systemd unit with elevated scheduler priority, Restart=on-failure, and outside the root agent\'s cgroup (sdbd stops at standby and kills it): ' + f.tv.started);
    assert.ok(f.tv.started.indexOf('systemctl stop --no-block vetro-dock.service') >= 0 &&
        f.tv.started.indexOf('systemctl stop --no-block vetro-dock.service') < f.tv.started.indexOf('systemd-run'), 'a previous unit is stopped non-blockingly first');
    assert.ok(f.tv.started.includes('systemctl is-active vetro-dock.service 2>/dev/null') && f.tv.started.includes('active|activating|deactivating|reloading') && f.tv.started.includes('systemctl reset-failed vetro-dock.service'),
        'unit stop polls is-active states including deactivating and resets failed unit state');
    assert.ok(/systemd-run [^\n]*\|\| \{ [^\n]*setsid nohup \/usr\/bin\/dotnet [^\n]*<\/dev\/null >\/dev\/null 2>&1 & \}/.test(f.tv.started), 'the detached start remains as a braced fallback');
    assert.equal(f.tv.csfs, false, 'Samsung Home closed once the dock is up');
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.tmp, 'state.json'), 'utf8')).enabled, true);
    assert.equal(f.tv.scripts[f.tv.scripts.length - 1].startsWith('echo '), true);
    assert.ok(f.tv.scripts.findIndex(c => /^app_launcher -k com\.samsung\.tv\.csfs; app_launcher -k com\.samsung\.tv\.home\.sidebar; app_launcher -k com\.samsung\.tv\.home\.media$/.test(c)) > f.tv.scripts.findIndex(c => c.startsWith('echo') && Buffer.from(c.split(' ')[1], 'base64').toString().includes('setsid')),
        'Samsung Home is closed after the dock started, never before');

    // Still selection is persisted, changes the actual process arguments and rolls back a failed restart.
    assert.equal(f.dock.readState().noMotion, false);
    assert.equal((await f.dock.setNoMotion(true)).noMotion, true);
    assert.ok(f.tv.started.includes(' --no-motion'));
    assert.equal((await f.dock.setNoMotion(false)).noMotion, false);
    assert.ok(!f.tv.started.includes(' --no-motion'));
    await assert.rejects(f.dock.setNoMotion('true'), /Invalid value/);
    f.tv.neverStarts = true;
    await assert.rejects(f.dock.setNoMotion(true), /did not start/);
    assert.equal(f.dock.readState().noMotion, false, 'failed restart restores the selection preference');

    // Names under icons: persisted, a start argument of the running dock, rolled back when the restart fails.
    f.tv.neverStarts = false;
    assert.equal(f.dock.readState().nameLabels, false, 'off by default');
    assert.equal((await f.dock.setNameLabels(true)).nameLabels, true);
    assert.ok(f.tv.started.includes(' --name-labels'), 'the dock is started with the option');
    assert.equal((await f.dock.setNameLabels(false)).nameLabels, false);
    assert.ok(!f.tv.started.includes(' --name-labels'), 'and without it once it is off');
    await assert.rejects(f.dock.setNameLabels('true'), /Invalid value/);
    // Open at wake (#122): on by default, a start argument, never in custom launcher mode.
    assert.equal(f.dock.readState().showOnWake, true, 'Open at wake is on by default');
    assert.ok(f.tv.started.includes(' --show-on-wake'), 'the dock watches for the wake');
    assert.equal((await f.dock.setShowOnWake(false)).showOnWake, false);
    assert.ok(!f.tv.started.includes('--show-on-wake'), 'off: started without it');
    assert.equal((await f.dock.setShowOnWake(true)).showOnWake, true);
    assert.ok(f.tv.started.includes(' --show-on-wake'));
    await assert.rejects(f.dock.setShowOnWake('yes'), /Invalid value/);
    assert.equal(f.dock.readState().sourcesPage, true, 'the Sources page is on by default');
    assert.ok(!f.tv.started.includes('--no-sources'));

    // Receiver volume (experimental): an opt-in, off by default and never switched on from other data. The launcher gets --receiver-volume
    // only while the bar is on and not hidden; a change that adds or drops the argument restarts a running launcher, any other does not.
    const notes = [], receiverRoutes = [];
    f.dock.onReceiverChange = () => receiverRoutes.push(Dock.receiverActive(f.dock.readState()));
    f.dock.onVolumeChange = on => { notes.push(on); };
    const startedBy = async change => { f.tv.started = null; const r = await change(); return {r, restarted: !!f.tv.started, argument: !!f.tv.started && f.tv.started.includes(' --receiver-volume')}; };
    const stop = f.dock.stopLines();
    assert.match(stop, /kill -9 .*if \[ -f \/run\/vetro-receiver-volume\.pending \]; then if app_launcher/);
    // Exercise only the recovery fragment in a temporary directory, including the updater's set -e case.
    const recovery = stop.slice(stop.indexOf('if [ -f /run/vetro-receiver-volume.pending')).replaceAll('/run/vetro-receiver-volume.pending', 'pending');
    const recover = (bits, rc = 0) => {
        const script = 'app_launcher() { echo "$*" >> calls; return ' + rc + '; }; sleep() { :; }; vconftool() { echo "value = ' + bits + ' (int)"; }; ' + recovery;
        require('child_process').execFileSync('sh', ['-e', '-c', script], {cwd: f.dock.dir});
        return fs.existsSync(path.join(f.dock.dir, 'pending'));
    };
    // Soundbar level's restore runs the launcher itself: only with its mark, and never a DLL without the option (Go back to an older version).
    const mark = path.join(f.dock.dir, 'mark'), dll = path.join(f.dock.dir, 'fake.dll'), ran = path.join(f.dock.dir, 'ran');
    const restore = stop.slice(stop.search(/if \[ -f \S*tvlauncher\.volumebanner/)).replace(/\S*tvlauncher\.volumebanner/, mark).replace(/< \S+/, '< ' + dll).replace(/\/usr\/bin\/env .*? >\/dev\/null 2>&1/, 'echo ran > ' + ran);
    const restores = (marked, text) => {
        for (const p of [mark, dll, ran]) fs.rmSync(p, {force: true});
        if (marked) fs.writeFileSync(mark, 'off\n');
        fs.writeFileSync(dll, Buffer.from(text, 'utf16le'));
        require('child_process').execFileSync('sh', ['-e', '-c', restore]);
        return fs.existsSync(ran);
    };
    assert.deepEqual([restores(true, 'x --restore-volume-banner y'), restores(true, 'an older launcher'), restores(false, 'x --restore-volume-banner y')], [true, false, false]);
    recover(0);
    assert.ok(!fs.existsSync(path.join(f.dock.dir, 'calls')), 'no dispatch without marker');
    fs.writeFileSync(path.join(f.dock.dir, 'pending'), '');
    assert.ok(recover(0, 1) && recover(3) && recover('unknown'), 'keep marker after rejected or unconfirmed recovery');
    assert.equal(recover(4), false, 'clear after readback even if the key guide is disabled');
    assert.deepEqual(fs.readFileSync(path.join(f.dock.dir, 'calls'), 'utf8').trim().split('\n'), Array(4).fill('-s org.tizen.volume-app enable mute|volume called_app vetrotvapp.svc'));
    assert.ok(f.dock.startScript().startsWith(stop), 'a restart also recovers a killed instance before launching');
    assert.equal(f.dock.readState().receiverVolume, false, 'off by default');
    assert.equal(f.dock.readState().volumePill, false);
    s = await f.dock.status();
    assert.equal(s.receiverVolume, false); assert.equal(s.receiverVolumeActive, false);
    for (const bad of ['true', 1, null, undefined]) await assert.rejects(f.dock.setReceiverVolume(bad), /Invalid value/);
    assert.equal(f.dock.readState().receiverVolume, false, 'a refused value changes nothing');
    let step = await startedBy(() => f.dock.setReceiverVolume(true));
    assert.equal(step.r.receiverVolume, true); assert.equal(step.r.receiverVolumeActive, false, 'saved, but the bar is off');
    assert.equal(step.restarted, false, 'no bar, no argument: nothing to restart'); assert.deepEqual(notes.splice(0), [], 'receiver alone does not restart remote interception');
    step = await startedBy(() => f.dock.setVolumePill(true));
    assert.equal(step.restarted, true, 'the bar coming on adds the argument'); assert.equal(step.argument, true); assert.equal(step.r.receiverVolumeActive, true);
    step = await startedBy(() => f.dock.setNumberPad(true));
    assert.equal(step.restarted, false, 'the number pad has nothing to do with it');
    step = await startedBy(() => f.dock.setReceiverVolume(true));
    assert.equal(step.restarted, false, 'already on: not restarted again');
    step = await startedBy(() => f.dock.setVolumeEdge('hidden'));
    assert.equal(step.restarted, true); assert.equal(step.argument, false, 'no bar drawn: no argument'); assert.equal(step.r.receiverVolume, true, 'the choice is kept'); assert.equal(step.r.receiverVolumeActive, false);
    step = await startedBy(() => f.dock.setVolumeEdge('top'));
    assert.equal(step.argument, true, 'shown again: the argument is back');
    step = await startedBy(() => f.dock.setVolumeEdge('right'));
    assert.equal(step.argument, true, 'the launcher always restarts for an edge');
    step = await startedBy(() => f.dock.setKeys(false));
    assert.equal(step.restarted, true); assert.equal(step.argument, false); assert.equal(f.dock.readState().volumePill, false); assert.equal(f.dock.readState().receiverVolume, true, 'the opt-in survives the bar going off');
    step = await startedBy(() => f.dock.setKeys(true));
    assert.equal(step.argument, true, 'the TV screen tile turns the bar back on: so does the argument');
    step = await startedBy(() => f.dock.setReceiverVolume(false));
    assert.equal(step.restarted, true); assert.equal(step.argument, false); assert.equal(step.r.receiverVolume, false);
    assert.deepEqual(receiverRoutes.splice(0), [false, true, false], 'refresh the filter on hide, show and receiver off only');
    // The command line, for every combination of the three.
    for (const r of [false, true]) for (const p of [false, true]) for (const e of ['left', 'hidden']) {
        f.dock.patchState({receiverVolume: r, volumePill: p, volumeEdge: e});
        assert.equal(/ --receiver-volume( |$)/.test(f.dock.startScript()), r && p && e !== 'hidden', 'receiver ' + r + ' bar ' + p + ' edge ' + e);
        assert.equal(Dock.receiverActive(f.dock.readState()), r && p && e !== 'hidden');
    }
    f.dock.patchState({receiverVolume: false, volumePill: false, volumeEdge: 'left'});
    // Soundbar level drives the same receiver itself: it needs the bar on (hidden is fine), and Receiver volume steps aside while it is on,
    // or the remote bridge would pass Vol to Samsung past the launcher. The filter is refreshed when that changes.
    for (const b of [false, true]) for (const r of [false, true]) for (const p of [false, true]) for (const e of ['left', 'hidden']) {
        f.dock.patchState({soundbarLevel: b, receiverVolume: r, volumePill: p, volumeEdge: e});
        assert.equal(/ --soundbar-level( |$)/.test(f.dock.startScript()), b && p, 'soundbar ' + b + ' bar ' + p + ' edge ' + e);
        assert.equal(/ --receiver-volume( |$)/.test(f.dock.startScript()), r && p && e !== 'hidden' && !b);
    }
    f.dock.patchState({soundbarLevel: false, receiverVolume: true, volumePill: true, volumeEdge: 'left'});
    for (const bad of ['true', 1, null, undefined]) await assert.rejects(f.dock.setSoundbarLevel(bad), /Invalid value/);
    notes.length = 0; receiverRoutes.length = 0;
    step = await startedBy(() => f.dock.setSoundbarLevel(true));
    assert.deepEqual([step.restarted, step.argument, step.r.soundbarLevelActive, step.r.receiverVolume, step.r.receiverVolumeActive], [true, false, true, true, false], 'Soundbar level wins, the other choice is kept');
    step = await startedBy(() => f.dock.setSoundbarLevel(false));
    assert.deepEqual([step.restarted, step.argument, step.r.soundbarLevelActive, step.r.receiverVolumeActive], [true, true, false, true], 'Receiver volume is back');
    assert.deepEqual(receiverRoutes.splice(0), [false, true], 'the filter follows both changes'); assert.deepEqual(notes.splice(0), []);
    f.dock.patchState({receiverVolume: false, volumePill: false});
    step = await startedBy(() => f.dock.setSoundbarLevel(true));
    assert.deepEqual([step.restarted, step.r.soundbarLevel, step.r.soundbarLevelActive], [false, true, false], 'saved, but the bar is off');
    f.dock.patchState({soundbarLevel: false});
    receiverRoutes.length = 0; notes.length = 0;
    // A change that is only made while another one runs is refused before anything is saved.
    f.dock.patchState({receiverVolume: true, volumePill: true});
    f.dock.busy = true;
    await assert.rejects(f.dock.setReceiverVolume(false), /in progress/); await assert.rejects(f.dock.setVolumePill(false), /in progress/);
    assert.deepEqual([f.dock.readState().receiverVolume, f.dock.readState().volumePill], [true, true]);
    f.dock.busy = false;
    // A restart that fails with the launcher down puts the old switches back and tells the service again; the same goes for the edge.
    notes.length = 0; f.tv.neverStarts = true;
    await assert.rejects(f.dock.setReceiverVolume(false), /did not start/);
    assert.equal(f.dock.readState().receiverVolume, true, 'rolled back'); assert.deepEqual(notes, [], 'receiver rollback leaves interception alone'); assert.deepEqual(receiverRoutes, []);
    await assert.rejects(f.dock.setKeys(false), /did not start/);
    assert.deepEqual([f.dock.readState().volumePill, f.dock.readState().numberPad], [true, true], 'both switches come back');
    assert.deepEqual(notes, [false, false], 'the service re-reads both key switches on change and rollback');
    await assert.rejects(f.dock.setVolumeEdge('hidden'), /did not start/);
    assert.equal(f.dock.readState().volumeEdge, 'left');
    f.tv.neverStarts = false;
    f.dock.patchState({receiverVolume: false, volumePill: false, numberPad: false});

    // The launcher off: the choice is saved and nothing is started; the next start carries it.
    let off = fixture();
    const offStatus = await off.dock.setReceiverVolume(true); off.dock.patchState({volumePill: true});
    assert.equal(off.tv.started, undefined, 'nothing started while the launcher is off');
    assert.equal(offStatus.receiverVolume, true); assert.equal(offStatus.receiverVolumeActive, false, 'the bar is still off');
    await off.dock.enable();
    assert.ok(off.tv.started.includes(' --receiver-volume'), 'turned on later, the launcher starts with it');

    // The custom launcher draws the bar too (the same process, headless): the argument follows there as well, and only it restarts the process.
    const cu = fixture({running: true});
    cu.dock.customAppsFile = path.join(cu.tmp, 'custom.tsv');
    cu.dock.patchState({enabled: false, customApp: 'org.example.home', volumePill: true});
    const startedCu = async change => { cu.tv.started = null; await change(); return cu.tv.started; };
    let script = await startedCu(() => cu.dock.setReceiverVolume(true));
    assert.ok(script && script.includes('--home-launch org.example.home') && script.includes(' --receiver-volume'), 'the custom launcher restarts with the argument: ' + script);
    script = await startedCu(() => cu.dock.setVolumeEdge('hidden'));
    assert.ok(script && !script.includes('--receiver-volume'), 'hiding the bar drops it');
    script = await startedCu(() => cu.dock.setVolumeEdge('hidden'));
    assert.equal(script, null, 'nothing changed for the receiver: the custom process is left alone');
    script = await startedCu(() => cu.dock.setVolumeEdge('right'));
    assert.ok(script && script.includes(' --receiver-volume'));
    script = await startedCu(() => cu.dock.setVolumePill(false));
    assert.ok(script && !script.includes('--receiver-volume'), 'the bar off in custom mode');
    cu.dock.patchState({receiverVolume: false});
    script = await startedCu(() => cu.dock.setVolumeEdge('left'));
    assert.equal(script, null, 'opt-in off in custom mode: an edge change restarts nothing, as before');

    // Bluetooth volume (experimental): the same kind of opt-in, off by default, independent of the receiver one. It also needs the bar on and drawn;
    // every change that adds or drops one of the two arguments restarts a running launcher, anything else does not.
    const launched = async change => { f.tv.started = null; const r = await change(); const sc = f.tv.started; return {r, restarted: !!sc, receiver: !!sc && sc.includes(' --receiver-volume'), bluetooth: !!sc && sc.includes(' --bluetooth-volume')}; };
    assert.equal(f.dock.readState().bluetoothVolume, false, 'off by default'); assert.equal(f.dock.readState().receiverVolume, false);
    s = await f.dock.status();
    assert.equal(s.bluetoothVolume, false); assert.equal(s.bluetoothVolumeActive, false);
    for (const bad of ['true', 1, null, undefined]) await assert.rejects(f.dock.setBluetoothVolume(bad), /Invalid value/);
    assert.equal(f.dock.readState().bluetoothVolume, false, 'a refused value changes nothing');
    notes.length = 0;
    step = await launched(() => f.dock.setBluetoothVolume(true));
    assert.equal(step.r.bluetoothVolume, true); assert.equal(step.r.bluetoothVolumeActive, false, 'saved, but the bar is off'); assert.equal(step.r.receiverVolume, false);
    assert.equal(step.restarted, false, 'no bar, no argument: nothing to restart'); assert.deepEqual(notes.splice(0), [], 'Bluetooth alone does not restart remote interception');
    step = await launched(() => f.dock.setVolumePill(true));
    assert.deepEqual([step.restarted, step.bluetooth, step.receiver], [true, true, false], 'the bar coming on adds only the Bluetooth argument'); assert.equal(step.r.bluetoothVolumeActive, true); assert.equal(step.r.receiverVolumeActive, false);
    step = await launched(() => f.dock.setBluetoothVolume(true));
    assert.equal(step.restarted, false, 'already on: not restarted again');
    step = await launched(() => f.dock.setReceiverVolume(true));
    assert.deepEqual([step.restarted, step.bluetooth, step.receiver], [true, true, true], 'independent: the receiver argument joins, the Bluetooth one stays');
    step = await launched(() => f.dock.setBluetoothVolume(false));
    assert.deepEqual([step.restarted, step.bluetooth, step.receiver], [true, false, true], 'Bluetooth off leaves the receiver argument'); assert.equal(step.r.bluetoothVolume, false);
    step = await launched(() => f.dock.setBluetoothVolume(true));
    step = await launched(() => f.dock.setReceiverVolume(false));
    assert.deepEqual([step.restarted, step.bluetooth, step.receiver], [true, true, false], 'receiver off leaves the Bluetooth argument'); assert.equal(step.r.receiverVolume, false);
    step = await launched(() => f.dock.setReceiverVolume(true));
    step = await launched(() => f.dock.setNumberPad(true));
    assert.equal(step.restarted, false, 'the number pad has nothing to do with either');
    step = await launched(() => f.dock.setVolumeEdge('hidden'));
    assert.deepEqual([step.restarted, step.bluetooth, step.receiver], [true, false, false], 'no bar drawn: neither argument'); assert.deepEqual([step.r.bluetoothVolume, step.r.receiverVolume], [true, true], 'both choices are kept');
    assert.deepEqual([step.r.bluetoothVolumeActive, step.r.receiverVolumeActive], [false, false]);
    step = await launched(() => f.dock.setVolumeEdge('top'));
    assert.deepEqual([step.bluetooth, step.receiver], [true, true], 'shown again: both arguments are back');
    step = await launched(() => f.dock.setKeys(false));
    assert.deepEqual([step.restarted, step.bluetooth, step.receiver], [true, false, false]); assert.deepEqual([f.dock.readState().bluetoothVolume, f.dock.readState().receiverVolume], [true, true], 'the opt-ins survive the bar going off');
    step = await launched(() => f.dock.setKeys(true));
    assert.deepEqual([step.bluetooth, step.receiver], [true, true], 'the TV screen tile turns the bar back on: so do the arguments');
    // The command line, for every combination of the four.
    for (const r of [false, true]) for (const b of [false, true]) for (const p of [false, true]) for (const e of ['left', 'hidden']) {
        f.dock.patchState({receiverVolume: r, bluetoothVolume: b, volumePill: p, volumeEdge: e});
        const script = f.dock.startScript(), label = 'receiver ' + r + ' bluetooth ' + b + ' bar ' + p + ' edge ' + e;
        assert.equal(/ --receiver-volume( |$)/.test(script), r && p && e !== 'hidden', label); assert.equal(/ --bluetooth-volume( |$)/.test(script), b && p && e !== 'hidden', label);
        assert.equal(Dock.receiverActive(f.dock.readState()), r && p && e !== 'hidden'); assert.equal(Dock.bluetoothActive(f.dock.readState()), b && p && e !== 'hidden');
    }
    // A change made while another one runs is refused before anything is saved.
    f.dock.patchState({receiverVolume: true, bluetoothVolume: true, volumePill: true, volumeEdge: 'left'});
    f.dock.busy = true;
    await assert.rejects(f.dock.setBluetoothVolume(false), /in progress/);
    assert.deepEqual([f.dock.readState().bluetoothVolume, f.dock.readState().receiverVolume], [true, true]);
    f.dock.busy = false;
    // Rolled back when the launcher does not come back: only the changed switch returns, the other one and the service are left alone.
    notes.length = 0; f.tv.neverStarts = true;
    await assert.rejects(f.dock.setBluetoothVolume(false), /did not start/);
    assert.deepEqual([f.dock.readState().bluetoothVolume, f.dock.readState().receiverVolume], [true, true], 'rolled back, the receiver switch untouched'); assert.deepEqual(notes, [], 'Bluetooth rollback leaves interception alone');
    await assert.rejects(f.dock.setReceiverVolume(false), /did not start/);
    assert.deepEqual([f.dock.readState().bluetoothVolume, f.dock.readState().receiverVolume], [true, true], 'the receiver rolls back, Bluetooth stays on'); assert.deepEqual(notes, []);
    await assert.rejects(f.dock.setVolumeEdge('hidden'), /did not start/);
    assert.equal(f.dock.readState().volumeEdge, 'left', 'the edge comes back with both options on');
    f.tv.neverStarts = false;
    f.dock.patchState({receiverVolume: false, bluetoothVolume: false, volumePill: false, numberPad: false, volumeEdge: 'left'});

    // Optical volume (experimental): the third opt-in, off by default and independent of the other two. Same rules: it needs the bar on and drawn,
    // and every change that adds or drops its argument restarts a running launcher.
    const flags = sc => !!sc && ['--receiver-volume', '--bluetooth-volume', '--optical-volume'].map(x => sc.includes(' ' + x)).join(',');
    const launchedOpt = async change => { f.tv.started = null; const r = await change(); return {r, restarted: !!f.tv.started, flags: flags(f.tv.started)}; };
    assert.equal(f.dock.readState().opticalVolume, false, 'off by default');
    s = await f.dock.status();
    assert.equal(s.opticalVolume, false); assert.equal(s.opticalVolumeActive, false);
    for (const bad of ['true', 1, null, undefined]) await assert.rejects(f.dock.setOpticalVolume(bad), /Invalid value/);
    assert.equal(f.dock.readState().opticalVolume, false, 'a refused value changes nothing');
    notes.length = 0;
    step = await launchedOpt(() => f.dock.setOpticalVolume(true));
    assert.deepEqual([step.r.opticalVolume, step.r.opticalVolumeActive, step.restarted], [true, false, false], 'saved, but the bar is off: nothing to restart');
    assert.deepEqual(notes.splice(0), [], 'optical alone does not restart remote interception');
    step = await launchedOpt(() => f.dock.setVolumePill(true));
    assert.equal(step.flags, 'false,false,true', 'the bar coming on adds only the optical argument'); assert.equal(step.r.opticalVolumeActive, true);
    assert.deepEqual([step.r.receiverVolumeActive, step.r.bluetoothVolumeActive], [false, false]);
    step = await launchedOpt(() => f.dock.setOpticalVolume(true));
    assert.equal(step.restarted, false, 'already on: not restarted again');
    step = await launchedOpt(() => f.dock.setBluetoothVolume(true));
    assert.equal(step.flags, 'false,true,true', 'Bluetooth joins, optical stays');
    step = await launchedOpt(() => f.dock.setReceiverVolume(true));
    assert.equal(step.flags, 'true,true,true', 'all three together');
    step = await launchedOpt(() => f.dock.setOpticalVolume(false));
    assert.equal(step.flags, 'true,true,false', 'optical off leaves the other two'); assert.equal(step.r.opticalVolume, false);
    step = await launchedOpt(() => f.dock.setOpticalVolume(true));
    step = await launchedOpt(() => f.dock.setBluetoothVolume(false));
    assert.equal(step.flags, 'true,false,true', 'Bluetooth off leaves receiver and optical');
    step = await launchedOpt(() => f.dock.setReceiverVolume(false));
    assert.equal(step.flags, 'false,false,true', 'only optical left');
    step = await launchedOpt(() => f.dock.setVolumeEdge('hidden'));
    assert.deepEqual([step.restarted, step.flags], [true, 'false,false,false'], 'no bar drawn: no argument'); assert.deepEqual([step.r.opticalVolume, step.r.opticalVolumeActive], [true, false], 'the choice is kept');
    step = await launchedOpt(() => f.dock.setVolumeEdge('top'));
    assert.equal(step.flags, 'false,false,true', 'shown again: the argument is back');
    step = await launchedOpt(() => f.dock.setKeys(false));
    assert.deepEqual([step.restarted, step.flags, f.dock.readState().opticalVolume], [true, 'false,false,false', true], 'the opt-in survives the bar going off');
    step = await launchedOpt(() => f.dock.setKeys(true));
    assert.equal(step.flags, 'false,false,true');
    // The command line, for every combination of the optical switch, the bar and the edge.
    for (const o of [false, true]) for (const p of [false, true]) for (const e of ['left', 'hidden']) {
        f.dock.patchState({receiverVolume: false, bluetoothVolume: false, opticalVolume: o, volumePill: p, volumeEdge: e});
        const script = f.dock.startScript(), label = 'optical ' + o + ' bar ' + p + ' edge ' + e;
        assert.equal(/ --optical-volume( |$)/.test(script), o && p && e !== 'hidden', label); assert.equal(Dock.opticalActive(f.dock.readState()), o && p && e !== 'hidden', label);
        assert.ok(!/ --(receiver|bluetooth)-volume( |$)/.test(script), label + ': the others stay off');
    }
    // Rolled back when the launcher does not come back: only the optical switch returns.
    f.dock.patchState({receiverVolume: true, bluetoothVolume: true, opticalVolume: true, volumePill: true, volumeEdge: 'left'});
    notes.length = 0; f.tv.neverStarts = true;
    await assert.rejects(f.dock.setOpticalVolume(false), /did not start/);
    assert.deepEqual([f.dock.readState().receiverVolume, f.dock.readState().bluetoothVolume, f.dock.readState().opticalVolume], [true, true, true], 'rolled back, the others untouched'); assert.deepEqual(notes, [], 'optical rollback leaves interception alone');
    await assert.rejects(f.dock.setBluetoothVolume(false), /did not start/);
    assert.equal(f.dock.readState().opticalVolume, true, 'the Bluetooth rollback leaves optical on');
    await assert.rejects(f.dock.setVolumeEdge('hidden'), /did not start/);
    assert.equal(f.dock.readState().volumeEdge, 'left', 'the edge comes back with optical on');
    f.tv.neverStarts = false;
    f.dock.busy = true;
    await assert.rejects(f.dock.setOpticalVolume(false), /in progress/);
    assert.equal(f.dock.readState().opticalVolume, true, 'refused before anything is saved');
    f.dock.busy = false;
    f.dock.patchState({receiverVolume: false, bluetoothVolume: false, opticalVolume: false, volumePill: false, numberPad: false, volumeEdge: 'left'});

    // The launcher off: the choice is saved and nothing is started; the next start carries it, next to the receiver one.
    off = fixture();
    const btOff = await off.dock.setBluetoothVolume(true); off.dock.patchState({volumePill: true, receiverVolume: true});
    assert.equal(off.tv.started, undefined, 'nothing started while the launcher is off'); assert.equal(btOff.bluetoothVolumeActive, false, 'the bar is still off');
    await off.dock.enable();
    assert.ok(off.tv.started.includes(' --bluetooth-volume') && off.tv.started.includes(' --receiver-volume'), 'turned on later, the launcher starts with both');
    const opOff = fixture(); await opOff.dock.setOpticalVolume(true); opOff.dock.patchState({volumePill: true});
    assert.equal(opOff.tv.started, undefined, 'optical: nothing started while the launcher is off');
    await opOff.dock.enable(); assert.equal(flags(opOff.tv.started), 'false,false,true', 'turned on later, the launcher starts with optical only');

    // The active bar follows a new edge in custom mode even if the feedback flags stay the same (#468).
    const cb = fixture({running: true});
    cb.dock.customAppsFile = path.join(cb.tmp, 'custom.tsv');
    cb.dock.patchState({enabled: false, customApp: 'org.example.home', volumePill: true});
    const startedCb = async change => { cb.tv.started = null; await change(); return cb.tv.started; };
    const customFlags = sc => sc && ['--bluetooth-volume', '--receiver-volume'].filter(x => sc.includes(' ' + x)).join(',');
    let cscript = await startedCb(() => cb.dock.setBluetoothVolume(true));
    assert.ok(cscript && cscript.includes('--home-launch org.example.home')); assert.equal(customFlags(cscript), '--bluetooth-volume', 'the custom launcher restarts with the argument');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('hidden'));
    assert.equal(customFlags(cscript), '', 'hiding the bar drops it');
    assert.equal(await startedCb(() => cb.dock.setVolumeEdge('hidden')), null, 'nothing changed: the custom process is left alone');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('right'));
    assert.equal(customFlags(cscript), '--bluetooth-volume', 'shown again: the argument is back');
    cscript = await startedCb(() => cb.dock.setReceiverVolume(true));
    assert.equal(customFlags(cscript), '--bluetooth-volume,--receiver-volume', 'both on');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('bottom'));
    assert.equal(customFlags(cscript), '--bluetooth-volume,--receiver-volume');
    assert.ok(cscript.includes('--volume-edge bottom') && cscript.includes('--home-launch org.example.home'), 'move the bar on the running custom launcher');
    assert.equal(await startedCb(() => cb.dock.setVolumeEdge('bottom')), null, 'no change to the edge');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('hidden'));
    assert.equal(customFlags(cscript), '', 'both go with the bar');
    assert.equal(await startedCb(() => cb.dock.setBluetoothVolume(false)), null, 'not active while hidden: nothing to restart');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('left'));
    assert.equal(customFlags(cscript), '--receiver-volume', 'only the receiver one comes back');
    cscript = await startedCb(() => cb.dock.setReceiverVolume(false));
    assert.equal(customFlags(cscript), '');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('right'));
    assert.ok(cscript.includes('--volume-edge right') && !customFlags(cscript), 'active bar without external feedback');
    cscript = await startedCb(() => cb.dock.setOpticalVolume(true));
    assert.ok(cscript && cscript.includes('--home-launch org.example.home') && cscript.includes(' --optical-volume') && !customFlags(cscript), 'the custom launcher restarts with the optical argument only');
    cscript = await startedCb(() => cb.dock.setVolumeEdge('hidden'));
    assert.ok(cscript && !cscript.includes('--optical-volume'), 'hiding the bar drops it');
    assert.equal(await startedCb(() => cb.dock.setOpticalVolume(false)), null, 'not active while hidden: nothing to restart');
    assert.equal((await f.dock.setSourcesPage(false)).sourcesPage, false);
    assert.ok(f.tv.started.includes(' --no-sources'), 'off: the dock is started without its Sources page');
    assert.equal((await f.dock.setSourcesPage(true)).sourcesPage, true);
    assert.ok(!f.tv.started.includes('--no-sources'));
    await assert.rejects(f.dock.setSourcesPage(1), /Invalid value/);
    assert.equal(f.dock.readState().controlCenterHint, true, 'the Control center name is under the bar by default');
    assert.equal((await f.dock.setClock('12')).clock, '12');
    assert.ok(f.tv.started.includes(' --clock 12'), 'the clock: the dock is started with --clock 12');
    assert.equal((await f.dock.setClock('off')).clock, 'off');
    assert.ok(!f.tv.started.includes('--clock'), 'off: no --clock');
    await assert.rejects(f.dock.setClock('25'), /Invalid value/);
    assert.equal((await f.dock.setControlCenterHint(false)).controlCenterHint, false);
    assert.ok(f.tv.started.includes(' --no-cards-hint'), 'off: the dock is started without it');
    assert.equal((await f.dock.setControlCenterHint(true)).controlCenterHint, true);
    assert.ok(!f.tv.started.includes('--no-cards-hint'));
    f.tv.neverStarts = true;
    await assert.rejects(f.dock.setNameLabels(true), /did not start/);
    assert.equal(f.dock.readState().nameLabels, false, 'failed restart restores the choice');
    f.tv.neverStarts = false;

    // Autorun Smart Hub: switched off with the launcher, put back with it, only if the launcher changed it.
    f = fixture({autorun: 1});
    s = await f.dock.enable();
    assert.equal(f.tv.autorun, 0, 'Samsung Home no longer comes up at power-on');
    assert.equal(s.autorunSwitchedOff, true);
    await f.dock.enable();
    assert.equal(f.dock.readState().autorunWas, 1, 'a second enable does not forget the original value');
    s = await f.dock.disable();
    assert.equal(f.tv.autorun, 1, 'turned back on with the launcher off');
    assert.equal(s.autorunSwitchedOff, false);
    f = fixture({autorun: 0});
    await f.dock.enable();
    await f.dock.disable();
    assert.equal(f.tv.autorun, 0, 'the user had it off already: left off');
    f = fixture({autorun: 1});
    await f.dock.enable();
    f.tv.autorun = 1;   // the user switched it on again in Samsung's menu while the launcher was on
    f.tv.scripts.length = 0;
    await f.dock.disable();
    assert.ok(!f.tv.scripts.some(c => c.startsWith('echo') && Buffer.from(c.split(' ')[1], 'base64').toString().includes('vconftool set')), 'nothing to put back');
    assert.equal(f.dock.readState().autorunWas, null);

    // Samsung's preview updater only feeds Home's tiles: stopped with the launcher, started again when it goes off.
    {
        const dec = c => c.startsWith('echo ') ? Buffer.from(c.split(' ')[1], 'base64').toString() : c;
        f = fixture();
        f.tv.scripts.length = 0;
        await f.dock.enable();
        assert.ok(f.tv.scripts.map(dec).some(c => c.includes('systemctl stop --no-block com.samsung.tv.preview-updater.service') && c.includes('app_launcher -k com.samsung.tv.preview-updater')), 'stopped at start');
        f.tv.scripts.length = 0;
        await f.dock.disable();
        assert.ok(f.tv.scripts.map(dec).some(c => c.includes('systemctl start --no-block com.samsung.tv.preview-updater.service')), 'started again when off');
    }

    // Switching on fails when the dock never appears: back to how it was, with the reason.
    f = fixture({neverStarts: true, log: 'fatal: no display'});
    await assert.rejects(f.dock.enable(), /did not start.*fatal: no display/);
    assert.equal(f.dock.readState().enabled, false, 'not remembered as on');
    assert.equal(f.tv.csfs, true, 'Samsung Home was never touched');
    assert.ok(f.tv.stopped >= 1, 'a half-started dock is stopped');
    assert.match((await f.dock.status()).error, /did not start/);
    assert.equal((await f.dock.status()).busy, false);

    // #478: a normal pre-map from the previous run must not become the failure reason.
    const previousLine = '23:51:26.131 window pre-mapped and released';
    const oldLog = '23:51:25.640 elm_run\n' + previousLine;
    f = fixture({neverStarts: true, log: oldLog, previousLine});
    await assert.rejects(f.dock.enable(), /did not start\. No new log lines\. Host: /);
    assert.equal((await f.dock.status()).log, oldLog, 'diagnostic history is kept');
    f.tv.log += '\n23:52:30.000 fatal: no display';
    await assert.rejects(f.dock.enable(), /Last log lines: 23:52:30.000 fatal: no display/);

    // A Home row that cannot be read stops everything before the dock is started.
    f = fixture({homeData: ''});
    await assert.rejects(f.dock.enable(), /empty or unreadable/);
    assert.ok(!f.tv.started, 'the dock was not started');
    assert.equal(f.dock.readState().enabled, false);

    // Two changes at once: the second is refused.
    f = fixture();
    const first = f.dock.enable();
    await assert.rejects(f.dock.disable(), /in progress/);
    await first;

    // Switching off: the setting goes first, then the process; Samsung's Home is left to open on the next Home press.
    f = fixture();
    await f.dock.enable();
    s = await f.dock.disable();
    assert.equal(s.enabled, false);
    assert.equal(s.running, false);
    assert.ok(!f.tv.scripts.some(c => /^app_launcher -s /.test(c)), 'the screen is not switched under the viewer');

    // Supervision: only when on, installed, and the agent is up.
    f = fixture();
    assert.equal(await f.dock.supervise(true), null, 'off: nothing to do');
    await f.dock.enable();
    f.tv.running = false;
    assert.equal(await f.dock.supervise(false), null, 'agent not connected yet: wait');
    assert.equal(await f.dock.supervise(true), 'started', 'dock died: started again');
    assert.equal(f.tv.running, true);
    assert.equal(await f.dock.supervise(true), 'running', 'alive: left alone');

    // After a reboot the service sees the setting but no process, and starts it.
    const tmpState = f.dock.stateFile;
    const reborn = fixture();
    fs.writeFileSync(reborn.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
    assert.equal(await reborn.dock.supervise(true), 'started');
    assert.equal(reborn.tv.running, true);

    // Failures back off but never switch the setting off: a slow boot must not cost the launcher for good.
    const bad = fixture({neverStarts: true});
    fs.writeFileSync(bad.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
    assert.equal(await bad.dock.supervise(true), 'failed');
    assert.equal(await bad.dock.supervise(true), null, 'backing off: not tried again at once');
    for (let i = 0; i < 6; i++) { bad.tv.clock += 301000; await bad.dock.supervise(true); }
    assert.equal(bad.dock.readState().enabled, true, 'still on after repeated failures');
    assert.match(bad.dock.lastError, /keeps trying/);
    assert.ok(bad.dock.nextTry - bad.tv.clock <= 300000, 'the wait between tries is capped at five minutes');
    bad.tv.neverStarts = false; bad.dock.nextTry = 0;
    assert.equal(await bad.dock.supervise(true), 'started', 'it starts as soon as the TV lets it');
    assert.equal(bad.dock.lastError, null);

    // Right after a boot a start gets a long wait; later it does not (and nothing waits when it comes up at once).
    const slow = fixture({neverStarts: true});
    slow.dock.uptime = () => 40;
    const t0 = slow.tv.clock;
    await assert.rejects(slow.dock.waitRunning(), /did not start/);
    assert.ok(slow.tv.clock - t0 > 60000, 'boot window: waited ' + (slow.tv.clock - t0) + ' ms');
    slow.dock.uptime = () => 90000;
    const t1 = slow.tv.clock;
    await assert.rejects(slow.dock.waitRunning(), /did not start/);
    assert.ok(slow.tv.clock - t1 < 20000, 'normal uptime: short wait');

    // A start after a boot uses the list saved by the last start, then refreshes it once the dock is up.
    const quick = fixture();
    await quick.dock.enable();
    quick.tv.running = false;
    quick.tv.scripts.length = 0;
    quick.tv.homeData = HOME_DATA.replace(hex('Netflix'), hex('Netflix 4K'));
    quick.dock.uptime = () => 40;
    assert.equal(await quick.dock.supervise(true), 'started');
    const order = quick.tv.scripts.map(c => c.startsWith('echo') ? Buffer.from(c.split(' ')[1], 'base64').toString() : c);
    const iStart = order.findIndex(c => c.includes('setsid nohup')), iRead = order.findIndex(c => c.includes('.appLayerCache'));
    assert.ok(iStart >= 0 && iRead === -1, 'the dock is started without reading the Home row first (or at all while booting)');
    await new Promise(r => setImmediate(r));
    assert.ok(!fs.readFileSync(path.join(quick.tmp, 'apps.tsv'), 'utf8').includes('Netflix 4K'), 'not rewritten while the TV is still booting');
    quick.dock.uptime = () => 400;
    assert.equal(await quick.dock.supervise(true), 'running');
    await new Promise(r => setImmediate(r));
    assert.ok(fs.readFileSync(path.join(quick.tmp, 'apps.tsv'), 'utf8').includes('Netflix 4K'), 'the list is refreshed for the next start once the TV settled');
    // No saved list yet (first run): the list is built first, as in enable().
    const fresh = fixture();
    fs.writeFileSync(fresh.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
    await fresh.dock.supervise(true);
    const o2 = fresh.tv.scripts.map(c => c.startsWith('echo') ? Buffer.from(c.split(' ')[1], 'base64').toString() : c);
    assert.ok(o2.findIndex(c => c.includes('.appLayerCache')) < o2.findIndex(c => c.includes('setsid nohup')), 'no saved list: read it first');

    // Refresh needs the dock to be on.
    f = fixture();
    await assert.rejects(f.dock.refresh(), /off/);
    await f.dock.enable();
    f.tv.homeData = HOME_DATA.replace(hex('Netflix'), hex('Netflix HD'));
    await f.dock.refresh();
    assert.ok(fs.readFileSync(path.join(f.tmp, 'apps.tsv'), 'utf8').includes('Netflix HD'));

    // Fix TizenTube and the preview data
    const TT = [
        'F|csfs', 'O|d/webapp@tt', 'O|d/webapp@aaa',
        'R|' + hex('tt') + '|' + hex('TizenTube') + '|' + hex('xvvl3S1TT1.TizenTubeStandalone') + '|0',
        'R|' + hex('yt') + '|' + hex('YouTube') + '|' + hex('9Ur5IzDKqV.TizenYouTube') + '|0',
        'R|' + hex('aaa') + '|' + hex('Netflix') + '|' + hex('org.tizen.netflix-app') + '|0',
        'I|tt|/opt/share/webappservice/apps_icon/all/tt/icon.png', 'I|yt|/opt/share/webappservice/apps_icon/all/yt/224x224.png',
        'I|aaa|/opt/share/webappservice/apps_icon/all/aaa/224x224.png'
    ].join('\n');
    f = fixture({homeData: TT});
    await assert.rejects(f.dock.setFixTizenTube('yes'), /Invalid value/);
    s = await f.dock.setFixTizenTube(true);
    assert.equal(s.fixTizenTube, true, 'saved while the launcher is off');
    assert.equal(s.enabled, false);
    assert.ok(!f.tv.started, 'the launcher is not started by the fix');
    assert.ok(fs.readFileSync(path.join(f.tmp, 'apps.tsv'), 'utf8').includes('tizentube'), 'off: the list for the page preview follows the choice');
    // The page preview: with no list yet, the page's status reads it once; the plain status never touches the TV
    fs.unlinkSync(path.join(f.tmp, 'apps.tsv'));
    s = await f.dock.status(); assert.deepEqual(s.entries, [], 'plain status: no TV read');
    s = await f.dock.status({preview: true}); assert.ok(s.entries.length > 0, 'preview status reads the list before the launcher was ever on');
    assert.ok('audioOutput' in s, 'the dashboard read says where the sound goes (null when the TV cannot say)');
    assert.equal(s.enabled, false); assert.ok(!f.tv.started, 'and starts nothing');
    s = await f.dock.enable();
    assert.equal(s.fixTizenTube, true, 'turning the launcher on keeps the choice');
    let tsv = fs.readFileSync(path.join(f.tmp, 'apps.tsv'), 'utf8');
    assert.ok(tsv.includes('tizentube\tTizenTube\txvvl3S1TT1.TizenTubeStandalone\t\t/opt/share/webappservice/apps_icon/all/yt/224x224.png\tcom.samsung.tv.cobalt-yt'), 'YouTube icon and kill-first in the list');
    assert.deepEqual(s.entries.map(e => e.slug), ['tizentube', 'netflix', 'allapps', 'samsunghome']);
    assert.equal(s.entries[0].killFirst, 'com.samsung.tv.cobalt-yt');
    assert.equal(s.entries[2].system, true); assert.equal(s.entries[3].system, true); assert.equal(s.entries[1].system, false);
    s = await f.dock.setFixTizenTube(false);
    assert.equal(s.fixTizenTube, false);
    assert.equal(s.enabled, true, 'the launcher stays on');
    tsv = fs.readFileSync(path.join(f.tmp, 'apps.tsv'), 'utf8');
    assert.ok(!tsv.includes('cobalt-yt') && tsv.includes('/all/tt/icon.png'), 'off again: the list is rebuilt without it');
    f.tv.neverStarts = true; f.tv.running = false;
    await assert.rejects(f.dock.setFixTizenTube(true), /did not start/);
    assert.equal(f.dock.readState().fixTizenTube, false, 'a failed rebuild puts the choice back');

    // Preview icons: only a real PNG, only from safe places
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('data')]);
    f = fixture({homeData: TT});
    await f.dock.enable();
    fs.mkdirSync(path.join(f.tmp, 'dock', 'res', 'icons'), {recursive: true});
    fs.writeFileSync(path.join(f.tmp, 'dock', 'res', 'icons', 'settings.png'), png);
    assert.ok(f.dock.iconFile('settings').equals(png), 'a packaged icon is served');
    assert.equal(f.dock.iconFile('../settings'), null, 'no path tricks');
    assert.equal(f.dock.iconFile('nope'), null);
    assert.equal(f.dock.iconFile('netflix'), null, 'an icon that is not readable here gives nothing, not an error');
    fs.writeFileSync(f.dock.appsFile, '# x\nevil\tEvil\tx.evil\t\t/etc/passwd\nnet\tNet\tx.net\t\t/opt/usr/apps/a/../../b.png\n');
    assert.equal(f.dock.iconFile('evil'), null, 'a path outside the icon places is never read');
    assert.equal(f.dock.iconFile('net'), null, 'nor one with parent directories');

    // A WebP (Samsung's HDMI pictures on 2025 TVs) is served too, and named as such; anything else is not.
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
    assert.equal(require('../service/dock.js').Dock.imageType(webp), 'image/webp');
    assert.equal(require('../service/dock.js').Dock.imageType(png), 'image/png');
    assert.equal(require('../service/dock.js').Dock.imageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null, 'an SVG is never served as a picture');
    fs.writeFileSync(path.join(f.tmp, 'dock', 'res', 'icons', 'settings.png'), webp);
    assert.ok(f.dock.iconFile('settings').equals(webp), 'a WebP icon is served');

    // Source switches persist like other launcher options and revert failed changes. Samsung's Home-row HDMI tiles are no longer a
    // switch: they always arrive. Samsung's HDMI pictures are on unless turned off with the switch (an old stored off was a default).
    f = fixture();
    assert.equal(f.dock.readState().showHomeSources,true);
    assert.equal(f.dock.readState().useSourceImages,true,'Samsung pictures on by default');
    await f.dock.writeCatalog();
    assert.equal(JSON.parse(fs.readFileSync(f.dock.stateFile)).useSourceImages,true,'fresh defaults persist before creating generated lists');
    await assert.rejects(f.dock.setSourceOption('other',true),/Invalid source option/);
    await assert.rejects(f.dock.setSourceOption('showHomeSources',false),/Invalid source option/,'Home-row HDMI tiles are not a switch any more');
    await assert.rejects(f.dock.setSourceOption('useSourceImages','yes'),/Invalid source option/);
    await f.dock.setSourceOption('useSourceImages',false);
    await f.dock.setSourceOption('useSourceImages',true);
    assert.equal(f.dock.readState().useSourceImages,true);
    await f.dock.enable();
    const previousCatalog=fs.readFileSync(f.dock.appsFile,'utf8'), exec=f.dock.execute;
    let failOnce=true;
    f.dock.execute=async function(cmd){
        if(failOnce && Buffer.from(cmd.split(' ')[1]||'', 'base64').toString().includes('.appLayerCache')) {
            failOnce=false;return {exit_code:1,stderr:'read failed'};
        }
        return exec(cmd);
    };
    await assert.rejects(f.dock.setSourceOption('useSourceImages',false),/read failed/);
    assert.equal(f.dock.readState().useSourceImages,true,'failed changes restore persisted state');
    assert.equal(fs.readFileSync(f.dock.appsFile,'utf8'),previousCatalog,'failed changes restore the generated catalog');
    assert.equal(f.tv.running,true,'previous launcher relaunched after failed change');

    // The choice stays across restarts; an off stored by an older Vetro (its default, written into the state) reads as on.
    f=fixture();
    await f.dock.setSourceOption('useSourceImages',false);
    const reloaded=new Dock({execute:f.dock.execute,dir:f.dock.dir,stateFile:f.dock.stateFile,appsFile:f.dock.appsFile});
    assert.equal(reloaded.readState().useSourceImages,false,'an off chosen with the switch stays off');
    f=fixture(); fs.writeFileSync(f.dock.stateFile,JSON.stringify({showHomeSources:false,useSourceImages:false}));
    assert.equal(f.dock.readState().useSourceImages,true,'an older stored off was a default: on');
    assert.equal(f.dock.readState().showHomeSources,true,'an older stored Home-sources off: the tiles arrive');

    f=fixture(); fs.writeFileSync(f.dock.stateFile,'broken existing state');
    await assert.rejects(f.dock.setSourceOption('useSourceImages',false),/Cannot read launcher preferences/);
    await assert.rejects(f.dock.writeCatalog(),/Cannot read launcher preferences/);
    assert.equal(fs.readFileSync(f.dock.stateFile,'utf8'),'broken existing state','migration never overwrites malformed state');

    // Samsung's Home started by the TV at boot: closed once when the dock is up, never in the boot window, never twice.
    f = fixture({running: true});
    f.dock.patchState({enabled: true});
    f.dock.serviceStart = 95;                           // this run of the service came up with the TV
    f.dock.uptime = () => 100;
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.csfs, true, 'boot window: Samsung Home left alone');
    f.dock.uptime = () => 1000;
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.csfs, false, 'settled: Samsung Home closed');
    // Samsung's Home on screen by its window (Q80A 2026-11-22, enlightenment_info -topvwins rows as printed there): on 2021 firmware the
    // fullscreen app key kept naming YouTube with Home open over it
    {
        const awk = dockModule.HOME_ON_SCREEN_AWK;
        const shown = '  3 0x008feb30    158  30887   1920  1080      0      0   O         32  -1    0    0   1   V     1      DV     0          /usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const afterBack = ' 13 0x008feb30    158  30887   1920  1080      0      0             32  -1    2    1   1   V     0      NO     0          /usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const youtube = '  3 0x00a57fc8    110  16032   1920  1080      0      0   O         24  -1    0    0   1   V     1      DV     0          cobalt-app';
        const media = '  4 0x00a57fc9    111  16040   1920  1080      0      0             24  -1    0    0   1   V     1      DV     0          com.samsung.tv.home.media';
        const onScreen = rows => require('child_process').spawnSync('awk', [awk], {input: rows.join('\n') + '\n'}).status === 0;
        assert.equal(onScreen([youtube, shown]), true, 'Home open over YouTube');
        assert.equal(onScreen([youtube, afterBack, afterBack]), false, 'after Back: iconified and covered');
        assert.equal(onScreen([youtube, media]), false, 'only csfs\'s window counts');
        const unmapped = ' 15 0x00aac910    156  26594   1920  1080      0      0             32  -1   -1    0   0   N     0      NO     0          /usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        assert.equal(onScreen([youtube, unmapped]), false, 'csfs not mapped (row as the Q80A prints it): not on screen');
        assert.equal(onScreen([]), false, 'no enlightenment_info: nothing on screen');
        // Tizen 9 (S90C): optional TP column, Vsbt=-1 / Map=N / Vis=0 preload/hidden rows
        const t9Shown = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0   O         24   1    0    0   1   V     1      DV    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9UnderDock = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    0    0   1   V     1      CL    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9Partial = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    1    0   1   V     1      CL    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9TpShown = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    0    0   1   V     1      CL    0     Y     /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9AfterBack = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    2    1   1   V     0      NO    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9TpHidden = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    2    1   1   V     0      NO    0     Y     /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9PreloadUnmapped = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1   -1    0   0   N     0      NO    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9HiddenVsbtNeg = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1   -1    0   1   V     0      NO    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9Invisible = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    0    0   0   V     0      NO    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const t9Unmapped = ' 12 0x019e0a08    270   2303   1920  1080      0      0     0             24   1    0    0   1   N     0      NO    0           /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        const malformed = ' 12 0x019e0a08 /opt/usr/apps/com.samsung.tv.csfs/bin/csfs.dll';
        assert.equal(onScreen([youtube, t9Shown]), true, 'Tizen 9: Home fullscreen');
        assert.equal(onScreen([youtube, t9UnderDock]), true, 'Tizen 9: Vetro Dock over Home');
        assert.equal(onScreen([youtube, t9Partial]), true, 'Tizen 9: partially obscured Home');
        assert.equal(onScreen([youtube, t9TpShown]), true, 'Tizen 9: Home shown with populated TP column');
        assert.equal(onScreen([youtube, t9AfterBack]), false, 'Tizen 9: Home hidden after Back');
        assert.equal(onScreen([youtube, t9TpHidden]), false, 'Tizen 9: Home hidden with populated TP column');
        assert.equal(onScreen([youtube, t9PreloadUnmapped]), false, 'Tizen 9: preloaded unmapped csfs.dll');
        assert.equal(onScreen([youtube, t9HiddenVsbtNeg]), false, 'Tizen 9: hidden csfs.dll with Vsbt=-1');
        assert.equal(onScreen([youtube, t9Invisible]), false, 'Tizen 9: mapped but Vis=0');
        assert.equal(onScreen([youtube, t9Unmapped]), false, 'Tizen 9: Vis=1 but Map=N');
        assert.equal(onScreen([malformed]), false, 'malformed short row does not match or crash');
        const probe = dockModule.idleHomeScript(true);
        assert.ok(probe.indexOf('topvwins') > probe.indexOf('current_fullscreen_appid') && probe.indexOf('topvwins') < probe.indexOf('app_launcher -k'), 'asked before anything is closed');
        assert.ok(probe.indexOf('home_shown') > probe.indexOf('current_fullscreen_appid') && probe.indexOf('home_shown') < probe.indexOf('app_launcher -k'), 'home_shown also asked before anything is closed');
    }
    // #278: not while Samsung's Home is the app on screen, and asked again at the next round
    {
        const g = fixture({running: true});
        g.dock.patchState({enabled: true});
        g.dock.serviceStart = 95; g.dock.uptime = () => 1000; g.tv.fullscreenHome = true;
        await g.dock.supervise(true);
        assert.equal(g.tv.csfs, true, 'Samsung Home on screen: left alone');
        assert.ok(!g.dock.homeClosed, 'and not marked done');
        g.tv.fullscreenHome = false;
        await g.dock.supervise(true);
        assert.equal(g.tv.csfs, false, 'closed at the next round once it is in the background');
        assert.equal(g.dock.homeClosed, true);
        assert.match(g.dock.startScript(), /DOTNET_EnableDiagnostics=0/);
        assert.match(g.dock.startScript(), /COMPlus_EnableDiagnostics=0/);
        const all = g.tv.scripts.map(c => /^echo \S+ \| base64 -d \| sh$/.test(c) ? Buffer.from(c.split(' ')[1], 'base64').toString() : c).join('\n');
        assert.ok(all.includes('app_launcher -k com.samsung.tv.home.media') && all.includes('app_launcher -k com.samsung.tv.home.sidebar'), 'Home\'s media hub and sidebar too (the Home of 2022 and later TVs)');
        assert.match(all, /grep -qE "\(\^\|\[\._\]\)\(csfs\|home\\\.media\|home\\\.sidebar\)\$"/, 'the probe counts the media hub and the sidebar as Samsung Home');
    }
    f.tv.csfs = true;                                   // opened again on purpose from the dock
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.csfs, true, 'closed only once per service run');


    // #206: the launcher is opened once at power-on (the TV-side script checks the firmware and the app in front), never later, never twice.
    f = fixture({running: true});
    f.dock.patchState({enabled: true});
    f.dock.serviceStart = 95; f.dock.uptime = () => 140; f.tv.rootApp = true;
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.powerOnShows, 1, 'shown once right after the boot');
    assert.ok(f.tv.scripts.some(c => /^echo \S+ \| base64 -d \| sh$/.test(c) && /current_fullscreen_appid[\s\S]*org\.tizen\.tv-viewer[\s\S]*echo show/.test(Buffer.from(c.split(' ')[1], 'base64').toString())),
        'only while tv-viewer is in front, through the launcher pipe');
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.powerOnShows, 1, 'not twice');
    f = fixture({running: true});
    f.dock.patchState({enabled: true});
    f.dock.serviceStart = 95; f.dock.uptime = () => 900;
    await f.dock.supervise(true);
    assert.equal(f.tv.powerOnShows || 0, 0, 'too long after the boot: nothing');
    f = fixture({running: true});
    f.dock.patchState({enabled: true, customApp: 'org.example.app'});
    f.dock.serviceStart = 95; f.dock.uptime = () => 140;
    await f.dock.supervise(true);
    assert.equal(f.tv.powerOnShows || 0, 0, 'custom launcher: nothing');

    // A service that restarts long after the boot (an update, a crash) leaves a Samsung Home on screen alone: the user opened it.
    f = fixture({running: true});
    f.dock.patchState({enabled: true});
    f.dock.serviceStart = 5000;
    f.dock.uptime = () => 5010;
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.csfs, true, 'service restarted after the boot: Samsung Home is not closed');

    // One probe that fails while the dock is starting is "not seen yet", not a failed start.
    {
        const t = fixture();
        fs.writeFileSync(t.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        const probe = t.dock.probe.bind(t.dock); let failed = 0;
        t.dock.probe = function () { if (failed++ === 1) return Promise.reject(new Error('root agent reconnecting')); return probe(); };
        assert.equal(await t.dock.supervise(true), 'started', 'a rejected probe during the wait does not fail the start');
        assert.equal(t.dock.lastError, null);
    }

    // Boot start (#179): a start script that outlives its wait is not a failure when the dock comes up from it, the retry inside the
    // boot window is short, a stale warning clears once the dock is seen running, and the status records where the time went.
    {
        const t = fixture();
        t.dock.uptime = () => 40;
        fs.writeFileSync(t.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        const exec = t.dock.execute, waits = [];
        t.dock.execute = async (cmd, ms) => {
            const r = await exec(cmd, ms);
            if (cmd.startsWith('echo ') && Buffer.from(cmd.split(' ')[1], 'base64').toString().includes('setsid nohup')) { waits.push(ms); return {exit_code: null, timed_out: true, stdout: ''}; }
            return r;
        };
        assert.equal(t.dock.bootSettled(), false, 'launcher on and not up yet: other boot tasks wait');
        assert.equal(await t.dock.supervise(true), 'started', 'a timed-out start script is not a failure when the dock is up');
        assert.equal(waits[0], 75000, 'inside the boot window the start script gets the long wait');
        assert.equal(t.dock.failures, 0);
        assert.equal(t.dock.lastError, null);
        const tl = (await t.dock.status()).bootTimeline;
        assert.equal(tl.agentSeen, 40); assert.equal(tl.startIssued, 40); assert.equal(tl.running, 40); assert.equal(tl.startTimedOut, true);
        assert.equal(typeof tl.startCallMs, 'number');
        assert.equal(t.dock.bootSettled(), true, 'dock is up: other boot tasks may run');

        const late = fixture();
        late.dock.uptime = () => 4000;
        fs.writeFileSync(late.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        const lateExec = late.dock.execute, lateWaits = [];
        late.dock.execute = async (cmd, ms) => { if (cmd.startsWith('echo ') && Buffer.from(cmd.split(' ')[1], 'base64').toString().includes('setsid nohup')) lateWaits.push(ms); return lateExec(cmd, ms); };
        assert.equal(await late.dock.supervise(true), 'started');
        assert.equal(lateWaits[0], 10000, 'outside the boot window the wait stays short');

        const stuck = fixture({neverStarts: true});
        stuck.dock.uptime = () => 40;
        fs.writeFileSync(stuck.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        assert.equal(await stuck.dock.supervise(true), 'failed');
        assert.equal(stuck.dock.nextTry - stuck.tv.clock, 10000, 'first retry inside the boot window is 10 s');
        assert.equal(stuck.dock.bootSettled(), true, 'a launcher that does not come up (75 s wait spent) cannot hold the other boot tasks for ever');
        const gated = fixture();
        fs.writeFileSync(gated.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        gated.dock.agentSeenAt = gated.tv.clock - 30000;
        assert.equal(gated.dock.bootSettled(), false, '30 s after the agent connected the gate is still closed');
        gated.tv.clock += 31000;
        assert.equal(gated.dock.bootSettled(), true, 'and it opens after 60 s');
        stuck.tv.running = true; stuck.dock.nextTry = 0;
        assert.equal(await stuck.dock.supervise(true), 'running');
        assert.equal(stuck.dock.lastError, null, 'the earlier "failed" warning clears once the dock is seen running');

        const off = fixture();
        assert.equal(off.dock.bootSettled(), true, 'launcher off: nothing to wait for');
    }

    // A launcher started by another build of Vetro (the package installed again over a running one) is restarted once.
    {
        const t = fixture({running: true});
        fs.writeFileSync(t.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        t.dock.build = '0.5.1+abc';
        const starts = () => t.tv.scripts.filter(c => /^echo /.test(c) && Buffer.from(c.split(' ')[1], 'base64').toString().includes('setsid nohup')).length;
        assert.equal(await t.dock.supervise(true), 'started', 'running, but started by an unknown build: started again');
        assert.equal(starts(), 1);
        assert.equal(t.dock.readState().build, '0.5.1+abc', 'the build that started it is remembered');
        assert.equal(await t.dock.supervise(true), 'running');
        assert.equal(starts(), 1, 'and only once');
        const again = new Dock({execute: t.dock.execute, dir: t.dock.dir, stateFile: t.dock.stateFile, appsFile: t.dock.appsFile, build: '0.5.1+abc', sleep: t.dock.sleep, now: t.dock.now});
        assert.equal(await again.supervise(true), 'running', 'a restart of the same build leaves the launcher alone');
        assert.equal(starts(), 1);
        await again.restartAfterUpdate();
        assert.equal(starts(), 1, 'after an update the launcher this build already started is not started twice');
        const next = new Dock({execute: t.dock.execute, dir: t.dock.dir, stateFile: t.dock.stateFile, appsFile: t.dock.appsFile, build: '0.5.2+def', sleep: t.dock.sleep, now: t.dock.now});
        await next.restartAfterUpdate();
        assert.equal(starts(), 2, 'a new build restarts it after its update');
        // Go back, then the same update again: the state still names this build, but the launcher that runs is the one the
        // older Vetro started in between (another process). It is started again, once; the supervision sees it as well.
        assert.equal(next.readState().buildPid, 4242, 'the process a build started is remembered with it');
        const mk = () => new Dock({execute: t.dock.execute, dir: t.dock.dir, stateFile: t.dock.stateFile, appsFile: t.dock.appsFile, build: '0.5.2+def', sleep: t.dock.sleep, now: t.dock.now});
        t.tv.pid = 5151;
        const redo = mk();
        await redo.restartAfterUpdate();
        assert.equal(starts(), 3, 'same build in the state, another process running: started again after the update');
        assert.equal(redo.readState().buildPid, 5151);
        const same = mk();
        await same.restartAfterUpdate();
        assert.equal(await same.supervise(true), 'running');
        assert.equal(starts(), 3, 'and left alone when it is the process this build started');
        t.tv.pid = 6262;
        assert.equal(await mk().supervise(true), 'started', 'the supervision restarts a process of another Vetro too');
        assert.equal(starts(), 4);
        t.tv.pid = undefined;
        // A state that cannot be saved must not turn into a restart at every round.
        const ro = fixture({running: true});
        fs.writeFileSync(ro.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        ro.dock.build = 'x';
        const patch = ro.dock.patchState.bind(ro.dock);
        ro.dock.patchState = function (p) { if (p && p.build) throw new Error('read-only'); return patch(p); };
        assert.equal(await ro.dock.supervise(true), 'started');
        assert.equal(await ro.dock.supervise(true), 'running', 'restarted once per run even when the build cannot be saved');
        // Without a build id (tests, older callers) nothing changes.
        const plain = fixture({running: true});
        fs.writeFileSync(plain.dock.stateFile, JSON.stringify({enabled: true, since: 5}));
        assert.equal(await plain.dock.supervise(true), 'running');
    }

    // The TV restarted after Vetro was installed again over 0.5.0: nothing runs, and the lists on disk are the ones 0.5.0 wrote (an
    // apps list without row keys, no All apps list). The quick start after the boot uses them; once the boot has settled the
    // launcher is started again, once, from lists this build writes.
    {
        const t = fixture();
        fs.writeFileSync(t.dock.stateFile, JSON.stringify({enabled: true, since: 5, fixTizenTube: false, noMotion: false, autorunWas: 1,
            customApp: null, customSince: null, customHomeDisabled: false, showHomeSources: false, useSourceImages: false}));
        fs.writeFileSync(t.dock.appsFile, '# written by Vetro\nnetflix\tNetflix\torg.tizen.netflix-app\nsettings\tSettings\tkey:XF86SysMenu\torg.tizen.menu\n');
        t.dock.build = '0.5.1+abc';
        let up = 120;
        t.dock.uptime = () => up;
        const starts = () => t.tv.scripts.map(c => /^echo /.test(c) ? Buffer.from(c.split(' ')[1], 'base64').toString() : '').filter(s => s.includes('setsid nohup'));
        assert.equal(await t.dock.supervise(true), 'started', 'boot: started at once');
        assert.equal(starts().length, 1);
        assert.ok(!starts()[0].includes('--all-apps'), 'the quick start had only the old lists');
        assert.equal(await t.dock.supervise(true), 'running', 'inside the boot window it is left alone');
        up = 400;
        assert.equal(await t.dock.supervise(true), 'started', 'after the boot window: started again from new lists');
        assert.equal(starts().length, 2);
        assert.ok(starts()[1].includes('--all-apps'), 'with the All apps list: ' + starts()[1]);
        assert.ok(t.dock.entries().every(e => e.key || e.system), 'the apps list now has row keys');
        assert.equal(await t.dock.supervise(true), 'running');
        assert.equal(starts().length, 2, 'once');
        const again = new Dock({execute: t.dock.execute, dir: t.dock.dir, stateFile: t.dock.stateFile, appsFile: t.dock.appsFile, build: '0.5.1+abc',
            sleep: t.dock.sleep, now: t.dock.now, uptime: () => 9999});
        assert.equal(await again.supervise(true), 'running', 'a later run of the service finds the new lists and leaves it alone');
        assert.equal(starts().length, 2);
        // the custom launcher has no All apps list: never restarted for it
        const c = fixture({running: true});
        fs.writeFileSync(c.dock.stateFile, JSON.stringify({customApp: 'org.example.kodi', customSince: 1}));
        fs.writeFileSync(c.dock.appsFile, 'netflix\tNetflix\torg.tizen.netflix-app\n');
        c.dock.uptime = () => 9999; c.dock.appCheck = async () => ({ok: true});
        assert.equal(await c.dock.supervise(true), 'running');
    }

    // The launcher's own calls to Vetro go to the port this build answers on.
    {
        const t = fixture();
        assert.ok(!/--service-port/.test(t.dock.startScript()), 'no port given: the launcher keeps its default');
        t.dock.port = () => 9000;
        assert.ok(/ --service-port 9000 /.test(t.dock.startScript()));
        t.dock.port = '9000; reboot';
        assert.ok(!/--service-port/.test(t.dock.startScript()), 'only a number in range reaches the command line');
    }

    // The custom launcher given up by the supervision: the remote bridge is told, as when the mode is switched off by hand.
    {
        const t = fixture();
        let told = 0;
        t.dock.onVolumeChange = () => { told++; };
        t.dock.leaveCustom = async () => {};
        assert.equal(await t.dock.giveUpCustom('the app is gone.'), 'reverted');
        assert.equal(told, 1, 'giveUpCustom tells the bridge that the keys changed');
        t.dock.leaveCustom = async () => { throw new Error('no agent'); };
        assert.equal(await t.dock.giveUpCustom('the app is gone.'), 'failed');
        assert.equal(told, 2);
    }

    // maintainIdleHome: 10 min idle countdown, no helper respawn loop, foreground reset, post-wake sweep, and setCloseIdleHome toggle.
    {
        const ih = fixture({running: true});
        ih.dock.patchState({enabled: true});
        ih.dock.serviceStart = 50; ih.dock.uptime = () => 1000;
        let idleMode = 'bg:csfs', idleChecks = 0, idleKills = 0;
        const origIhExec = ih.dock.execute;
        ih.dock.execute = async cmd => {
            if (/^echo (\S+) \| base64 -d \| sh$/.test(cmd)) {
                const sh = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                if (sh.includes('current_fullscreen_appid') && sh.includes('preview-updater')) {
                    idleChecks++;
                    if (sh.includes('app_launcher -k')) {
                        if (idleMode === 'fg' || idleMode === 'off') return {exit_code: 0, stdout: idleMode + '\n'};
                        idleKills++;
                        return {exit_code: 0, stdout: idleMode === 'bg:csfs' ? 'closed:csfs\n' : 'closed:helpers\n'};
                    }
                    return {exit_code: 0, stdout: idleMode + '\n'};
                }
            }
            return origIhExec(cmd);
        };
        await ih.dock.supervise(true); // sets homeClosed = true & homeCheckedAt = now
        ih.tv.clock += 120000;        // +2 min -> poll sees bg:csfs, starts 10 min countdown
        idleChecks = 0; idleKills = 0; ih.dock.idleHomeClosed = false;
        await ih.dock.supervise(true);
        assert.equal(idleChecks, 1); assert.equal(idleKills, 0, 'does not kill immediately on first bg observation');
        ih.tv.clock += 540000;        // +9 min total (< 10 min)
        await ih.dock.supervise(true);
        assert.equal(idleKills, 0, 'keeps Samsung Home warm before 10 min idle');
        ih.tv.clock += 120000;        // +11 min total (>= 10 min)
        await ih.dock.supervise(true);
        assert.equal(idleKills, 1, 'closes idle Samsung Home after 10 min in background');
        assert.equal(ih.dock.idleHomeClears, 1);
        // Helper respawn alone (bg:helpers while idleHomeClosed=true) must not cause a kill loop:
        idleMode = 'bg:helpers';
        ih.tv.clock += 700000;
        await ih.dock.supervise(true);
        assert.equal(idleKills, 1, 'ignores stubborn helper respawn without restarting countdown');
        // Opening Samsung Home again (fg) resets cleanly:
        idleMode = 'fg';
        ih.tv.clock += 120000;
        await ih.dock.supervise(true);
        assert.equal(ih.dock.idleHomeClosed, false);
        assert.equal(ih.dock.homeIdleSince, null);
        // Standby wake trigger waits 25 s then sweeps once:
        idleMode = 'bg:csfs';
        ih.dock.noteWake();
        ih.tv.clock += 10000;
        await ih.dock.supervise(true);
        assert.equal(idleKills, 1, 'waits 25 s after wake for preload to settle');
        ih.tv.clock += 20000;
        await ih.dock.supervise(true);
        assert.equal(idleKills, 2, 'sweeps once after wake settle delay');
        // Toggle off prevents checks without restarting dock:
        await ih.dock.setCloseIdleHome(false);
        assert.equal(ih.dock.readState().closeIdleHome, false);
        ih.tv.clock += 700000;
        await ih.dock.supervise(true);
        assert.equal(idleKills, 2, 'disabled closeIdleHome skips sweeps');
        await ih.dock.setCloseIdleHome(true);
        assert.equal((await ih.dock.status()).closeIdleHome, true);
    }

    // #41: a TV that starts Samsung Home again within seconds of every close (a 2024 Frame, Tizen 8). Before, Vetro closed it every
    // ~12 minutes for ever. Now a close the next check finds undone doubles the wait (10, then 20 min), and after two in a row Vetro
    // stops: no closes and no checks, idle or after a wake, until the switch is turned off and on. A close that holds resets the count.
    for (const scenario of ['give-up', 'reset-and-wake']) {
        const rb = fixture({running: true});
        rb.dock.patchState({enabled: true});
        rb.dock.serviceStart = 50; rb.dock.uptime = () => 1000;
        let mode = 'bg:csfs', checks = 0, kills = 0;
        const orig = rb.dock.execute;
        rb.dock.execute = async cmd => {
            if (/^echo (\S+) \| base64 -d \| sh$/.test(cmd)) {
                const sh = Buffer.from(cmd.split(' ')[1], 'base64').toString();
                if (sh.includes('current_fullscreen_appid') && sh.includes('preview-updater')) {
                    checks++;
                    if (sh.includes('app_launcher -k') && mode === 'bg:csfs') { kills++; return {exit_code: 0, stdout: 'closed:csfs\n'}; }
                    return {exit_code: 0, stdout: mode + '\n'};
                }
            }
            return orig(cmd);
        };
        const tick = async ms => { rb.tv.clock += ms; await rb.dock.supervise(true); };
        await rb.dock.supervise(true);   // the boot close is done (closeHomeOnce, not counted), the first poll time is set
        kills = 0;
        await tick(120000);              // Samsung Home seen in the background: the 10 minute wait starts
        await tick(600000);
        assert.equal(kills, 1, scenario + ': first close after 10 minutes in the background');
        if (scenario === 'give-up') {
            await tick(120000);          // the next check finds it running again (Samsung started it about 20 s after the close)
            await tick(600000);
            assert.equal(kills, 1, 'after a close Samsung undid, 10 minutes are not enough');
            assert.equal(rb.dock.idleHomeReturns, 1);
            await tick(600000);
            assert.equal(kills, 2, 'the next close comes after 20 minutes');
            await tick(120000);          // running again: two in a row, Vetro gives up
            assert.equal(rb.dock.idleHomeStopped, true);
            const st = await rb.dock.status();
            assert.deepEqual([st.idleHomeClears, st.idleHomeReturns, st.idleHomeStopped], [2, 2, true], 'the status says it gave up');
            checks = 0;
            await tick(3600000);
            rb.dock.noteWake();
            await tick(30000);
            await tick(3600000);
            assert.equal(kills, 2, 'no more closes once given up, idle or after a wake');
            assert.equal(checks, 0, 'and no more checks either');
            assert.equal(rb.dock.wakeHomePending, false);
            await rb.dock.setCloseIdleHome(false);
            await rb.dock.setCloseIdleHome(true);
            assert.deepEqual([rb.dock.idleHomeStopped, rb.dock.idleHomeReturns], [false, 0], 'the switch turned off and on tries again');
            await tick(120000);          // the switch restarts the poll clock
            await tick(120000);          // Home in the background: the 10 minute wait starts
            await tick(600000);
            assert.equal(kills, 3, 'closing again after 10 minutes');
        } else {
            await tick(120000);
            assert.equal(rb.dock.idleHomeReturns, 1, 'running again at the first check after the close');
            await tick(600000); await tick(600000);
            assert.equal(kills, 2, 'the second close after 20 minutes');
            mode = 'off';                // this time the close holds: the count starts again
            await tick(120000);
            assert.equal(rb.dock.idleHomeReturns, 0, 'a close that held resets the count');
            mode = 'bg:csfs';
            await tick(120000);
            await tick(600000);
            assert.equal(kills, 3, 'back to 10 minutes');
            rb.dock.noteWake();          // a wake sweep that finds Home running again right after a close counts as well
            await tick(30000);
            assert.deepEqual([kills, rb.dock.idleHomeReturns], [4, 1]);
            await tick(120000);
            assert.equal(rb.dock.idleHomeStopped, true, 'two closes in a row undone, one of them by the wake sweep');
        }
    }

    {
        // plugin-launcher forwards standby wake edges to noteWake() only after initial connect, and accepts closeIdleHome actions.
        const plMod = require('../service/plugin-launcher.js');
        let agentUp = true, tickFn = null, notes = 0;
        const stubDock = {
            changes: 0, installed: () => true, readState: () => ({enabled: true}),
            noteWake() { notes++; },
            supervise: async () => 'running',
            setCloseIdleHome: async on => ({closeIdleHome: on})
        };
        const pl = plMod.definition(stubDock, {timers: {setInterval: fn => { tickFn = fn; return {}; }, clearInterval() {}}}).create({
            vetro: {
                agentConnected: () => agentUp,
                json: (r, b, c) => { r.code = c || 200; r.body = b; },
                readJson: (req, r, cb) => cb(req.body)
            }
        });
        pl.start();
        tickFn();
        assert.equal(notes, 0, 'cold connect does not fire noteWake');
        agentUp = false; tickFn();
        agentUp = true; tickFn();
        assert.equal(notes, 1, 'reconnect after disconnect fires noteWake');
        const plRes = {code: 0, body: null};
        pl.route({method: 'POST', url: '/plugins/launcher/api/action', body: {action: 'closeIdleHome', on: false}}, plRes, 'action');
        await new Promise(r => setImmediate(r));
        assert.deepEqual(plRes, {code: 200, body: {closeIdleHome: false}});

        // dashboard exposes Close idle Samsung Home toggle in Launcher Customization
        const dashHtml = require('../service/dashboard.js')();
        assert.ok(dashHtml.includes('data-dock-idle-home') && dashHtml.includes('Close idle Samsung Home'), 'dashboard includes Close idle Samsung Home switch');
    }

    // A dock that never starts and wrote no log: the error carries the host and the kernel's own answer, which is the
// only way a TV without a shell can say why the exec was refused (X22UD 1722.0).
{
    const f = fixture({neverStarts: true, facts: 'dyn=126 ldroute=126'});
    await assert.rejects(f.dock.waitRunning(), /did not start\. It wrote no log\. Host: .*dyn=126 ldroute=126/, 'the error names the host and the two control execs');

    // X22UD (2026-12-21): /usr/bin/env copied to a real filesystem exits 126 too, so the media fallback cannot save the
    // host. The error has to say that, not leave three numbers for a tester to interpret.
    assert.equal(f.dock.hostVerdict({dyn: 126, media: 126, mediaDir: 'vprobe'}), 'this TV refuses to run any program Vetro writes to disk (126 on /dev/shm and on /opt/usr/media/vprobe), so the launcher needs a signed package here', 'both routes refused: the TV refuses unsigned programs');
    assert.equal(f.dock.hostVerdict({dyn: 126, media: 0, mediaDir: 'share'}), 'this TV refuses Vetro\'s own .NET host on /dev/shm (126), so the launcher needs a signed package here', 'only tmpfs refused');
    assert.equal(f.dock.hostVerdict({dyn: 0, media: 0}), '', 'a TV that runs the host gets no verdict');
    assert.equal(f.dock.hostVerdict(null), '', 'no facts, no verdict');
}

console.log('PASS dock service: on, off, boot start, crash restart, back-off that never switches it off');
})().catch(e => { console.error(e); process.exitCode = 1; });

{ const local=new (require('../service/dock.js').Dock)({execute:()=>Promise.reject(Error('no TV'))}); for(const slug of ['settings','samsunghome']) { const icon=local.iconFile(slug); assert.ok(icon && icon.slice(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])), 'local preview system icon: '+slug); } }

// The dashboard's read of where the sound goes: one root read, kept 30 s, null when the TV cannot answer, never failing the status.
(async () => {
    const {Dock, parseAudio} = require('../service/dock.js');
    assert.deepEqual(parseAudio('S|1\nE|1\nM|1\n'), {selection: 1, extVolume: 1, mbr: true});
    assert.deepEqual(parseAudio('S|0\nE|False\nM|0\n'), {selection: 0, extVolume: false, mbr: false});
    assert.equal(parseAudio('S|\nE|\nM|0\n'), null, 'no speaker selection: nothing to say');
    assert.equal(parseAudio('S|1; rm\n'), null);
    let reads = 0, clock = 1000;
    const d = new Dock({execute: cmd => { if (/^echo "S\|/.test(cmd)) { reads++; return Promise.resolve({exit_code: 0, stdout: 'S|1\nE|1\nM|1\n'}); } return Promise.reject(Error('not here')); }, now: () => clock});
    assert.deepEqual(await d.audioOutput(), {selection: 1, extVolume: 1, mbr: true});
    clock += 10000; await d.audioOutput(); assert.equal(reads, 1, 'kept 30 s');
    clock += 30000; await d.audioOutput(); assert.equal(reads, 2, 'read again after 30 s');
    const down = new Dock({execute: () => Promise.reject(Error('no root agent connected'))});
    assert.equal(await down.audioOutput(), null);
    console.log('PASS dock audio output: parsed, cached, null when unreadable');
})().catch(e => { console.error(e); process.exitCode = 1; });
