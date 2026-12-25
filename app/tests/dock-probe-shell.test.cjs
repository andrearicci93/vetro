'use strict';
// The launcher status script, run for real. dock-probe.test.cjs has the cases without a log or pid file (#82).
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const {Dock} = require('../service/dock.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-dock-probe-'));
const run = path.join(tmp, 'owner');
fs.mkdirSync(run);
// Runs what the service would send to the root agent, with /home/owner moved into the temp folder.
const execute = async function (cmd) {
    const b64 = /^echo (\S+) \| base64 -d \| sh$/.exec(cmd);
    const script = Buffer.from(b64[1], 'base64').toString().split('/home/owner').join(run);
    const r = cp.spawnSync('sh', ['-c', script], {encoding: 'utf8'});
    return {exit_code: r.status, stdout: r.stdout, stderr: r.stderr, timed_out: false};
};
const dock = new Dock({execute: execute, dir: path.join(tmp, 'dock'), stateFile: path.join(tmp, 'state.json'), appsFile: path.join(tmp, 'apps.tsv')});

(async function () {
    try {
        // A stale pid that is not our dll does not count as running.
        fs.writeFileSync(path.join(run, 'tvlauncher.pid'), String(process.pid));
        assert.equal((await dock.probe()).running, false, 'a pid that is not the launcher dll is not the launcher');
        console.log('PASS dock probe script: a stale pid is "not running"');
    } finally { fs.rmSync(tmp, {recursive: true, force: true}); }
})().catch(e => { console.error(e); process.exitCode = 1; });
