'use strict';
const assert = require('assert').strict;
const fs = require('fs'); const path = require('path'); const vm = require('vm');
const root = path.resolve(__dirname, '..');
const files = {};
let serverOpts = null;
const fakeFs = {
    readFileSync: function (p) { return Object.prototype.hasOwnProperty.call(files, p) ? files[p] : ''; },
    writeFileSync: function (p, data) { files[p] = String(data); },
    renameSync: function (a, b) { files[b] = files[a]; delete files[a]; },
    mkdirSync: function () {},
    chmodSync: function () {},
    readdirSync: function () { return []; },
    lstatSync: function () { return {isDirectory: function () { return false; }}; },
    statSync: function () { return {mtimeMs: 0}; },
    unlinkSync: function () {},
    symlinkSync: function () {},
    existsSync: function () { return false; }
};
const dependencies = {
    fs: fakeFs,
    './root-preflight.js': {checkTarget: () => Promise.resolve({runtime: '3.1', source: 'detected'})},
    './root-agent.js': {RootAgentServer: function (opts) { serverOpts = opts; this.log = []; this.start = function (cb) { cb(26202); }; this.close = function () {}; }},
    './sdb-tunnel.js': {TunnelServer: function () { this.start = function (cb) { if (cb) cb(null, 26201); }; this.close = function () {}; }}
};
const context = vm.createContext({module: {exports: {}},
    require: name => Object.prototype.hasOwnProperty.call(dependencies, name) ? dependencies[name]
        : name[0] === '.' ? require(path.join(root, 'service', name)) : require(name),
    __dirname: path.join(root, 'service'), Buffer, process, console, setTimeout, clearTimeout,
    VETRO_ROOT_BACKEND_OVERRIDE: null});
process.env.VETRO_ROOT_BACKEND = 'physmap';
vm.runInContext(fs.readFileSync(path.join(root, 'service/platform.js'), 'utf8'), context);
const platform = context.module.exports;
delete process.env.VETRO_ROOT_BACKEND;
const st = platform.status();
assert.equal(st.rootBackendDetection.backend, 'physmap');
assert.equal(st.rootBackendDetection.source, 'environment');
assert.equal(platform.setRootBackendFromPlatformVersion('6.5'), false, 'Tizen 6.5 must not move physmap back to sdb-archive');
assert.equal(platform.status().rootBackendDetection.backend, 'physmap');
platform.start();
assert.equal(serverOpts.port, 26202, 'physmap listens on the fixed agent port 26202');
const cfgPath = '/opt/usr/home/owner/share/vetro-physmap-agent.json';
assert.ok(files[cfgPath], 'agent token file written');
const cfg = JSON.parse(files[cfgPath]);
assert.equal(cfg.port, 26202);
assert.ok(Buffer.from(cfg.secret, 'base64').length >= 32, 'secret is at least 32 bytes');
assert.equal(cfg.secret_hex, Buffer.from(cfg.secret, 'base64').toString('hex'), 'secret_hex matches the base64 secret');
assert.equal(platform.status().rooting.phase, 'agent-callback');
assert.equal(platform.status().rooting.backend, 'physmap');
platform.stop();
console.log('PASS physmap backend: firmware/env selection, pinned over Tizen 6.5, listens 26202 and publishes token file');
