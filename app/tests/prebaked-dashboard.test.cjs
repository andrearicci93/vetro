'use strict';
// Targeted tests for pre-baked native/dashboard.html.gz packaging and serving.
const assert = require('assert').strict;
const EventEmitter = require('events');
const path = require('path');
const zlib = require('zlib');

const load = require('./service-harness.cjs');
const build = require('../build.cjs');
const root = path.resolve(__dirname, '..');

function makeReqRes(router, method, url, headers) {
    return new Promise(resolve => {
        const req = new EventEmitter();
        req.method = method;
        req.url = url;
        req.headers = headers || {};
        const res = {
            headers: {},
            setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
            getHeader(k) { return this.headers[k.toLowerCase()]; },
            writeHead(code, h) { this.code = code; Object.keys(h || {}).forEach(k => { this.headers[k.toLowerCase()] = h[k]; }); },
            end(data) { this.body = data; resolve(this); }
        };
        router(req, res);
        req.emit('end');
    });
}

function baseDeps(extra) {
    return Object.assign({
        './updater.js': { Updater: function () { this.pending = () => null; this.status = () => ({}); this.notePid = () => {}; }, packagePort: () => null },
        './platform.js': { start() {}, onAgent() {}, status: () => ({ agent: { connected: false }, timing: {} }), execute: () => Promise.resolve({ exit_code: 0, stdout: '' }) }
    }, extra);
}

(async () => {
    // 1. Build packages pre-rendered gzip asset and omits dashboard.js / tuner-page.js
    const entries = build.collectFiles();
    const byName = new Map(entries.map(e => [decodeURIComponent(e.uri), e.data]));
    assert.ok(byName.has('native/dashboard.html.gz'), 'build emits native/dashboard.html.gz');
    assert.ok(!byName.has('service/dashboard.js'), 'build omits service/dashboard.js');
    assert.ok(!byName.has('service/tuner-page.js'), 'build omits service/tuner-page.js');
    const gz = byName.get('native/dashboard.html.gz');
    assert.equal(gz[0], 0x1f);
    assert.equal(gz[1], 0x8b);
    const html = zlib.gunzipSync(gz).toString('utf8');
    assert.ok(/^<!doctype html>/i.test(html) && html.includes('Vetro'), 'gunzipped asset is complete dashboard HTML');

    // 2. Service serves pre-baked gzip + 304 ETag + gunzip fallback without loading dashboard.js
    let dashboardCalled = false;
    const prebakedGz = zlib.gzipSync(Buffer.from('<!doctype html><title>Prebaked</title>', 'utf8'));
    const harness = load(root, {
        dependencies: baseDeps({
            fs: {
                readFileSync: function (p) {
                    if (typeof p === 'string' && p.replace(/\\/g, '/').endsWith('/native/dashboard.html.gz')) return prebakedGz;
                    throw new Error('ENOENT');
                },
                existsSync: () => false, writeFileSync() {}, renameSync() {}, unlinkSync() {}
            },
            './dashboard.js': function () { dashboardCalled = true; return '<!doctype html><title>Fallback</title>'; }
        }),
        setInterval: () => ({ unref() {} }),
        setTimeout: () => ({ unref() {} })
    });
    const r1 = await makeReqRes(harness.router, 'GET', '/', { 'accept-encoding': 'gzip' });
    assert.equal(r1.code, 200);
    assert.equal(r1.headers['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(r1.body).toString('utf8'), '<!doctype html><title>Prebaked</title>');
    const etag = r1.headers.etag;
    assert.ok(etag, 'ETag emitted for pre-baked dashboard');

    const r304 = await makeReqRes(harness.router, 'GET', '/', { 'accept-encoding': 'gzip', 'if-none-match': etag });
    assert.equal(r304.code, 304);

    const rPlain = await makeReqRes(harness.router, 'GET', '/', {});
    assert.equal(rPlain.code, 200);
    assert.equal(rPlain.headers['content-encoding'], undefined);
    assert.equal(Buffer.from(rPlain.body).toString('utf8'), '<!doctype html><title>Prebaked</title>');
    assert.equal(dashboardCalled, false, 'dashboard.js is never invoked when pre-baked asset exists');

    // 3. Dev/test fallback renders dashboard.js lazily when native/dashboard.html.gz is absent
    const harnessDev = load(root, {
        dependencies: baseDeps({
            fs: { readFileSync: () => { throw new Error('ENOENT'); }, existsSync: () => false, writeFileSync() {}, renameSync() {}, unlinkSync() {} }
        }),
        setInterval: () => ({ unref() {} }),
        setTimeout: () => ({ unref() {} })
    });
    const rDev = await makeReqRes(harnessDev.router, 'GET', '/', { 'accept-encoding': 'gzip' });
    assert.equal(rDev.code, 200);
    assert.equal(rDev.headers['content-encoding'], 'gzip');
    assert.ok(/^<!doctype html>/i.test(zlib.gunzipSync(rDev.body).toString('utf8')), 'dev fallback renders dashboard.js');

    console.log('PASS prebaked-dashboard: build artifact, gzip/ETag/gunzip serving, and dev fallback');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
