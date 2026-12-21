'use strict';
// Optional TV platform adapter. App code knows only start/stop/status/execute/install.
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var sdb = require('./sdb.js');
var checkTarget = require('./root-preflight.js').checkTarget;
var createPreflightRunner = require('./root-preflight-capture.js').createRunner;
var tarGz = require('./tar.js').tarGz;
var RootAgentServer = require('./root-agent.js').RootAgentServer;
var TunnelServer = require('./sdb-tunnel.js').TunnelServer;
var retryPolicy = require('./retry-policy.js');
var vddebugmenu = require('./vddebugmenu.js');
var SDB_TUNNEL_PORT = 26201;
var SDB_TUNNEL_PORT_ERROR = null;
(function () {
    // Node 4.4 has no Number.isInteger. Reject out-of-range or non-integer
    // values instead of silently falling back to the default port.
    var raw = process.env.VETRO_SDB_TUNNEL_PORT;
    if (raw === undefined || raw === '') return;
    var n = Number(raw);
    if (!isFinite(n) || Math.floor(n) !== n || n < 1 || n > 65535) {
        SDB_TUNNEL_PORT_ERROR = 'invalid VETRO_SDB_TUNNEL_PORT: ' + raw;
        return;
    }
    SDB_TUNNEL_PORT = n;
})();
var tunnelServer = null;
var SDB_ACCESS_FILE = '/opt/usr/home/owner/share/vetro-sdb-access.json';
var debloatCommands = require('./debloat-commands.js');
var STAGE = '/home/owner/share/tmp/sdk_tools';
var VDDEBUG_AGENT_PORT = 26202;
var PHYSMAP_AGENT_FILE = '/opt/usr/home/owner/share/vetro-physmap-agent.json';
var PHYSMAP_FIRMWARE = /^T-[A-Z0-9]{2,12}(?:-\d{4})?-(\d{1,5})\.\d{1,3}$/;
var PROBE_FILE = '/opt/usr/home/owner/share/vetro-probe.json';

function platformMajor(value) {
    var match = String(value || '').match(/^(\d{1,2})(?:\.\d+){0,2}$/);
    return match ? Number(match[1]) : null;
}

function backendForPlatformVersion(value) {
    var major = platformMajor(value);
    if (major === 10) return 'vddebugmenu';
    if (major !== null) return 'sdb-archive';
    return null;
}

// Firmware patches 1722.x (T-KSU2EBUABC-1722.0, T-PTMUABC/T-PTMDEUC-1722.1) and
// PontusM 1740.x (T-PTMLWWC-1740.0, T-PTMWWC-1740.1, Tizen 6.5): the SDB archive route and
// the vddebugmenu route are both closed, so root comes from the companion dotnet TPK
// (appid org.vetro.physmap): it patches its own credentials and connects back to this
// service as the root agent on 127.0.0.1:26202 (same protocol as the archive/vddebug agent).
// NikeL 1722/1740/0090 and X22UD 1722 now also use the TPK dynamic probe.
// /etc/prd_info.ini is world-readable text and names the patch version.
function firmwareVersion() {
    try {
        var text = fs.readFileSync('/etc/prd_info.ini', 'utf8');
        var m = /^Version=([^;\r\n]+)/m.exec(String(text || ''));
        return m ? m[1].trim() : null;
    } catch (e) { return null; }
}

function backendForFirmware(fw) {
    var text = String(fw || '');
    if (/^T-NKL[A-Z0-9]*-0090(?:[.-]|$)/i.test(text)) return 'physmap';
    var m = PHYSMAP_FIRMWARE.exec(text);
    if (!m) return null;
    var patch = Number(m[1]);
    if (patch === 1722 && /^T-(?:KSU2E[A-Z0-9]*|PTM[A-Z0-9]*|X22UD[A-Z0-9]*|NKL[A-Z0-9]*)-1722\./i.test(text)) return 'physmap';
    if (patch === 1740 && /^T-(?:PTMLWWC|PTMWWC|NKL[A-Z0-9]*)-1740\./i.test(text)) return 'physmap';
    if (patch === 90 && /^T-NKL[A-Z0-9]*-0090\./i.test(text)) return 'physmap';
    return null;
}

// The widget posts the firmware (webapis.productinfo.getFirmware, index.html) into the stored probe: a fallback for
// when the service may not read /etc/prd_info.ini under its SMACK label.
function storedFirmware() {
    try {
        var report = JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8'));
        return (report && report.settings && report.settings.firmware) || null;
    } catch (e) { return null; }
}

// The runtime bundle the agent is built for, chosen by the OS generation and
// never by model/year: Tizen 9 and 10 ship a .NET 6+ runtime (Tizen 10 only
// 8.0.11), so the net6 payload with rollForward=Major covers both; Tizen 6-8
// keep the netcoreapp3.1 payload. null means "unknown": the archive backend
// asks the preflight instead, the vddebugmenu backend falls back to net6.
function payloadRuntimeForPlatform(value) {
    var major = platformMajor(value);
    if (major === null) return null;
    return major >= 9 ? '6.0' : '3.1';
}

// Some models (seen on a Smart Monitor whose factory Local Set is 0) make the
// sdbd plugin refuse appinstall/sdkinstall for .NET apps: it prints this banner
// and deletes on-demand/<pkg>.tar.gz + .signature, so SamsungTvArchiveRoot never
// runs and the agent never connects. The vddebugmenu route does not use
// appinstall, so it is the fallback.
function archiveGateRefused(output) {
    var text = String(output || '');
    return /\.NET Development is not supp/i.test(text)
        || /this model is not supported for \.net dev/i.test(text);
}

function storedPlatformVersion() {
    try {
        var report = JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8'));
        return report && report.settings && report.settings.platformVersion || null;
    } catch (e) { return null; }
}

function parseReleasePlatformVersion(release) {
    // Tizen TV 10 writes `Tizen10/TV ...` and `VERSION = 10.0.0`.
    var version = String(release || '').match(/(?:^|\n)VERSION\s*=\s*([0-9]+(?:\.[0-9]+){0,2})/m);
    if (version) return version[1];
    var name = String(release || '').match(/(?:^|\n)Tizen\s*([0-9]+(?:\.[0-9]+){0,2})/m);
    return name ? name[1] : null;
}

function releasePlatformVersion() {
    try { return parseReleasePlatformVersion(fs.readFileSync('/etc/tizen-release', 'utf8')); }
    catch (e) { return null; }
}

function detectRootBackend() {
    if (process.env.VETRO_ROOT_BACKEND === 'vddebugmenu') {
        return {backend: 'vddebugmenu', source: 'environment', platformVersion: null};
    }
    if (process.env.VETRO_ROOT_BACKEND === 'sdb-archive') {
        return {backend: 'sdb-archive', source: 'environment', platformVersion: null};
    }
    if (process.env.VETRO_ROOT_BACKEND === 'physmap') {
        return {backend: 'physmap', source: 'environment', platformVersion: null};
    }
    var fw = firmwareVersion();
    if (backendForFirmware(fw)) {
        return {backend: 'physmap', source: 'firmware', platformVersion: fw};
    }
    var sfw = storedFirmware();
    if (backendForFirmware(sfw)) {
        return {backend: 'physmap', source: 'stored-probe-firmware', platformVersion: sfw};
    }
    var version = storedPlatformVersion();
    var backend = backendForPlatformVersion(version);
    if (backend) return {backend: backend, source: 'stored-probe', platformVersion: version};
    version = releasePlatformVersion();
    backend = backendForPlatformVersion(version);
    if (backend) return {backend: backend, source: 'tizen-release', platformVersion: version};
    return {backend: 'sdb-archive', source: 'legacy-default', platformVersion: null};
}

