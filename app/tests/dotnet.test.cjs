'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const host = fs.readFileSync(path.join(root, 'native', 'dotnet1720'));
const files = {};
const executable = {};

function load(prd, cli, launcher, opts) {
    for (const key of Object.keys(files)) delete files[key];
    files['/etc/prd_info.ini'] = prd;
    files['/dev/shm'] = '';
    const fakeFs = {
        accessSync: function (p) { if (!executable[p]) { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; } },
        readFileSync: function (p) {
            if (p === path.join(root, 'native', 'dotnet1720')) return host;
            if (Object.prototype.hasOwnProperty.call(files, p)) return files[p];
            const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e;
        },
        existsSync: function (p) { return p === '/dev/shm' || Object.prototype.hasOwnProperty.call(files, p); },
        writeFileSync: function (p, data) { files[p] = Buffer.isBuffer(data) ? data : Buffer.from(String(data)); },
        chmodSync: function () {},
        renameSync: function (a, b) { files[b] = files[a]; delete files[a]; executable[b] = true; }
    };
    executable['/usr/bin/dotnet'] = cli;
    executable['/usr/bin/dotnet-launcher'] = launcher;
    executable['/dev/shm/vetro-dotnet1720'] = false;
    executable['/lib/ld-linux.so.3'] = !!(opts && opts.loader);
    executable['/lib/ld-linux-armhf.so.3'] = false;
    const fakeChild = {
        spawnSync: function (file) {
            const code = opts && opts.refuse && opts.refuse(file);
            return code ? {error: {code: code}} : {status: 1};
        }
    };
    const module = {exports: {}};
    const context = vm.createContext({
        module: module, exports: module.exports, require: function (name) {
            if (name === 'fs') return fakeFs;
            if (name === 'path') return path;
            if (name === 'crypto') return require('crypto');
            if (name === 'child_process') return fakeChild;
            return require(name);
        },
        __dirname: path.join(root, 'service'), Buffer, process, console
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'service', 'dotnet.js'), 'utf8'), context);
    return module.exports;
}

const cli = load('[Version]\nVersion=T-PTMLWWC-1740.0;\n', true, true);
assert.equal(cli.command(), '/usr/bin/dotnet', 'a TV with the dotnet CLI keeps using it');

const g85 = load('[Version]\nVersion=T-PTMLWWC-1740.0;\n', false, false);
assert.equal(g85.command(), '/dev/shm/vetro-dotnet1720', 'T-PTMLWWC-1740.0 without CLI runs the recovered host');
assert.ok(files['/dev/shm/vetro-dotnet1720'], 'the recovered host is copied to /dev/shm');

const other1740 = load('[Version]\nVersion=T-NKLBWWC-1740.1;\n', false, true);
assert.equal(other1740.command(), '/usr/bin/dotnet-launcher --standalone', 'NikeL 1740 keeps the signed launcher fallback');

const m8 = load('[Version]\nVersion=T-PTMWWC-1740.1;\n', false, false);
assert.equal(m8.command(), '/dev/shm/vetro-dotnet1720', 'T-PTMWWC-1740.1 without CLI runs the recovered host');

const tv1722 = load('[Version]\nVersion=T-KSU2EBUABC-1722.0;\n', false, false);
assert.equal(tv1722.command(), '/dev/shm/vetro-dotnet1720', '1722 still runs the recovered host');

// X22UD 1722.0: exec of the dynamic host from /dev/shm is refused (EPERM) while static ELFs there run.
const x22ud = load('[Version]\nVersion=T-X22UDDEUC-1722.0;\n', false, false,
    {loader: true, refuse: function (p) { return p === '/dev/shm/vetro-dotnet1720' ? 'EPERM' : null; }});
assert.equal(x22ud.command(), '/lib/ld-linux.so.3 /dev/shm/vetro-dotnet1720', 'a refused host is started through its own loader');
assert.ok(/EPERM/.test(x22ud.status()) && /ld=/.test(x22ud.status()), 'the status names the errno and the loader/media fallbacks');

// Same TV without an interpreter on the path: the hook's media directory is the next place that may exec.
const x22udMedia = load('[Version]\nVersion=T-X22UDDEUC-1722.0;\n', false, false,
    {refuse: function (p) { return p === '/dev/shm/vetro-dotnet1720' ? 'EPERM' : null; }});
assert.equal(x22udMedia.command(), '/dev/shm/vetro-dotnet1720', 'nothing else to try: the known path is kept');

// A host that runs is never re-routed: the path that works on the other TVs stays byte-identical.
const ptmu = load('[Version]\nVersion=T-PTMUABC-1722.1;\n', false, false, {loader: true, refuse: function () { return null; }});
assert.equal(ptmu.command(), '/dev/shm/vetro-dotnet1720', 'a host that runs keeps the plain /dev/shm path');

console.log('PASS dotnet host selection: CLI first, recovered host on 1722 and T-PTMLWWC-1740.0, launcher fallback elsewhere');
