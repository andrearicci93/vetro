'use strict';
// The custom launcher may call Vetro's API on 127.0.0.1, but SMACK drops the replies between two packages. The mode writes two
// write-only rules between Vetro's package and the app's, once per run, and takes them out when it ends or the app changes.
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const {Dock, apiAccessScript} = require('../service/dock.js');

const RULES = /^printf '%s' '(\S+) (\S+) (\S+) (\S+)' > \/sys\/fs\/smackfs\/change-rule && printf '%s' '(\S+) (\S+) (\S+) (\S+)' > \/sys\/fs\/smackfs\/change-rule$/;

function fixture(options) {
    options = options || {};
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-dock-api-'));
    const dir = path.join(tmp, 'dock');
    fs.mkdirSync(path.join(dir, 'res'), {recursive: true});
    fs.writeFileSync(path.join(dir, 'tvlauncher-dotnet.dll'), 'x');
    fs.writeFileSync(path.join(dir, 'res', 'glass_tile.png'), 'x');
    const tv = {autorun: 1, running: false, clock: 1000000, rules: new Map(), smackCalls: 0, checks: 0};
    const execute = async function (cmd) {
        const m = RULES.exec(cmd);
        if (m) {
            tv.smackCalls++;
            if (options.smackFails) return {exit_code: 1, stdout: '', stderr: 'Permission denied'};
            tv.rules.set(m[1] + ' ' + m[2], m[3] + ' ' + m[4]);
            tv.rules.set(m[5] + ' ' + m[6], m[7] + ' ' + m[8]);
            return {exit_code: 0, stdout: ''};
        }
        if (/^app_launcher -k /.test(cmd)) return {exit_code: 0, stdout: ''};
        const script = /^echo \S+ \| base64 -d \| sh$/.test(cmd) ? Buffer.from(cmd.split(' ')[1], 'base64').toString() : cmd;
        if (script.includes('vconftool set') && script.includes('auto_start')) { tv.autorun = +/auto_start (\d)/.exec(script)[1]; return {exit_code: 0, stdout: ''}; }
        if (script.includes('vconftool get') && script.includes('auto_start')) return {exit_code: 0, stdout: 'db/menu/smart_hub/ontvsetting/auto_start, value = ' + tv.autorun + ' (Int32)\n'};
        if (script.includes('setsid nohup')) { tv.running = true; return {exit_code: 0, stdout: 'started\n'}; }
        if (script.includes('kill -9') && !script.includes('echo "dock=')) { tv.running = false; return {exit_code: 0, stdout: ''}; }
        if (script.includes('echo "dock=')) return {exit_code: 0, stdout: (tv.running ? 'dock=4242' : 'dock=') + '\nhome=1\nlog:\n\n'};
        throw new Error('unexpected command: ' + script);
    };
    const packages = {'TayroSmartTV.Native': 'TayroSmartTV', 'com.example.other': 'com.example', 'bad.app': 'x; reboot'};
    const appCheck = async id => { tv.checks++; return {ok: true, label: id, packageId: options.noPackage ? null : packages[id]}; };
    const dock = new Dock({execute, dir, stateFile: path.join(tmp, 'state.json'), appsFile: path.join(tmp, 'apps.tsv'),
        customAppsFile: path.join(tmp, 'custom.tsv'), home: {restore: async () => {}}, appCheck,
        sleep: async ms => { tv.clock += ms; }, now: () => tv.clock});
    return {dock, tv};
}