var BACKEND_DETECTION = detectRootBackend();
var ROOT_BACKEND = BACKEND_DETECTION.backend;

var state = {
    when: new Date().toISOString(),
    self: selfIdentity(),
    attempts: [],
    bootstrapLog: [],
    bootstrap: { step: 'stopped', status: 'idle', detail: null },
    rootBackendDetection: BACKEND_DETECTION,
    prepared: false,
    running: false,
    unsupported: false,
    vdProfile: null,
    rooting: { backend: ROOT_BACKEND, phase: 'stopped', failure: null },
    sdbTunnel: { listening: false },
    agent: { connected: false }
};

function bootstrapLog(event, detail) {
    var item = { t: Date.now(), event: event };
    if (detail !== undefined) item.detail = String(detail).slice(0, 1200);
    state.bootstrapLog.push(item);
    if (state.bootstrapLog.length > 80) state.bootstrapLog.shift();
    // No persist() here: the fast wake-retry window logs every attempt in
    // memory, but only the first failure of a kind may reach the flash log.
}

function bootstrapStep(step, status, detail) {
    state.bootstrap = { step: step, status: status, detail: detail === undefined ? null : String(detail).slice(0, 1600), at: Date.now() };
    bootstrapLog('step-' + step, status + (detail === undefined ? '' : ': ' + detail));
}

function selfIdentity() {
    var status = '';
    try { status = fs.readFileSync('/proc/self/status', 'utf8'); } catch (e) { }
    function field(n) { var m = status.match(new RegExp('^' + n + ':\\s*(.*)$', 'm')); return m ? m[1].trim() : null; }
    var smack = null;
    try { smack = fs.readFileSync('/proc/self/attr/current', 'utf8').trim(); } catch (e) { }
    return { pid: process.pid, uid: (typeof process.getuid === 'function') ? process.getuid() : null,
        cap_eff: field('CapEff'), smack: smack, node: process.version || null };
}

function buildInjection(command) {
    // One gate per attempt: SDB may deliver an attempt twice, but a later
    // relaunch must not inherit a gate left by an earlier agent lifetime.
    var gate = crypto.randomBytes(8).toString('hex');
    var script = '/bin/mkdir /tmp/s-' + gate + ' 2>/dev/null&&{ ' + command + ';}';
    var b64 = Buffer.from(script, 'utf8').toString('base64');
    return 'new2.tpk`printf${IFS}%s${IFS}' + b64 + '|base64${IFS}-d|bash`.tpk';
}

// Node 4.4 has no String.prototype.padStart and no destructuring.
function hex2(b) { return (b < 16 ? '0' : '') + b.toString(16); }
var pkg = 'archive-root-' + Array.from(crypto.randomBytes(8)).map(hex2).join('');

function ensureDir(p) {
    // Node 4.4 fs.mkdirSync has no {recursive:true} and throws EEXIST.
    var parts = p.split('/').filter(function (s) { return s; });
    var current = p.charAt(0) === '/' ? '' : '.';
    parts.forEach(function (name) {
        current += '/' + name;
        try { fs.mkdirSync(current, 511 /* 0o777, as the recursive form did */); } catch (e) {
            if (e.code !== 'EEXIST') throw e;
        }
    });
    return p;
}

// The host bootstrap sends only a short command:
//   cat /tmp/vetro/l.sh|sh
// l.sh lives in the staging directory behind the short /tmp/vetro symlink and
// carries the full dotnet line. Feeding sh through stdin avoids the UEP
// file-open check that refuses unsigned script files.
var VDDEBUG_SHORT_LINK = '/tmp/vetro';
function prepareHostBootstrap(agentPort) {
    var agentDir = STAGE + '/' + pkg;
    fs.writeFileSync(agentDir + '/root-agent.token', secretB64 + '\n', { mode: 384 /* 0o600 */ });
    var agentLaunch = '#!/bin/sh\n' +
        'DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 /usr/bin/dotnet ' + agentDir + '/SamsungTvRootAgent.dll ' +
        '127.0.0.1 ' + agentPort + ' ' +
        agentDir + '/root-agent.token ' + agentDir +
        ' </dev/null >/dev/null 2>&1 &\n' +
        'sleep 3\n';
    fs.writeFileSync(agentDir + '/l.sh', agentLaunch, { mode: 493 /* 0o755 */ });
    try { fs.unlinkSync(VDDEBUG_SHORT_LINK); } catch (e) { /* absent is fine */ }
    fs.symlinkSync(agentDir, VDDEBUG_SHORT_LINK);
}

// The physmap TPK (root, CAP_MAC_OVERRIDE after its own cred patch) reads this file and connects to the listener.
// Written atomically with mode 0600; rewritten on every service start because the HMAC secret is per service life.
function writePhysmapAgentFile(port) {
    var dir = path.dirname(PHYSMAP_AGENT_FILE);
    try { fs.mkdirSync(dir, 493); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    var tmp = PHYSMAP_AGENT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({port: port, secret: secretB64, secret_hex: secret.toString('hex')}) + '\n', {mode: 384});
    fs.renameSync(tmp, PHYSMAP_AGENT_FILE);
    try { fs.chmodSync(PHYSMAP_AGENT_FILE, 384); } catch (e) {}
}

// Start the agent with detached standard streams so the archive launcher
// returns and releases SDB command processing. setsid() in the agent alone
// does not release the waiting tar/archive parents. Paths are baked in once.
function buildLaunchScript(agentPort) {
    var staging = STAGE + '/' + pkg;
    return '#!/bin/sh\n' +
        'DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 /usr/bin/dotnet ' + staging + '/SamsungTvRootAgent.dll ' +
        '127.0.0.1 ' + agentPort + ' ' +
        staging + '/root-agent.token ' +
        staging + ' </dev/null >' + staging + '/root-agent.log 2>&1 &\n';
}

// Every service start stages a new archive-root-<id> folder and a signed archive in on-demand/, and nothing
// removed the earlier ones (150+ folders, ~10 MB on a nearly full /opt after a few weeks). The current one and
// the newest few others stay, and so does any folder a running process still has on its command line.
var STAGE_KEEP = 3;
function stageInUse() {
    var used = '';
    try {
        fs.readdirSync('/proc').forEach(function (d) {
            if (!/^\d+$/.test(d)) return;
            try { used += fs.readFileSync('/proc/' + d + '/cmdline', 'utf8') + '\n'; } catch (e) {}
        });
    } catch (e) {}
    return used;
}
// Node 12 on the TV has no fs.rmSync.
function removeTree(p) {
    var st = fs.lstatSync(p);
    if (st.isDirectory()) {
        fs.readdirSync(p).forEach(function (n) { removeTree(p + '/' + n); });
        fs.rmdirSync(p);
    } else fs.unlinkSync(p);
}
function cleanGates(tmpDir) {
    var dir = tmpDir || '/tmp';
    var removed = 0, remaining = 0;
    try {
        fs.readdirSync(dir).forEach(function (n) {
            if (!/^s-[0-9a-f]{16}$/.test(n)) return;
            try { fs.rmdirSync(dir + '/' + n); removed++; } catch (e) { remaining++; }
        });
    } catch (e) {}
    return { removed: removed, remaining: remaining };
}
function cleanStage(keep) {
    var removed = [];
    var onDemand = STAGE + '/on-demand';
    var used = stageInUse();
    var dirs = fs.readdirSync(STAGE).filter(function (n) {
        return /^archive-root-[0-9a-f]{16}$/.test(n) && n !== keep;
    }).map(function (n) {
        var t = 0;
        try { var st = fs.statSync(STAGE + '/' + n); t = st.mtimeMs || +st.mtime || 0; } catch (e) {}
        return { name: n, time: t };
    }).sort(function (a, b) { return b.time - a.time; });
    var spared = {};
    spared[keep] = true;
    dirs.forEach(function (d, i) {
        if (i < STAGE_KEEP - 1 || used.indexOf(d.name) >= 0) { spared[d.name] = true; return; }
        try { removeTree(STAGE + '/' + d.name); removed.push(d.name); } catch (e) {}
    });
    // Archives in on-demand/ whose folder is gone (or never existed) have no use.
    try {
        fs.readdirSync(onDemand).forEach(function (n) {
            var m = /^(archive-root-[0-9a-f]{16})\.tar\.gz(\.signature)?$/.exec(n);
            if (m && !spared[m[1]]) { try { fs.unlinkSync(onDemand + '/' + n); } catch (e) {} }
        });
    } catch (e) {}
    // Sweep stale SDB gate directories only during stage cleanup (never inside buildInjection).
    cleanGates('/tmp');
    return removed;
}

