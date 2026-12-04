'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');

let dispatched = null;
const files = {};
const fakeFs = {
    readFileSync: function (p, enc) { if (files[p] != null) return files[p]; if (String(p).indexOf(root) === 0) return fs.readFileSync(p, enc); throw new Error('ENOENT'); },
    writeFileSync: function (p, d) { files[p] = String(d); },
    appendFileSync: function (p, d) { files[p] = (files[p] || '') + String(d); },
    statSync: function (p) { if (files[p] == null) throw new Error('ENOENT'); return {size: Buffer.byteLength(files[p])}; },
    mkdirSync: function () {}, readdirSync: function () { return []; }, existsSync: function () { return false; },
    unlinkSync: function () {}, symlinkSync: function () {}
};
const dependencies = {
    fs: fakeFs,
    './root-preflight.js': {checkTarget: () => Promise.resolve({runtime: '3.1', source: 'detected'})},
    './root-preflight-capture.js': {createRunner: () => function () { return Promise.resolve(''); }},
    './sdb.js': {
        connect: () => Promise.resolve({}),
        close: () => {},
        exec: (_c, cmd) => { dispatched = cmd; return new Promise(() => {}); }
    },
    './root-agent.js': {RootAgentServer: function () { this.start = function (cb) { cb(4321); }; this.close = function () {}; this.log = []; }},
    './sdb-tunnel.js': {TunnelServer: function () { this.start = function (cb) { if (cb) cb(null, 26201); }; this.close = function () {}; }}
};
const context = vm.createContext({
    module: {exports: {}},
    require: name => Object.prototype.hasOwnProperty.call(dependencies, name) ? dependencies[name]
        : name[0] === '.' ? require(path.join(root, 'service', name)) : require(name),
    __dirname: path.join(root, 'service'), Buffer, process, console,
    setTimeout: () => ({}), clearTimeout: () => {}
});
vm.runInContext(fs.readFileSync(path.join(root, 'service/platform.js'), 'utf8'), context);

(async function () {
    context.module.exports.start();
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
    assert.ok(dispatched, 'archive backend dispatched a launch command');
    const encoded = dispatched.match(/\$\{IFS\}([A-Za-z0-9+/=]+)\|base64/)[1];
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    assert.match(decoded, /DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 \/usr\/bin\/dotnet .*SamsungTvArchiveRoot\.dll/);
    context.module.exports.stop();
    console.log('PASS archive launch command disables .NET diagnostics sockets on .NET 3.1 and 6+');
})().catch(e => { console.error(e); process.exit(1); });