(async function () {
    // The script: Vetro's label and the app's, write only, both ways; and the reverse takes write away.
    assert.equal(apiAccessScript('TayroSmartTV', true),
        "printf '%s' 'User::Pkg::vetrotvapp User::Pkg::TayroSmartTV w -' > /sys/fs/smackfs/change-rule && " +
        "printf '%s' 'User::Pkg::TayroSmartTV User::Pkg::vetrotvapp w -' > /sys/fs/smackfs/change-rule");
    assert.ok(apiAccessScript('TayroSmartTV', false).includes("User::Pkg::TayroSmartTV - w'"));
    for (const bad of ['', 'a b', "x'; reboot", 'vetrotvapp', null]) assert.throws(() => apiAccessScript(bad, true), /Not a package id/);

    // Choosing the app grants nothing: the app gets Vetro's rights (root included) only when the owner turns customApi on.
    let f = fixture();
    let s = await f.dock.enableCustom('TayroSmartTV.Native');
    assert.equal(s.customApi, false);
    assert.equal(f.tv.smackCalls, 0, 'no rules until the owner allows it');
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.smackCalls, 0, 'supervision writes none either');
    await assert.rejects(f.dock.setCustomApi('yes'), /Invalid value/);

    // On: the rules are written for the chosen app's package.
    s = await f.dock.setCustomApi(true);
    assert.equal(s.customApi, true);
    assert.equal(s.customApiActive, true);
    assert.equal(f.tv.rules.get('User::Pkg::vetrotvapp User::Pkg::TayroSmartTV'), 'w -');
    assert.equal(f.tv.rules.get('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp'), 'w -');
    assert.deepEqual(f.dock.apiAccess, {appId: 'TayroSmartTV.Native', packageId: 'TayroSmartTV'});

    // Supervision does not write them again in the same run.
    const calls = f.tv.smackCalls;
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(await f.dock.supervise(true), 'running');
    assert.equal(f.tv.smackCalls, calls);

    // Changing the app: the old package loses access, and the new one gets none until the owner allows it.
    s = await f.dock.enableCustom('com.example.other');
    assert.equal(f.tv.rules.get('User::Pkg::vetrotvapp User::Pkg::TayroSmartTV'), '- w');
    assert.equal(f.tv.rules.has('User::Pkg::com.example User::Pkg::vetrotvapp'), false);
    assert.equal(s.customApi, false);
    await f.dock.setCustomApi(true);
    assert.equal(f.tv.rules.get('User::Pkg::com.example User::Pkg::vetrotvapp'), 'w -');

    // The switch off takes access away and keeps the mode.
    s = await f.dock.setCustomApi(false);
    assert.equal(s.mode, 'custom');
    assert.equal(f.tv.rules.get('User::Pkg::vetrotvapp User::Pkg::com.example'), '- w');
    assert.equal(f.dock.apiAccess, null);
    await f.dock.setCustomApi(true);

    // Off: access is taken away.
    await f.dock.disableCustom();
    assert.equal(f.tv.rules.get('User::Pkg::vetrotvapp User::Pkg::com.example'), '- w');
    assert.equal(f.tv.rules.get('User::Pkg::com.example User::Pkg::vetrotvapp'), '- w');
    assert.equal(f.dock.apiAccess, null);
    assert.equal(f.dock.readState().customApi, false, 'the next custom launcher starts without access');
    await assert.rejects(f.dock.setCustomApi(true), /custom launcher first/);

    // After a restart of the service (TV reboot: the kernel forgot the rules), the first supervision round writes them
    // again from the package id kept in the state, without a registry lookup.
    f = fixture();
    await f.dock.enableCustom('TayroSmartTV.Native');
    await f.dock.setCustomApi(true);
    const again = () => new Dock({execute: f.dock.execute, dir: f.dock.dir, stateFile: f.dock.stateFile, appsFile: f.dock.appsFile,
        customAppsFile: f.dock.customAppsFile, home: {restore: async () => {}}, appCheck: f.dock.appCheck,
        sleep: async () => {}, now: () => f.tv.clock});
    let restarted = again();
    f.tv.rules.clear();
    const checks = f.tv.checks;
    await restarted.supervise(true);
    assert.equal(f.tv.rules.get('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp'), 'w -');
    assert.equal(f.tv.checks, checks, 'no registry lookup for the rules');

    // A service restart while the rules were on, then the switch off: the stored package loses access even though this run wrote nothing.
    restarted = again();
    f.tv.rules.set('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp', 'w -');
    await restarted.setCustomApi(false);
    assert.equal(f.tv.rules.get('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp'), '- w');
    await restarted.setCustomApi(true);

    // A state written by a build that kept no package id: the lookup made about once a minute fills it in, then the rules follow.
    restarted = again();
    restarted.patchState({customPackage: null, customApiGranted: null});   // an older build kept neither
    f.tv.rules.clear();
    await restarted.supervise(true);
    assert.equal(f.tv.rules.size, 0);
    f.tv.clock += 61000;
    await restarted.supervise(true);
    assert.equal(restarted.readState().customPackage, 'TayroSmartTV');
    assert.equal(f.tv.rules.get('User::Pkg::vetrotvapp User::Pkg::TayroSmartTV'), 'w -');

    // A revoke that fails (no agent, a refused write) keeps the grant on record: the page says the app still has access, and
    // every supervision round, in any mode, takes it away until a write works.
    f = fixture();
    await f.dock.enableCustom('TayroSmartTV.Native');
    await f.dock.setCustomApi(true);
    assert.equal(f.dock.readState().customApiGranted, 'TayroSmartTV');
    const realExecute = f.dock.execute;
    f.dock.execute = async cmd => (/change-rule/.test(cmd) ? {exit_code: 1, stdout: '', stderr: 'Permission denied'} : realExecute(cmd));
    s = await f.dock.disableCustom();
    assert.equal(s.mode, 'off');
    assert.equal(s.customApi, false);
    assert.equal(s.customApiActive, true, 'still granted on the TV');
    assert.equal(f.tv.rules.get('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp'), 'w -');
    await f.dock.supervise(true);
    assert.equal(f.dock.readState().customApiGranted, 'TayroSmartTV', 'a failed retry keeps it on record');
    f.dock.execute = realExecute;
    await f.dock.supervise(true);
    assert.equal(f.tv.rules.get('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp'), '- w', 'taken back with the mode off');
    assert.equal(f.dock.readState().customApiGranted, null);
    assert.equal((await f.dock.status()).customApiActive, false);

    // A grant never hides an older one still on record: the old package is taken back first, else the new one waits a round.
    f = fixture();
    await f.dock.enableCustom('TayroSmartTV.Native');
    await f.dock.setCustomApi(true);
    const exec2 = f.dock.execute;
    f.dock.execute = async cmd => (/TayroSmartTV - w/.test(cmd) ? {exit_code: 1, stdout: ''} : exec2(cmd));
    await f.dock.enableCustom('com.example.other');
    await f.dock.setCustomApi(true);
    assert.equal(f.dock.readState().customApiGranted, 'TayroSmartTV');
    assert.equal(f.tv.rules.has('User::Pkg::com.example User::Pkg::vetrotvapp'), false, 'the new app waits while the old one keeps access');
    f.dock.execute = exec2;
    await f.dock.supervise(true);
    assert.equal(f.tv.rules.get('User::Pkg::TayroSmartTV User::Pkg::vetrotvapp'), '- w');
    assert.equal(f.tv.rules.get('User::Pkg::com.example User::Pkg::vetrotvapp'), 'w -');
    assert.equal(f.dock.readState().customApiGranted, 'com.example');

    // A failed write is tried again on the next round.
    f = fixture({smackFails: true});
    await f.dock.enableCustom('TayroSmartTV.Native');
    s = await f.dock.setCustomApi(true);
    assert.equal(s.customApi, true);
    assert.equal(s.customApiActive, false, 'allowed by the owner, not written yet');
    const tries = f.tv.smackCalls;
    await f.dock.supervise(true);
    assert.equal(f.tv.smackCalls, tries + 1);

    // Best effort: a failed write, an unknown or bad package id never stops the mode, and nothing is remembered.
    f = fixture({smackFails: true});
    s = await f.dock.enableCustom('TayroSmartTV.Native');
    await f.dock.setCustomApi(true);
    assert.equal(s.mode, 'custom');
    assert.equal(f.dock.apiAccess, null);
    f = fixture({noPackage: true});
    s = await f.dock.enableCustom('TayroSmartTV.Native');
    await f.dock.setCustomApi(true);
    assert.equal(s.mode, 'custom');
    assert.equal(f.tv.smackCalls, 0);
    f = fixture();
    s = await f.dock.enableCustom('bad.app');
    await f.dock.setCustomApi(true);
    assert.equal(s.mode, 'custom');
    assert.equal(f.tv.smackCalls, 0, 'a package id that is not one is never put into a command');

    console.log('PASS dock-custom-api-access');
})().catch(e => { console.error(e); process.exit(1); });