function prepare(agentPort, runtime, vdOnly) {
    var skipArchive = !!vdOnly;
    // crypto.generateKeyPairSync and KeyObject.export need Node 10.12+. Tizen 4
    // and 5.5 run Node 4.4, where the adapter must not touch the file system or
    // keep retrying: report it once and leave the rest of the service running.
    if (!skipArchive && typeof crypto.generateKeyPairSync !== 'function') {
        var unsupported = new Error('root agent needs Node 10.12+ (this runtime has ' + process.version + ')');
        unsupported.code = 'platformUnsupported';
        throw unsupported;
    }

    var staging = ensureDir(STAGE + '/' + pkg);
    var onDemand = skipArchive ? null : ensureDir(STAGE + '/on-demand');

    var bundle = path.join(__dirname, '..', 'payload');
    if (runtime === '6.0') bundle = path.join(bundle, 'net6');
    var names = skipArchive
        ? ['SamsungTvRootAgent.dll', 'SamsungTvRootAgent.runtimeconfig.json', 'SamsungTvRootAgent.deps.json']
        : [
            'SamsungTvArchiveRoot.dll', 'SamsungTvArchiveRoot.runtimeconfig.json', 'SamsungTvArchiveRoot.deps.json',
            'SamsungTvRootAgent.dll', 'SamsungTvRootAgent.runtimeconfig.json', 'SamsungTvRootAgent.deps.json'
        ];
    names.forEach(function (n) {
        var data = fs.readFileSync(path.join(bundle, n));
        if (/\.runtimeconfig\.json$/.test(n)) {
            var config = JSON.parse(data.toString('utf8'));
            config.runtimeOptions.rollForward = runtime === '6.0' ? 'Major' : 'LatestPatch';
            data = JSON.stringify(config);
        }
        fs.writeFileSync(path.join(staging, n), data);
    });

    if (!skipArchive) {
        var keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        var publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
        var privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
        fs.writeFileSync(path.join(staging, 'public.pem'), publicPem);
        fs.writeFileSync(path.join(staging, 'passwd'), 'owner:x:0:0:owner:/home/owner:/bin/sh\n');

        var launch = buildLaunchScript(agentPort);
        var tarBuf = tarGz([{ name: 'launch.sh', data: launch, mode: 448 /* 0o700 */, mtime: 0 }]);
        var signature = crypto.sign('RSA-SHA256', tarBuf, privatePem);

        fs.writeFileSync(path.join(onDemand, pkg + '.tar.gz'), tarBuf);
        fs.writeFileSync(path.join(onDemand, pkg + '.tar.gz.signature'), signature);
    }

    // Housekeeping only: a failure here must never fail the preparation.
    var removed = 0;
    try { removed = cleanStage(pkg).length; } catch (e) {}
    state.preparedRuntime = runtime;
    state.prepared = true;
    state.staging = { pkg: pkg, dir: staging, onDemand: onDemand ? path.join(onDemand, pkg + '.tar.gz') : null, removedOld: removed };
}

// --- root agent lifecycle -------------------------------------------------
var secret = crypto.randomBytes(32);
var secretB64 = secret.toString('base64');
var agentServer = null;
var agentConnected = false;
var launchClient = null;   // temporary SDB connection during launch
var launching = false;
var backendFallback = false;   // the archive route failed once (preflight or .NET gate): the vddebugmenu fallback has been tried
var vdProfileNext = null;      // use this profile for the next vddebugmenu attempt (archive fallback only)
var vdGenericTried = false;    // the fallback already tried the one-shot profile after the paced one
var relaunchTimer = null;
var callbackTimer = null;
var cachedPreflight = null; // per-boot SDB preflight cache; invalidated on archive launch failure or stop()
var launchGen = 0;        // invalidates stale retry timers
var launchFailures = 0;   // consecutive failed launches since the agent last connected: drives the retry delay

// Wake. The TV stops sdbd at standby, which ends the agent; it starts sdbd again at wake. After the loss of an agent that had
// been connected for a while, a refused SDB handshake is tried again every FAST_RETRY_MS (instead of the backoff below) for
// FAST_WINDOW_MS of time the TV is awake, so at wake the agent is launched as soon as sdbd answers, not when a backoff timer
// armed before the TV suspended happens to fire. Awake time is the monotonic clock (process.hrtime): like libuv's timers it
// stops while the TV is suspended. Only refused handshakes are retried this fast: they are local socket calls and start no
// process on the TV. These retries do not grow launchFailures, and a repeat of the same failure is not written to the log.
var FAST_RETRY_MS = 2000, FAST_WINDOW_MS = 120000, STABLE_MS = 30000;
var lossHr = null;          // process.hrtime() when a stable agent was lost; null when there is nothing to recover fast
var lastFailure = null;     // 'stage:code' of the last failed attempt, for the log de-duplication in the fast window
var agentListeners = [];    // onAgent(fn): fn(true) once the agent is connected, fn(false) when it is lost
// In memory only (never in `state`, which is written to flash at every connect and loss), merged in status():
// firstConnect: the first connect of this run; reconnect: the last recovery after a loss. Times in ms. awakeMs is on the
// monotonic clock (without the time the TV was suspended), wallMs on the wall clock (with it); stages is the attempt that
// connected: handshakeMs (SDB connect), preflightMs, prepareMs, dispatchMs (the launch command), callbackMs (launch command
// sent to agent connected).
var timing = {firstConnect: null, reconnect: null, losses: 0};
var startHr = null, loss = null, attemptTimes = null;
function hrMs(since) { var d = process.hrtime(since); return Math.round(d[0] * 1000 + d[1] / 1e6); }
function notifyAgent(up) { agentListeners.slice().forEach(function (fn) { try { fn(up); } catch (e) { /* a listener never breaks the adapter */ } }); }
function fastRetry() { return lossHr !== null && hrMs(lossHr) < FAST_WINDOW_MS && /^sdb-handshake:/.test(lastFailure || ''); }

function pushAttempt(entry) {
    state.attempts.push(entry);
    if (state.attempts.length > 40) state.attempts.shift();
}

