'use strict';
// The standalone start shape (dock-paths' gate): on a TV whose stock wrapper dead-ends, the dock starts via
// dotnet-launcher-inhouse --standalone in the root-only /run dir; on every other TV the stock shape is unchanged.
const assert = require('assert').strict;
const fs = require('fs'), os = require('os'), path = require('path');
const {Dock} = require('../service/dock.js');
const paths = require('../service/dock-paths.js');

function fixture(shape) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-standalone-'));
    const dir = path.join(tmp, 'dock');
    fs.mkdirSync(path.join(dir, 'res'), {recursive: true});
    fs.writeFileSync(path.join(dir, 'tvlauncher-dotnet.dll'), 'x');
    fs.writeFileSync(path.join(dir, 'res', 'glass_tile.png'), 'x');
    const dock = new Dock({execute: () => Promise.resolve({exit_code: 0, stdout: ''}), dir: dir,
        stateFile: path.join(tmp, 'state.json'), appsFile: path.join(tmp, 'apps.tsv'), paths: shape});
    return {dock, dir, tmp};
}

const standalone = paths.resolve(p => p === '/usr/bin/dotnet-launcher-inhouse');
const stock = paths.resolve(() => false);

// Standalone: inhouse --standalone with the borrowed AUL_APPID, the root-only dir made 700 first, the dock dir as
// the unit's WorkingDirectory (the script does not cd), no --collect (5.5's systemd-run lacks it), no
// Restart=on-failure (the inhouse host daemonizes, so the unit is not the dock's life), the assembly absolute.
{
    const f = fixture(standalone);
    const script = f.dock.startScript();
    assert.ok(script.includes('mkdir -p -m 700 /run/vetro-dock-tu7092'), 'the root-only runtime dir is made first');
    assert.ok(script.includes('/usr/bin/dotnet-launcher-inhouse --standalone'), 'the inhouse host, called directly');
    assert.ok(script.includes('AUL_APPID=com.samsung.tv.dotnet-policy-checker'), 'the AUL_APPID the registry resolves');
    assert.ok(script.includes('-p Group=system_share'), 'the dock runs in the system_share group');
    assert.ok(script.includes("'" + path.join(f.dir, 'tvlauncher-dotnet.dll') + "'"), 'the assembly as an absolute path');
    assert.ok(script.includes('-p WorkingDirectory=' + "'" + f.dir + "'"), 'the dock dir is the unit\'s');
    assert.ok(!script.includes('--collect'), '5.5\'s systemd-run lacks --collect');
    assert.ok(!script.includes('Restart=on-failure'), 'the inhouse host daemonizes: the unit is not the dock\'s life');
    assert.ok(!script.includes('/usr/bin/dotnet '), 'the absent stock runtime is never called');
    assert.ok(script.includes(' --hidden --claim-home'), 'the launcher\'s own arguments carry over');
    assert.ok(script.includes(' --volume-edge left'), 'and its settings');
    assert.ok(script.includes('echo started'), 'the start answers as before');
    fs.rmSync(f.tmp, {recursive: true, force: true});
}

// Stock: unchanged — the stock runtime, --collect, Restart=on-failure, cd into the dock dir, /home/owner.
{
    const f = fixture(stock);
    const script = f.dock.startScript();
    assert.ok(script.includes('/usr/bin/dotnet '), 'the stock shape is the stock runtime');
    assert.ok(script.includes('--collect') && script.includes('Restart=on-failure'), 'as before');
    assert.ok(!script.includes('dotnet-launcher-inhouse'), 'no inhouse on stock TVs');
    assert.ok(script.includes('TVLAUNCHER_DIR=/home/owner'), 'the runtime dir stays /home/owner');
    assert.ok(script.includes('cd ') && script.includes('--claim-home'), 'the stock start cds into the dock dir');
    fs.rmSync(f.tmp, {recursive: true, force: true});
}

console.log('PASS standalone start: inhouse --standalone in the root-only dir where the wrapper dead-ends, the stock shape unchanged everywhere else');