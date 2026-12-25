'use strict';
// #478, #480, #482. On the QN80H the service chose the standalone launcher
// (exit 255) even though the TV's CLI worked (exit 0). Each app may start first.
const assert = require('assert').strict;
const fs = require('fs'), os = require('os'), path = require('path');
const {execFileSync} = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-launch-'));
const previous = '23:51:25.640 elm_run\n23:51:26.131 window pre-mapped and released';

function fixture(cli) {
    for (const name of ['dotnet', 'dock', 'physical-input', 'tuner', 'tv-state', 'input-sources']) delete require.cache[require.resolve('../service/' + name)];
    const host = require('../service/dotnet');
    const access = fs.accessSync;
    try {
        fs.accessSync = (file, mode) => {
            if (file === '/usr/bin/dotnet') throw Object.assign(Error('unavailable'), {code: 'EACCES'});
            if (file === '/usr/bin/dotnet-launcher') return;
            return access(file, mode);
        };
        assert.equal(host.command(), '/usr/bin/dotnet-launcher --standalone');
    } finally { fs.accessSync = access; }
    const tv = {checks: 0, running: false, clock: 0};
    tv.execute = async cmd => {
        if (cmd.includes('[ -x /usr/bin/dotnet ]')) {
            tv.checks++;
            const check = cmd.replace('/usr/bin/dotnet', '"$1"');
            const file = cli ? process.execPath : path.join(tmp, 'missing');
            return {exit_code: 0, stdout: execFileSync('/bin/sh', ['-c', check, 'sh', file], {encoding: 'utf8'})};
        }
        const script = cmd.startsWith('echo ') ? Buffer.from(cmd.split(' ')[1], 'base64').toString() : cmd;
        if (script.includes('setsid nohup')) {
            tv.start = script;
            const dll = script.includes('vetro-tuner.dll') ? 'vetro-tuner.dll' : 'tvlauncher-dotnet.dll';
            tv.running = script.includes('nohup ' + (cli ? '/usr/bin/dotnet' : '/usr/bin/dotnet-launcher --standalone') + ' ' + dll);
            return {exit_code: 0, stdout: 'started\n'};
        }
        if (script.includes('echo "dock=')) return {exit_code: 0, stdout: 'dock=' + (tv.running ? '4242' : '') + '\nhome=0\nlog:\n' + previous + '\n'};
        if (script.includes('echo "tuner=')) return {exit_code: 0, stdout: 'tuner=' + (tv.running ? '8181' : '') + '\ndotnet=1\nlauncher=1\nlog:\n'};
        if (script.includes('SamsungTvRemoteInputAgent.dll')) {
            tv.input = script.includes('nohup /usr/bin/dotnet ');
            return {exit_code: 1}; // stop at dispatch, without running a helper
        }
        throw Error('unexpected fixture command');
    };
    tv.host = host;
    return tv;
}