function prepareForRuntime(port) {
    try {
        prepare(port);
        delete state.prepareError;
    } catch (e) {
        state.prepareError = String(e.message || e);
        rootFailure('preparation', e.code === 'platformUnsupported' ? 'platformUnsupported' : 'prepare-failed');
        if (e.code !== 'platformUnsupported') return;
        rootPhase('unsupported');
        // This runtime will never be able to prepare the agent, so stop the
        // retry loop (which rewrote the status file every few seconds) and the
        // loopback listener that nothing can connect to.
        state.unsupported = true;
        if (agentServer) {
            try { agentServer.close(); } catch (ignored) {}
            agentServer = null;
        }
    }
}

// Report only phases we can observe. An SDB stream finishing does not prove
// injection or archive execution succeeded; only authenticated AUTH proves root.
function rootPhase(phase) { if (state.rooting.phase !== phase) phaseAt = Date.now(); state.rooting.phase = phase; }

// The TV screen asks for an attempt now (opening Vetro, OK on Check again). A few failures right after an install leave the
// backoff waiting minutes, and root then connected "suddenly" when the timer fired. Only a relaunch that waits (for its backoff
// timer, or for an agent that has not called back for a minute) starts at once, at most every 20 s: a launch in progress is
// never cut, and the failure count is kept, so a TV that can never get root still backs off.
function clearCallbackTimer() {
    if (callbackTimer) { clearTimeout(callbackTimer); callbackTimer = null; }
}
var RETRY_NOW_MS = 20000, STALE_CALLBACK_MS = 60000, retryNowAt = 0, phaseAt = 0;
// The launch command's own timeout is 60 s; the guard that releases the launch lock if it never settles (relaunch).
var DISPATCH_GUARD_MS = 75000;
function retryNow() {
    if (!state.running || state.unsupported || agentConnected || launching || !agentServer) return false;
    var waiting = !!relaunchTimer || (state.rooting.phase === 'agent-callback' && Date.now() - phaseAt > STALE_CALLBACK_MS);
    if (!waiting || Date.now() - retryNowAt < RETRY_NOW_MS) return false;
    retryNowAt = Date.now();
    if (relaunchTimer) { clearTimeout(relaunchTimer); relaunchTimer = null; }
    clearCallbackTimer();
    relaunch();
    return true;
}
function rootFailure(stage, code) {
    state.rooting.failure = { stage: stage, code: code };
}
function transportCode(error) {
    // The vddebugmenu route's own three (vddebugmenu.js) are kept apart too: folded into sdbError, a report from a firmware that blocks the
    // archive route (1722.x) could not tell a closed menu stream from a timeout or a stream error (#389).
    var codes = ['sdbRefused', 'sdbTimeout', 'sdbReset', 'sdbAuthRequired', 'sdbError',
        'sdbClosed', 'sdbStreamFailed', 'sdbStreamError', 'vddebugClosed', 'vddebugTimeout', 'vddebugStreamError', 'vddebugDesync',
        'vddebugTaskRefused'];
    return error && codes.indexOf(error.code) >= 0 ? error.code : 'sdbError';
}

// sdbd accepts a single host connection. When the tunnel is listening it owns
// that connection and multiplexes every client, so Vetro must go through it too
// instead of opening a competing direct connection to 26101.
function sdbTarget() {
    // In vddebugmenu autonomous mode the service must dial the TV's own SDB
    // daemon directly. The Vetro LAN tunnel is for external clients and
    // points at 26201; using it here causes a local sdbClosed before the
    // handshake. Legacy archive mode keeps the shared tunnel behaviour.
    if (ROOT_BACKEND === 'vddebugmenu') {
        return { host: '127.0.0.1', port: 26101, timeout: 8000 };
    }
    var tunnel = state.sdbTunnel;
    if (tunnel && tunnel.listening && tunnel.port) {
        return { host: '127.0.0.1', port: tunnel.port, timeout: 8000 };
    }
    return { host: '127.0.0.1', port: 26101, timeout: 8000 };
}


function readSdbPreference() {
    try {
        var saved = JSON.parse(fs.readFileSync(SDB_ACCESS_FILE, 'utf8'));
        if (!saved || typeof saved.enabled !== 'boolean') throw new Error('Invalid saved SDB access state');
        return saved.enabled;
    } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}
function sdbAccess() {
    return {available: !!tunnelServer && state.sdbTunnel.listening === true,
        enabled: readSdbPreference(), active: !!tunnelServer && tunnelServer.lanEnabled === true && state.sdbTunnel.listening === true,
        port: state.sdbTunnel.port || SDB_TUNNEL_PORT};
}
function setSdbAccess(enabled) {
    return Promise.resolve().then(function () {
        if (typeof enabled !== 'boolean') throw new Error('Invalid SDB access state');
        if (enabled && (!tunnelServer || !state.sdbTunnel.listening)) throw new Error('SDB tunnel is not available');
        var tmp = SDB_ACCESS_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({enabled: enabled}) + '\n', {mode: 384});
        fs.renameSync(tmp, SDB_ACCESS_FILE);
        if (tunnelServer) tunnelServer.setLan(enabled);
        var result = sdbAccess();
        if (result.enabled !== enabled || (tunnelServer && result.active !== enabled)) throw new Error('SDB access was not confirmed');
        return result;
    });
}

// The tunnel's port can still be held by an older Vetro on its way out (the package installed over a running one: the old
// service is ended a few seconds after this one starts). With a single try the tunnel stayed down until the next restart
// of the service. Only "address in use" is tried again, every TUNNEL_RETRY_MS, at most TUNNEL_RETRIES times.
var TUNNEL_RETRY_MS = 5000, TUNNEL_RETRIES = 24;
var tunnelRetryTimer = null;
function openTunnel(done) {
    var enabled = false;
    try { enabled = readSdbPreference(); } catch (e) { /* unreadable settings never grant LAN access */ }
    // One shared listener/pool: the admission gate changes without interrupting Vetro's local SDB streams.
    var server = new TunnelServer({ port: SDB_TUNNEL_PORT, bindHost: '0.0.0.0', lanEnabled: enabled });
    tunnelServer = server;
    server.start(function (err, port) {
        // A stop() during startup replaced the server: do not resume launching.
        if (tunnelServer !== server) { if (!err) server.close(); return; }
        state.sdbTunnel = err
            ? { listening: false, error: String(err.message || err) }
            : { listening: true, port: port };
        done(err);
    });
}
function retryTunnel(left) {
    if (tunnelRetryTimer) clearTimeout(tunnelRetryTimer);
    tunnelRetryTimer = setTimeout(function () {
        tunnelRetryTimer = null;
        if (!state.running || !tunnelServer || state.sdbTunnel.listening) return;
        tunnelServer.close();
        openTunnel(function (err) { if (err && err.code === 'EADDRINUSE' && left > 1) retryTunnel(left - 1); });
    }, TUNNEL_RETRY_MS);
}

function startTunnel(cb) {
    if (SDB_TUNNEL_PORT_ERROR) {
        state.sdbTunnel = { listening: false, error: SDB_TUNNEL_PORT_ERROR };
        cb();
        return;
    }
    openTunnel(function (err) {
        if (err && err.code === 'EADDRINUSE') retryTunnel(TUNNEL_RETRIES);
        cb();
    });
}

// A start whose agent listener could not open is tried again every LISTEN_RETRY_MS, at most LISTEN_RETRIES times in a row
// (the same two minutes the tunnel waits for its port): stop() cancels it, a listener that opens refills the count.
var LISTEN_RETRY_MS = 5000, LISTEN_RETRIES = 24, listenRetries = LISTEN_RETRIES, listenRetryTimer = null;
function retryListen() {
    if (listenRetryTimer || listenRetries <= 0) return;
    listenRetries--;
    listenRetryTimer = setTimeout(function () {
        listenRetryTimer = null;
        startAgent(false);
    }, LISTEN_RETRY_MS);
}

