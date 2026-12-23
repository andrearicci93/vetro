'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const {execFileSync} = require('child_process');
const {Dock} = require('../service/dock.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-bt-recovery-'));
try {
    const stop = Dock.prototype.stopLines();
    const marker = '/run/vetro-bluetooth-volume.pending';
    const start = stop.indexOf('if [ -f ' + marker);
    assert.ok(start > stop.indexOf('kill -9'));
    // Only the two recovery clauses, with both markers redirected to the fixture.
    const recovery = stop.slice(start).replaceAll(marker, 'bt').replaceAll('/run/vetro-receiver-volume.pending', 'hdmi');
    assert.ok(!recovery.includes('/run/'));
    const run = (bits, rc = 0) => {
        const mocks = 'app_launcher() { echo "$*" >> calls; return ' + rc + '; }; sleep() { :; }; ' +
            'vconftool() { echo "value = ' + bits + ' (int)"; }; ';
        execFileSync('sh', ['-e', '-c', mocks + recovery], {cwd: dir});
        return fs.existsSync(path.join(dir, 'bt'));
    };
    run(0);
    assert.ok(!fs.existsSync(path.join(dir, 'calls')));
    for (const bits of [0, 1, 4, 5]) {
        fs.writeFileSync(path.join(dir, 'bt'), '');
        assert.ok(run(bits, 1), 'unaccepted request');
        assert.ok(run(bits | 2), 'volume still disabled');
        assert.ok(run('unknown'), 'read failed');
        assert.ok(!run(bits), 'mute and key guide are independent');
    }
    const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n');
    assert.deepEqual(calls, Array(16).fill('-s org.tizen.volume-app enable volume called_app vetrotvapp.svc'));
} finally {
    fs.rmSync(dir, {recursive: true, force: true});
}