(async () => {
    const appsFile = path.join(tmp, 'apps.tsv');
    fs.writeFileSync(appsFile, 'saved\n');
    for (const cli of [true, false]) {
        const tv = fixture(cli);
        const {Dock} = require('../service/dock');
        const dock = new Dock({appsFile, stateFile: path.join(tmp, 'state.json'), execute: tv.execute,
            now: () => tv.clock, uptime: () => 600, sleep: async ms => { tv.clock += ms; }});
        assert.equal((await dock.launch(true)).pid, 4242);
        const command = cli ? '/usr/bin/dotnet' : '/usr/bin/dotnet-launcher --standalone';
        assert.equal(tv.start.split(command + ' tvlauncher-dotnet.dll --apps').length, 3, 'both launch paths');
        assert.equal(tv.start.split(command + ' tvlauncher-dotnet.dll --restore-volume-banner').length, 2, 'the stop step puts Samsung\'s volume bar back with the same host');
        assert.equal(tv.host.facts().route, cli ? 'cli' : 'launcher');
        await tv.host.confirmCli(tv.execute);
        assert.equal(tv.checks, 1, 'a conclusive answer avoids checks on each TV state read');
    }
    const first = fixture(true);
    const {Tuner} = require('../service/tuner');
    const tuner = new Tuner({execute: first.execute, stateFile: path.join(tmp, 'tuner.json'), featuresFile: path.join(tmp, 'features'),
        now: () => first.clock, uptime: () => 600, sleep: async ms => { first.clock += ms; }});
    assert.equal((await tuner.launch(false)).pid, 8181, 'tuner starts even with launcher and remote off');
    assert.equal(first.start.split('/usr/bin/dotnet vetro-tuner.dll').length, 3);
    assert.equal(first.checks, 1);

    const boot = fixture(true);
    const {Dock} = require('../service/dock');
    let timedOut = false;
    const bootDock = new Dock({appsFile, stateFile: path.join(tmp, 'boot.json'), execute: async cmd => {
        if (!timedOut && cmd.includes('[ -x /usr/bin/dotnet ]')) {
            timedOut = true;
            return {exit_code: 0, timed_out: true};
        }
        return boot.execute(cmd);
    }, now: () => boot.clock, uptime: () => 40, sleep: async ms => { boot.clock += ms; }});
    assert.equal((await bootDock.launch(true)).pid, 4242, 'retry the check before spending the boot wait on a bad host');
    assert.ok(timedOut && boot.checks === 1);

    const audio = fixture(true);
    const {Store} = require('../service/tv-state');
    const store = new Store(async cmd => {
        if (cmd.includes('buxton2ctl')) return {exit_code: 0, stdout: ''};
        if (cmd.includes('TvState.dll')) {
            assert.ok(cmd.includes('/usr/bin/dotnet '));
            return {exit_code: 0, stdout: '{"volume":0,"muted":true,"sourceType":0}'};
        }
        return audio.execute(cmd);
    });
    assert.equal((await store.read()).muted, true);
    assert.equal(audio.checks, 1);

    const source = fixture(true);
    const sources = require('../service/input-sources');
    const icon = '/usr/apps/com.samsung.tv.theme-resource/shared/res/VD_ICONS/i_icon_device_m_pc.svg';
    const cache = {HDMI1: {SourceType: 13, IconPath: icon}, DISPLAYPORT: {SourceType: 33, IconPath: icon}, USB_C: {SourceType: 41, IconPath: icon}};
    const selection = await sources.select(async cmd => {
        if (cmd.includes('.sourceCache')) return {exit_code: 0, stdout: 'CACHE|' + Buffer.from(JSON.stringify(cache)).toString('base64')};
        if (cmd.includes('echo ICON_')) return {exit_code: 0, stdout: 'ICON_0\nICON_1\nICON_2\nICON_3\n'};
        if (cmd.includes('--switch-source')) {
            assert.ok(cmd.includes('/usr/bin/dotnet '));
            return {exit_code: 0};
        }
        if (cmd.includes('get memory memory/system/source_type')) return {exit_code: 0, stdout: '[memory] memory/system/source_type = Int32: 41\n'};
        return source.execute(cmd);
    }, 41);
    assert.equal(selection.currentSourceType, 41);
    assert.equal(source.checks, 1);

    const tv = fixture(true);
    const {Bridge} = require('../service/physical-input');
    const bridge = new Bridge(tv.execute, () => {});
    await assert.rejects(bridge.start('/dev/input/event4', 'observe', [], [
        {name: 'Remote', node: '/dev/input/event4', selectable: true}
    ]), /input helper launch failed/);
    assert.equal(tv.input, true, 'the remote starts with the system CLI even before the dock');
    const retry = fixture(true);
    for (const result of [{exit_code: 1, stdout: 'cli'}, {exit_code: 0, stdout: 'cli', timed_out: true}, null]) {
        await retry.host.confirmCli(async () => { if (!result) throw Error('disconnected'); return result; });
        assert.equal(retry.host.facts().route, 'launcher', 'a failed check leaves the fallback intact');
    }
    await Promise.all([retry.host.confirmCli(retry.execute), retry.host.confirmCli(retry.execute)]);
    await retry.host.confirmCli(retry.execute);
    assert.equal(retry.checks, 1, 'overlapping starts share one check and remember a confirmed CLI');
    assert.equal(retry.host.facts().route, 'cli');

    // A user may disable the remote while the check is still in flight.
    fixture(true);
    const Input = require('../service/physical-input').Bridge;
    let finish;
    const cancelled = new Input(() => new Promise(resolve => { finish = resolve; }), () => {});
    const pending = cancelled.start('/dev/input/event4', 'observe', [], [
        {name: 'Remote', node: '/dev/input/event4', selectable: true}
    ]);
    await new Promise(resolve => setImmediate(resolve));
    cancelled.stop();
    finish({exit_code: 0, stdout: 'cli\n'});
    await assert.rejects(pending, /input request cancelled/);
    assert.equal(cancelled.server, null);
    console.log('PASS launcher, tuner and remote select the system CLI independently (#478, #480, #482)');
})().catch(e => { console.error(e); process.exitCode = 1; })
    .finally(() => fs.rmSync(tmp, {recursive: true, force: true}));