function startAgent(resetFallback) {
    if (state.running) return;
    if (listenRetryTimer) { clearTimeout(listenRetryTimer); listenRetryTimer = null; }
    state.running = true;
    if (resetFallback !== false) backendFallback = false;
    // Regenerate launch.sh for the current listener port on each lifecycle.
    state.prepared = false;
    state.unsupported = false;
    state.agentPort = null;
    var serverListening = false;
    vdGenericTried = false;
    vdProfileNext = null;
    state.vdProfile = null;
    state.rooting = { backend: ROOT_BACKEND, phase: 'preparing', failure: null };
    bootstrapLog('service-start', 'backend=' + ROOT_BACKEND + ' agentPort=' + VDDEBUG_AGENT_PORT);
    bootstrapStep('service', 'started', 'pid=' + process.pid + ' node=' + process.version);
    var server = new RootAgentServer({
        port: (ROOT_BACKEND === 'vddebugmenu' || ROOT_BACKEND === 'physmap') ? VDDEBUG_AGENT_PORT : 0,
        secret: secret,
        onConnect: function (conn) {
            if (agentServer !== server || !state.running) { conn._socket.destroy(); return; }
            if (relaunchTimer) { clearTimeout(relaunchTimer); relaunchTimer = null; }
            clearCallbackTimer();
            ++launchGen;
            agentConnected = true;
            // A connected agent ends any launch still in flight (it would otherwise keep `launching` set and
            // block every later relaunch), and the next outage starts again from the short retry delay.
            launching = false;
            launchFailures = 0;
            vdGenericTried = false;
            vdProfileNext = null;
            state.vdProfile = null;
            var stages = attemptTimes ? Object.assign({}, attemptTimes.ms, attemptTimes.dispatchHr ? {callbackMs: hrMs(attemptTimes.dispatchHr)} : {}) : null;
            if (loss) timing.reconnect = {lostAt: loss.at, connectedFor: loss.connectedFor, awakeMs: hrMs(loss.hr), wallMs: Date.now() - loss.at, attempts: loss.attempts, stages: stages};
            else if (!timing.firstConnect && startHr) timing.firstConnect = {ms: hrMs(startHr), stages: stages};
            loss = null; lossHr = null; lastFailure = null; attemptTimes = null;
            rootPhase('connected');
            bootstrapLog('agent-connected', 'uid=' + conn.identity.uid + ' gid=' + conn.identity.gid + ' smack=' + conn.identity.smack);
            bootstrapStep('agent-authentication', 'ok', 'pid=' + conn.identity.pid + ' uid=' + conn.identity.uid + ' gid=' + conn.identity.gid + ' cap_eff=' + conn.identity.cap_eff + ' smack=' + conn.identity.smack);
            state.rooting.failure = null;
            state.agent = {
                connected: true,
                pid: conn.identity.pid,
                uid: conn.identity.uid,
                gid: conn.identity.gid,
                cap_eff: conn.identity.cap_eff,
                smack: conn.identity.smack,
                at: Date.now()
            };
            pushAttempt({ t: Date.now(), phase: 'agent-connected', output: 'uid=' + conn.identity.uid + ' cap=' + conn.identity.cap_eff });
            persist();
            // The agent has detached; release any remaining launch connection.
            if (launchClient) { try { sdb.close(launchClient); } catch (e) {} launchClient = null; }
            // Sweep stale /tmp/s-* gate dirs only after agentConnected (never inside buildInjection).
            var gates = cleanGates('/tmp');
            if (gates.remaining > 0 && typeof conn.execute === 'function') {
                conn.execute('rmdir /tmp/s-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f] 2>/dev/null; true', 5000).catch(function () {});
            }
            notifyAgent(true);
        },
        onClose: function () {
            if (agentServer !== server || !state.running) return;
            if (!serverListening) {
                // The listener never opened (its fixed port still held, e.g. by an older Vetro on its way out): a launch
                // now would give the helper an address nobody listens on. This lifecycle ends and starts again later.
                stop();
                rootFailure('agent-connection', 'agent-disconnected');
                persist();
                retryListen();
                return;
            }
            var connectedFor = state.agent && state.agent.at ? Date.now() - state.agent.at : 0;
            agentConnected = false;
            state.agent = { connected: false };
            timing.losses++;
            loss = {at: Date.now(), hr: process.hrtime(), connectedFor: connectedFor, attempts: 0};
            // Only an agent that had been up for a while is recovered fast: one that dies right after connecting keeps the backoff.
            lossHr = connectedFor >= STABLE_MS ? loss.hr : null;
            lastFailure = lossHr ? 'sdb-handshake:loss' : null;
            rootFailure('agent-connection', 'agent-disconnected');
            if (launchClient) { try { sdb.close(launchClient); } catch (e) {} launchClient = null; }
            persist();
            notifyAgent(false);
            if (ROOT_BACKEND !== 'physmap') scheduleRelaunch();
        }
    });
    agentServer = server;

    startTunnel(function () {
        if (agentServer !== server || !state.running) return;
        server.start(function (port) {
            if (agentServer !== server || !state.running) return;
            serverListening = true;
            listenRetries = LISTEN_RETRIES;
            if (!startHr) startHr = process.hrtime();
            state.agentPort = port;
            bootstrapStep('agent-listener', 'listening', '127.0.0.1:' + port);
            if (ROOT_BACKEND === 'physmap') {
                // No SDB, no local launch: the companion TPK (started by the boot hook or opened by the owner) connects.
                try {
                    writePhysmapAgentFile(port);
                    bootstrapStep('physmap-agent', 'waiting', '127.0.0.1:' + port + ' token=' + PHYSMAP_AGENT_FILE);
                    rootPhase('agent-callback');
                } catch (e) {
                    state.prepareError = String(e.message || e);
                    bootstrapStep('physmap-agent', 'failed', state.prepareError);
                    rootFailure('preparation', 'prepare-failed');
                    rootPhase('unsupported');
                }
                return;
            }
            if (ROOT_BACKEND === 'vddebugmenu') {
                // The TV cannot reach its own network SDB endpoint on this
                // firmware. Prepare the agent locally and let the trusted
                // host bridge submit the vddebugmenu bootstrap.
                try {
                    // Payload by OS generation: net6 for the 9/10 families (the only
                    // runtime on Tizen 10 is 8.0.11, reached with rollForward=Major).
                    // Unknown platform keeps net6 here because this backend only
                    // runs on Tizen 10.
                    var vdRuntime = payloadRuntimeForPlatform(state.rootBackendDetection.platformVersion) || '6.0';
                    bootstrapStep('preparation', 'started', 'runtime=' + vdRuntime + ' backend=vddebugmenu stage=' + STAGE + '/' + pkg);
                    prepare(port, vdRuntime, true);
                    bootstrapStep('preparation', 'ok', JSON.stringify({runtime: state.preparedRuntime, staging: state.staging, files: ['SamsungTvRootAgent.dll', 'SamsungTvRootAgent.runtimeconfig.json', 'SamsungTvRootAgent.deps.json']}));
                    prepareHostBootstrap(port);
                    bootstrapStep('host-bootstrap', 'ready', 'launcher=/tmp/vetro/l.sh token=staging/root-agent.token symlink=' + VDDEBUG_SHORT_LINK);
                    bootstrapStep('local-sdb', 'starting', 'attempting TV-local SDB at 127.0.0.1:26101');
                    rootPhase('sdb-handshake');
                    relaunch();
                } catch (e) {
                    state.prepareError = String(e.message || e);
                    bootstrapStep('preparation', 'failed', state.prepareError);
                    rootFailure('preparation', e.code || 'prepare-failed');
                    rootPhase('unsupported');
                    persist();
                }
                return;
            }
            if (typeof crypto.generateKeyPairSync !== 'function') prepareForRuntime(port);
            relaunch();
        });
    });
}

