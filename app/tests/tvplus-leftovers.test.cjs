'use strict';
// The Samsung TV Plus switch and the channel service's "do not start" file, run for real: every command that touches the
// systemd folder or Vetro's ledger goes to sh in a sandbox (paths moved, systemctl stubbed). Three TVs:
//   - the owner put the file down by hand (not in the ledger): it stays and Vetro does not start the unit (#386);
//   - Vetro put it down and noted it: it goes, the unit starts, the name leaves the ledger and nothing else does;
//   - Vetro 0.7.0 put it down before the ledger existed and left the channel service itself off: it goes and the unit starts.
// The last one is the upgrade case: a check on the ledger alone would leave those TVs without live TV.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const qs = require('../service/quick-settings.js');
const catalog = require('../service/app-catalog.js');

const decode = cmd => { const m = /^echo (\S+) \| base64 -d \| sh$/.exec(cmd); return m ? Buffer.from(m[1], 'base64').toString() : cmd; };
const row = (id, disabled) => Object.assign({appId: id, packageId: id, disabled, onboot: false, autorestart: false}, catalog.describe({appId: id, packageId: id}));
const SVC = '/opt/usr/share/systemd/system/', VDIR = '/home/owner/share/vetro', LEDGER = VDIR + '/quick-markers', UNIT = 'slive-provider-daemon';

async function tv(off, channelServiceLeftOff, inLedger) {
    const box = fs.mkdtempSync(path.join(os.tmpdir(), 'tvplus-leftovers-'));
    try {
        ['svc', 'vetro', 'bin'].forEach(d => fs.mkdirSync(path.join(box, d)));
        fs.writeFileSync(path.join(box, 'bin', 'systemctl'), '#!/bin/sh\necho "$@" >> ' + box + '/systemctl.log\nexit 0\n', {mode: 0o755});
        fs.writeFileSync(path.join(box, 'svc', UNIT), '');
        fs.writeFileSync(path.join(box, 'vetro', 'quick-markers'), (inLedger ? UNIT + '\n' : '') + 'some-other-unit\n');
        const apps = qs.find('tvplus').ids.map(id => row(id, !off)).concat([row('com.samsung.tv.slive-daemon', channelServiceLeftOff)]);
        const deps = {
            invalidate() {},
            inventory: () => Promise.resolve({apps: apps.map(r => Object.assign({}, r))}),
            execute: (cmd) => {
                const s = decode(cmd);
                const fm = /for id in (.+); do pkgcmd (-[DA])/.exec(s);
                if (fm) {
                    fm[1].split(' ').forEach(id => { const r = apps.find(a => a.appId === id); if (r) r.disabled = fm[2] === '-D'; });
                    return Promise.resolve({exit_code: 0, stdout: fm[1].split(' ').map(id => id + ' 0').join('\n')});
                }
                if (s.indexOf(SVC) < 0 && s.indexOf(VDIR) < 0) return Promise.resolve({exit_code: 0, stdout: ''});
                const moved = s.split(SVC).join(box + '/svc/').split(LEDGER).join(box + '/vetro/quick-markers').split(VDIR).join(box + '/vetro');
                try {
                    const out = cp.execFileSync('sh', ['-c', moved], {env: Object.assign({}, process.env, {PATH: box + '/bin:' + process.env.PATH}), timeout: 10000});
                    return Promise.resolve({exit_code: 0, stdout: out.toString()});
                } catch (e) { return Promise.resolve({exit_code: e.status || 1, stdout: String(e.stdout || '')}); }
            }
        };
        await qs.apply('tvplus', off, deps);
        const log = fs.existsSync(path.join(box, 'systemctl.log')) ? fs.readFileSync(path.join(box, 'systemctl.log'), 'utf8') : '';
        return {fileStays: fs.existsSync(path.join(box, 'svc', UNIT)), started: new RegExp('start[^\\n]*' + UNIT).test(log),
            ledger: fs.readFileSync(path.join(box, 'vetro', 'quick-markers'), 'utf8')};
    } finally { fs.rmSync(box, {recursive: true, force: true}); }
}

(async () => {
    for (const off of [true, false]) {
        const at = 'switch ' + (off ? 'off' : 'on') + ': ';
        let r = await tv(off, false, false);
        assert.ok(r.fileStays && !r.started, at + 'a file the owner made stays, and Vetro does not start the unit ' + JSON.stringify(r));
        r = await tv(off, false, true);
        assert.ok(!r.fileStays && r.started, at + 'a file Vetro noted goes and the unit starts ' + JSON.stringify(r));
        assert.ok(r.ledger.indexOf(UNIT) < 0 && r.ledger.indexOf('some-other-unit') >= 0, at + 'only that name leaves the ledger ' + JSON.stringify(r));
        r = await tv(off, true, false);
        assert.ok(!r.fileStays && r.started, at + 'a file 0.7.0 put down before the ledger goes when 0.7.0 also left the channel service off ' + JSON.stringify(r));
    }
    console.log('PASS TV Plus leftovers in a real shell: the owner\'s file stays (#386), a noted file goes, a 0.7.0 file without a ledger entry goes on an upgraded TV');
})().catch(e => { console.error(e); process.exit(1); });