function setRootBackend(backend, platformVersion, source) {
    if (backend !== 'vddebugmenu' && backend !== 'sdb-archive' && backend !== 'physmap') return false;
    if (ROOT_BACKEND === backend) return false;
    ROOT_BACKEND = backend;
    state.rootBackendDetection = {backend: backend, source: source || 'widget-platform-capability', platformVersion: platformVersion || null};
    if (state.running) {
        stop();
        startAgent(false);
    } else {
        state.rooting.backend = backend;
    }
    return true;
}

function setRootBackendFromPlatformVersion(value) {
    // 1722 firmware pins the physmap backend; the Tizen major (6.5) must not move it back to the closed SDB route.
    if (ROOT_BACKEND === 'physmap') return false;
    var backend = backendForPlatformVersion(value);
    // A fallback to vddebugmenu already happened on this TV; a late probe must
    // not move it back to the archive path that just failed.
    if (backend && backendFallback && backend === 'sdb-archive') return false;
    return backend ? setRootBackend(backend, value) : false;
}

// Switch to vddebugmenu once when the archive route is blocked on Tizen 6-9.
// reason is the bootstrap step: 'preflight' (the 1722 backport) or
// 'archive-gate' (the sdbd .NET dev gate).
// Why the handover did not happen, as one fixed word on the detection: a report from a TV where the
// debug menu was never tried then says which condition failed (no readable platform version, a firmware
// outside the window, a different backend) instead of leaving the next reader to guess. setRootBackend
// builds a fresh detection object, so a switch drops the word.
function fallbackDeclined(word) {
    if (state.rootBackendDetection.declined !== word) state.rootBackendDetection.declined = word;
}

function tryVddebugFallback(reason, detail) {
    if (backendFallback) { fallbackDeclined('already-tried'); return false; }
    if (ROOT_BACKEND !== 'sdb-archive') { fallbackDeclined('not-archive'); return false; }
    var platform = state.rootBackendDetection.platformVersion || storedPlatformVersion() || releasePlatformVersion();
    var major = platformMajor(platform);
    if (major === null) { fallbackDeclined('platform-unknown'); return false; }
    if (major < 6 || major > 9) { fallbackDeclined('platform-outside-window'); return false; }
    backendFallback = true;
    bootstrapStep(reason, 'fallback', detail + '; trying vddebugmenu on Tizen ' + platform);
    setRootBackend('vddebugmenu', platform, reason === 'preflight' ? 'archive-fallback' : 'archive-gate');
    return true;
}

// The last step of the chain: the TV is not in the firmware table, the SDB archive failed and the debug menu refused or never
// connected. The companion TPK is then the only route left, so the service switches to it and waits for its agent; the
// dashboard says the package is missing. Once per service life, and nothing more is tried after it.
var physmapTried = false;
function tryPhysmapFallback(reason, detail) {
    if (physmapTried || ROOT_BACKEND === 'physmap') return false;
    // An operator who pinned the backend with VETRO_ROOT_BACKEND keeps it, refusals included: the chain is for the TVs
    // where nobody chose.
    if (state.rootBackendDetection.source === 'environment') { fallbackDeclined('chosen'); return false; }
    physmapTried = true;
    bootstrapStep(reason, 'fallback', detail + '; trying the companion TPK');
    setRootBackend('physmap', state.rootBackendDetection.platformVersion || null, 'vddebug-fallback');
    return true;
}
// The debug menu has two shapes (paced on 6-9, one-shot on 10). Only when the one-shot profile is the one that failed, and
// only on the archive fallback, is the menu out of options: an explicitly chosen backend keeps its own retries.
function menuGaveUp() {
    return ROOT_BACKEND === 'vddebugmenu' && state.vdProfile === 'generic'
        && /^archive-/.test(state.rootBackendDetection.source || '');
}

// Firmware 1722.x / 1740.x (#223 #319 #389 #397 #411): the debug menu refuses the task name (vddebugmenu.js TASK_REFUSED), so
// this route can never start the agent on this TV, and on Tizen 6-9 the archive route had already failed before the fallback
// chose it. The same line gets the same answer every time: Vetro stops trying until the service starts again (the next boot),
// reports the fixed code and lets go of the TV's single SDB connection. Nothing is saved: a later start costs one attempt.
function refuseRoute() {
    if (tryPhysmapFallback('vddebug-menu', 'the debug menu refuses the task name')) return;
    state.unsupported = true;
    rootFailure('launch-command', 'vddebugTaskRefused');
    rootPhase('unsupported');
    clearCallbackTimer();
    if (relaunchTimer) { clearTimeout(relaunchTimer); relaunchTimer = null; }
    if (launchClient) { try { sdb.close(launchClient); } catch (e) {} launchClient = null; }
    bootstrapStep('vddebugmenu', 'refused', 'the debug menu refuses the task name on this firmware; not tried again until the service restarts');
    persist();
}

function scheduleRelaunch() {
    if (!state.running || state.unsupported || relaunchTimer || ROOT_BACKEND === 'physmap') return;
    rootPhase('retrying');
    relaunchTimer = setTimeout(function () {
        relaunchTimer = null;
        relaunch();
    }, fastRetry() ? FAST_RETRY_MS : retryPolicy.relaunchDelay(launchFailures));
}

function relaunch() {
    if (ROOT_BACKEND === 'physmap') return;
    if (launching || agentConnected || !agentServer || !state.running || state.unsupported) return;
    launching = true;
    clearCallbackTimer();
    rootPhase('preparing');
    var gen = ++launchGen;

    // kill any previous hanging injection before starting a new one, so two
    // archive-root chains never run at once (they share the staging dir and
    // the single token)
    if (launchClient) { try { sdb.close(launchClient); } catch (e) {} launchClient = null; }

    var stage = 'sdb-handshake';
    rootPhase('sdb-handshake');
    bootstrapLog('sdb-handshake-start', JSON.stringify(sdbTarget()));
    state.preflight = null;
    var entry = { t: Date.now(), phase: 'launch' };
    pushAttempt(entry);
    if (loss) loss.attempts++;
    // How long each stage of this attempt took (shown in status().timing once it connects).
    var times = attemptTimes = {ms: {}, hr: process.hrtime()};
    function lap(name) { times.ms[name] = hrMs(times.hr); times.hr = process.hrtime(); }
    Promise.resolve().then(function () {
        if (!state.running || gen !== launchGen || agentConnected) return;
        var target = sdbTarget();
        return sdb.connect(Object.assign({}, target, {log: function (event, detail) {
            bootstrapLog('sdb-' + event, detail);
        }}));
    }).then(function (client) {
        if (!state.running || gen !== launchGen || agentConnected) { if (client) sdb.close(client); return; }
        launchClient = client;
        entry.connect = 'ok';
        bootstrapLog('sdb-handshake-ok');
        lap('handshakeMs');
        stage = 'preflight';
        rootPhase('preflight');
        if (ROOT_BACKEND === 'vddebugmenu') {
            // The TV-local SDB handshake already succeeded. The historical
            // appinstall preflight is itself rejected on this Tizen 10 path,
            // so do not gate vddebugmenu on an archive injection probe.
            bootstrapStep('preflight', 'bypassed', 'local SDB handshake ok; using the vddebugmenu backend');
            return { runtime: state.preparedRuntime || '6.0', source: 'verified-vddebugmenu-local-sdb', skipped: true };
        }
        if (cachedPreflight) {
            return Object.assign({}, cachedPreflight, { source: 'cached' });
        }
        return checkTarget({run: createPreflightRunner(client, buildInjection)}).then(function (result) {
            if (state.running && gen === launchGen) cachedPreflight = result;
            return result;
        });
    }).then(function (assessment) {
        if (!state.running || gen !== launchGen || agentConnected) return;
        lap('preflightMs');
        state.preflight = assessment;
        bootstrapLog('preflight', JSON.stringify(assessment));
        stage = 'preparation';
        rootPhase('preparing');
        if (!state.prepared || state.preparedRuntime !== assessment.runtime) {
            state.prepared = false;
            try { prepare(state.agentPort, assessment.runtime, ROOT_BACKEND === 'vddebugmenu'); } catch (e) {
                state.prepareError = String(e.message || e);
                e.code = 'prepare-failed';
                throw e;
            }
        }
        delete state.prepareError;
        lap('prepareMs');
        bootstrapLog('agent-prepared', state.staging && state.staging.dir);
        try {
            fs.writeFileSync(STAGE + '/' + pkg + '/root-agent.token', secretB64 + '\n', { mode: 384 /* 0o600 */ });
        } catch (e) {
            e.code = 'token-write-failed';
            throw e;
        }
        return launchClient;
    })
        .then(function (client) {
            if (!state.running || gen !== launchGen || agentConnected) {
                sdb.close(client);
                if (gen === launchGen) launching = false;
                return;
            }
            launchClient = client;
            // Archive backend only: the vddebugmenu backend never dials SDB
            // (relaunch returns early); its bootstrap is submitted by the host.
            var launchCmd = ROOT_BACKEND === 'vddebugmenu'
                // Keep the menu command short and detach the pipe. Without
                // this, the shell running l.sh can keep the vddebugmenu
                // transaction open and the TV never emits END/DONE.
                ? 'cat /tmp/vetro/l.sh|/bin/sh'
                // No .NET diagnostics variables here (unlike l.sh and the launch script): this line travels base64-encoded inside the
                // appinstall package name, whose length limits on the TVs' sdbd are not known, and the process is short-lived anyway.
                : '/usr/bin/dotnet ' + STAGE + '/' + pkg + '/SamsungTvArchiveRoot.dll ' + pkg;
            var injection = buildInjection(launchCmd);
            entry.connect = 'ok';
            rootPhase('launch-command');
            bootstrapLog('launch-dispatch', launchCmd);
            // The launch script returns independently of the agent lifetime.
            // Release this connection on agent connect as an additional safeguard.
            // Keep launching=true until dispatch settles so a 30s callback timer
            // cannot start a second attempt while a 60s dispatch is still in flight.
            var callbackExpired = false;
            function retryAfterTimeout() {
                if (ROOT_BACKEND === 'sdb-archive') cachedPreflight = null;
                if (ROOT_BACKEND === 'vddebugmenu' && state.vdProfile === 'paced' && !vdGenericTried
                    && /^archive-/.test(state.rootBackendDetection.source || '') && !entry.err) {
                    vdGenericTried = true;
                    vdProfileNext = 'generic';
                    bootstrapLog('vddebug-profile', 'paced did not connect; next attempt uses generic');
                }
                // The one-shot profile did not connect either: on this TV the menu route is over, and the chain ends on the TPK.
                if (menuGaveUp() && tryPhysmapFallback('vddebug-menu', 'the one-shot menu profile did not connect')) return;
                // Keep a more specific error from this launch when available.
                if (!entry.err) rootFailure('agent-callback', 'agent-timeout');
                launchFailures++;
                relaunch();
            }
            // Runs once, whichever way the dispatch ends: answer, error, its own 60 s timeout, or the guard below.
            var dispatchSettled = false, dispatchGuard = null;
            function finishDispatch() {
                if (dispatchSettled) return;
                dispatchSettled = true;
                clearTimeout(dispatchGuard);
                if (gen !== launchGen) return;
                launching = false;
                if (callbackExpired && state.running && !agentConnected) {
                    callbackExpired = false;
                    retryAfterTimeout();
                }
            }
            // The launch command ends by its own 60 s timeout (sdb.exec, vddebugmenu.run). Should one never settle, the lock
            // above would block every later attempt for good: past DISPATCH_GUARD_MS the attempt is given up, its SDB
            // connection closed (which ends the stream) and the lock released.
            dispatchGuard = setTimeout(function () {
                if (dispatchSettled || gen !== launchGen) return;
                if (ROOT_BACKEND === 'sdb-archive') cachedPreflight = null;
                entry.err = entry.err || 'launch command did not settle';
                bootstrapLog('launch-error', entry.err);
                if (launchClient) { try { sdb.close(launchClient); } catch (e) {} launchClient = null; }
                if (state.running && !agentConnected) {
                    rootFailure('launch-command', ROOT_BACKEND === 'vddebugmenu' ? 'vddebugTimeout' : 'sdbTimeout');
                    rootPhase('agent-callback');
                    persist();
                }
                finishDispatch();
            }, DISPATCH_GUARD_MS);
            Promise.resolve().then(function () {
                if (!state.running || gen !== launchGen || agentConnected) return;
                if (ROOT_BACKEND === 'vddebugmenu') {
                    // The one-shot sequence matches the published reproducer and
                    // is what works on Tizen 10. An archive-fallback on Tizen 6-9
                    // (#397, firmware 1740) shows the top menu eating one line of
                    // the batch and exiting, so there we send one line per prompt.
                    var fallback = state.rootBackendDetection.source === 'archive-fallback'
                        || state.rootBackendDetection.source === 'archive-gate';
                    var vdProfile = fallback ? (vdProfileNext || 'paced') : 'generic';
                    if (fallback) vdProfileNext = null;
                    state.vdProfile = vdProfile;
                    bootstrapStep('vddebugmenu', 'dispatching', 'profile=' + vdProfile + ' submitted over local SDB');
                    return vddebugmenu.run(client, launchCmd, { timeout: 60000, profile: vdProfile, paced: vdProfile === 'paced', log: function (event, detail) {
                        bootstrapLog('vddebug-' + event, detail);
                    }});
                }
                return sdb.exec(client, 'shell:0 appinstall tpk ' + injection, { timeout: 60000 });
            }).then(function (out) {
                entry.output = out === undefined || out === null ? '' : String(out).slice(0, 512);
                bootstrapLog(ROOT_BACKEND === 'vddebugmenu' ? 'vddebugmenu-return' : 'archive-return', out);
                if (gen === launchGen) { lap('dispatchMs'); times.dispatchHr = times.hr; }
                if (state.running && gen === launchGen && !agentConnected
                    && ROOT_BACKEND === 'sdb-archive' && archiveGateRefused(out)) {
                    cachedPreflight = null;
                    if (tryVddebugFallback('archive-gate', 'the TV refuses .NET appinstall')) return;
                }
                if (state.running && gen === launchGen && !agentConnected) rootPhase('agent-callback');
            }).catch(function (e) {
                if (ROOT_BACKEND === 'sdb-archive') cachedPreflight = null;
                entry.err = String(e.message || e);
                bootstrapLog('launch-error', entry.err);
                if (gen === launchGen && launchClient) { try { sdb.close(launchClient); } catch (ignored) {} launchClient = null; }
                if (e.code === 'vddebugTaskRefused' && state.running && gen === launchGen && !agentConnected) {
                    callbackExpired = false;
                    refuseRoute();
                    return;
                }
                // The 1722.x/1740 archive fallback tries the paced menu first. If
                // that fails, the next attempt uses the published one-shot profile
                // once; a report then says which one the TV accepted.
                if (ROOT_BACKEND === 'vddebugmenu' && state.vdProfile === 'paced' && !vdGenericTried
                    && /^archive-/.test(state.rootBackendDetection.source || '')
                    && /^vddebug/.test(e.code || '')) {
                    vdGenericTried = true;
                    vdProfileNext = 'generic';
                    bootstrapLog('vddebug-profile', 'paced failed (' + (e.code || 'error') + '); next attempt uses generic');
                }
                // The one-shot profile failed too and both earlier routes are closed: switch to the companion package.
                if (menuGaveUp() && tryPhysmapFallback('vddebug-menu', 'the one-shot menu profile failed (' + (e.code || 'error') + ')')) return;
                if (state.running && gen === launchGen && !agentConnected) {
                    rootFailure('launch-command', transportCode(e));
                    rootPhase('agent-callback');
                    persist();
                }
            }).then(finishDispatch, finishDispatch);
            // if the agent has not connected within callbackWait, retry once
            // dispatch has settled — tracked in callbackTimer so stop(),
            // onConnect(), retryNow(), and relaunch() always clear it.
            clearCallbackTimer();
            var cbTimer = setTimeout(function () {
                if (callbackTimer !== cbTimer) return;
                callbackTimer = null;
                if (!state.running || gen !== launchGen || agentConnected) return;
                if (launching) {
                    callbackExpired = true;
                    return;
                }
                retryAfterTimeout();
            }, retryPolicy.callbackWait(launchFailures));
            callbackTimer = cbTimer;
        })
        .catch(function (e) {
            // This attempt is over whatever happened around it. Leaving the flag set when the agent connected
            // meanwhile would make every relaunch after a later disconnect return at once.
            if (gen === launchGen) launching = false;
            if (!state.running || gen !== launchGen || agentConnected) return;
            if (launchClient) sdb.close(launchClient);
            launchClient = null;
            entry.connect = 'fail:' + (e.code || 'error');
            entry.err = String(e.message || e);
            var code = stage === 'sdb-handshake' ? transportCode(e) : e.code || 'preflight-failed';
            rootFailure(stage, code);
            // The 1722 backport closes the package-name injection the archive preflight needs.
            // The vddebugmenu route uses a different SDB path; try it once on Tizen 6-9.
            if (stage === 'preflight' && code === 'preflight-failed'
                && tryVddebugFallback('preflight', 'archive preflight failed')) {
                return;
            }
            // Inside the fast window (see FAST_RETRY_MS) a refused handshake is not counted, and the same failure again is not logged again.
            var failure = stage + ':' + code, repeat = fastRetry() && failure === lastFailure;
            lastFailure = failure;
            if (!fastRetry()) launchFailures++;
            if (!repeat) persist();
            scheduleRelaunch();
        });
}

// Both files are capped (retry-policy.js): /tmp is RAM and /opt is a flash partition that is often nearly full.
function persist() {
    var line = JSON.stringify(state) + '\n';
    retryPolicy.appendBounded(fs, '/opt/usr/home/owner/share/vetro.jsonl', line);
    retryPolicy.appendBounded(fs, '/tmp/vetro.jsonl', line);
}

function agentExecute(cmd, timeoutMs) {
    if (!agentServer || !agentConnected) {
        var missing = new Error('no root agent connected');
        missing.code = 'no-root-agent';
        return Promise.reject(missing);
    }
    return agentServer.execute(cmd, timeoutMs || 30000);
}

function status() {
    return Object.assign({}, state, { mode: 'tv-integration', agentLog: agentServer ? agentServer.log : [],
        timing: {firstConnect: timing.firstConnect, reconnect: timing.reconnect, losses: timing.losses},
        channel: agentServer ? agentServer.channel : null });
}
// fn(true) when the agent connects, fn(false) when it is lost. The service uses it to restore the remote bridge at once.
function onAgent(fn) { if (typeof fn === 'function') agentListeners.push(fn); }
function stop() {
    state.running = false;
    state.agentPort = null;
    rootPhase('stopped');
    ++launchGen;
    if (relaunchTimer) clearTimeout(relaunchTimer);
    relaunchTimer = null;
    clearCallbackTimer();
    if (listenRetryTimer) { clearTimeout(listenRetryTimer); listenRetryTimer = null; }
    if (launchClient) sdb.close(launchClient);
    launchClient = null;
    if (agentServer) agentServer.close();
    agentServer = null;
    agentConnected = false;
    if (tunnelRetryTimer) clearTimeout(tunnelRetryTimer);
    tunnelRetryTimer = null;
    if (tunnelServer) tunnelServer.close();
    tunnelServer = null;
    state.sdbTunnel = { listening: false };
    launching = false;
    launchFailures = 0;
    cachedPreflight = null;
    vdGenericTried = false;
    vdProfileNext = null;
    state.vdProfile = null;
    lossHr = null; lastFailure = null; loss = null; attemptTimes = null;
    state.agent = {connected: false};
}
function install(packageId, wgtPath) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(packageId) || !/^\/[A-Za-z0-9_./-]+\.wgt$/.test(wgtPath) || /\/\.\.\//.test(wgtPath)) {
        return Promise.reject(new Error('invalid package ID or WGT path'));
    }
    var dispatched = false;
    return sdb.connect(sdbTarget()).then(function (client) {
        dispatched = true;
        return sdb.exec(client, 'shell:0 vd_appinstall ' + packageId + ' ' + wgtPath, {timeout: 120000})
            .then(function (result) {
                sdb.close(client);
                return result;
            }, function (error) {
                sdb.close(client);
                throw error;
            });
    }).catch(function (error) {
        error.submitted = dispatched ? null : false;
        throw error;
    });
}
function setApplicationsEnabled(appIds, enabled) {
    try {
        var command = enabled ? debloatCommands.enableCommand(appIds) : debloatCommands.disableCommand(appIds);
        return agentExecute(command, 60000);
    } catch (error) { return Promise.reject(error); }
}
// The physmap TPK holds this secret in its token file and uses it to fetch the diagnostic report from the service: that TV
// may have no developer console, so the dashboard's sign-in gate is not a route there. Constant time, and never echoed.
function matchesAgentSecret(expected, value) {
    if (typeof expected !== 'string' || typeof value !== 'string') return false;
    var a = Buffer.from(value, 'utf8'), b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function agentSecret(value) { return matchesAgentSecret(secretB64, value); }
module.exports = {start: startAgent, stop: stop, status: status, execute: agentExecute, onAgent: onAgent, retryNow: retryNow,
    agentSecret: agentSecret, matchesAgentSecret: matchesAgentSecret,
    sdbAccess: sdbAccess, setSdbAccess: setSdbAccess, install: install, setApplicationsEnabled: setApplicationsEnabled,
    setRootBackend: setRootBackend, setRootBackendFromPlatformVersion: setRootBackendFromPlatformVersion,
    backendForPlatformVersion: backendForPlatformVersion, payloadRuntimeForPlatform: payloadRuntimeForPlatform,
    firmwareVersion: firmwareVersion, storedFirmware: storedFirmware, backendForFirmware: backendForFirmware,
    archiveGateRefused: archiveGateRefused,
    parseReleasePlatformVersion: parseReleasePlatformVersion, releasePlatformVersion: releasePlatformVersion};
