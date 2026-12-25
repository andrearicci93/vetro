'use strict';
// Vetro application: telemetry, dashboard and feature endpoints.
// Platform operations use the adapter documented in PLATFORM.md.
// Tizen 5.5 runs Node 4.4: add the built-ins it lacks before anything else loads.
require('./compat.js').install();
var fs = require('fs');
var http = require('http');
var os = require('os');
var path = require('path');
var atomicFile = require('./atomic-file.js');
var MqttBridge = require('./mqtt-bridge.js').MqttBridge;
var PluginHost = require('./plugin-host.js').PluginHost;
var Updater = require('./updater.js').Updater;
var debloat = require('./debloat.js');
var control = require('./control.js');
var dotnet = require('./dotnet.js');
require('./systemd-lib.js').ensure();
var inputSources = require('./input-sources.js');
var packageInfo = require('./package-info.js');
var platform = require('./platform.js');
var buildInfo = require('./build-info.js');
var apps = require('./apps.js');
var probe = require('./probe.js');
var remap = require('./remap.js');
var remapGestures = require('./remap-gestures.js');
var dockCatalog = require('./dock-catalog.js');
var hbbtvLink = dockCatalog.hbbtvLink;
var settings = require('./settings.js');
var TVSettings = require('./tv-settings.js').Store, TVSettingsItems = require('./tv-settings.js').ITEMS;
var AppRegistry = require('./app-registry.js');
var physicalInput = require('./physical-input.js'), PhysicalInput = physicalInput.Bridge;
// The dashboard page is the largest file of the service. A package carries it rendered and compressed at build time
// (native/dashboard.html.gz, app/build.cjs) and does NOT carry dashboard.js: only a source checkout renders it here, when
// a browser first asks for it. build.test.cjs knows this one require is build-only and checks the package has the .gz.
function renderDashboard() { return require('./dashboard.js')(); }
var SystemMonitor = require('./system-monitor.js').Monitor;
// Regular expressions compiled once at module load, not on every call.
var WHITESPACE_RE = /\s+/;
var PROCESSOR_LINE_RE = /^processor/mg;
var CPU_TOTAL_LINE_RE = /^cpu /;
var CPU_CORE_LINE_RE = /^cpu[0-9]/;
var THERMAL_ZONE_RE = /^thermal_zone\d+$/;
var THERMAL_DEVICE_RE = /thermal$/;
var APP_ID_RE = /^[A-Za-z0-9_.-]+$/;
var DIAGNOSTICS_QUERY_RE = /(?:\?|&)diagnostics=1(?:&|$)/;
var REFRESH_QUERY_RE = /(?:\?|&)refresh=1(?:&|$)/;
var APP_ID_QUERY_RE = /[?&]appId=([^&#]*)/;
var PLUS_RE = /\+/g;
var APP_ID_120_RE = /^[A-Za-z0-9_.-]{1,120}$/;
var INPUT_ACTION_RE = /^KEY_INPUT_(\d{1,5})$/;
var LEGACY_INPUT_ACTION_RE = /^(?:KEY_TV|KEY_HDMI[1-4]|KEY_DISPLAYPORT)$/;
var WHITESPACE_CHAR_RE = /\s/g;
var FORMAT_QUERY_RE = /(?:^|&)format=(hosts|domains)(?:&|$)/;
var KEY_CAPABILITY_RE = /[1-9a-f]/i;
var RC_EMPTY_RE = /^NAME=rc-empty$/m;
var PLUGIN_SESSION_API_RE = /^\/plugins\/[^\/]+\/s\/[0-9a-f]{32}\/api(?:\/|$)/;
var MENU_ID_QUERY_RE = /[?&]id=([^&]+)/;
var SCOPE_QUERY_RE = /[?&]scope=([^&]*)/;
var MONITOR_SCOPE_RE = /^(summary|full)$/;
var monitor = new SystemMonitor(agentExecute);
var ComponentActions = require('./component-actions.js');
var ServiceMetadata = require('./service-metadata.js');
var quickUninstall = require('./quick-uninstall.js');
var homeCleanup = require('./home-cleanup.js');
var dnsFilter = new (require('./local-dns.js').Filter)(agentExecute);
var homeOrder = new (require('./home-order.js').Order)(agentExecute);
// Custom launcher mode needs a look at the chosen app in the registry, and a way to put Samsung's Home back when an
// earlier build of the mode had disabled it (the mode itself never disables it any more: the boot of the TV waits for it).
var dockModule = require('./dock.js');
// What tells one build of Vetro from another: the launcher and the tuner run in units of their own and outlive the service,
// so each remembers which build started it.
var nativeBuild = buildInfo.version + (buildInfo.sourceRevision ? '+' + buildInfo.sourceRevision : '');
// The icon library (github.com/andrearicci93/vetro-icons): the dashboard reads its index.json and PNGs in the browser and hands a chosen one
// to the TV as an upload (api/picture), so the TV never fetches it. VETRO_ICON_LIBRARY points it elsewhere (the preview: a local copy).
var ICON_LIBRARY = process.env.VETRO_ICON_LIBRARY || 'https://raw.githubusercontent.com/andrearicci93/vetro-icons/main/';
// The language of the launcher's and the tuner's texts (#409): a start argument of both.
var tvLanguageModule = require('./tv-language.js');
var tvLanguage = new tvLanguageModule.TvLanguage();
var dock = new dockModule.Dock({execute: agentExecute, language: tvLanguage, build: nativeBuild, port: function () { return PORT; }, iconLibrary: ICON_LIBRARY,
    // Vol/123 switched, or the launcher mode changed: the bridge restarts with the new key list, and Vetro UI turns the
    // remote interception on (or back off, if it had turned it on itself) when its keys need it.
    onVolumeChange: function () { stopInput('keys'); return vetroUiInput(); },
    // Receiver feedback changes how the filter forwards Vol, but never enables interception.
    onReceiverChange: function () {
        if(inputPreference().enabled&&!inputPaused){stopInput('keys');restoreInput();}
    },
    onMotionChange: function () { tuner.writeFeatures(); },
    home: {
        restore: function () { return applySamsungHome(false); }
    },
    // At the moment of choosing (fresh) the whole registry is read, as for the dashboard's list. The lookup about once a minute
    // after that uses the app list in memory when it is recent, and otherwise reads that app's row alone (AppRegistry.one).
    appCheck: function (appId, fresh) {
        if (!fresh && !(registryCache && Date.now() - registryAt < 60000)) {
            return AppRegistry.one(agentExecute, appId).then(function (row) { return dockModule.customAppCheck(row ? [row] : [], appId, false); });
        }
        return inventory(!!fresh).then(function (d) {
            if (d.registryError) throw new Error('The TV\u2019s app list could not be read');
            return dockModule.customAppCheck(d.apps, appId, !!fresh);
        });
    }});
// Vetro TV Tuner: a native part like the launcher (tuner.js), run by the bundled plugin registered below.
var tunerModule = require('./tuner.js');
var tuner = new tunerModule.Tuner({execute: agentExecute, language: tvLanguage, build: nativeBuild, noMotion: function () { return dock.readState().noMotion; },
    localSet: function () { return state && state.settings ? state.settings.localSet : null; },   // the Vetro page's probe (#460)
    // The Guide key is held back by the remote bridge only while the tuner is on: the bridge restarts with the new key list, if it is on.
    onChange: function () { if (inputPreference().enabled) { stopInput('keys'); return vetroUiInput(); } }});
var hbbtv = new (require('./hbbtv.js').Control)(agentExecute);
// #135: factory, hotel and shop apps, and the Aging key AgingApp can leave at 1 (factory-apps.js).
var factoryApps = require('./factory-apps.js');
var factoryTest = new factoryApps.FactoryTest(agentExecute);
var wins = new (require('./quick-wins.js').Wins)(agentExecute, {dns: dnsFilter});
// Extra performance mode (Quick settings, Experimental): the background app cleanup every minute while it is on (dock and wins only
// for the ledger a 0.7.1 test build left, which its next Off puts back).
var perfModule = require('./performance-mode.js');
var perfMode = new perfModule.PerformanceMode(agentExecute, {dock: dock, wins: wins, log: function (s) { console.log('VETRO ' + s); }});
// Remote key guides: the capsule with a picture of the remote ("Press Volume: Mute", the play/pause wheel) that Samsung's
// volume-app and tv-viewer show on a key press. Each shows its guide while its own "done" flag is false and then sets it; on
// Tizen 9 the flags are memory keys (memory/volume-app/key_guide_status, memory/tv-viewer/key_guide_status), cleared at every
// cold boot, so the guides come back after each power-on (2021-22 firmware keep tv-viewer's in db/tv-viewer/key_guide_status,
// so they show once). Samsung's own "Settings menu guide" switch reads neither. With this on, Vetro sets the flags that exist
// to done now and after every boot; off sets the memory ones back to Samsung's default. Read from the firmware (2026-11-19),
// not yet tried on a Tizen 9 TV. Kept here rather than in quick-wins.js: that file is unchanged since 0.5.0 and the update
// from 0.5.0 has no room for one more changed file.
var keyGuides=(function(){
    var FILE='/opt/usr/home/owner/share/vetro-key-guides.json', KEYS=['memory/volume-app/key_guide_status','memory/tv-viewer/key_guide_status','db/tv-viewer/key_guide_status'];
    function chosen(){try{return JSON.parse(fs.readFileSync(FILE,'utf8')).on===true;}catch(e){return false;}}
    // One line per key that exists: K|<key>|<value>. vconftool prints a bool as "... = True (Boolean)" (seen on the Q80A); looking for
    // "(Bool)" and digits found no key at all, and the switch read "unknown" on a Tizen 9 S95C (preview12 export).
    function script(value){return KEYS.map(function(k){var memory=k.indexOf('memory/')===0;
        return 'o=$(vconftool get '+k+' 2>/dev/null); case "$o" in *"(Bool)"*|*"(Boolean)"*) t=bool;; *"(Int32)"*) t=int;; *) t=;; esac; '+
            'if [ -n "$t" ]; then '+(value===null||(value===0&&!memory)?'':'vconftool set -f -t $t '+k+' '+value+' >/dev/null 2>&1; ')+
            'echo "K|'+k+'|$(vconftool get '+k+' 2>/dev/null | sed -n "s/.*= \\([A-Za-z0-9]*\\) .*/\\1/p")"; fi';}).join('\n')+'\ntrue';}
    function run(value){return agentExecute('echo '+Buffer.from(script(value)).toString('base64')+' | base64 -d | sh',15000).then(function(r){
        var keys={};String(r&&r.stdout||'').split('\n').forEach(function(l){var f=l.split('|');if(f[0]==='K'&&f.length===3)keys[f[1]]=f[2]==='1'||f[2]==='True'||f[2]==='true';});return keys;});}
    function status(keys){var names=Object.keys(keys);if(!names.length)return {status:'unknown'};
        var on=chosen(),done=names.every(function(k){return keys[k];});return {status:!on?'off':done?'on':'partial',keys:names.length};}
    return {
        read:function(){return run(null).then(status);},
        apply:function(on){
            try{atomicFile.write(fs,FILE,JSON.stringify({on:on===true}));}catch(e){return Promise.reject(Error('The setting could not be saved: '+e.message));}
            return run(on?1:0).then(status);},
        boot:function(){return chosen()?run(1):Promise.resolve(null);},
        chosen:chosen
    };
})();
// Keep TV-Store's service starting with the TV (Quick settings, Experimental; tvstore-onboot.js): puts the start-at-boot flag of
// A2STVStore.sdbservice back where the firmware dropped it, at every start of Vetro and every half hour while it is on.
var tvStoreBoot = new (require('./tvstore-onboot.js').TvStoreOnboot)({execute: agentExecute});
// The two switches kept outside quick-wins.js, added to what /wins and the report give out (each one is 'unknown' when it cannot be read).
function withExtraWins(d) {
    return keyGuides.read().then(function (k) { d.wins.keyguides = k; }, function () { d.wins.keyguides = {status: 'unknown'}; }).then(function () {
        return tvStoreBoot.read().then(function (t) { d.wins.tvstoreboot = t; }, function () { d.wins.tvstoreboot = {status: 'unknown'}; });
    }).then(function () { return d; });
}
// Apps removed through Vetro stay removed (keep-removed.js; idea and mechanism by zabique, github.com/zabique/vetro).
var keepRemoved = new (require('./keep-removed.js').KeepRemoved)(agentExecute);
var presence = new (require('./presence.js').Presence)(agentExecute);
var tvStateModule = require('./tv-state.js');
var tvState = new tvStateModule.Store(agentExecute);
var privacy = new (require('./privacy.js').Privacy)(agentExecute);
var menuSettings = new (require('./menu-settings.js').Catalog)(agentExecute);
var quickSettings = require('./quick-settings.js');
var disabledLedger = require('./disabled-ledger.js');
var leftovers = new (require('./leftovers.js').Leftovers)(agentExecute);
// Components whose disabled flag Vetro may change: verified ACR set plus Quick Settings groups.
var TOGGLE_IDS = debloat.VERIFIED_GLOBAL_IDS.concat(quickSettings.ALLOWED_IDS);
// The package builder writes a non-default port into build-info.js (VETRO_PORT=... node build.cjs);
// VETRO_PORT at run time still wins for local runs.
// A port chosen in Apps2Samsung is not in build-info.js: after a self-update it survives only in config.xml (see
// packagePort). Read from there, the service stays on the user's port and the updater keeps it in the files it installs.
if (!buildInfo.port) {
    try { var keptPort = require('./updater.js').packagePort(fs.readFileSync(path.join(__dirname, '..', 'config.xml'), 'utf8')); if (keptPort) buildInfo.port = keptPort; }
    catch (e) { /* no config.xml beside the service (a local run): the default port */ }
}
var PORT = Number(process.env.VETRO_PORT) || buildInfo.port || 8099;
// Tasks that wait for the root agent after a boot (DNS filter, quick wins, keep-removed check, Vetro's own startup flags) try every
// 5 s for this many rounds. The agent can take minutes to come up; the DNS filter used to give up after one (12 rounds).
var BOOT_RETRIES = 60;

// --- telemetry reader (service side, uid 5001) ---------------------------
// Reads /proc and /sys directly via fs. No platform command is needed. Every read
// is best-effort: a missing or unreadable path yields null and degrades
// gracefully instead of failing the whole endpoint.
function tryRead(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch (e) { return null; } }
function tryReadRaw(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } }

function readTelemetry() {
    var out = {
        ts: Math.floor(Date.now() / 1000),
        boot_id: tryRead('/proc/sys/kernel/random/boot_id'),
        hostname: tryRead('/etc/hostname'),
        loadavg: tryRead('/proc/loadavg'),
        cpu_online: tryRead('/sys/devices/system/cpu/online'),
        cpu_gov: tryRead('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
        zram_mm_stat: tryRead('/sys/block/zram0/mm_stat')
    };

    var up = tryRead('/proc/uptime');
    if (up) out.uptime_s = parseFloat(up.split(WHITESPACE_RE)[0]);
    else out.uptime_s = null;

    var cpuinfo = tryReadRaw('/proc/cpuinfo');
    if (cpuinfo) out.cpu_cores = (cpuinfo.match(PROCESSOR_LINE_RE) || []).length;
    else out.cpu_cores = null;

    var freq = tryRead('/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq');
    if (freq) out.cpu_freq_khz = parseInt(freq, 10);
    else out.cpu_freq_khz = null;

    var meminfo = tryReadRaw('/proc/meminfo');
    if (meminfo) out.meminfo = meminfo.split('\n').join(';');
    else out.meminfo = null;

    var stat = tryReadRaw('/proc/stat');
    if (stat) {
        out.cpu_stat = (stat.split('\n').filter(function (l) { return CPU_TOTAL_LINE_RE.test(l); })[0] || '').trim();
        out.cpu_percpu = stat.split('\n').filter(function (l) { return CPU_CORE_LINE_RE.test(l); }).join(';');
    } else {
        out.cpu_stat = null;
        out.cpu_percpu = null;
    }

    var temp = null;
    ['/sys/class/thermal', '/sys/devices/virtual/thermal'].forEach(function (dir) {
        if (temp) return;
        var zones = [];
        try { zones = fs.readdirSync(dir).filter(function (n) { return THERMAL_ZONE_RE.test(n); }).sort(); } catch (e) { zones = []; }
        zones.forEach(function (zone) { if (!temp) temp = tryRead(dir + '/' + zone + '/temp'); });
    });
    // Samsung's TVs have no Linux thermal zones (nothing under /sys/class/thermal): the SoC driver exposes the
    // temperature in whole degrees, as <soc>/<name>.thermal/temperature (56 on a Q80A), readable by everyone.
    if (!temp) {
        var soc = '/sys/devices/platform/soc', names = [];
        try { names = fs.readdirSync(soc).filter(function (n) { return THERMAL_DEVICE_RE.test(n); }).sort(); } catch (e) { names = []; }
        names.forEach(function (n) { if (!temp) temp = tryRead(soc + '/' + n + '/temperature'); });
    }
    if (temp) { var t = parseInt(temp, 10); out.soctemp_c = (t > 1000) ? (t / 1000) : t; }
    else out.soctemp_c = null;

    return out;
}

// What the TV screen shows. The launcher's pid check is the only root command, and it runs only while the launcher is on.
function screenSummary() {
    // Opening the screen (or OK on Check again) is someone waiting for root: a relaunch waiting for its backoff runs now.
    if (typeof platform.retryNow === 'function') platform.retryNow();
    var launcherState = dock.readState(), p = platform.status();
    launcherState.enabled = launcherState.enabled || !!launcherState.customApp;     // the TV screen shows either launcher as "on"
    var checkLauncher = launcherState.enabled && p.agent.connected ? dock.runningNow().then(function (r) { return r.running; }, function () { return null; }) : Promise.resolve(null);
    return checkLauncher.then(function (running) {
        // restarting: a start of the remote bridge is under way and none has failed yet (the TV screen says "Reconnecting", not "not found").
        // dropping: a helper was lost twice or more in two minutes, a loop to report rather than a start to wait for.
        var now = Date.now(), lastTurn = inputHistory[inputHistory.length - 1];
        var drops = inputHistory.filter(function (e) { return (e.kind === 'lost' || e.kind === 'ended') && now - e.at < 120000; }).length;
        var restarting = !inputError && drops < 2 && (inputRestoring || !!(lastTurn && now - lastTurn.at < 15000 && /^(?:stop|lost|ended|restore|agent)$/.test(lastTurn.kind)));
        return require('./screen-status.js').build({version: buildInfo.version, port: PORT, platform: p, input: Object.assign(inputSnapshot(), {restarting: restarting, dropping: drops >= 2}),
            launcher: {installed: dock.installed(), enabled: launcherState.enabled, running: running, failures: dock.failures, error: !!dock.lastError},
            meminfo: tryReadRaw('/proc/meminfo'), interfaces: os.networkInterfaces()});
    });
}

// The quick controls of the TV screen (service/screen-controls.js). A change goes through the same locks as the dashboard's:
// the app-change lock for the quick-settings groups, the launcher's and the tuner's own busy flags.
function applyQuick(id, off) {
    if (debloatBusy) return Promise.reject(Object.assign(new Error('App change already in progress'), {statusCode: 409}));
    debloatBusy = true;
    return Promise.resolve().then(function () {
        return quickSettings.apply(id, off, {execute: agentExecute, inventory: inventory, invalidate: function () { invalidateInventory(); }});
    }).then(function (d) { debloatBusy = false; return d; }, function (e) { debloatBusy = false; throw e; });
}
// Built on first use: the updater is created further down this file.
var screenControlsObject = null;
function screenControls() {
    return screenControlsObject || (screenControlsObject = new (require('./screen-controls.js').Controls)({dock: dock, tuner: tuner, updater: updater,
        inventory: function (refresh) { return inventory(refresh); }, applyQuick: applyQuick,
        agentConnected: function () { return !!platform.status().agent.connected; },
        pluginRunning: function (id) { var inst = plugins.get(id); return !!(inst && inst.route); }}));
}

// --- HTTP routing ---------------------------------------------------------
// A JSON answer over 1 KB goes gzipped to a client that accepts it (the dashboard's browser; the app list is a few hundred KB).
// Level 1 and synchronous, so serveJson still answers before it returns (callers check headersSent after it). res.vetroGzip
// is set by the request handler from Accept-Encoding (Node 12 has no res.req).
var GZIP_MIN_BYTES = 1024, GZIP_RE = /\bgzip\b/;
function withVary(res, headers) {
    var before = typeof res.getHeader === 'function' ? res.getHeader('vary') : null;
    headers.vary = before ? String(before) + ', accept-encoding' : 'accept-encoding';
    return headers;
}
function serveJson(res, obj, code) {
    if (res.destroyed || res.writableEnded) return;
    var headers = { 'content-type': 'application/json; charset=utf-8',
        'connection': code === 413 || code === 408 ? 'close' : 'keep-alive' };
    var body = JSON.stringify(obj) + '\n';
    if (res.vetroGzip === true && body.length > GZIP_MIN_BYTES) {
        var packed = null;
        try { packed = require('zlib').gzipSync(Buffer.from(body, 'utf8'), {level: 1}); } catch (e) { packed = null; }
        if (packed) {
            headers['content-encoding'] = 'gzip';
            headers['content-length'] = packed.length;
            res.writeHead(code || 200, withVary(res, headers));
            return res.end(packed);
        }
    }
    res.writeHead(code || 200, headers);
    res.end(body);
}

// The dashboard and sign-in pages cannot be put in a frame by another page (clickjacking); the Shard pages the dashboard frames are other responses.
var FRAME_GUARD = { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" };

function serveHtml(res, html) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': FRAME_GUARD['x-frame-options'], 'content-security-policy': FRAME_GUARD['content-security-policy'] });
    res.end(html);
}

// The translation script and its language files (i18n.js), for the dashboard and the sign-in page. Read when asked for, not kept.
var I18N_FILE_RE = /^\/i18n(-[a-z]{2})?\.js$/;
function serveI18n(req, res, name) {
    var body, tag;
    try { body = fs.readFileSync(require('path').join(__dirname, name)); } catch (e) { return serveJson(res, {error: 'not found'}, 404); }
    tag = '"' + require('crypto').createHash('sha1').update(body).digest('hex').slice(0, 16) + '"';
    if (String(req.headers && req.headers['if-none-match'] || '') === tag) { res.writeHead(304, {etag: tag}); return res.end(); }
    res.writeHead(200, {'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', etag: tag});
    res.end(body);
}

function dashboardHtml() { return renderDashboard(); }

// The dashboard is static HTML (~590 KB): packaged builds ship pre-rendered and pre-gzipped native/dashboard.html.gz so V8
// never parses dashboard.js on the TV (~2.5 MiB RSS saved); dev/test runs fall back to dashboard.js lazily.
var dashboardCache = null;
var DASHBOARD_GZ_PATH = path.join(__dirname, '..', 'native', 'dashboard.html.gz');
function loadPrebakedDashboard() {
    try {
        var buf = fs.readFileSync(DASHBOARD_GZ_PATH);
        if (Buffer.isBuffer(buf) && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return buf;
    } catch (e) { /* dev/test checkout without pre-rendered asset */ }
    return null;
}
// A package without a readable native/dashboard.html.gz has no way to build the page (dashboard.js is not packaged):
// say so plainly instead of failing the request with a stack.
function dashboardMissing(res, e) {
    console.error('Dashboard page unavailable: ' + (e && e.message));
    res.writeHead(500, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store'});
    res.end('The dashboard page is missing from this install (native/dashboard.html.gz). Install Vetro again.');
}
function serveDashboard(req, res) {
    var headers = (req && req.headers) || {};
    if (!dashboardCache) {
        var prebaked = loadPrebakedDashboard();
        if (prebaked) {
            dashboardCache = {gzip: prebaked, prebaked: true, etag: '"' + require('crypto').createHash('sha1').update(prebaked).digest('hex').slice(0, 20) + '"'};
        } else {
            var text;
            try { text = auth.decorate(dashboardHtml()); }
            catch (e) { return dashboardMissing(res, e); }
            var packed = null;
            try { packed = require('zlib').gzipSync(Buffer.from(text, 'utf8')); } catch (e) { /* served plain */ }
            if (!packed) return serveHtml(res, text);
            dashboardCache = {gzip: packed, prebaked: false, etag: '"' + require('crypto').createHash('sha1').update(packed).digest('hex').slice(0, 20) + '"'};
        }
    }
    var out = {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'etag': dashboardCache.etag, 'vary': 'accept-encoding',
        'x-frame-options': FRAME_GUARD['x-frame-options'], 'content-security-policy': FRAME_GUARD['content-security-policy']};
    if (headers['if-none-match'] === dashboardCache.etag) { res.writeHead(304, out); return res.end(); }
    if (!/\bgzip\b/.test(String(headers['accept-encoding'] || ''))) {
        if (dashboardCache.prebaked) {
            var plain;
            try { plain = require('zlib').gunzipSync(dashboardCache.gzip); } catch (e) { return dashboardMissing(res, e); }
            return serveHtml(res, plain);
        }
        try { return serveHtml(res, auth.decorate(dashboardHtml())); } catch (e) { return dashboardMissing(res, e); }
    }
    out['content-encoding'] = 'gzip';
    res.writeHead(200, out);
    res.end(dashboardCache.gzip);
}

// Save settings / Load settings (settings-backup.js, issue #307). GET /settings-file gives the file; POST /settings-file/plan
// {file} says what loading it would change on this TV, as the requests the dashboard then makes itself, one at a time.
// Reads only: files Vetro keeps, and with the root agent the Quick settings states, domain blocking, MultiScreen and HbbTV.
var settingsBackup = require('./settings-backup.js');
// What Vetro's own files say (no root reads): the Settings file starts from it, and the diagnostic report's `choices` section is it.
function settingsSource() {
    function safe(fn) { try { return fn(); } catch (e) { return null; } }
    var root = safe(function () { return platform.status().agent.connected === true; }) === true;
    return {appVersion: buildInfo.version, now: new Date().toISOString(), root: root,
        tvLanguage: tvLanguage.read(), dock: safe(function () { return dock.readState(); }), tuner: safe(function () { return tuner.readState(); }),
        rules: remapStore.rules, wins: safe(function () { return wins.load(); }), keyGuides: safe(function () { return keyGuides.chosen(); }),
        perf: safe(function () { return perfMode.load(); }), keepRemoved: safe(function () { return keepRemoved.state().enabled; }),
        mqtt: safe(function () { var m = require('./mqtt-bridge.js'); return m.publicConfig(m.readConfig()); }),
        shards: safe(function () { return {developer: plugins._readState().developer === true, list: plugins.list()}; })};
}
function settingsNow(forPlan) {
    var src = settingsSource(), root = src.root;
    var quick = {}, hbbtvValue = null;
    var reads = !root ? Promise.resolve() : inventory(false).then(function (inv) {
        return quickSettings.readMarkers(agentExecute).then(function (markers) {
            quickSettings.GROUPS.forEach(function (g) { try { quick[g.id] = quickSettings.state(g, inv.apps, markers).status; } catch (e) { quick[g.id] = 'unknown'; } });
            src.quickOff = Object.keys(quick).filter(function (id) { return quick[id] === 'off'; });
        });
    }).catch(function () { quick = {}; })
        .then(function () { return dnsFilter.status().then(function (d) { src.dns = {enabled: d.enabled === true, domains: Array.isArray(d.domains) ? d.domains : []}; }, function () {}); })
        .then(function () { return wins.read().then(function (d) { var m = d && d.wins && d.wins.multiscreen; src.multiscreen = m && m.status === 'on' ? true : m && m.status === 'off' ? false : null; }, function () {}); })
        .then(function () { if (forPlan) return hbbtv.read().then(function (d) { hbbtvValue = typeof d.value === 'number' ? d.value : null; }, function () {}); });
    return reads.then(function () {
        if (!forPlan) return {src: src};
        var shards = {}, labels = {};
        ((src.shards && src.shards.list) || []).forEach(function (p) { if (p && !p.bundled) shards[p.id] = {enabled: p.enabled === true, version: p.version || null}; });
        quickSettings.GROUPS.forEach(function (g) { labels[g.id] = g.label; });
        var cur = settingsBackup.build(src);
        return {src: src, cur: {sections: cur.sections, root: root, shards: shards, quick: quick, quickLabels: labels, hbbtvValue: hbbtvValue,
            appliedVolumeEdge: src.dock && src.dock.appliedVolumeEdge}};
    });
}

var diagnosticPending = null, diagnosticSig = null;
function diagnosticParts(text) { return require('./diagnostic-report.js').parts(text); }
function downloadDiagnostics(res, withComponents, keyHash, keyRaw, full) {
    // The CPU rate needs a second sample 1.5 s after the first, and the TV runs its commands one after the other:
    // read together, the sample waited behind the 13 s startup listing and came back without a rate (4 of 7 reports).
    // The other reads start once the second sample is queued, so it runs right after the first.
    function later(fn) { return function () { return new Promise(function (r) { setTimeout(r, 1700); }).then(fn); }; }
    withComponents = withComponents === true;
    keyHash = keyHash === true; keyRaw = keyRaw === true; full = full === true;
    // A download never joins one already running with different report options, and the other way round.
    var sig = (withComponents ? 'c' : '') + (keyHash ? 'h' : '') + (keyRaw ? 'r' : '') + (full ? 'f' : '');
    if (diagnosticPending && diagnosticSig !== sig) return diagnosticPending.then(function () { return downloadDiagnostics(res, withComponents, keyHash, keyRaw, full); }, function () { return downloadDiagnostics(res, withComponents, keyHash, keyRaw, full); });
    diagnosticSig = sig;
    if (!diagnosticPending) diagnosticPending = require('./diagnostic-report.js').collect({
        platform: function () { return Object.assign({}, platform.status(), {serviceMetadata: serviceMetadataState}); },
        // The user's choices as the Settings file would save them, from Vetro's own files only (Quick settings and DNS are in their own sections).
        choices: function () { return settingsBackup.build(settingsSource()).sections; },
        // The widget's probe wins. The service adds the firmware and Tizen version it reads itself; that read starts at once
        // (a few milliseconds, ahead of the slow ones) and gives up after 8 s, so it can only add to the probe.
        device: function () {
            var info = require('./device-info.js');
            return info.merge(Object.assign({}, state.settings || {}, {receivedAt: state.receivedAt}), agentExecute, 8000, info.httpGet);
        },
        inventory: later(function () { return inventory(false); }),
        settings: later(function () { return tvSettings.read(); }),
        catalog: later(function () { return menuSettings.load(); }),
        monitor: function () { return require('./diagnostic-report.js').twoSamples(function (force) { return monitor.snapshot('full', force); }, 1500, 16000).then(function(d){return Object.assign({},d,{telemetry:readTelemetry()});}); },
        startup: later(function () { return monitor.startup({wait: 45000}); }),
        network: later(function () { return tvSettings.readNetwork(); }),
        dns: later(function () { return dnsFilter.status(); }),
        mqtt: function () { return bridge.status(); },
        selfUpdate: function () { return updater.status(); },
        privacy: later(function () { return privacy.read(); }),
        hbbtv: later(function () { return hbbtv.read(); }),
        // The collector treats a truthy "error" as an unreadable section; the launcher keeps its last error there.
        // keyLog: the launcher's log lines about the keys it is handed (Vol, Mute, 123), their windows and the Audio card; the report keeps fixed shapes only.
        launcher: later(function () { return dock.status().then(function (d) {
            // openLog: the launcher's last openings with their timings (Home, the Control center, All apps...), "perf open ..." lines.
            return agentExecute('echo ' + Buffer.from("grep -E '^[0-9:.]+ (command |volume|unmute key|pad|outputs: speaker selection|outputs: Use(Tv|External) |fifo: |screen: |home: |launch com.samsung.tv.csfs |launch [^ ]+ via HbbTV|launch via HbbTV)' " + dockModule.LOG_FILE + ' | tail -n 24; echo ---; grep -E \'^[0-9:.]+ perf open \' ' + dockModule.LOG_FILE + ' | tail -n 12; echo ---\n' + dockCatalog.homeStoresScript()).toString('base64') + ' | base64 -d | sh', 5000)
                .then(function (r) { return r && r.stdout || ''; }, function () { return ''; })
                .then(function (out) {
                    var parts = diagnosticParts(out);
                    // The Home stores are asked whether or not the launcher is on (a launcher that is off has loaded no catalog): where Samsung
                    // Home's row could come from, not what the dock used.
                    var stores = dockCatalog.parse(parts[2] || '').homeStores;
                    return Object.assign({}, d, {error: null, hasError: !!d.error, keyLog: parts[0] || '', openLog: parts[1] || '', inputSwitch: inputSources.lastSelection(), apps: Object.assign({}, d.apps, {rowFrom: dockCatalog.rowFromStores(stores), homeStores: stores})}); }); }); }),
        // tunerLog: the tuner's start and its talk with Samsung's TV client (EFL start, which client was loaded, the first reads, a stall, an
        // exception, its window), then its last show / hide / takeover lines and, since 0.7.6, its last teletext, subtitle, TV Plus and focus lines; the report keeps fixed shapes only and cuts the channel name
        // off the first read. tunerThreads: each thread of the running tuner as name|state|kernel wait (and the kernel stack's function
        // names for a thread stuck in D): which thread stops, and where, when the start stalls (S95B, 2022).
        tuner: later(function () { return tuner.status().then(function (d) {
            var log = tunerModule.LOG_FILE, pid = tunerModule.PID_FILE;
            return agentExecute('echo ' + Buffer.from("grep -E '^\\+[0-9]+ms (elm_init |tvs: |tvs worker: |start |window up |elm_win_add |pipe failed)' " + log + " | head -n 30; " +
                "grep -E '^\\+[0-9]+ms (shown$|hidden$|not shown|takeover: |resume: |live: |input: source type |programme try [0-9]: none$|teletext: |subtitles: |tvplus: |focus: )' " + log + " | tail -n 20; echo ---; " +
                "p=$(cat " + pid + " 2>/dev/null); [ -n \"$p\" ] && for t in /proc/$p/task/*; do s=$(sed 's/.*) //' $t/stat | cut -d' ' -f1); k=''; " +
                "[ \"$s\" = D ] && k=$(sed 's/.*] //' $t/stack 2>/dev/null | cut -d+ -f1 | head -n 8 | tr '\\n' ' '); echo \"$(cat $t/comm)|$s|$(cat $t/wchan 2>/dev/null)|$k\"; done; true").toString('base64') + ' | base64 -d | sh', 5000)
                .then(function (r) { return r && r.stdout || ''; }, function () { return ''; })
                .then(function (out) { var parts = diagnosticParts(out); return Object.assign({}, d, {error: null, hasError: !!d.error, tunerLog: parts[0] || '', tunerThreads: parts[1] || ''}); }); }); }),
        input: later(function () {
            var pref = inputPreference(), snap = inputSnapshot(), keys = keyFlags(), helperLog = '', prevHelperLog = '', subtype = '', remoconNode = '', remoconPhys = '', remoconCopy = '', now = Date.now();
            // What the restore loop is waiting on, read before the commands below: paused by the Remapper, the service's input stopped, a
            // start in progress, a pause after a fault or failed tries, no key to hold.
            var loop = {paused: inputPaused, lifecycle: inputLifecycleActive, restoring: inputRestoring, faultPauseSeconds: Math.max(0, Math.ceil((inputFaultUntil - now) / 1000)),
                retryWaitSeconds: Math.max(0, Math.ceil((inputRetryAt - now) / 1000)), retryFailures: inputFailures, tokenCount: inputTokens().length, mode: snap.policy && snap.policy.mode};
            var history = inputHistory.map(function (e) { return {secondsAgo: Math.round((now - e.at) / 1000), kind: e.kind, why: e.why}; });
            // The helpers' own last words (each writes them to /tmp/vetro-input-eventN.log, root only): why one could not hold its remote.
            // The helper before it on that node (.prev.log) says why that one ended. Only the six newest logs are read: a Bluetooth remote
            // that comes back gets a new node, and the old node's log stays in /tmp until the TV restarts. ls -tr | tail puts the oldest of
            // them first, so the newest helper's line comes last and wins (helperError and the Remocon lines both take the last one).
            // GNU ls on 6.0 to 10. grep reads /dev/null, not the pipe, when no log is there.
            // remoconSubtype: whether the helper's copy of the remote was made a Remocon (its "remocon subtype: ..." line). remoconPhys and
            // remoconCopy: whether the copy got the Phys that marks it as Vetro's, and if not whether it was marked by a file (#417).
            // The Remocon lines are read apart (the previous helpers' logs first, so a current helper's line wins) and kept out of the last
            // words, where they would push out an exception logged before them.
            function newest(glob) { return '$(ls -tr ' + glob + ' 2>/dev/null | tail -n 6)'; }
            function lastWords(glob) { return 'for f in ' + newest(glob) + '; do grep -v "^remocon " "$f" 2>/dev/null | tail -n 2; done; echo ---; '; }
            function remocon(word) { return 'grep -h "remocon ' + word + ': " ' + newest(physicalInput.HELPER_PREV_LOGS) + ' ' + newest(physicalInput.HELPER_LOGS) + ' </dev/null 2>/dev/null | tail -n 1'; }
            return agentExecute(lastWords(physicalInput.HELPER_LOGS) + lastWords(physicalInput.HELPER_PREV_LOGS) + remocon('subtype') + '; echo ---; ' + remocon('node') + '; echo ---; ' +
                remocon('phys') + '; echo ---; ' + remocon('copy'), 5000).then(function (r) {
                var parts = diagnosticParts(r && r.stdout); helperLog = parts[0] || ''; prevHelperLog = parts[1] || ''; subtype = parts[2] || ''; remoconNode = parts[3] || ''; remoconPhys = parts[4] || ''; remoconCopy = parts[5] || ''; }, function () {}).then(function () {
                return physical.inventory();
            }).then(function (all) {
                // 'all' (every remote intercepted) has no one saved remote to look up, so the same-name counts stay null.
                var named = pref.device && !holdsEvery(pref) ? all.filter(function (d) { return d.name === pref.device; }) : null;
                // Which of the same-name nodes advertise keys (what restoreInput chooses among), and whether the node saved with the choice is
                // still one of them: a remote whose nodes were renumbered after a reboot, with several keyed ones, cannot be picked again.
                function keyedNode(d) { try { return d.selectable && KEY_CAPABILITY_RE.test(require('fs').readFileSync('/sys/class/input/' + d.node.split('/').pop() + '/device/capabilities/key', 'utf8')); } catch (e) { return false; } }
                var keyed = named ? named.filter(keyedNode) : null;
                // heldNodes: how many input nodes the interception holds (one helper each). heldBus: their kind (bluetooth; the TV's own IR
                // receiver shows as virtual or host on the Q80A), "mixed" when they are of more than one kind. unheldKeyNodes: the selectable
                // nodes that report keys and are not held, unheldBluetoothNodes how many of them are Bluetooth, unheldPointerNodes how many
                // are left to the TV because they move a pointer. Nodes, not remotes: one Bluetooth remote can have two, and the TV's own
                // receivers count too (an rc-empty receiver is never held). The keys of a node not held reach Samsung as before: Vol shows
                // Samsung's bar, Guide opens Samsung's guide over Vetro's.
                var policy = snap.policy || {}, heldNodes = policy.connected ? (policy.nodes || (policy.node ? [policy.node] : [])) : [];
                var kinds = all.filter(function (d) { return heldNodes.indexOf(d.node) >= 0; }).map(function (d) { return physicalInput.busKind(d.bus); })
                    .filter(function (k, i, list) { return list.indexOf(k) === i; });
                var unheld = all.filter(function (d) { return heldNodes.indexOf(d.node) < 0 && keyedNode(d); });
                return {enabled: pref.enabled === true, auto: pref.auto === true, connected: !!policy.connected, heldNodes: heldNodes.length,
                    heldBus: kinds.length > 1 ? 'mixed' : kinds[0] || null, unheldKeyNodes: unheld.length, unheldBluetoothNodes: unheld.filter(function (d) { return d.bus === '0005'; }).length,
                    unheldPointerNodes: unheld.filter(function (d) { return d.pointer; }).length,
                    keyedSameNameCount: keyed ? keyed.length : null, savedNodePresent: named && pref.node ? named.some(function (d) { return d.node === pref.node; }) : null,
                    savedPresent: named ? named.some(function (d) { return d.selectable; }) : null, sameNameCount: named ? named.length : null,
                    selectableCount: all.filter(function (d) { return d.selectable; }).length, volumeKeys: keys.volume, padKey: keys.pad, problem: !!vetroUiInputProblem, failure: inputError || (snap.error || null), helperLog: helperLog, prevHelperLog: prevHelperLog, remoconSubtype: subtype.trim(), remoconNode: remoconNode.trim(), remoconPhys: remoconPhys.trim(), remoconCopy: remoconCopy.trim(), loop: loop, history: history,
                    recentKeys: (snap.events || []).filter(function (e) { return e && e.action === 'down'; }),
                    screenOffRules: remapStore.rules.filter(function (r) { return r.enabled && r.actions.some(function (a) { return a.type === 'screenoff'; }); }).length,
                    screenGuardRules: remapStore.rules.filter(function (r) { return r.enabled && remap.guardOf(r); }).length,
                    // Double press and Hold (0.7.6): how many enabled rules of each, and the kind of the last rules the detector ran.
                    doubleRules: remapStore.rules.filter(function (r) { return r.enabled && r.trigger && r.trigger.type === 'double'; }).length,
                    holdRules: remapStore.rules.filter(function (r) { return r.enabled && r.trigger && r.trigger.type === 'hold'; }).length,
                    lastGesture: lastGesture ? {type: lastGesture.type, ageSeconds: Math.round((Date.now() - lastGesture.at) / 1000)} : null,
                    screenGuard: screenGuardRun ? {result: screenGuardRun.result, ageSeconds: Math.round((Date.now() - screenGuardRun.at) / 1000)} : null,
                    screenOff: screenOffRun ? {result: screenOffRun.result, ageSeconds: Math.round((Date.now() - screenOffRun.at) / 1000)} : null,
                    volumeRoute: volumeRoute ? {route: volumeRoute.route, errno: volumeRoute.errno, ageSeconds: Math.round((Date.now() - volumeRoute.at) / 1000)} : null};
            });
        }),
        performance: function () { return perfMode.read(); },
        quickWins: later(function () { return wins.read().then(withExtraWins); }),
        // What differs between firmware generations and the open questions of the 0.6.9 previews, read as root in one go: one line per item,
        // "name|value", every value cut down to a number, a yes/no or a fixed word by the report (diagnostic-report.js FIRMWARE). No paths, names
        // or text of the user's: the app in front is reported as a kind (Samsung's Home, live TV, Vetro, another app).
        firmware: later(function () {
            // Read-only look at the compositor's blur (diagnostic-report.js compositorFacts): which libraries and entry points this firmware has.
            // Nothing is called and no window is made; whether a client may use it is a question for a probe the owner runs on purpose.
            var compositorLines = function () {
                var W = '/usr/lib/libecore_wl2.so.1', E = '/usr/bin/enlightenment', has1 = function (cmd) { return '$(' + cmd + ' 2>/dev/null && echo 1 || echo 0)'; };
                var grep = function (what, file) { return has1('grep -q ' + what + ' ' + file); }, sum = function (file) { return '$(sha256sum ' + file + " 2>/dev/null | cut -d' ' -f1)"; };
                return [
                    'eflWl2|$(ls ' + W + '.* 2>/dev/null | head -n 1)', 'wl2Sha|' + sum(W), 'enlightenmentSha|' + sum(E),
                    'wl2BehindBlur|' + grep('ecore_wl2_window_behind_blur_set', W), 'wl2BackgroundBlur|' + grep('ecore_wl2_window_background_blur_set', W),
                    'elmWlWindowGet|' + grep('elm_win_wl_window_get', '/usr/lib/libelementary.so.1'),
                    'blurClientLib|' + has1('ls /usr/lib/libwtz-blur-client.so* >/dev/null'), 'blurServerLib|' + has1('ls /usr/lib/libwtz-blur-server.so* >/dev/null'),
                    'blurClientSha|' + sum('/usr/lib/libwtz-blur-client.so.0'),
                    'blurProtocol|' + grep('wtz_blur_manager', E), 'blurRectangle|' + grep('E_Blur_Rectangle', E), 'blurVideoCapture|' + grep("'Blur Video Capture'", E),
                    // How many running processes have the client library mapped: Samsung's own apps use it on the firmware that has it.
                    'blurClients|$(grep -l libwtz-blur-client /proc/[0-9]*/maps 2>/dev/null | wc -l)'
                ];
            };
            var tvStateFile = path.join(__dirname, '..', 'native', 'TvState.dll').split("'").join("'\\''");
            var v = function (k) { return '$(vconftool get ' + k + ' 2>/dev/null | sed -n "s/.*value = \\(.*\\) (.*)$/\\1/p" | head -n 1)'; };
            var has = function (p) { return '$([ -e ' + p + ' ] && echo 1 || echo 0)'; };
            var lines = [
                'rootApp|' + has('/usr/bin/get_root_app'), 'rootColdBoot|' + v('db/appfw/is_root_cold_boot'), 'homeApp|' + v('db/appfw/home_appid'),
                'autoStart|' + v('db/menu/smart_hub/ontvsetting/auto_start'), 'appBooting|' + v('db/menu/app_booting'),
                'firstscreenState|' + v('memory/volt/firstscreen_state'), 'showStatus|' + v('memory/eden/show_status'),
                'front|' + v('memory/appfw/current_fullscreen_appid'), 'homeShown|' + v('memory/avoc/home_shown'),
                'pictureMode|$(busctl --timeout=3 call org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl GetPictureMode i 1 2>/dev/null)',
                'speakerSelection|' + v('file/private/sound/feature/SpeakerSelection'),
                "otnSupport|$(DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 " + dotnet.command() + " '" + tvStateFile + "' --otn-support 2>/dev/null)",
                // Loader probe from the root agent (same context that starts dock/tuner/input helper): dotnet-launcher needs an AUL appid, so record each host's exit code.
                'loaderProbe|$(f=' + tvStateFile + '; probe(){ n=$1; shift; [ -x $1 ] || { echo $n=-2; return; }; $@ $f --otn-support >/dev/shm/vetro-loader-probe.log 2>&1 & p=$!; i=0; while kill -0 $p 2>/dev/null && [ $i -lt 3 ]; do sleep 1; i=$((i+1)); done; if kill -0 $p 2>/dev/null; then kill -9 $p 2>/dev/null; echo $n=124; else wait $p; echo $n=$?; fi; }; R=$(probe cli /usr/bin/dotnet); L=$(probe launcher /usr/bin/dotnet-launcher --standalone); S=$(probe shm /dev/shm/vetro-dotnet1720); D=$(probe loader /usr/bin/dotnet-loader); H=$(probe hydra /usr/bin/dotnet-hydra-loader); echo $R,$L,$S,$D,$H)',
                // Samsung's universal remote (mbr-daemon) driving an optical soundbar by IR (Ghidra, Tizen 9, 2026-11-20): it takes Vol from
                // volume-app only with the route on optical, an MBR activity whose input is optical and ext_bt_spp_spdif_status != 2. ext_volume is
                // -1 / -2 once it has sent an IR Vol+ / Vol- since boot. The activity list leaves as base64 and the report keeps only its numbers.
                'extVolume|' + v('memory/tv-viewer/ext_volume'), 'mbrDaemon|$(pgrep -x mbr-daemon >/dev/null 2>&1 && echo 1 || echo 0)',
                'mbrIndex|' + v('db/mbr/activityindex'), 'spdifStatus|' + v('memory/org.tizen.bt-settings-external-controller/ext_bt_spp_spdif_status'),
                'mbrActivity|$(vconftool get db/mbr-daemon/mbr-activity 2>/dev/null | head -c 24000 | base64 | tr -d "\\n")',
                'displayState|' + v('memory/pm/state'),
                'autoProtection|' + v('db/menu/system/auto_protection_time'), 'screensaverOn|' + v('memory/window_system/screensaver_on_off'),
                'screensaverRunning|$(pgrep -f \'[g]lscreensaver|[s]potlight-ss|[s]cm-screensaver\' >/dev/null 2>&1 && echo 1 || echo 0)',
                'guideVolume|' + v('memory/volume-app/key_guide_status'), 'guideViewer|' + v('memory/tv-viewer/key_guide_status'),
                'guideViewerDb|' + v('db/tv-viewer/key_guide_status'), 'settingsMenuGuide|' + v('db/menu/settings_menu_guide'), 'oobStatus|' + v('db/btapp/oob_status'),
                'netcoreapp|$(readlink /usr/share/dotnet.tizen/netcoreapp 2>/dev/null)', 'inputKeyevent|' + has('/usr/bin/input_keyevent'),
                'volumeApp|$([ -d /usr/apps/org.tizen.volume-app ] || [ -d /opt/usr/apps/org.tizen.volume-app ] && echo 1 || echo 0)',
                'functionOsd|$([ -d /usr/apps/org.tizen.function-osd ] || [ -d /opt/usr/apps/org.tizen.function-osd ] || [ -d /usr/apps/com.samsung.tv.virtual-remote ] && echo 1 || echo 0)',
                'quicklaunch|$([ -d /usr/apps/com.samsung.tv.quicklaunch ] || [ -d /opt/usr/apps/com.samsung.tv.quicklaunch ] && echo 1 || echo 0)',
                'hbbtvApp|$([ -d /usr/apps/org.tizen.hbbtv ] || [ -d /opt/usr/apps/org.tizen.hbbtv ] && echo 1 || echo 0)',
                'inputHelpers|$(ps -eo args 2>/dev/null | grep -c "[S]amsungTvRemoteInputAgent.dll")',
                'svcReport|$(grep -E "^(ROOT|SERVICE|DAEMON|AGENT)=" /opt/usr/media/vprobe/physmap-svc-report.txt 2>/dev/null | head -c 240 | tr "\n" " ")',
                'svcProc|$(ps -eo args 2>/dev/null | grep -c "[P]hysmapSvc.dll")',
                'agentLockAlive|$(p=$(cat /tmp/.vetro-agent.lock/pid 2>/dev/null); [ -n "$p" ] && kill -0 $p 2>/dev/null && echo 1 || echo 0)',
                'libShm|$([ -f /dev/shm/libsystemd-shared-244.so ] && echo 1 || echo 0)',
                // UEP refused an unsigned copy here and made the update lock read 0 units, so the report says which kind it is:
                // a symlink to the TV's own library (0.7.7), a plain file (a copy), or nothing.
                'libShmKind|$([ -L /dev/shm/libsystemd-shared-244.so ] && echo symlink || { [ -f /dev/shm/libsystemd-shared-244.so ] && echo file || echo none; })',
                'busctlRc|$(LD_LIBRARY_PATH=/dev/shm busctl --system --timeout=2 status >/dev/null 2>&1; echo $?)',
                'systemctlRc|$(LD_LIBRARY_PATH=/dev/shm systemctl --version >/dev/null 2>&1; echo $?)',
                'dbusSock|$([ -S /run/dbus/system_bus_socket ] && echo 1 || echo 0)',
                'kdbusSock|$([ -e /sys/fs/kdbus/0-system/bus ] && echo 1 || echo 0)',
                'uptime|$(cut -d. -f1 /proc/uptime 2>/dev/null)',
                // Samsung's boot gate (1 = the delayed target was reported done, 3 = its 30 s wait ran out); Quick boot's own facts follow below.
                'bootingStatus|' + v('memory/sysman/booting_status')
            ].concat(compositorLines());
            var script = lines.map(function (l) { var i = l.indexOf('|'); return 'echo "' + l.slice(0, i) + '|' + l.slice(i + 1) + '"'; }).join('\n') +
                '\n' + require('./quick-wins.js').bootFactsScript();
            return agentExecute('echo ' + Buffer.from(script).toString('base64') + ' | base64 -d | sh', 25000).then(function (r) {
                var out = {};
                String(r && r.stdout || '').split('\n').forEach(function (l) { var i = l.indexOf('|'); if (i > 0) out[l.slice(0, i)] = l.slice(i + 1).trim(); });
                return out;
            });
        }),
        // A full report does not imply consent to a firmware key read.
        firmwareKey: keyHash || keyRaw ? function () {
            if (!platform.status().agent.connected) throw require('./exec-error.js').coded('no-root-agent', 'no root agent connected');
            return require('./firmware-key.js').read(agentExecute, {hash: keyHash, raw: keyRaw});
        } : null,
        factoryTest: later(function () { return factoryTest.read(); }),
        // Opt-in: the manifests of the components the catalog does not know. Without the box ticked the section says so.
        components: withComponents
            ? later(function () { return inventory(false).then(function (inv) { return require('./component-facts.js').read(agentExecute, inv.apps); }); })
            : function () { throw require('./exec-error.js').coded('not-requested', 'not requested'); },
        probe: function () { return state; },
        serviceApis: serviceApiProbe
    }, undefined, {full: full, keyhash: keyHash, keyraw: keyRaw}).finally(function () { diagnosticPending = null; });
    return diagnosticPending.then(function (report) {
        if (res.destroyed || res.writableEnded) return;
        res.setHeader('Cache-Control', 'no-store');
        if (full || keyRaw) {
            // Sensitive variants never leave the TV in clear: the service encrypts the report to the
            // developer's public key (report-crypto.js) and serves only the envelope. On failure nothing
            // is served - there is no plaintext fallback.
            var sealed;
            try { sealed = require('./report-crypto.js').encrypt(JSON.stringify(report, null, 2) + '\n'); }
            catch (e) { return serveJson(res, {error:'Report encryption failed; nothing was saved'}, 500); }
            res.setHeader('Content-Disposition', 'attachment; filename="vetro-diagnostics.enc.json"');
            return serveJson(res, sealed);
        }
        res.setHeader('Content-Disposition', 'attachment; filename="vetro-diagnostics.json"');
        serveJson(res, report);
    }).catch(function () { serveJson(res, {error:'Diagnostic export unavailable'}, 503); });
}

// --- app installation through the platform adapter -------------------------
var installPending = 0;
function handleInstall(req, res) {
    readJsonBody(req, res, function (parsed) {
        packageInfo.read(parsed.path).then(function (info) {
            installPending++;
            return platform.install(info.packageId, parsed.path).finally(function () { installPending--; }).then(function (output) {
                serveJson(res, {submitted: true, verified: false, packageId: info.packageId,
                    output: output, note: 'installation outcome requires verification on the TV'}, 202);
            }).catch(function (error) {
                serveJson(res, {submitted: error.submitted === false ? false : null, verified: false,
                    error: String(error.message || error), note: 'verify installation outcome before retrying'}, 503);
            });
        }).catch(function (error) {
            serveJson(res, {submitted: false, error: String(error.message || error)}, 400);
        });
    });
}

// --- self-update ------------------------------------------------------------
// The bundle is a signed text file (about 1.5 MB). It is checked here against the key built into the package.
function handleUpdate(req, res, apply) {
    readBody(req, function (body, err) {
        if (err) return serveJson(res, {ok: false, error: err.message}, err.statusCode || 400);
        var sha = req.headers && req.headers['x-vetro-sha256'];
        var task;
        try { task = apply ? updater.apply(body, sha) : Promise.resolve(updater.check(body, sha)); } catch (e) { task = Promise.reject(e); }
        task.then(function (d) { serveJson(res, d); }, function (e) {
            serveJson(res, {ok: false, error: e.message, code: e.code || null}, e.code === 'busy' ? 409 : 400);
        });
    }, 8 * 1024 * 1024);
}

function readBody(req, cb, maxBytes) {
    maxBytes = maxBytes || 65536;
    var chunks = [], size = 0, finished = false;
    var timer = setTimeout(function () { fail('request body timeout', 408); }, 10000);
    function finish(body, err) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        chunks = [];
        cb(body, err);
    }
    function fail(message, code) {
        var error = new Error(message);
        error.statusCode = code;
        finish(null, error);
        if (req.resume) req.resume();
    }
    req.on('data', function (c) {
        if (finished) return;
        size += c.length;
        if (size > maxBytes) return fail('request body exceeds ' + (maxBytes / 1024) + ' KiB', 413);
        chunks.push(c);
    });
    req.on('end', function () {
        if (!finished) finish(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', function () { fail('bad request body', 400); });
    req.on('aborted', function () { fail('request aborted', 400); });
}

function readJsonBody(req, res, cb, maxBytes) {
    readBody(req, function (body, err) {
        if (err) return serveJson(res, { error: err.message }, err.statusCode || 400);
        var parsed;
        try { parsed = JSON.parse(body); }
        catch (e) { return serveJson(res, { error: 'expected a JSON object' }, 400); }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return serveJson(res, { error: 'expected a JSON object' }, 400);
        }
        // This runs inside the request's 'end' event: an exception here would be uncaught and end the whole service.
        try { cb(parsed); }
        catch (e) { if (!res.headersSent) serveJson(res, { ok: false, error: 'Request failed: ' + String(e && e.message || e) }, 500); }
    }, maxBytes);
}

// The TV agent executes commands serially. Start each request's timeout only
// when it is actually sent, rather than while it waits behind other probes.
var commandQueue=Promise.resolve(), queuedCommands=0;
// How many root commands were sent in each of the last ten minutes (newest first), in memory, shown by GET /status as
// rootCommands: an idle TV shows how quiet the service is. Counted when a command is handed to the agent.
var COMMAND_MINUTES=10, commandMinutes=[], commandTotal=0;
function countCommand(now){
    var minute=Math.floor(now/60000);
    if(!commandMinutes.length||commandMinutes[0].minute!==minute)commandMinutes.unshift({minute:minute,count:0});
    if(commandMinutes.length>COMMAND_MINUTES)commandMinutes.length=COMMAND_MINUTES;
    commandMinutes[0].count++;commandTotal++;
}
function commandStats(now){
    var minute=Math.floor(now/60000),perMinute=[];
    for(var i=0;i<COMMAND_MINUTES;i++){var m=commandMinutes.filter(function(x){return x.minute===minute-i;})[0];perMinute.push(m?m.count:0);}
    return {perMinute:perMinute,lastTenMinutes:perMinute.reduce(function(a,b){return a+b;},0),sinceStart:commandTotal,queued:queuedCommands};
}
function agentExecute(cmd, timeoutMs, dispatchGuard) {
    if(queuedCommands>=32)return Promise.reject(Object.assign(new Error('TV is busy; try again in a few seconds'),{code:'agent-busy'}));
    queuedCommands++;
    var result=commandQueue.then(function(){
        if(dispatchGuard&&!dispatchGuard())throw new Error('TV command cancelled before dispatch');
        if(platform.status().agent.connected)countCommand(Date.now());
        return platform.execute(cmd,timeoutMs||30000);
    });
    commandQueue=result.catch(function(){});
    return result.finally(function(){queuedCommands--;});
}

function handleExec(req, res) {
    readBody(req, function (body, err) {
        if (err) return serveJson(res, { error: err.message }, err.statusCode || 400);
        var cmd = body;
        try {
            var parsed = JSON.parse(body);
            cmd = parsed && !Array.isArray(parsed) && typeof parsed === 'object' ? parsed.cmd : null;
        } catch (e) { /* retain support for plain-text commands */ }
        if (typeof cmd !== 'string' || !cmd.trim()) {
            return serveJson(res, { error: 'missing string "cmd" (JSON {"cmd":"..."})' }, 400);
        }

        agentExecute(cmd, 30000).then(function (r) {
            serveJson(res, {
                ok: r.exit_code === 0,
                exit_code: r.exit_code,
                timed_out: r.timed_out,
                output: r.stdout,
                stderr: r.stderr
            });
        }).catch(function (e) {
            serveJson(res, { ok: false, error: String(e.message || e) }, 503);
        });
    });
}

function handleExecStatus(res) {
    var current = platform.status();
    serveJson(res, {connected: !!(current.agent && current.agent.connected), agent: current.agent});
}

// --- remote control (POST /control) ----------------------------------------
// One remote press per call: the key name is whitelisted (control.js) and
// the command is built from the whitelist, never from request text.

function handleControl(req, res) {
    if (req.method === 'GET') {
        return serveJson(res, { keys: control.KEYS });
    }
    readJsonBody(req, res, function (parsed) {
        var key = parsed.key;
        if (!key || typeof key !== 'string') {
            return serveJson(res, { error: 'missing "key" (see GET /control for names)' }, 400);
        }
        // Through the same routing as the Remapper's Send key (key-routing.js): Home goes to the Vetro launcher's FIFO while it holds the key,
        // the keys the tuner answers go to it while it is on screen, Vol and Mute to the launcher while its volume pill is on. By name alone
        // they would only reach whatever window has the focus (#315).
        var cmd = keyRouting.keyCommand(key, control.injectCommand(key), keyFlags());
        if (!cmd) {
            return serveJson(res, { error: 'unknown key ' + key, keys: control.KEYS }, 400);
        }
        agentExecute(cmd, 10000).then(function (r) {
            serveJson(res, { ok: r.exit_code === 0, key: key, exit_code: r.exit_code, output: r.stdout, stderr: r.stderr });
        }).catch(function (e) {
            serveJson(res, { ok: false, error: String(e.message || e) }, 503);
        });
    });
}

// Source choices come from the display's own inventory. A native launch request is
// not success until the selected source is read back; serialize whole selections
// so another shortcut cannot interleave its write with that verification.
var inputSwitchBusy = false;
var lastInputMonitor = null;
function readInputs(execute) {
    return inputSources.read(execute || agentExecute).then(function (d) {
        if (d.available === false && lastInputMonitor === true) throw new Error('Samsung input inventory is unavailable');
        if (d.available !== false) lastInputMonitor = d.monitor === true;
        return d;
    });
}
function selectInput(sourceType, dispatchGuard) {
    if (!Number.isInteger(sourceType) || sourceType < 0 || sourceType > 65535) return Promise.reject(Object.assign(new Error('Invalid input'), {statusCode: 400}));
    if (inputSwitchBusy) return Promise.reject(Object.assign(new Error('An input change is already in progress'), {statusCode: 409}));
    inputSwitchBusy = true;
    return Promise.resolve().then(function () {
        return inputSources.select(function (command, timeout) { return agentExecute(command, timeout, dispatchGuard); }, sourceType, {monitor:lastInputMonitor});
    }).finally(function () { inputSwitchBusy = false; });
}
function handleInputs(req, res) {
    if (req.method === 'GET') return readInputs().then(function (d) { serveJson(res, d); }, function (e) { serveJson(res, {ok: false, error: e.message}, 503); });
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return serveJson(res, {ok: false, error: 'Use GET or POST for inputs'}, 405);
    }
    readJsonBody(req, res, function (p) {
        selectInput(p.sourceType).then(function (d) { serveJson(res, d); }, function (e) { serveJson(res, {ok: false, error: e.message}, e.statusCode || 503); });
    });
}

// --- MQTT configuration ----------------------------------------------------
// POST /mqtt {"host": "...", "port": 1883, ...} validates and stores the
// bridge config in the owner's persistent storage; the bridge picks it up
// within its 30s config poll. GET returns the current effective config
// (with the broker connection state).

function handleMqttConfig(req,res){
 var mod=require('./mqtt-bridge.js');
 if(req.method==='GET')return serveJson(res,{config:mod.publicConfig(mod.readConfig()),status:bridge.status(),connected:bridge.connected});
 readJsonBody(req,res,function(p){var cfg;try{cfg=mod.validateConfig(p,mod.readConfig());}catch(e){return serveJson(res,{ok:false,error:e.message},400);}
  try{mod.saveConfig(cfg);}catch(e){return serveJson(res,{ok:false,error:'Configuration save failed'},500);}
  bridge.configure(cfg);keyObserverRetryAt=0;restoreKeyEvents();serveJson(res,{ok:true,config:mod.publicConfig(cfg),status:bridge.status()});
 });
}

// --- debloat --------------------------------------------------------------
// Lists ad/ACR/privacy services and delegates state changes to the platform
// adapter. The standalone adapter reports these operations as unavailable.

function handleDebloatList(req, res) {
    agentExecute(debloat.listCommand(), 15000).then(function (r) {
        if (r.exit_code !== 0 || r.timed_out) throw new Error('package discovery failed: ' + (r.stderr || r.exit_code));
        serveJson(res, { services: debloat.parseList(r.stdout) });
    }).catch(function (e) {
        serveJson(res, { ok: false, error: String(e.message || e) }, 503);
    });
}

var debloatBusy=false;
function handleDebloatAction(req, res) {
    readJsonBody(req, res, function (parsed) {
        var action = parsed.action;          // "disable" | "enable"
        var kind = parsed.kind || 'ads';     // "ads" | "privacy"
        var appIds = parsed.appIds;          // optional explicit list
        if (appIds != null && (!Array.isArray(appIds) || appIds.some(function (id) {
            return typeof id !== 'string' || !APP_ID_RE.test(id);
        }))) {
            return serveJson(res, { error: 'appIds must be an array of application IDs' }, 400);
        }
        if (kind !== 'ads' && kind !== 'privacy') {
            return serveJson(res, { error: 'kind must be ads or privacy' }, 400);
        }

        if (action !== 'disable' && action !== 'enable') {
            return serveJson(res, { error: 'action must be "disable" or "enable"' }, 400);
        }

        try { if (appIds) debloat.validateTargets(appIds, action === 'enable'); }
        catch (e) { return serveJson(res, {ok:false,error:e.message},400); }
        if (appIds && !appIds.length) return serveJson(res,{ok:true,changed:0,appIds:[]});

        if (!appIds || appIds.length!==1) return serveJson(res,{ok:false,error:'Select one installed component to disable or enable.'},409);
        if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
        var id=appIds[0],desired=action==='disable',original;
        if(id==='com.samsung.tv.csfs'&&(dock.readState().customApp||desired&&dock.readState().enabled)){debloatBusy=false;return serveJson(res,{ok:false,error:homeLockMessage()},409);}
        if(id===tunerModule.TARGET_APP&&desired&&tuner.readState().enabled){debloatBusy=false;return serveJson(res,{ok:false,error:tunerLockMessage()},409);}
        inventory(true).then(function(d){var row=d.apps.find(function(a){return a.appId===id;});if(d.registryError)throw Error('The TV\u2019s app list could not be read');if(!row){var missing=Error('App not installed');missing.statusCode=409;throw missing;}var capability=ComponentActions.availability(row,d.apps,TOGGLE_IDS).toggle;if(!capability.allowed){var unavailable=Error(capability.reason);unavailable.statusCode=409;throw unavailable;}original=row.disabled;if(original===desired)return {ok:true,verified:true,changed:false,appId:id,disabled:desired};
            return agentExecute('pkgcmd '+(desired?'-D':'-A')+' -t app -n '+id+' --global',15000).then(function(r){if(r.exit_code||r.timed_out)throw Error(r.stderr||r.stdout||'App state unchanged');invalidateInventory();return inventory(true);}).then(function(after){var r=after.apps.find(function(a){return a.appId===id;});if(after.registryError||!r||r.disabled!==desired)throw Error('Global flag not confirmed');return {ok:true,verified:true,changed:true,appId:id,disabled:r.disabled,scope:'Global flag confirmed; running processes may remain until the next launch'};}).catch(function(e){return agentExecute('pkgcmd '+(original?'-D':'-A')+' -t app -n '+id+' --global',15000).then(function(r){if(r.exit_code||r.timed_out)throw Error('Restore not confirmed');invalidateInventory();return inventory(true);}).then(function(d){var restored=d.apps.find(function(a){return a.appId===id;});throw Error(e.message+' · '+(restored&&restored.disabled===original&&!d.registryError?'previous flag restored':'restore not confirmed'));},function(){throw Error(e.message+' · restore not confirmed');});});
        }).then(function(d){
            // Remember what Vetro disabled, so that "Restore the TV" switches on those and not what the firmware ships disabled.
            if(d.changed===false&&desired)return d;
            var ledger;try{ledger=desired?disabledLedger.addCommand(id):disabledLedger.removeCommand(id);}catch(e){return d;}
            return agentExecute(ledger,8000).then(function(){return d;},function(){return d;});
        }).then(function(d){
            // Samsung's "do not start" file for the unit that launches this component, where a group uses one (ghdaemon, voice units):
            // without it a disabled ghdaemon restarts every 2 s for ever. Best effort, reported, the flag change is not undone. Also when
            // the flag was already as asked: a ghdaemon disabled another way still needs its file.
            return quickSettings.componentMarkers(id,desired,agentExecute).then(function(m){if(m.units)d.markers=m;return d;});
        }).then(function(d){debloatBusy=false;serveJson(res,d);}).catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},e.statusCode||503);});

    });
}

var tvSettings=new TVSettings(agentExecute);

// --- probe, app inventory, settings, remapper -----------------------------
// The widget UI collects data through the public Tizen/Samsung web APIs and
// posts it here (POST /probe). Storing the probe needs no privileged access.
var state = probe.load() || {};
function serviceApiProbe() {
    var result = {tizenObject: typeof tizen !== 'undefined', webapisObject: typeof webapis !== 'undefined'};
    ['application', 'package', 'tvinputdevice', 'systeminfo'].forEach(function (name) {
        try { result[name] = typeof tizen !== 'undefined' && typeof tizen[name] !== 'undefined'; }
        catch (e) { result[name] = false; }
    });
    return result;
}
var REMAP_PATH = '/opt/usr/home/owner/share/vetro-remap.json';
var remapStore = (function () {
    try { return JSON.parse(fs.readFileSync(REMAP_PATH, 'utf8')); } catch (e) { return {}; }
})();
// Rules with a condition, Do nothing rules, and Double press and Hold rules, are kept under their own keys on disk (remap.js toDisk):
// an older Vetro must not see them.
remapStore.rules = remap.fromDisk(remapStore); delete remapStore.guarded; delete remapStore.blocked; delete remapStore.gestures;
function saveRemap() {
    try {
        var split = remap.toDisk(remapStore.rules), out = Object.assign({}, remapStore, {rules: split.rules});
        if (split.guarded.length) out.guarded = split.guarded;
        if (split.blocked.length) out.blocked = split.blocked;
        if (split.gestures.length) out.gestures = split.gestures;
        atomicFile.write(fs, REMAP_PATH, JSON.stringify(out)); return true;
    } catch (e) { return false; }
}

function handleProbe(req, res) {
    if (req.method === 'GET') {
        if (DIAGNOSTICS_QUERY_RE.test(req.url || '')) {
            return serveJson(res, {report: state, service: serviceApiProbe()});
        }
        return serveJson(res, state);
    }
    // The widget posts from the TV itself. With pairing on, this keeps LAN clients from rewriting the
    // stored model, firmware and API probe that diagnostics report. With pairing off (or automatic and the TV app not seen yet) anyone
    // the sign-in gate let through may post, as in 0.3.5: on some TVs the page is not seen as the TV, and
    // every LAN client can already use every route.
    if (auth.pairingMode().enabled && !auth.fromThisTv(req.socket && req.socket.remoteAddress)) {
        return serveJson(res, { error: 'Probe reports are accepted from the TV only' }, 403);
    }
    readJsonBody(req, res, function (parsed) {
        try { state = probe.carry(state, probe.sanitize(parsed)); }
        catch (e) { return serveJson(res, { error: String(e.message || e) }, 400); }
        if (state.settings && platform.setRootBackendFromPlatformVersion) {
            platform.setRootBackendFromPlatformVersion(state.settings.platformVersion);
        }
        invalidateInventory();
        serveJson(res, { ok: true, persisted: probe.save(state) });
    }, probe.MAX_JSON);
}

var registryCache = null, registryAt = 0, registryPending = null, registryGeneration = 0, registryPendingGeneration = 0;
function invalidateInventory() { registryAt = 0; registryCache = null; registryGeneration++; }
function inventory(refresh) {
    if (!refresh && registryCache && Date.now()-registryAt<60000) return Promise.resolve(registryCache);
    if (registryPending) {
        // A read started before a mutation cannot verify that mutation. Wait for it,
        // then share a new read with every caller waiting on the same invalidation.
        if (registryPendingGeneration !== registryGeneration) return registryPending.then(function () { return inventory(refresh); });
        return registryPending;
    }
    var generation = registryGeneration;
    registryPendingGeneration = generation;
    registryPending=AppRegistry.load(agentExecute,state).then(function(data){if(generation===registryGeneration){registryCache=data;registryAt=Date.now();}return data;})
        .catch(function(e){var rows=apps.normalize(state.apps,state.packages);return {apps:rows,summary:apps.summarize(rows),source:'public probe',registryError:String(e.message||e),collectedAt:state.receivedAt||null};})
        .finally(function(){registryPending=null;});
    return registryPending;
}
// One action on one component (stop, a startup flag, uninstall): validated against a fresh app list, run, read back.
// Resolves the answer; a refusal or a failure rejects (statusCode 400 for a bad request). The caller holds debloatBusy.
function componentAction(p) {
        return inventory(true).then(function(d) {
            if(d.registryError)throw Error('The TV\u2019s app list could not be read; nothing was changed');
            var a;
            try { a=ComponentActions.validate(p,d.apps); }
            catch(e) { e.statusCode=400;throw e; }
            var factoryResult, cleanup;
            // Keep removed: Samsung's row, and with it the store id, can be gone once the package is. Read it first.
            var learned=p.action==='uninstall'?keepRemoved.learn(a.packageId):Promise.resolve(false);
            // The registry ids of the package, read before it is gone: they tell which Home line, registry row and icon folder to clean after.
            var widgetIds=[], idsRead=p.action==='uninstall'?homeCleanup.learn(agentExecute,a.packageId):Promise.resolve([]);
            return Promise.all([learned,idsRead]).then(function(x){widgetIds=x[1];return agentExecute(ComponentActions.command(p,a),30000);}).then(function(r) {
                // #135: AgingApp stopped this way leaves db/FactoryApp/Aging at 1, and the TV starts the test again at every boot.
                // Put it back to 0 (only if it reads exactly 1), right after the stop command and whatever it answered:
                // the process check below can fail on its own, and a stuck AgingApp is when the key matters most.
                var factory=p.action==='stop'&&factoryApps.isAging(a.appId)?factoryTest.reset().catch(function(e){return {changed:false,error:e.message};}):Promise.resolve(undefined);
                return factory.then(function(f){factoryResult=f;return r;});
            }).then(function(r) {
                invalidateInventory();
                if(r.exit_code||r.timed_out)throw Error(r.stderr||r.stdout||'Action incomplete');
                return Promise.all([inventory(true),p.action==='stop'?monitor.snapshot('full',true):Promise.resolve(null)]).then(function(results) {
                    var after=results[0], row=after.apps.find(function(x){return x.appId===p.appId});
                    var verified=p.action==='flags'?!!row&&row[p.flag]===p.enabled:
                        p.action==='uninstall'?!after.registryError&&!after.apps.some(function(x){return x.packageId===a.packageId}):
                        !results[1].processes.some(function(x){return x.appId===p.appId});
                    // Removed on purpose and gone: put it on the list so Samsung's sync does not bring it back (switch on only).
                    if(verified&&p.action==='uninstall'&&keepRemoved.enabled()){try{keepRemoved.change('add',[a.packageId]);keepRemoved.check().catch(function(){});}catch(e){/* Vetro's own packages are refused */}}
                    // `pkgcmd -u` leaves the Home line, the registry row and the icon folder (Samsung's own uninstaller removes them and tells the Home).
                    // Cleaned here, then the launcher rebuilds its list, or its tile stays until the next start and does not open.
                    var afterUninstall=verified&&p.action==='uninstall'?homeCleanup.clean(agentExecute,a.packageId,widgetIds).then(function(c){
                        cleanup=c;invalidateInventory();
                        launcherFollow();
                    }):Promise.resolve();
                    return afterUninstall.then(function(){
                    return {ok:verified,verified:verified,action:p.action,appId:p.appId,packageId:a.packageId,changed:p.action==='flags'?a[p.flag]!==p.enabled:undefined,
                        error:verified?null:'Requested state not confirmed; the component may have restarted.',output:r.stdout,apps:after.apps,factoryTest:factoryResult,cleanup:cleanup};
                    });
                });
            }).catch(function(e){if(factoryResult)e.factoryTest=factoryResult;throw e;});
        });
}
function handleComponentAction(req,res) {
    readJsonBody(req,res,function(p) {
        if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
        componentAction(p).then(function(d){debloatBusy=false;serveJson(res,d);})
            .catch(function(e){debloatBusy=false;serveJson(res,e.factoryTest?{ok:false,error:e.message,factoryTest:e.factoryTest}:{ok:false,error:e.message},e.statusCode||503)});
    });
}
// Quick settings → Uninstall (quick-uninstall.js). GET: what this TV can uninstall from the named list. POST {id}: uninstall
// that entry, each of its packages through componentAction above, under the same lock as every other app change.
function handleQuickUninstall(req,res) {
    if(req.method==='GET')return inventory(false).then(function(d){
        serveJson(res,d.registryError?{items:[],error:'The TV’s app list could not be read'}:{items:quickUninstall.candidates(d.apps)});
    }).catch(function(e){serveJson(res,{items:[],error:e.message},503);});
    readJsonBody(req,res,function(p){
        if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
        Promise.resolve().then(function(){return quickUninstall.uninstall(p&&p.id,{inventory:inventory,componentAction:componentAction});})
            .then(function(d){debloatBusy=false;serveJson(res,d);})
            .catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},e.statusCode||503);});
    });
}
// Samsung's Home put back by the service itself (a leftover of an earlier custom launcher build): the same group switch, run from the service.
function applySamsungHome(off) {
    if(debloatBusy)return Promise.reject(new Error('Another app change is in progress. Try again in a moment.'));
    debloatBusy=true;
    return quickSettings.apply('samsung-home',off,{execute:agentExecute,inventory:inventory,invalidate:function(){invalidateInventory();}})
        .then(function(d){debloatBusy=false;return d;},function(e){debloatBusy=false;throw e;});
}
function homeLockMessage() {
    var s=dock.readState();
    return s.customApp?'Turn off the custom launcher before changing Samsung Home':s.enabled?'Turn off the Vetro launcher before changing Samsung Home':null;
}
// Samsung's live TV app stays installed and enabled while Vetro TV Tuner is on: the tuner covers it, but a disabled
// app would leave the takeover with nothing to watch and nobody to hand the screen back to.
function tunerLockMessage() { return 'Turn off Vetro TV Tuner before disabling Samsung\u2019s TV app'; }
// An app was uninstalled, or switched off or on: the Vetro launcher reads the lists again and redraws its pages without a restart (relist, reload);
// the custom launcher's headless process is started again as before. Busy or off: the next start, or the launcher's own check, rebuilds them.
function launcherFollow(){var launcher=dock.readState();
    if(launcher.enabled&&!launcher.customApp)dock.relist().catch(function(){});
    else if(launcher.customApp)dock.refresh().catch(function(){});}
function handleQuick(req,res) {readJsonBody(req,res,function(p){
    if(p.id==='samsung-home'&&homeLockMessage())return serveJson(res,{ok:false,error:homeLockMessage()},409);
    if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
    Promise.resolve().then(function(){return quickSettings.apply(p.id,p.off,{execute:agentExecute,inventory:inventory,invalidate:function(){invalidateInventory();}});})
        .then(function(d){debloatBusy=false;
            // An app switched off or on again (the "apps" groups): the launcher rebuilds its list, so the tile goes or comes back now and not at the next start.
            var group=quickSettings.find(p.id);
            if(group&&group.section==='apps'&&d&&d.ok!==false)launcherFollow();
            serveJson(res,d);}).catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},e.statusCode||503);});
});}
// {enabled:true|false}; the first 0.5.0 release form {disabled:true|false} is still accepted. Turning pairing on needs a paired browser
// (or the TV itself): pairing first proves the TV can show the code, so nobody locks themselves out of the dashboard.
function handlePairingMode(req,res) {
    if(req.method==='GET')return serveJson(res,Object.assign(auth.pairingMode(),{paired:auth.trusted(req)}));
    readJsonBody(req,res,function(p){
        var enabled=typeof p.enabled==='boolean'?p.enabled:typeof p.disabled==='boolean'?!p.disabled:null;
        if(enabled===null)return serveJson(res,{error:'Invalid pairing mode'},400);
        if(debloatBusy)return serveJson(res,{error:'App change already in progress'},409);
        if(enabled&&!auth.pairingMode().enabled&&!auth.trusted(req))return serveJson(res,{error:'Pair this browser first with the code shown on the TV, then turn pairing on',needPair:true},409);
        try { serveJson(res,Object.assign(auth.setPairingEnabled(enabled),{paired:auth.trusted(req)})); } catch(e) { serveJson(res,{error:e.message},503); }
    });
}
function sdbAccess() {
    return platform.sdbAccess ? platform.sdbAccess() : {available:false,enabled:false,active:false,port:null};
}
// Restart the TV (#6). Its own route, a body that says confirm:true, and the root agent: never a shortcut through /exec. `systemctl reboot`
// is the firmware's own way (a Q80A restarted with it in 104 s, 2026-11-20). The command runs detached after a short wait, so the answer
// reaches the browser before the TV goes down; the dashboard then waits for the service and the root agent to come back.
var REBOOT_COMMAND='setsid sh -c "sleep 2; sync; systemctl reboot || reboot" </dev/null >/dev/null 2>&1 &';
function handleReboot(req,res) {
    if(req.method!=='POST')return serveJson(res,{error:'Use POST'},405);
    readJsonBody(req,res,function(p){
        if(!p||p.confirm!==true)return serveJson(res,{error:'Restarting the TV needs {"confirm": true}'},400);
        if(!platform.status().agent.connected)return serveJson(res,{error:'Restarting the TV needs the root agent, which is not connected'},503);
        if(debloatBusy||updater&&updater.busy)return serveJson(res,{error:'Another change is in progress; wait for it to finish'},409);
        agentExecute(REBOOT_COMMAND,8000).then(function(r){
            if(r.exit_code||r.timed_out)return serveJson(res,{error:r.stderr||'The restart command was not accepted'},503);
            serveJson(res,{ok:true,restarting:true,afterSeconds:2});
        }).catch(function(e){serveJson(res,{error:e.message},503);});
    });
}
function handleSdbAccess(req,res) {
    if(req.method==='GET') { try { return serveJson(res,sdbAccess()); } catch(e) { return serveJson(res,{error:e.message},503); } }
    readJsonBody(req,res,function(p){
        if(typeof p.enabled!=='boolean')return serveJson(res,{error:'Invalid SDB access state'},400);
        if(debloatBusy)return serveJson(res,{error:'App change already in progress'},409);
        if(!platform.setSdbAccess)return serveJson(res,{error:'SDB access is unavailable'},503);
        platform.setSdbAccess(p.enabled).then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},503);});
    });
}
function handleWins(req,res) {readJsonBody(req,res,function(p){
    if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
    Promise.resolve().then(function(){if(p.id==='keyguides'||p.id==='tvstoreboot'){if(typeof p.on!=='boolean')throw Error('Invalid state');return (p.id==='keyguides'?keyGuides:tvStoreBoot).apply(p.on);}return wins.apply(p.id,p.on);}).then(function(d){debloatBusy=false;serveJson(res,d);}).catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},409);});
});}
// Keep removed apps removed: {action:'enable'|'disable'} is the global switch, {action:'allow', packages:[...]} takes apps off the
// list. Each answer says whether Samsung's list was brought in line; the switch is saved either way.
function handleKeepRemoved(req,res) {readJsonBody(req,res,function(p){
    if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
    var task;
    try {
        if(p.action==='enable'||p.action==='disable')keepRemoved.setEnabled(p.action==='enable');
        else if(p.action==='allow')keepRemoved.change('remove',p.packages);
        else throw Error('Invalid action');
        task=keepRemoved.check();
    } catch(e) { debloatBusy=false;return serveJson(res,{ok:false,error:e.message},400); }
    task.then(function(last){debloatBusy=false;serveJson(res,Object.assign({ok:!last.error&&!(last.source&&last.source.error)},keepRemoved.summary()));})
        .catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},503);});
});}
// Restore the TV: puts back what Vetro changed, then (separately) removes Vetro's data. See restore.js.
// Built on first use (Restore the TV is a rare request).
var restoreTvObject = null;
function restoreTv() { return restoreTvObject || (restoreTvObject = new (require('./restore.js').Restore)(restoreOptions())); }
function restoreOptions() { return {
    execute: agentExecute, inventory: inventory, invalidate: function(){invalidateInventory();},
    wins: wins, keepRemoved: keepRemoved, hbbtv: hbbtv, dns: dnsFilter, homeOrder: homeOrder, dock: dock, tuner: tuner, performance: perfMode,
    plugins: {list: function(){return plugins.list();}, setEnabled: function(id,on){return plugins.setEnabled(id,on);}},
    input: {active: function(){return inputPreference().enabled===true||inputObservers.length>0;},
        off: function(){stopInput('quick');inputPaused=false;saveInputPreference({enabled:false});}},
    mqtt: {enabled: function(){var c=require('./mqtt-bridge.js').readConfig();return !!c&&c.enabled!==false&&!!c.host;},
        off: function(){var m=require('./mqtt-bridge.js'),c=Object.assign({},m.readConfig(),{enabled:false});m.saveConfig(c);bridge.configure(c);}},
    // Pairing is not a Restore item since the republished 0.5.0: off is the default, and Restore must not switch off a protection the owner turned on.
    sdb: {status:sdbAccess, off:function(){return platform.setSdbAccess(false);}},
    afterHbbtv: function(){privacy.cached=null;},
    factoryTest: factoryTest,
    removeAuth: function(){try{fs.unlinkSync(auth.STORE_PATH);}catch(e){}}
}; }
// #135: GET reads db/FactoryApp/Aging; POST {action:'reset'} writes 0 only when it reads exactly 1, then reads it again.
function handleFactoryTest(req,res) {
    if(req.method==='GET')return factoryTest.read().then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},503);});
    readJsonBody(req,res,function(p){
        if(p.action!=='reset')return serveJson(res,{error:'Invalid factory test action'},400);
        factoryTest.reset().then(function(d){serveJson(res,Object.assign({ok:true},d));}).catch(function(e){serveJson(res,{ok:false,error:e.message},e.message.indexOf('in progress')>=0?409:503);});
    });
}
// The language of what Vetro draws on the TV. Saved first; the launcher and the tuner that are on start again to show it. A part that does
// not come back is named in the answer: the choice stays saved and applies at that part's next start.
function handleTvLanguage(req, res) {
    readJsonBody(req, res, function (p) {
        try { tvLanguage.write(p.language); } catch (e) { return serveJson(res, {error: e.message}, e.message === 'Invalid value' ? 400 : 500); }
        var parts = [];
        if (dock.readState().enabled) parts.push(['launcher', dock.refresh()]);
        if (tuner.readState().enabled) parts.push(['tuner', tuner.restart(true)]);
        Promise.all(parts.map(function (part) {
            return part[1].then(function () { return null; }, function (e) { return 'The ' + part[0] + ' was not restarted: ' + e.message; });
        })).then(function (failed) {
            failed = failed.filter(Boolean);
            serveJson(res, {language: tvLanguage.read(), choices: tvLanguageModule.CHOICES, restarted: parts.length - failed.length, warning: failed.join(' ') || null});
        });
    });
}

function handleRestore(req,res) {
    if(req.method==='GET')return restoreTv().publicPlan().then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{ok:false,error:e.message},503);});
    readJsonBody(req,res,function(p){
        if(p.action!=='run'&&p.action!=='erase')return serveJson(res,{error:'Invalid restore action'},400);
        if(debloatBusy)return serveJson(res,{ok:false,error:'App change already in progress'},409);debloatBusy=true;
        if(p.action==='run')return restoreTv().run().then(function(d){debloatBusy=false;serveJson(res,d);}).catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},503);});
        restoreTv().eraseData().then(function(d){debloatBusy=false;var finish=d.finish;delete d.finish;res.on('finish',finish);serveJson(res,d);})
            .catch(function(e){debloatBusy=false;serveJson(res,{ok:false,error:e.message},e.statusCode||503);});
    });
}
// Vetro's own app icon, shown in the dashboard. It ships in the package next to the service folder.
var iconPng=null;
function serveIcon(res) {
    try {
        if(!iconPng)iconPng=fs.readFileSync(require('path').join(__dirname,'..','icon.png'));
        res.writeHead(200,{'content-type':'image/png','cache-control':'public, max-age=86400','content-length':iconPng.length});
        res.end(iconPng);
    } catch(e) { serveJson(res,{error:'icon unavailable'},404); }
}
function handleLeftovers(req,res) {
    if(req.method==='GET')return leftovers.list().then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},503);});
    readJsonBody(req,res,function(p){
        if(p.action!=='clear')return serveJson(res,{error:'Invalid leftovers action'},400);
        // The platform stages packages in this folder while it installs them.
        if(installPending)return serveJson(res,{ok:false,error:'An installation is in progress; try again when it finishes'},409);
        leftovers.clear().then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{ok:false,error:e.message},503);});
    });
}
function handleApps(req,res) {inventory(REFRESH_QUERY_RE.test(req.url)).then(function(data){serveJson(res,data);});}
var iconCache = {};
// ?appId=... read straight from the query string: the one parameter does not need a URL parser.
function appIdOf(rawUrl) {
    var m = APP_ID_QUERY_RE.exec(rawUrl || '');
    if (!m) return undefined;
    try { return decodeURIComponent(m[1].replace(PLUS_RE, ' ')); } catch (e) { return undefined; }
}
// An app's icon does not change while the service runs (the copy kept here is never read again): a day in the browser, and an
// ETag so that a browser that asks again is answered 304 without the image.
function iconEtag(data){return '"'+require('crypto').createHash('sha1').update(data).digest('hex').slice(0,20)+'"';}
function handleIcon(req,res) {
    var id=appIdOf(req.url);
    if (!id || !APP_ID_120_RE.test(id)) return serveJson(res,{error:'invalid appId'},400);
    function send(icon){
        var headers={'content-type':icon.mime,'cache-control':'private, max-age=86400','etag':icon.etag,'X-Content-Type-Options':'nosniff'};
        if(req.headers&&req.headers['if-none-match']===icon.etag){res.writeHead(304,headers);return res.end();}
        headers['content-length']=icon.data.length;res.writeHead(200,headers);res.end(icon.data);
    }
    if(iconCache[id])return send(iconCache[id]);
    inventory(false).then(function(data){var row=data.apps.find(function(r){return r.appId===id;}), command=AppRegistry.iconCommand(row);
        if(!command)throw new Error('no readable icon');
        return agentExecute(command,10000).then(function(r){if(r.exit_code||r.timed_out)throw new Error('icon unavailable');var data=Buffer.from(r.stdout.replace(WHITESPACE_CHAR_RE,''),'base64');
            var png=data.slice(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])), jpg=data[0]===255&&data[1]===216;
            if((!png&&!jpg)||data.length>262144)throw new Error('unsupported icon');
            var icon={data:data,mime:png?'image/png':'image/jpeg',etag:iconEtag(data)};if(Object.keys(iconCache).length<100)iconCache[id]=icon;send(icon);
        });
    }).catch(function(){serveJson(res,{error:'icon unavailable'},404);});
}
function handleLaunch(req,res) {readJsonBody(req,res,function(p){
    if(typeof p.appId!=='string'||! APP_ID_120_RE.test(p.appId))return serveJson(res,{error:'invalid appId'},400);
    inventory(false).then(function(data){var row=data.apps.find(function(r){return r.appId===p.appId;});if(!row)throw new Error('application not installed');
        // #135: the service decides, not only the dashboard. Blocked: never. Not used at home: only with confirmed:true.
        var level=factoryApps.risk(row.appId,row.packageId),refused;
        if(level==='blocked'){refused=new Error(row.appId+' '+factoryApps.BLOCKED_MESSAGE);refused.statusCode=403;throw refused;}
        if(level==='confirm'&&p.confirmed!==true){refused=new Error(row.appId+' '+factoryApps.CONFIRM_MESSAGE);refused.statusCode=409;refused.needsConfirmation=true;throw refused;}
        return runActions([{type:'launch',appId:p.appId}],true);})
        .then(function(r){serveJson(res,r);}).catch(function(e){serveJson(res,e.needsConfirmation?{error:e.message,needsConfirmation:true}:{error:e.message},e.statusCode||503);});
});}

function handleBlocklist(req, res) {
    var q = (req.url || '').split('?')[1] || '';
    var m = FORMAT_QUERY_RE.exec(q);
    var body = apps.blocklist(m ? m[1] : 'domains');
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(body);
}

function handleSettings(req, res) {
    serveJson(res, { items: settings.describe(), values: settings.sanitize(state.settings) });
}

function handleRemap(req, res) {
    // reserved: the keys Vetro UI holds (volume bar, number pad). Computed, never stored with the rules, and they come first.
    if (req.method === 'GET') return serveJson(res, { rules: remapStore.rules, paired: !!remapStore.token, reserved: vetroUi.reservedKeys(dock.readState()),
        interception: {auto: !!(remapStore.input && remapStore.input.auto && remapStore.input.enabled), problem: vetroUiInputProblem},
        // Whether Vetro TV Tuner is on: a shortcut on one of its keys takes that key away from it (the page warns).
        tuner: {enabled: (function () { try { return tuner.readState().enabled === true; } catch (e) { return false; } })()} });
    readJsonBody(req, res, function (parsed) {
        var rules;
        try { rules = remap.checkLaunchable(remap.validateRules(parsed.rules), packageOf); }
        catch (e) { return serveJson(res, { error: String(e.message || e) }, 400); }
        stopInput('rules'); inputPaused=false; inputFaultUntil=0; inputRetryReset();
        remapStore.rules = rules;
        bridge.setTopics(rules.filter(function(r){return r.enabled&&r.trigger.type==='mqtt'}).map(function(r){return r.trigger.value}));
        serveJson(res, { ok: true, persisted: saveRemap(), rules: rules });
    });
}

// Package ID of an installed app from the last registry read, if there is one (rules only carry the app ID).
function packageOf(appId){var row=registryCache&&registryCache.apps.find(function(r){return r.appId===appId;});return row?row.packageId:null;}
function sendNativeKey(key, dispatchGuard) {
    var native = control.nativeKey(key), command = native && keyRouting.keyCommand(native, control.injectCommand(native), keyFlags());
    if (!command) return Promise.reject(new Error('unsupported native key: ' + key));
    return agentExecute(command, 10000, dispatchGuard).then(function (r) { if (r.exit_code || r.timed_out) throw new Error(r.stderr || 'native action failed'); });
}
function sendShortcutKey(key, dispatchGuard) {
    var sourceAction = INPUT_ACTION_RE.exec(key);
    if (sourceAction) return selectInput(+sourceAction[1], dispatchGuard);
    if (!LEGACY_INPUT_ACTION_RE.test(key)) return sendNativeKey(key, dispatchGuard);
    // A TV that is known not to be a monitor sends the key at once: no cache read in front of a key press.
    if (lastInputMonitor === false) return sendNativeKey(key, dispatchGuard);
    // Keep existing TV shortcuts, but do not send TV-only HDMI key codes to a
    // monitor. Its source cache is the authority for the physical port.
    return readInputs(function (command, timeout) { return agentExecute(command, timeout, dispatchGuard); }).then(function (d) {
        if (!d.monitor) return sendNativeKey(key, dispatchGuard);
        var port = key === 'KEY_TV' || key === 'KEY_DISPLAYPORT' ? null : +key.slice(8);
        var item = d.items.filter(function (x) { return key === 'KEY_TV' ? x.family === 'tv' : key === 'KEY_DISPLAYPORT' ? x.family === 'displayport' : x.family === 'hdmi' && x.port === port; })[0];
        if (!item) throw new Error('That input is not available on this display');
        return selectInput(item.sourceType, dispatchGuard);
    }, function (error) {
        if (lastInputMonitor === true) throw error;
        // A missing cache must not remove a TV's previously supported native
        // shortcut. New KEY_INPUT actions always require verified discovery.
        return sendNativeKey(key, dispatchGuard);
    });
}
// The Remapper's "Turn off screen" (control.js SCREEN_OFF_COMMAND). screenOffRun (diagnostics): how the last one ended (ok, refused, failed) and
// when. The key that wakes the screen again never reaches a rule: the input helper drops it (decision wake) and the rules run on held keys only.
var screenOffRun=null;
function turnScreenOff(dispatchGuard){
    return agentExecute(control.SCREEN_OFF_COMMAND,5000,dispatchGuard).then(function(r){
        var ok=!!r&&!r.exit_code&&!r.timed_out&&String(r.stdout||'').trim()==='i 0';
        screenOffRun={result:ok?'ok':'refused',at:Date.now()};return ok;
    },function(e){screenOffRun={result:'failed',at:Date.now()};throw e;});
}
// A rule's condition ("only when the screen is on / off", remap.js): the rules that have none run as before, with no extra work. When a
// matched rule has one, the TV's power state is read once, now (memory/pm/state through the root agent, one short command), and the rule
// runs only when it matches. Picture Off reads as off; a TV that cannot be read (no buxton2ctl, no root agent) runs no conditioned rule.
// screenGuardRun (diagnostics): how the last conditioned rule was decided (met, notMet, unreadable) and when. In memory only.
var screenGuardRun=null;
function guardedActions(rules){
    var plain=[],need=false;
    rules.forEach(function(r){if(remap.guardOf(r))need=true;});
    if(!need){rules.forEach(function(r){remap.actionsOf(r).forEach(function(a){plain.push(a);});});return Promise.resolve(plain);}
    return agentExecute(tvStateModule.POWER_READ,3000).then(function(r){return r&&!r.timed_out&&!r.exit_code?tvStateModule.decodePower(r.stdout):null;},function(){return null;}).then(function(power){
        var out=[],result=null;
        rules.forEach(function(r){
            var g=remap.guardOf(r),use=!g;
            if(g){
                if(power===null)result=result||'unreadable';
                else if((g==='off')===(power==='standby')){use=true;result=result==='unreadable'?result:'met';}
                else result=result||'notMet';
            }
            if(use)remap.actionsOf(r).forEach(function(a){out.push(a);});
        });
        if(result)screenGuardRun={result:result,at:Date.now()};
        return out;
    });
}
function shardLaunchTarget(claimed, appId) {
    if (!claimed || typeof claimed !== 'object' || typeof appId !== 'string') return null;
    if (Object.prototype.hasOwnProperty.call(claimed, appId)) return appId;
    return (appId === '9Ur5IzDKqV.TizenYouTube' && Object.prototype.hasOwnProperty.call(claimed, 'com.samsung.tv.cobalt-yt')) ? 'com.samsung.tv.cobalt-yt'
        : (appId === 'com.samsung.tv.cobalt-yt' && Object.prototype.hasOwnProperty.call(claimed, '9Ur5IzDKqV.TizenYouTube')) ? '9Ur5IzDKqV.TizenYouTube' : null;
}
// direct: the Task manager's "Open app", already checked in handleLaunch. Anything else comes from a rule (remapper, MQTT, HTTP).
function runActions(actions, direct, dispatchGuard) {
    var sent=0, skipped=[],mqttSent=0;
    return actions.reduce(function(chain,a){return chain.then(function(){
        var command;
        if(dispatchGuard&&!dispatchGuard())throw new Error('Input action cancelled');
        if(a.type==='mqtt'){bridge.publish(a.topic,a.payload);sent++;mqttSent++;return;}
        if(a.type==='launch'&&!remap.launchable(a.appId)){skipped.push('launch:not-an-app');return;}
        // #135: a rule saved before this check still loads, but never opens a factory, hotel or shop app.
        if(a.type==='launch'&&!direct&&remap.ruleRisk(a.appId,packageOf)){skipped.push('launch:factory-app');return;}
        // #200: an app that is only an HbbTV link (SVT Play) opens the way Samsung's Home opens it; any other app by its id.
        if(a.type==='launch'){
            var claimed=plugins&&typeof plugins.intercepted==='function'?plugins.intercepted():{};
            var targetId=shardLaunchTarget(claimed,a.appId);
            if(targetId&&typeof plugins.launch==='function'){
                // A Shard may need up to a minute to get ready, and the rule actions run one after another: waiting here would hold every
                // other key and rule behind it (the dock answers at once and starts afterwards for the same reason). The app still starts
                // by itself when the plugin cannot.
                Promise.resolve().then(function(){return plugins.launch(targetId);}).then(null,function(){return {handled:false};}).then(function(r){
                    if(r&&r.handled)return;
                    if(dispatchGuard&&!dispatchGuard())return;
                    return agentExecute(hbbtvLink.launchCommand(a.appId),10000,dispatchGuard);
                }).catch(function(){});
                sent++;
                return;
            }
            command=hbbtvLink.launchCommand(a.appId);
        }
        // A named key goes to the window with the focus; with Vetro TV Tuner on screen that is the tuner's, so its keys go to it (key-routing.js).
        else if(a.type==='key')return sendShortcutKey(a.key,dispatchGuard).then(function(){sent++;});
        // Picture Off. A TV that refuses it is not an input fault (that would hand the remote back to Samsung for a minute): skipped, and the diagnostics say so.
        // Do nothing (actionsOf leaves it out): the key was held back by the interception, which is all the rule wants.
        else if(a.type==='none')return;
        else if(a.type==='screenoff')return turnScreenOff(dispatchGuard).then(function(ok){if(ok)sent++;else skipped.push('screenoff:refused');});
        else {skipped.push(a.type);return;}
        return agentExecute(command,10000,dispatchGuard).then(function(r){if(r.exit_code||r.timed_out)throw new Error(r.stderr||'native action failed');sent++;});
    });},Promise.resolve()).then(function(){return {ok:true,sent:sent,skipped:skipped,transport:mqttSent?(mqttSent===sent?'mqtt':'mixed'):'native'};});
}
var actionQueue=Promise.resolve(), pendingActions=0, inputError=null;
var volumeKeys=require('./volume-keys.js');
// The glass volume pill is on when the dock (or the custom launcher) runs and the user switched it on.
// The colour keys of a real remote (#369) are held back only while Vetro's tuner is on, and never over a Remapper rule of the
// user's own that already answers that key.
function colourRemapped(){var codes=volumeKeys.GROUPS.colour;return (remapStore.rules||[]).some(function(r){return r&&r.enabled&&r.trigger&&r.trigger.type==='physical'&&codes.indexOf(String(r.trigger.value))>=0;});}
function keyFlags(){var s=dock.readState(),live=s.enabled===true||!!s.customApp,guide=false;try{guide=tuner.readState().enabled===true;}catch(e){}return {volume:live&&s.volumePill===true,pad:live&&s.numberPad===true,guide:guide,colour:guide&&!colourRemapped()};}
var keyRouting=require('./key-routing.js');
// volumeRoute (diagnostics): which way the last Vol / 123 key went to the launcher (its FIFO opened by the service, or written by the root
// agent once the service was refused), or back to Samsung, with the service's errno for its own open. In memory only.
var volumeRoute=null;
// keyRouteOpts: how a key Vetro takes from the remote goes on; the remote's repeater and the Shards' one (plugin-keys.js) share it.
var keyRouteOpts={reinject:function(key){var c=volumeKeys.reinjectCommand(key);return c?agentExecute(c,5000):Promise.resolve();},
    relay:function(word){var c=keyRouting.dockWordCommand(word);return c?agentExecute(c,5000).then(function(r){if(!r||r.exit_code||r.timed_out)throw new Error('launcher not reading');}):Promise.reject(new Error('bad word'));},
    // The Guide key (#340): to the tuner while it is on screen, by name to Samsung otherwise (key-routing.js keyCommand).
    tuner:function(native){var c=keyRouting.keyCommand(native,control.injectCommand(native));return c?agentExecute(c,5000).then(function(r){if(!r||r.exit_code||r.timed_out)throw new Error('guide key not sent');}):Promise.reject(new Error('bad key'));},
    // Guide held for a second (#351): Samsung's channel list, as the firmware's own hold gives, with the tuner sent away first.
    aside:function(native){var c=keyRouting.asideCommand(native,control.injectCommand(native));return c?agentExecute(c,5000).then(function(r){if(!r||r.exit_code||r.timed_out)throw new Error('held key not sent');}):Promise.reject(new Error('bad key'));},
    route:function(how,errno){volumeRoute={route:how,errno:errno,at:Date.now()};}};
var volumeRepeat=volumeKeys.repeater(keyRouteOpts);
// Every stop of the bridge (asked for, or the helper went away on its own) ends a volume repeat: its release will never come.
// Once a helper holds the remote, its forwarding node is new: the launcher and the tuner are told to watch it now, not at their next 3 s scan.
// bridgeTiming (GET /status remoteBridge): how long after the root agent connected the remote bridge was listening again,
// for the first connect of this run and for the last one (a wake). In memory only.
var bridgeTiming={first:null,last:null}, bridgeWait=null;
// inputHistory (diagnostics): the last turns of the remote bridge in this run, with when they happened: a helper connected or lost, a
// restore tried or failed, a stop and who asked, the root agent coming and going, a request from the Remapper. In memory only; the
// report keeps fixed words (diagnostic-report.js). A "connected" followed seconds later by a "lost" is a helper that does not stay.
var inputHistory=[];
function inputNote(kind,why){inputHistory.push({at:Date.now(),kind:kind,why:why==null?null:String(why)});if(inputHistory.length>24)inputHistory.shift();}
var physicalHooks={onStop:function(lost){volumeRepeat.stop();pressGestures.cancel();if(lost)inputNote(lost.connected?'lost':'ended',lost.reason);},
    onConnect:function(status){
        inputNote('connected',status&&status.policy&&status.policy.mode);
        if(bridgeWait&&status&&status.policy&&status.policy.mode==='filter'){bridgeWait.bridgeMs=Date.now()-bridgeWait.agentAt;bridgeTiming[bridgeTiming.first?'last':'first']=bridgeWait;bridgeWait=null;}
        if(status&&status.policy&&status.policy.mode==='filter')agentExecute(keyRouting.rescanCommand(),5000).catch(function(){});}};
// One remote can reach the TV on two interfaces (IR and Bluetooth), so the same press can arrive from a second node. A down
// with the same code from a different node within 300 ms is that echo: it is dropped before MQTT, the volume repeat and the
// shortcuts, and so are its repeats and its release. A second down from the same node is a real double press and still counts.
var lastPress={code:null,node:null,at:0}, pressEchoes={};
function duplicatePress(event){
    var key=event.node+':'+event.code;
    if(event.action!=='down'){if(!pressEchoes[key])return false;if(event.action==='up')delete pressEchoes[key];return true;}
    delete pressEchoes[key];
    var now=Date.now();
    if(lastPress.code===event.code&&lastPress.node!==event.node&&now-lastPress.at<300){pressEchoes[key]=true;return true;}
    lastPress={code:event.code,node:event.node,at:now};return false;
}
// Double press and Hold (remap-gestures.js): only an app key with one of them waits, and only on the events above, after the duplicate
// press is dropped and for a key already held back for its Single press. Every other key goes on as before, at once. Its rules then
// run through queueRules like a Single press. Cleared with every stop of the bridge (stopInput, physicalHooks.onStop).
// lastGesture: the kind of the last rules the detector ran (a Double press, a Hold, or the Single press it held back), for the report.
var lastGesture=null;
var pressGestures=remapGestures.detector({run:function(rules){var t=rules&&rules[0]&&rules[0].trigger;lastGesture={type:t&&t.type,at:Date.now()};queueRules(rules);},token:function(){return inputGeneration;},
    now:function(){return Date.now();},setTimer:function(fn,ms){return setTimeout(fn,ms);},clearTimer:function(t){clearTimeout(t);}});
var receiverNoticeAt=0;
function handlePhysicalEvent(source,event){
    if(!inputLifecycleActive||duplicatePress(event))return;
    // MQTT key events: while the interception holds the remote, its own events (every key, blocked or not) are the ones sent.
    if(source.status().policy.mode==='filter'){try{bridge.publishKey(event);}catch(e){}}
    if(pressGestures.event(event,remapStore.rules))return;
    // Already forwarded as a physical key. Never send it again, even if the display is unavailable.
    if(event.decision==='native'&&event.mode==='filter'&&volumeKeys.GROUPS.volume.indexOf(String(event.code))>=0){
        // Retry feedback on a long press at most twice a second. Mute is a toggle.
        var now=Date.now();
        if(event.action!=='down'&&!(event.action==='repeat'&&String(event.code)!=='66'&&now-receiverNoticeAt>=500))return;
        var state=dock.readState();
        if((state.enabled||state.customApp)&&state.volumePill){
            if(event.action==='down')volumeRepeat.stopVolume();
            keyRouteOpts.route('native',null);
            receiverNoticeAt=now;
            if(state.receiverVolume&&state.volumeEdge!=='hidden')volumeKeys.notifyReceiver(keyRouteOpts).catch(function(){});
        }
        return;
    }
    if(volumeKeys.wants(event,keyFlags())){
        volumeRepeat.event(event);
        return;
    }
    if(event.action!=='down'||event.decision!=='blocked')return;
    queueRules(remap.matches(remapStore.rules,'physical',String(event.code)));
}
function queueRules(matched){
    if(pendingActions>=8){pauseInputFault('input action queue exceeded');return;}
    pendingActions++;
    var generation=inputGeneration;
    function current(){return inputLifecycleActive&&generation===inputGeneration;}
    actionQueue=actionQueue.then(function(){return current()?guardedActions(matched).then(function(actions){return current()?runActions(actions,false,current):null;}):null;}).catch(function(e){if(current())pauseInputFault(e.message);}).finally(function(){pendingActions--;});
}
function newHelper(){var b=new PhysicalInput(agentExecute,function(event){handlePhysicalEvent(b,event);},physicalHooks);return b;}
// One helper per physical remote. `physical` is the first and also serves single-device listening and the device inventory;
// extraInputs hold every other remote while the interception is on.
var physical=newHelper(), extraInputs=[];
function filterHelpers(){return [physical].concat(extraInputs);}
var inputObservers=[], inputPaused=false, inputRestoring=false;
// inputPaused is the user's own pause (listening mode) and lasts until they act. A fault is different: a rule's action failed
// (broker down, TV busy, agent reconnecting), so the keys are given back to the TV at once, but only for a while. Without
// the end of this pause one failed press left interception off until the service restarted.
var INPUT_FAULT_PAUSE_MS=60000, inputFaultUntil=0;
// Listening pauses interception until the user stops it. A page that was closed or navigated away while listening never says so:
// when nothing has asked about the input for this long, the pause is dropped and the saved shortcuts work again.
var INPUT_LISTEN_IDLE_MS=300000, inputSeenAt=Date.now();
// A saved interception that cannot be restored (the remote is not there, the helper never connects) was tried every 5 s for
// ever: a read of the input devices each time, and a dotnet helper started each time the remote was found. After a minute of
// failed tries it is tried every 30 s. Anything that can change the answer goes back to the 5 s pace at once: the root agent
// connecting, a request to /input, a saved Remapper, Vetro UI's keys changing, a success.
var INPUT_RETRY_FAST=12, INPUT_RETRY_SLOW_MS=30000, inputFailures=0, inputRetryAt=0, INPUT_HOTPLUG_MS=30000, INPUT_RETURN_MS=120000, inputInventory={at:0,nodes:[],lostAt:0};
function inputRetryReset(){inputFailures=0;inputRetryAt=0;}
function inputRetryFailed(){if(++inputFailures>=INPUT_RETRY_FAST)inputRetryAt=Date.now()+INPUT_RETRY_SLOW_MS;}
function stopHelpers(){extraInputs.forEach(function(b){b.stop();});extraInputs=[];physical.stop();}
function pauseInputFault(message){inputError=message;inputFaultUntil=Date.now()+INPUT_FAULT_PAUSE_MS;stopHelpers();}
var inputLifecycleActive=true, inputGeneration=0;
function startInputLifecycle(){inputLifecycleActive=true;}
function stopInputLifecycle(){inputLifecycleActive=false;stopInput('lifecycle');if(keyObserver)keyObserver.stop();}
if(typeof module!=='undefined'){
    module.exports.onStart=startInputLifecycle;module.exports.onRequest=startInputLifecycle;
    module.exports.onStop=stopInputLifecycle;module.exports.onExit=stopInputLifecycle;
}
function inputPreference(){var p=remapStore.input;return p&&p.enabled===true&&typeof p.device==='string'?p:{enabled:false};}
// The interception holds every remote: saved as all:true, with one of the remotes in device and node as well. An older Vetro
// restores the one remote saved by name (0.7.5 and earlier), so after a Go back it still holds a remote: with the name "all", which
// the 0.7.6 test builds saved, it found none ("Saved physical remote is unavailable") and the volume bar went back to Samsung's.
// The remote named: the one chosen before, if it is still held; else the first Bluetooth one (the Smart Control); else the first.
function holdsEvery(p){return !!p&&(p.all===true||p.device==='all');}
function everyRemote(devices,previous,auto){
    var before=previous&&typeof previous.device==='string'&&previous.device!=='all'?devices.filter(function(d){return d.name===previous.device;}):[];
    var named=before.find(function(d){return d.node===previous.node;})||before[0]||devices.find(function(d){return d.bus==='0005';})||devices[0];
    var p={enabled:true,all:true,device:named.name,node:named.node};if(auto)p.auto=true;return p;
}
function saveInputPreference(preference){
    var previous=remapStore.input;remapStore.input=preference;
    if(!saveRemap()){remapStore.input=previous;throw new Error('Remote setting could not be saved to disk');}
}
function inputTokens(){return volumeKeys.withTokens(remapStore.rules.filter(function(r){return r.enabled&&r.trigger.type==='physical';}).map(function(r){return r.trigger.value;}),keyFlags());}
// Every selectable remote node. Several interfaces can share a name; duplicatePress keeps one press from running twice.
// An IR receiver whose key map is empty (sdp-mcirb as rc-empty) never reports a key, so it gets no helper. A node that also moves a
// pointer (physical-input.js blockHasPointer: EV_ABS, or EV_REL with a mouse handler) is left to the TV while a node without a pointer can be held instead: the helper's copy
// has keys only, so its pointer and scroll would stop. On a TV whose remote nodes ALL move a pointer there is nothing to hold but them
// (The Frame LS03B on 1720.7: its three remote nodes each report EV_REL or EV_ABS), and holding nothing at all is worse: the interception
// starts no helper, the TV screen says "Remote not found", and the 5 s restore reads the device list forever (32 failed tries in an hour
// in one report) without anything ever changing. Such nodes are held after all, so a remote-only node is still preferred wherever one
// exists; the pointer of a node taken this way is what the helper's keys-only copy cannot forward.
function emptyKeymap(d){
    try{return RC_EMPTY_RE.test(fs.readFileSync('/sys/class/input/'+d.node.split('/').pop()+'/device/device/uevent','utf8'));}
    catch(e){return false;}
}
function selectableRemotes(list){
    var all=(list||[]).filter(function(d){return d.selectable&&!emptyKeymap(d);});
    var keyOnly=all.filter(function(d){return !d.pointer;});
    return keyOnly.length?keyOnly:all;
}
// The remotes the interception is to hold, from a device list just read: their nodes are remembered for restoreInput's 30 s round,
// and when one held before is no longer listed (a Bluetooth remote that dropped), when that was seen.
function filterRemotes(list){
    var devices=selectableRemotes(list),nodes=devices.map(function(d){return d.node;}),now=Date.now();
    var lost=inputInventory.nodes.some(function(n){return nodes.indexOf(n)<0;});
    inputInventory={at:now,nodes:nodes,lostAt:lost?now:inputInventory.lostAt};return devices;
}
// Starts a filter helper for each listed remote, reusing helpers that are not connected. Every start begins synchronously, so a
// later stopInput() cancels it through the bridge generation; a start issued after a stop would launch a helper nobody tracks.
// Connected helpers keep running, and a failed remote does not stop the others. Helpers left idle belong to remotes that are
// gone, so they are retired with their last error.
function fillFilter(devices,tokens,list){
    // The bar overrides saved shortcuts on all three keys. With the bar off, shortcuts must still block them.
    var state=dock.readState();
    var hdmiVolume=!!(state.enabled||state.customApp)&&dockModule.Dock.receiverActive(state);
    var idle=filterHelpers().filter(function(b){return !b.status().policy.connected;});
    var started=devices.map(function(d){
        var b=idle.shift();
        if(!b){b=newHelper();extraInputs.push(b);}
        return b.start(d.node,'filter',tokens,list,hdmiVolume).catch(function(e){return {error:e.message};});
    });
    idle.forEach(function(b){b.retire();});
    extraInputs=extraInputs.filter(function(b){return idle.indexOf(b)<0;});
    // A start can fail before its helper runs (the remote vanished from the list): that reason is not in the bridge's status.
    return Promise.all(started).then(function(results){
        var s=inputSnapshot(),errors=s.error?s.error.split('; '):[];
        results.forEach(function(r){if(r&&r.error&&!r.policy&&errors.indexOf(r.error)<0)errors.push(r.error);});
        s.error=errors.join('; ')||null;return s;
    });
}
var vetroUi=require('./vetro-ui.js'),vetroUiInputProblem=null;
// Vetro UI's keys need the remote interception. It is switched on here only when one of its parts is switched on (or the launcher
// that draws them comes on), never by the 5 s restore loop: a user who turns the interception off keeps it off. Like the
// Remapper's switch it holds every remote (fillFilter). When the parts go off again, an interception Vetro UI started itself
// is turned off, unless shortcuts of the user's own still need it.
function vetroUiInput(){
    inputRetryReset();
    var flags=keyFlags(),wants=flags.volume||flags.pad,pref=remapStore.input||{};
    if(!wants){
        vetroUiInputProblem=null;
        var own=remapStore.rules.some(function(r){return r.enabled&&r.trigger.type==='physical';});
        if(pref.enabled&&pref.auto&&!own){try{saveInputPreference({enabled:false});}catch(e){}stopInput('auto-off');}
        return Promise.resolve(false);
    }
    if(inputPreference().enabled)return Promise.resolve(true);
    if(!inputLifecycleActive||inputPaused||!platform.status().agent.connected){vetroUiInputProblem='The remote interception could not be turned on now (the TV is not connected, or the Remapper is listening). Turn it on in the Remapper.';return Promise.resolve(false);}
    var generation,devices;
    return physical.inventory().then(function(list){
        devices=filterRemotes(list);
        if(!devices.length)throw new Error('No remote was found to listen to.');
        var still=keyFlags();if(!still.volume&&!still.pad)return null;   // switched off again while the remotes were being listed
        stopInput('vetro-ui');generation=inputGeneration;
        return fillFilter(devices,inputTokens(),list);
    }).then(function(s){
        if(!s)return false;
        if(generation!==inputGeneration)throw new Error('Replaced by a newer input request');
        if(!s.policy.connected)throw new Error(s.error||'Input helpers unavailable');
        saveInputPreference(everyRemote(devices,remapStore.input,true));
        inputPaused=false;vetroUiInputProblem=null;inputError=s.error;return true;
    }).catch(function(e){vetroUiInputProblem=e.message;return false;});
}
function restoreInput(){
    if(!serviceOwner)return;    // a second copy of the service never touches the remote (see becomeOwner)
    if(inputPaused&&Date.now()-inputSeenAt>INPUT_LISTEN_IDLE_MS){stopInput('listen-idle');inputPaused=false;}
    var preference=inputPreference(),generation=inputGeneration;
    // With every helper up, the inventory read still finds a remote added after boot and retires helpers whose remote has gone.
    // A choice of one remote saved by an earlier version is restored as every remote.
    if(!inputLifecycleActive||!preference.enabled||inputPaused||Date.now()<inputFaultUntil||Date.now()<inputRetryAt||inputRestoring||!platform.status().agent.connected||!inputTokens().length)return;
    var live=filterHelpers().map(function(b){var p=b.status().policy;return p.connected&&p.node;}).filter(Boolean);
    // Every remote of the last device read is held: the list is read again every 30 s, for a remote paired since, not on every 5 s
    // round (the root agent runs one command at a time). A helper that ended leaves its node unheld and is replaced at once. For two
    // minutes after a remote left the list it is read every round: a Bluetooth remote that dropped comes back on a new node.
    var now=Date.now(),settled=inputInventory.at&&now-inputInventory.at<INPUT_HOTPLUG_MS&&(!inputInventory.lostAt||now-inputInventory.lostAt>=INPUT_RETURN_MS);
    if(live.length&&settled&&inputInventory.nodes.every(function(n){return live.indexOf(n)>=0;}))return;
    inputRestoring=true;
    physical.inventory().then(function(list){
        if(!inputLifecycleActive||generation!==inputGeneration||inputPaused||Date.now()<inputFaultUntil||inputPreference()!==preference)return;
        var devices=filterRemotes(list);
        if(!devices.length)throw new Error('No physical remote devices found');
        // Saved as the remote "all" by a 0.7.6 test build: written again with a remote an older Vetro can find (everyRemote).
        if(preference.device==='all'){try{saveInputPreference(everyRemote(devices,null,preference.auto));}catch(e){}}
        var missing=devices.filter(function(d){return live.indexOf(d.node)<0;});
        if(missing.length)inputNote('restore');
        return fillFilter(missing,inputTokens(),list);
    }).then(function(s){
        if(!s||generation!==inputGeneration)return;
        if(!s.policy.connected)throw new Error(s.error||'Input helpers unavailable');
        // A remote that failed while others connected is tried again on the same backoff as a full failure.
        inputError=s.error;if(s.error)inputRetryFailed();else inputRetryReset();
    }).catch(function(e){inputNote('failed',e.message);if(generation===inputGeneration){inputError=e.message;inputRetryFailed();}}).finally(function(){if(generation===inputGeneration)inputRestoring=false;});
}
function stopInput(why){inputNote('stop',why||'other');volumeRepeat.stop();pressGestures.cancel();++inputGeneration;inputRestoring=false;pressEchoes={};inputObservers.forEach(function(b){b.stop();});inputObservers=[];stopHelpers();}
// MQTT key events (mqtt-bridge.js publishKey) without the interception: a listen-only helper that never grabs the remote, so keys keep
// working as before. While the interception holds the remote (EVIOCGRAB) this reader gets nothing and the interception's events are
// published instead (above), so a press is sent once. The remote: the Remapper's saved one, else the only remote found.
var keyObserver=null,keyObserverBusy=false,keyObserverRetryAt=0;
function restoreKeyEvents(){
    if(!serviceOwner||keyObserverBusy)return;
    var on=inputLifecycleActive&&require('./mqtt-bridge.js').keyEventsOn(bridge.config)&&platform.status().agent.connected;
    var running=!!keyObserver&&keyObserver.status().policy.mode!=='off';
    if(!on){if(running)keyObserver.stop();return;}
    if(running||Date.now()<keyObserverRetryAt)return;
    keyObserverBusy=true;
    if(!keyObserver)keyObserver=new PhysicalInput(agentExecute,function(event){if(inputLifecycleActive){try{bridge.publishKey(event);}catch(e){}}});
    keyObserver.inventory().then(function(list){
        var pref=inputPreference(),every=pref.enabled&&holdsEvery(pref),candidates=list.filter(function(d){return d.selectable;});
        var device=candidates.find(function(d){return pref.enabled&&!every&&d.node===pref.node;})||(candidates.length===1?candidates[0]:null);
        // Every remote intercepted: the helpers publish the keys themselves (handlePhysicalEvent), and there is no one remote to watch.
        if(!device&&every){keyObserverRetryAt=Date.now()+30000;return null;}
        if(!device)throw new Error(candidates.length?'more than one remote found: choose yours in the Remapper and turn the interception on':'no remote found');
        return keyObserver.start(device.node,'observe',[],list);
    // ponytail: fixed 30 s wait after a failed start; restoreInput's fast/slow backoff if helpers that never connect show up in reports.
    }).then(function(s){if(s)keyObserverRetryAt=0;},function(e){keyObserverRetryAt=Date.now()+30000;bridge.event('error','Key events: '+e.message);}).finally(function(){keyObserverBusy=false;});
}
function inputSnapshot(){
    // A single helper (listening to one remote, or interception with one remote) reports as before, device and node included.
    if(!inputObservers.length&&!extraInputs.length)return Object.assign({},physical.status(),{preference:inputPreference()});
    var events=[],connected=false,errors=[],mode='off',blocked=[],nodes=[];
    (inputObservers.length?inputObservers:filterHelpers()).forEach(function(b){
        var s=b.status();
        events=events.concat(s.events);
        connected=connected||s.policy.connected;
        if(s.policy.connected&&s.policy.node)nodes.push(s.policy.node);
        if(s.policy.connected&&s.policy.mode)mode=s.policy.mode;
        if(s.policy.blocked&&s.policy.blocked.length)blocked=s.policy.blocked;
        if(s.error)errors.push(s.error);
    });
    events.sort(function(a,b){return a.time_seconds-b.time_seconds||a.time_microseconds-b.time_microseconds;});
    // nodes: the nodes of the connected helpers (what the diagnostics count as held, the Remapper as "every remote (N)").
    return {policy:{mode:inputObservers.length?'observe':connected?mode:'off',device:inputObservers.length?'auto':'all',connected:connected,blocked:blocked,nodes:nodes},
        preference:inputPreference(),events:events.slice(-30),error:errors.join('; ')||null};
}
// A newer request (or a remap save, or switching interception off) has taken over since this one began.
function superseded(){var e=new Error('Replaced by a newer input request');e.superseded=true;return e;}
function handleInput(req,res){
    inputSeenAt=Date.now();inputRetryReset();
    if(req.method==='GET')return physical.inventory().then(function(list){serveJson(res,{devices:list,status:inputSnapshot(),error:inputError});}).catch(function(e){serveJson(res,{devices:[],status:inputSnapshot(),error:e.message});});
    readJsonBody(req,res,function(p){
        if(!inputLifecycleActive)return serveJson(res,{error:'Service input is stopped'},503);
        var tokens=inputTokens();
        inputError=null;inputFaultUntil=0;
        if(p.mode==='off'){try{saveInputPreference({enabled:false});}catch(e){return serveJson(res,{ok:false,error:e.message},503);}inputPaused=false;stopInput('request');return serveJson(res,{ok:true,persisted:true,status:inputSnapshot()});}
        if(p.mode!=='observe'&&p.mode!=='filter')return serveJson(res,{error:'invalid input mode'},400);
        inputPaused=true;inputNote('request',p.mode);
        // Interception holds every remote, whichever device the page had selected.
        if(p.mode==='filter'){
            stopInput('request');var filterGeneration=inputGeneration,devices;
            return physical.inventory().then(function(list){
                if(!inputLifecycleActive)throw new Error('Input request cancelled');
                if(filterGeneration!==inputGeneration)throw superseded();
                devices=filterRemotes(list);
                if(!devices.length)throw new Error('no physical remote devices found');
                return fillFilter(devices,tokens,list);
            }).then(function(s){
                if(!inputLifecycleActive)throw new Error('Input request cancelled');
                if(filterGeneration!==inputGeneration)throw superseded();
                if(!s.policy.connected)throw new Error(s.error||'input helpers unavailable');
                saveInputPreference(everyRemote(devices,remapStore.input,false));
                inputPaused=false;inputError=s.error;
                serveJson(res,{ok:true,persisted:true,status:inputSnapshot()});
            }).catch(function(e){
                if(inputLifecycleActive&&filterGeneration!==inputGeneration)e=superseded();else stopInput('request');
                if(!e.superseded){inputNote('failed',e.message);inputPaused=false;inputError=e.message;}
                serveJson(res,{ok:false,error:e.message},e.superseded?409:503);
            });
        }
        if(p.mode==='observe'&&p.device==='auto'){
            stopInput('request');var observerGeneration=inputGeneration;return physical.inventory().then(function(list){
                if(!inputLifecycleActive)throw new Error('Input request cancelled');
                if(observerGeneration!==inputGeneration)throw superseded();
                var candidates=selectableRemotes(list);
                if(!candidates.length)throw new Error('no physical remote devices found');
                inputObservers=candidates.map(function(){return new PhysicalInput(agentExecute,function(){});});
                return Promise.all(candidates.map(function(d,i){return inputObservers[i].start(d.node,'observe',[]).catch(function(e){return {error:e.message};});}));
            }).then(function(){if(observerGeneration!==inputGeneration)throw superseded();var s=inputSnapshot();if(!s.policy.connected)throw new Error(s.error||'input helpers unavailable');serveJson(res,{ok:true,status:s});})
            .catch(function(e){if(inputLifecycleActive&&observerGeneration!==inputGeneration)e=superseded();else stopInput('request');serveJson(res,{ok:false,error:e.message},e.superseded?409:503);});
        }
        if(p.device==='auto')return serveJson(res,{error:'select the detected node before listening'},400);
        stopInput('request');var requestGeneration=inputGeneration;
        physical.start(p.device,p.mode,tokens).then(function(){
            if(!inputLifecycleActive)throw new Error('Input request cancelled');
            if(requestGeneration!==inputGeneration)throw superseded();
            serveJson(res,{ok:true,persisted:false,status:inputSnapshot()});
        }).catch(function(e){
            // physical.start fails with its own "cancelled" error when a newer request stopped it: that is the same case.
            if(inputLifecycleActive&&requestGeneration!==inputGeneration)e=superseded();else physical.stop();
            // A failed "Intercept" or listen left the restore loop paused (no error, nothing tried) until the Remapper had been closed for 5
            // minutes: the saved choice, if there is one, is tried again by the 5 s loop, and the reason is kept for the diagnostics.
            if(!e.superseded){inputNote('failed',e.message);inputPaused=false;}
            serveJson(res,{ok:false,error:e.message},e.superseded?409:503);
        });
    });
}
function handleRemapRun(req,res){readJsonBody(req,res,function(p){
    if(typeof p.type!=='string'||typeof p.value!=='string')return serveJson(res,{error:'type and value required'},400);
    // A Double press or a Hold is a way of pressing a key of the remote, not something to run from here.
    if(remapGestures.TYPES.indexOf(p.type)>=0)return serveJson(res,{error:'a Double press or a Hold runs only from the remote'},400);
    guardedActions(remap.matches(remapStore.rules,p.type,p.value,p.payload)).then(function(a){return runActions(a);}).then(function(r){serveJson(res,r);}).catch(function(e){serveJson(res,{ok:false,error:e.message},503);});
});}

// POST /screen/control: one tile of the TV screen. The sign-in gate has already decided who may get here (the TV app itself,
// or a paired browser); this route is not one of the few the TV page may use from an address that is not the TV.
function handleScreenControl(req, res) {
    readJsonBody(req, res, function (p) {
        screenControls().act(p).then(function (d) { serveJson(res, d); }, function (e) {
            serveJson(res, {ok: false, error: e.message}, e.statusCode || 503);
        });
    });
}
var auth = require('./auth.js');
// The Vetro app polls /auth/pending and shows the code; open it so the code is on screen.
// A request that comes while the root agent is still connecting (a minute or so after boot) used to lose its launch
// silently and leave the TV without a code. It is tried again every 5 seconds for as long as the code is waiting.
function showPairingCode(attempt) {
    attempt = attempt || 0;
    runActions([{type: 'launch', appId: 'vetrotvapp.app'}]).catch(function () {
        if (attempt >= 20 || !auth.pendingLive()) return;
        var t = setTimeout(function () { if (auth.pendingLive()) showPairingCode(attempt + 1); }, 5000);
        if (t.unref) t.unref();
    });
}
var server = http.createServer(function (req, res) {
    var url = (req.url || '/').split('?')[0];
    res.vetroGzip = GZIP_RE.test(String(req.headers && req.headers['accept-encoding'] || ''));
    // The physmap TPK downloads the standard allowlisted report, authenticated with the secret in its own token file
    // (or by the sign-in gate below, which it cannot pass). Only this one route is open this way, only for a GET,
    // and query flags cannot enable the dashboard's full, component or raw-key options.
    if (url === '/diagnostics/agent') {
        if (req.method !== 'GET') return serveJson(res, {error:'Use GET to download diagnostics'}, 405);
        var bearer = /^Bearer ([A-Za-z0-9+/=]{8,128})$/.exec(String(req.headers && req.headers.authorization || ''));
        if (!bearer || typeof platform.agentSecret !== 'function' || !platform.agentSecret(bearer[1])) return serveJson(res, {error:'agent token required'}, 401);
        return downloadDiagnostics(res, false);
    }
    // A sandboxed plugin page carries no sign-in cookie; its URL holds a session token the plugin host checks.
    if (PLUGIN_SESSION_API_RE.test(url)) return plugins.handle(req, res, url, serveJson, readBody);
    if (auth.gate(req, res, url, {open: platform.status().mode === 'app-only', onPair: function () { showPairingCode(0); }})) return;
    if (url === '/plugins' || url.indexOf('/plugins/') === 0) return plugins.handle(req, res, url, serveJson, readBody);
    if (url === '/settings-file') {
        if (req.method !== 'GET') return serveJson(res, {error:'Use GET to save the settings'}, 405);
        return settingsNow(false).then(function (n) { serveJson(res, settingsBackup.build(n.src)); }, function (e) { serveJson(res, {error:'Settings unreadable: ' + e.message}, 503); });
    }
    if (url === '/settings-file/plan') {
        if (req.method !== 'POST') return serveJson(res, {error:'Use POST with the file'}, 405);
        return readJsonBody(req, res, function (p) {
            var want;
            try { want = settingsBackup.parse(p && p.file); } catch (e) { return serveJson(res, {ok:false, error:e.message}, 400); }
            settingsNow(true).then(function (n) { serveJson(res, settingsBackup.plan(want, n.cur)); }, function (e) { serveJson(res, {ok:false, error:'This TV could not be read: ' + e.message}, 503); });
        }, settingsBackup.MAX_BYTES + 4096);
    }
    if (url === '/diagnostics/download') {
        if (req.method !== 'GET') return serveJson(res, {error:'Use GET to download diagnostics'}, 405);
        // A flag must be a single query parameter, never text inside another value.
        var flags = require('querystring').parse(req.url.slice(url.length + 1));
        if (['components', 'keyhash', 'keyraw', 'full'].some(function (k) { return Array.isArray(flags[k]); }))
            return serveJson(res, {error:'Repeated diagnostic option'}, 400);
        return downloadDiagnostics(res, flags.components === '1', flags.keyhash === '1', flags.keyraw === '1', flags.full === '1');
    }
    // Packaged widget documents use an opaque (null) origin, or on some runtimes a non-web scheme. Allow
    // only its probe/status exchange, including the JSON POST preflight. The sign-in gate already decided
    // who may get here.
    if ((url === '/probe' || url === '/status' || url === '/screen' || url === '/screen/controls' || url === '/screen/control') && req.headers && auth.pageOrigin(req.headers.origin)) {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Vary', 'Origin');
        if (req.method === 'OPTIONS') {
            res.writeHead(204, {'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type'});
            return res.end();
        }
    }
    if (req.method === 'POST') {
        if (url === '/inputs') return handleInputs(req, res);
        if (url === '/input') return handleInput(req,res);
        if (url === '/apps/launch') return handleLaunch(req,res);
        if (url === '/exec') return handleExec(req, res);
        if (url === '/debloat') return handleDebloatAction(req, res);
        if (url === '/dns') return readJsonBody(req,res,function(p){var task=p.action==='observe'?dnsFilter.observe():p.action==='apply'?dnsFilter.apply(p.enabled,p.domains):Promise.reject(Error('Invalid filter action'));task.then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});});
        if (url === '/pairing-mode') return handlePairingMode(req,res);
        if (url === '/sdb-access') return handleSdbAccess(req,res);
        if (url === '/reboot') return handleReboot(req,res);
        if (url === '/wins') return handleWins(req,res);
        if (url === '/performance') return readJsonBody(req,res,function(p){
            var task=Array.isArray(p.keepOpen)?perfMode.setKeepOpen(p.keepOpen):perfMode.apply(p.on);
            task.then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},/already/.test(e.message)?409:400);});
        });
        if (url === '/keep-removed') return handleKeepRemoved(req,res);
        if (url === '/restore') return handleRestore(req,res);
        if (url === '/factory-test') return handleFactoryTest(req,res);
        if (url === '/hbbtv') return readJsonBody(req,res,function(p){hbbtv.change(p.off,p.expected).then(function(d){privacy.cached=null;try{wins.remember('hbbtv',d.off);}catch(e){}serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},409);});});
        if (url === '/tv-language') return handleTvLanguage(req, res);
        if (url === '/dock') return plugins.dispatch('launcher', req, res, 'action', serveJson);
        if (url === '/tuner') return plugins.dispatch('tuner', req, res, 'action', serveJson);
        if (url === '/home-order') return readJsonBody(req,res,function(p){var t=p.action==='restore'?homeOrder.restore():p.action==='clean'?homeCleanup.sweep(agentExecute):homeOrder.write(p.entries);t.then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},409)});});
        if (url === '/tv-menu') return readJsonBody(req,res,function(p){menuSettings.write(p.id,p.value).then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{ok:false,error:e.message},409)});});
        if (url === '/tv-settings') return readJsonBody(req,res,function(p){tvSettings.write(p).then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{ok:false,error:e.message},409)});});
        if (url === '/components/action') return handleComponentAction(req,res);
        if (url === '/quick') return handleQuick(req,res);
        if (url === '/quick/uninstall') return handleQuickUninstall(req,res);
        if (url === '/leftovers') return handleLeftovers(req,res);
        if (url === '/mqtt') return handleMqttConfig(req, res);
        if (url === '/control') return handleControl(req, res);
        if (url === '/install') return handleInstall(req, res);
        if (url === '/update/apply' || url === '/update/check') return handleUpdate(req, res, url === '/update/apply');
        if (url === '/update/rollback') return updater.rollback().then(function (d) { serveJson(res, d); }, function (e) { serveJson(res, {ok: false, error: e.message}, 409); });
        if (url === '/probe') return handleProbe(req, res);
        if (url === '/screen/control') return handleScreenControl(req, res);
        if (url === '/remap') return handleRemap(req, res);
        if (url === '/remap/run') return handleRemapRun(req, res);
        return serveJson(res, { error: 'POST not supported here' }, 405);
    }
    if (url === '/dns') return dnsFilter.status().then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});
    if (url === '/tv-language') return serveJson(res, {language: tvLanguage.read(), choices: tvLanguageModule.CHOICES});
    if (url === '/dock/icon') return plugins.dispatch('launcher', req, res, 'icon', serveJson);
    if (url === '/dock') return plugins.dispatch('launcher', req, res, 'status', serveJson);
    if (url === '/tuner') return plugins.dispatch('tuner', req, res, 'status', serveJson);
    if (url === '/home-order') return homeOrder.read().then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});
    if (url === '/restore') return handleRestore(req,res);
    if (url === '/pairing-mode') return handlePairingMode(req,res);
    if (url === '/sdb-access') return handleSdbAccess(req,res);
    if (url === '/keep-removed') return serveJson(res, keepRemoved.summary());
    // The Disable tab's groups also need Samsung's own "do not start" files of their background services (quick-settings.js MARKERS).
    if (url === '/performance') return perfMode.read().then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},503);});
    if (url === '/wins') return wins.read().then(withExtraWins).then(function(d){return quickSettings.readMarkers(agentExecute).then(function(m){d.markers=m;return d;},function(){d.markers=null;return d;});}).then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});
    if (url === '/icon.png') return serveIcon(res);
    if (I18N_FILE_RE.test(url)) return serveI18n(req, res, url.slice(1));
    if (url === '/factory-test') return handleFactoryTest(req,res);
    if (url === '/hbbtv') return hbbtv.read().then(function(d){serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},503);});
    if (url === '/privacy') return privacy.read().then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});
    if (url === '/tv-menu') { var q=MENU_ID_QUERY_RE.exec(req.url||''), menuId=null; try { if(q)menuId=decodeURIComponent(q[1]); } catch(e) { return serveJson(res,{error:'Invalid menu ID'},400); } return (q?menuSettings.read(menuId):menuSettings.load()).then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)}); }
    if (url === '/monitor') { var scope=SCOPE_QUERY_RE.exec(req.url||'');if(scope&&!MONITOR_SCOPE_RE.test(scope[1]))return serveJson(res,{error:'Unsupported monitor scope'},400);return monitor.snapshot(scope?scope[1]:'full',REFRESH_QUERY_RE.test(req.url)).then(function(d){d.telemetry=readTelemetry();serveJson(res,d);}).catch(function(e){serveJson(res,{error:e.message},503);}); }
    if (url === '/startup') return Promise.all([inventory(false),monitor.startup().catch(function(e){return {error:e.message};})]).then(function(d){serveJson(res,{apps:d[0].apps,services:Array.isArray(d[1])?d[1]:[],serviceError:d[1].error||null});});
    if (url === '/telemetry') return serveJson(res, readTelemetry());
    if (url === '/leftovers') return handleLeftovers(req,res);
    if (url === '/status') return serveJson(res, Object.assign({}, platform.status(), {app: buildInfo, companion: apps.companionStatus(state), rootCommands: commandStats(Date.now()), remoteBridge: bridgeTiming}));
    if (url === '/update') return serveJson(res, updater.status());
    if (url === '/screen/controls') return screenControls().read(auth.tvApp(req) && auth.hostOk(req)).then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});
    if (url === '/screen') return screenSummary().then(function(d){serveJson(res,d)}).catch(function(e){serveJson(res,{error:e.message},503)});
    if (url === '/exec') return handleExecStatus(res);
    if (url === '/debloat') return handleDebloatList(req, res);
    if (url === '/mqtt') return handleMqttConfig(req, res);
    if (url === '/control') return handleControl(req, res);
    if (url === '/inputs') return handleInputs(req, res);
    if (url === '/probe') return handleProbe(req, res);
    if (url === '/input') return handleInput(req,res);
    if (url === '/apps/icon') return handleIcon(req,res);
    if (url === '/apps') return handleApps(req, res);
    if (url === '/quick/uninstall') return handleQuickUninstall(req,res);
    if (url === '/blocklist') return handleBlocklist(req, res);
    if (url === '/tv-settings') return Promise.all([tvSettings.read().catch(function(e){return {items:[],error:e.message}}),dnsFilter.status().catch(function(e){return {error:e.message}}),tvSettings.readNetwork().catch(function(e){return {configurationError:e.message,services:[],interfaces:[],writable:false}})]).then(function(d){serveJson(res,{ts:Date.now(),items:d[0].items,scope:d[0].scope,error:d[0].error||null,network:Object.assign({},d[1],d[2]),device:settings.sanitize(state.settings)});});
    if (url === '/settings') return handleSettings(req, res);
    if (url === '/remap') return handleRemap(req, res);
    if (url === '/' || url === '/index.html') return serveDashboard(req, res);
    serveJson(res, { error: 'not found' }, 404);
});
// An older Vetro that outlived an upgrade (0.3.x) can still hold the port and keep answering with its old version, and
// any other app can hold it too (8099 is where tizen-youtube and TizenTube listen). Without a handler the error ended the
// process and auto-restart brought it back into the same error, forever. Now: if the holder says it is an OLDER Vetro it
// is ended (stale-service.js; nothing else is ever touched); otherwise the service says what is wrong and tries again, so
// it comes up by itself once the port is free.
var LISTEN_RETRY_MS = Number(process.env.VETRO_LISTEN_RETRY_MS) || 15000;
var staleAttempts = 0;
// The MQTT bridge belongs to the copy of the service that answers on the port. A second copy of the same Vetro (it cannot
// listen, and since the retry above it no longer ends) used to connect to the broker too, with the same client id: the two
// took the session from each other every 10 s (#199, #213). The bridge now starts when this copy listens, or when the
// port is held by something that is not a Vetro (then this is the only copy, and MQTT must not wait for the port).
var bridgeStarted = false;
function startBridge() {
    if (bridgeStarted) return;
    bridgeStarted = true;
    bridge.start();
}
// The same goes for everything that acts on the TV: the root agent, the launcher's and the tuner's supervision and the remote
// interception belong to the copy that owns the port. A second copy that ran them too got its own root agent and, worse, ended
// the other copy's remote helper at every 5 s restore (each start ends any other filter helper), so the interception dropped
// every few seconds (an S95F, 2026-11-19). A copy owns the port when it listens, or when the holder answers and is not a Vetro.
var serviceOwner = false;
function becomeOwner() {
    if (serviceOwner) return;
    serviceOwner = true;
    updater.notePid(process.pid);
    startBridge();
    platform.start();
    plugins.start();
}
function startListening() {
    server.listen(PORT, process.env.VETRO_BIND_HOST || '0.0.0.0');
}
server.on('listening', function () {
    console.log('VETRO listening on ' + PORT);
    becomeOwner();
});
server.on('error', function (e) {
    if (e && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) {
        var retry = function () {
            console.error('VETRO cannot listen on port ' + PORT + ' (' + e.code + '): another app holds it. Trying again in ' + Math.round(LISTEN_RETRY_MS / 1000) + ' s. Build with VETRO_PORT=<port> to use another one.');
            setTimeout(startListening, LISTEN_RETRY_MS);
        };
        if (e.code !== 'EADDRINUSE') { becomeOwner(); return retry(); }
        if (staleAttempts >= 3) return retry();
        staleAttempts++;
        require('./stale-service.js').endOlderService(PORT, buildInfo.version, {host: process.env.VETRO_STALE_PROBE_HOST || '127.0.0.1'}).then(function (r) {
            if (r.ended) {
                console.log('VETRO ended the older Vetro ' + r.version + ' (pid ' + r.pid + ') that still held port ' + PORT + (r.forced ? ' (forced)' : ''));
                return setTimeout(startListening, 300);
            }
            if (r.reason === 'not-vetro') becomeOwner();
            else if (r.reason === 'no-answer') console.error('VETRO: nothing answers on port ' + PORT + ' yet; this copy waits and touches nothing on the TV.');
            else console.error('VETRO found Vetro ' + (r.version || '?') + ' on port ' + PORT + ' and did not end it: ' + r.reason + '. This copy stays idle (no root agent, launcher or remote) while the other one answers.');
            retry();
        }).catch(retry);
        return;
    }
    throw e;
});
startListening();

// The remote bridge comes first when the root agent connects (after a boot, and at every wake: the TV stops sdbd at standby,
// which ends the agent and the bridge's helper): restoreInput runs at once, so its device read is the first command in the
// queue, ahead of the launcher's and the tuner's checks (their plugins look at the agent every 2 s), instead of waiting for
// its next 5 s round. The app-only adapter has no onAgent.
if(typeof platform.onAgent==='function')platform.onAgent(function(up){
    inputNote('agent',up?'up':'down');
    try{if(plugins&&typeof plugins.notifyAgent==='function')plugins.notifyAgent(!!up);}catch(e){/* plugin hook never blocks bridge restore */}
    if(!up){bridgeWait=null;return;}
    bridgeWait={agentAt:Date.now(),bridgeMs:null};
    inputRetryReset();
    try{restoreInput();}catch(e){/* the 5 s round tries again */}
});
// platform.start() and plugins.start() run in becomeOwner(), once this copy owns the port.
// The launcher is started again after a boot or a crash while its switch is on: that supervision is the launcher plugin's (plugin-launcher.js).
// Retry after boot and helper disconnects, including late adapter availability.
var inputRestoreTimer=setInterval(function(){restoreInput();restoreKeyEvents();},5000);if(inputRestoreTimer.unref)inputRestoreTimer.unref();

// MQTT bridge: publishes telemetry + Home Assistant discovery when a broker
// is configured (persistent owner config, /tmp fallback). No-op without config.
var mqttLastTrigger=Object.create(null);
// <prefix>/<identity>/channel/set with a number: go to that channel (key-routing.js). Same limits as a rule: queue of 8, one per 500 ms.
function runChannelCommand(m){
 var n=keyRouting.channelNumber(m.payload.toString('utf8')),cmd=n&&keyRouting.channelCommand(n,control.injectCommand);
 if(!cmd){bridge.event('error','Channel command ignored: '+m.payload.toString('utf8').slice(0,40));return;}
 var now=Date.now();if(pendingActions>=8||now-(mqttLastTrigger[m.topic]||0)<500){bridge.event('throttled','Trigger rate limited: '+m.topic);return;}
 mqttLastTrigger[m.topic]=now;pendingActions++;
 actionQueue=actionQueue.then(function(){return agentExecute(cmd,10000);}).then(function(r){if(r.exit_code||r.timed_out)throw new Error(r.stderr||'channel command failed');bridge.event('trigger','Channel '+n);}).catch(function(e){bridge.event('error','Channel command: '+e.message);}).finally(function(){pendingActions--;});
}
// <prefix>/<identity>/backlight/set with a whole number 0-50 (#64): the TV's own Backlight setting (tv-settings.js), read first so the write
// carries the value it replaces, and read back after it. Same limits as the channel command.
function runBacklightCommand(m){
 var text=m.payload.toString('utf8').trim(),item=TVSettingsItems.find(function(x){return x.id==='backlight';});
 var n=/^\d{1,2}$/.test(text)?+text:-1;
 if(n<item.min||n>item.max){bridge.event('error','Brightness command ignored: '+text.slice(0,40));return;}
 var now=Date.now();if(pendingActions>=8||now-(mqttLastTrigger[m.topic]||0)<500){bridge.event('throttled','Trigger rate limited: '+m.topic);return;}
 mqttLastTrigger[m.topic]=now;pendingActions++;
 actionQueue=actionQueue.then(function(){return tvSettings.read();}).then(function(d){
  var row=(d.items||[]).find(function(x){return x.id==='backlight';});
  if(!row||!row.writable||!Number.isInteger(row.value))throw new Error('this TV does not offer the panel brightness');
  if(row.value===n)return null;
  return tvSettings.write({id:'backlight',value:n,expected:row.value});
 }).then(function(){bridge.event('trigger','Panel brightness '+n);}).catch(function(e){bridge.event('error','Brightness command: '+e.message);}).finally(function(){pendingActions--;});
}
var bridge = new MqttBridge(readTelemetry,function(m){
 if(m.topic===bridge.channelCommandTopic()){runChannelCommand(m);return;}
 if(m.topic===bridge.backlightCommandTopic()){runBacklightCommand(m);return;}
 var matched=remap.matches(remapStore.rules,'mqtt',m.topic,m.payload.toString('utf8'));if(!matched.length)return;
 var now=Date.now();if(pendingActions>=8||now-(mqttLastTrigger[m.topic]||0)<500){bridge.event('throttled','Trigger rate limited: '+m.topic);return;}
 mqttLastTrigger[m.topic]=now;pendingActions++;
 actionQueue=actionQueue.then(function(){return guardedActions(matched).then(function(actions){return runActions(actions);});}).then(function(r){bridge.event('trigger','Rule executed: '+m.topic+' · '+r.sent+' action(s)');}).catch(function(e){bridge.event('error','MQTT rule: '+e.message);}).finally(function(){pendingActions--;});
});
bridge.setTopics(remapStore.rules.filter(function(r){return r.enabled&&r.trigger.type==='mqtt'}).map(function(r){return r.trigger.value}));
// bridge.start() is called by startBridge(), once this copy of the service is the one that answers (see the listen handler).
// Self-update (docs/UPDATING.md): a bundle signed with the Vetro release key replaces the package files in place.
// Nothing is checked or downloaded here; the dashboard fetches the bundle in the browser and sends it to /update/apply.
var updater = new Updater({publicKey: require('./update-key.js'), installDir: path.resolve(__dirname, '..'),
    workDir: process.env.VETRO_UPDATE_DIR || '/opt/usr/home/owner/share/vetro-update', buildInfo: buildInfo, execute: agentExecute, dockStopCommand: dock.stopLines() + '\n' + tuner.stopLines(),
    source: process.env.VETRO_UPDATE_SOURCE || 'https://raw.githubusercontent.com/andrearicci93/vetro/updates/'});
// Once the root agent has connected, a freshly updated version restarts the launcher if the update changed its files,
// then tells the watchdog it is up (otherwise the old version comes back). The dock is a separate process: a service
// restart alone leaves it running the old binary.
function restartNativeAfterUpdate() {
    // Each try that fails ends with a kill of the process it started, so a slow first start with the new files must not
    // be tried blindly four times: a part that is found running after a failed try is up, and a try refused because
    // another change is in progress (the supervision restarting the same part) only waits, it does not count.
    function retry(part, run) {
        var tries = 0, waits = 0;
        function again() { return new Promise(function (r) { setTimeout(r, 4000); }).then(attempt); }
        function attempt() {
            return run().then(function () { return 'restarted'; }, function (e) {
                if (/in progress/.test(e && e.message || '') && ++waits <= 30) return again();
                return part.runningNow().then(function (p) { return !!p.running; }, function () { return false; }).then(function (running) {
                    if (running) return 'restarted';
                    if (++tries >= 4) throw e;
                    return again();
                });
            });
        }
        return attempt();
    }
    var launcher = dock.readState(), parts = [];
    if (launcher.enabled || launcher.customApp) parts.push(retry(dock, function () { return dock.restartAfterUpdate(); }));
    if (tuner.readState().enabled) parts.push(retry(tuner, function () { return tuner.restartAfterUpdate(); }));
    return Promise.all(parts).then(function (how) { return how.length ? 'restarted' : 'off'; });
}
var updateConfirmAttempts = 0;
var updateConfirmTimer = setInterval(function () {
    if (++updateConfirmAttempts > 60) { clearInterval(updateConfirmTimer); return; }
    if (!platform.status().agent.connected) return;
    clearInterval(updateConfirmTimer);
    // The TV's own record of Vetro's version (package manager and web app registry) is written once the update has confirmed
    // itself, or at any start: a self-update never installs a package, so those rows would keep the version of the install
    // (TV-Store and Samsung's Apps menu then offered an update that was already there). Skipped while an update is still waiting
    // for its confirmation: the watchdog may put the old files back, and the rows must follow what actually runs.
    updater.finish(restartNativeAfterUpdate).catch(function () { /* the watchdog decides */ }).then(function () {
        if (updater._pendingUpdate()) return null;
        return updater.syncRegistry(require('./registry-version.js'));
    }).catch(function () { /* the rows are tried again at the next start */ });
}, 5000);
if (updateConfirmTimer.unref) updateConfirmTimer.unref();
// Third-party plugins (see docs/plugins.md): loaded from the plugin folder, off until switched on, guarded, safe mode after a failed boot.
// Bundled plugins ship in this package, are on by default, keep running in safe mode and get ctx.vetro (docs/PLUGIN-ARCHITECTURE.md).
// The launcher is the first one; MQTT, the remapper and the rest are still Vetro's own code.
var pluginKeys = require('./plugin-keys.js').create({execute: agentExecute, flags: keyFlags, repeater: volumeKeys.repeater(keyRouteOpts)});
var plugins = new PluginHost({registryKey: require('./plugin-key.js'), developerAllowed: function () { return platform.status().mode !== 'app-only'; }, dir: process.env.VETRO_PLUGIN_DIR || '/opt/usr/home/owner/share/vetro-plugins', execute: agentExecute, keys: pluginKeys,
    registry: process.env.VETRO_PLUGIN_REGISTRY || 'https://raw.githubusercontent.com/andrearicci93/vetro-plugins/catalog/index.json',
    services: {agentConnected: function () { return platform.status().agent.connected; }, json: serveJson, readJson: readJsonBody}});
// A custom tile's actions are a Remapper rule's: the same checks (no factory app) and the same key routing.
dock.packageOf = packageOf;
plugins.register(require('./plugin-launcher.js').definition(dock, {runActions: function (actions) { return runActions(actions); }}));
dock.setShards(plugins);       // plugins that take over an app's launcher tile (manifest "intercepts")
plugins.register(require('./plugin-tuner.js').definition(tuner));
// A plugin's timer or socket callback throws outside every guard the host has. Without this the whole service ended with it
// (and, past the first minute after a boot, came back with the plugin enabled and ended again). Plugin code is stopped and the
// service goes on; an error from anywhere else is printed and ends the process, as it always did.
process.on('uncaughtException', function (e) {
    var handled = false;
    try { handled = plugins.handleCrash(e); } catch (x) { handled = false; }
    if (handled) { try { console.error('plugin stopped after an uncaught error: ' + (e && e.message)); } catch (x) { /* none */ } return; }
    try { console.error(e && e.stack || e); } catch (x) { /* none */ }
    process.exit(1);
});
// A deliberate stop is not a crash: close the boot marker so the next start is not put in safe mode.
// Plugins with an async stop() (e.g. restoring YouTube's DB row) get a short bounded grace window before exit.
var shuttingDown = false;
['SIGTERM', 'SIGINT'].forEach(function (sig) {
    process.on(sig, function () {
        if (shuttingDown) return;
        shuttingDown = true;
        stopInputLifecycle();
        var done = false;
        function leave() { if (!done) { done = true; process.exit(0); } }
        var grace = setTimeout(leave, 4000);
        if (grace.unref) grace.unref();
        var pending;
        try { pending = plugins.stop(); } catch (e) { leave(); return; }
        if (pending && typeof pending.then === 'function') pending.then(leave, leave);
        else leave();
    });
});

// Foreground app for MQTT: read-only, one small status query every 5 seconds,
// only while a broker connection is up. Names come from the stored probe.
var presenceTimer=setInterval(function(){
 if(!bridge.connected)return;
 presence.read().then(function(d){
  var fg=d.foreground;if(fg){var row=apps.normalize(state.apps,state.packages).filter(function(a){return a.appId===fg.appId})[0];fg=Object.assign({name:row&&row.name||fg.appId},fg);}
  bridge.publishPresence(fg);
 }).catch(function(){});
},5000);if(presenceTimer.unref)presenceTimer.unref();

// Native audio/source reads require no foreground UI and never alter the TV.
var tvStateTimer=setInterval(function(){
 if(!bridge.connected)return;
 tvState.read().then(function(d){bridge.publishTvState(d);}).catch(function(){bridge.publishTvState(null);});
},10000);if(tvStateTimer.unref)tvStateTimer.unref();
// Playback: the video decoder's interrupt count, read here every second (/proc/interrupts is world-readable: no root command).
// When the decoder starts or stops, the full read runs at once instead of up to 10 s later. Stops on a TV without a known decoder
// for its chip; waits (no sample) while the first root read has not told the chip yet.
var decoderTimer=setInterval(function(){
 if(!bridge.connected)return;
 var text='';try{text=fs.readFileSync('/proc/interrupts','utf8');}catch(e){}
 var d=tvState.decoder(text);
 if(d===undefined)return;
 if(d===null){clearInterval(decoderTimer);console.log('VETRO playback: no known video decoder in /proc/interrupts, so no playback state');return;}
 if(tvState.sample(d))tvState.read().then(function(d){bridge.publishTvState(d);}).catch(function(){});
},1000);if(decoderTimer.unref)decoderTimer.unref();
var perfTimer=setInterval(function(){perfMode.tick();},perfModule.TICK_MS);if(perfTimer.unref)perfTimer.unref();

// Boot tasks below also wait for the launcher (dock.bootSettled(): off, up, or 60 s after the agent connected): the root agent runs
// one command at a time, so their long commands would otherwise queue in front of the dock's start.
// Restore only an explicitly saved local domain filter once the adapter is ready.
// A TV where the filter was never switched on has no filter folder (Filter.neverUsed: only a missing folder counts, not one the
// service cannot look into): its status read (a root command of about ten processes) is skipped at every boot.
var dnsRestoreAttempts=0;var dnsRestoreTimer=setInterval(function(){if(++dnsRestoreAttempts>BOOT_RETRIES){clearInterval(dnsRestoreTimer);return}if(typeof dnsFilter.neverUsed==='function'&&dnsFilter.neverUsed()){clearInterval(dnsRestoreTimer);return}if(platform.status().agent.connected&&dock.bootSettled()){dnsFilter.restore().then(function(s){if(!s.enabled||s.applied)clearInterval(dnsRestoreTimer)}).catch(function(){})}},5000);if(dnsRestoreTimer.unref)dnsRestoreTimer.unref();

// The update lock does not wait for the launcher: the SWU timer and the background updater can start before it.
var lockBootAttempts=0;var lockBootTimer=setInterval(function(){if(++lockBootAttempts>BOOT_RETRIES){clearInterval(lockBootTimer);return}if(platform.status().agent.connected){clearInterval(lockBootTimer);wins.bootLock().catch(function(){})}},5000);if(lockBootTimer.unref)lockBootTimer.unref();
// Quick wins that need a task after every boot (HbbTV's flag lives in /tmp, AmbientApp is started by the firmware
// 15 s after boot). Runs once the adapter is connected; the choice was saved by Vetro when the win was switched on.
var winsBootAttempts=0;var winsBootTimer=setInterval(function(){if(++winsBootAttempts>BOOT_RETRIES){clearInterval(winsBootTimer);return}if(platform.status().agent.connected&&dock.bootSettled()){clearInterval(winsBootTimer);wins.boot(hbbtv).catch(function(){});keyGuides.boot().catch(function(){});tvStoreBoot.tick()}},5000);if(winsBootTimer.unref)winsBootTimer.unref();
// TV-Store's start-at-boot flag is dropped again at every install of TV-Store: looked at again while the switch is on (a read when it is off costs nothing: no TV call).
var tvStoreBootTimer=setInterval(function(){if(platform.status().agent.connected&&dock.bootSettled())tvStoreBoot.tick();},require('./tvstore-onboot.js').CHECK_MS);if(tvStoreBootTimer.unref)tvStoreBootTimer.unref();

// Keep removed apps removed: the source fix is written on every change; this is only the safety net, slow, and only
// while the switch is on. It also runs once when the adapter is up, and once more to take Vetro's ids out if the
// switch was left off with ids still in Samsung's list.
var keepRemovedTimer=setInterval(function(){if(platform.status().agent.connected&&!debloatBusy&&keepRemoved.enabled())keepRemoved.check().catch(function(){});},10*60000);if(keepRemovedTimer.unref)keepRemovedTimer.unref();
var keepRemovedBootAttempts=0;var keepRemovedBootTimer=setInterval(function(){if(++keepRemovedBootAttempts>BOOT_RETRIES){clearInterval(keepRemovedBootTimer);return}if(platform.status().agent.connected&&dock.bootSettled()){clearInterval(keepRemovedBootTimer);keepRemoved.check().catch(function(){});}},5000);if(keepRemovedBootTimer.unref)keepRemovedBootTimer.unref();

// Warm the boot-state cache of the Startup tab (a 12-17 s read on a Q80A, run as a detached job so the root agent is never held up) once
// the TV has settled, so the first visit to the tab already has it. Not in the first five minutes after a boot (the job is a
// systemctl listing of every unit, at the lowest priority but still competing with the TV's own start; a visit to the tab in
// those minutes starts it itself). Then tried for up to 5 minutes until the adapter is connected.
var STARTUP_WARM_AFTER_S=300;
var startupWarmAttempts=0;var startupWarmTimer=setInterval(function(){if(os.uptime()<STARTUP_WARM_AFTER_S)return;if(++startupWarmAttempts>30){clearInterval(startupWarmTimer);return}if(platform.status().agent.connected&&dock.bootSettled()){clearInterval(startupWarmTimer);monitor.startup().catch(function(){});}},10000);if(startupWarmTimer.unref)startupWarmTimer.unref();

// Put the service's own on-boot and auto-restart flags back once the adapter is connected (see ComponentActions.selfStartup).
// The two flags come from Vetro's own row of the registry (one query), not from the whole inventory (three queries and a join).
var selfStartupAttempts=0,selfStartupBusy=false;var selfStartupTimer=setInterval(function(){if(++selfStartupAttempts>BOOT_RETRIES){clearInterval(selfStartupTimer);return}if(selfStartupBusy||!platform.status().agent.connected||!dock.bootSettled())return;selfStartupBusy=true;AppRegistry.one(agentExecute,'vetrotvapp.svc',{user:false}).then(function(row){return ComponentActions.selfStartup(row?[row]:[]).reduce(function(p,cmd){return p.then(function(){return agentExecute(cmd,30000).then(function(r){invalidateInventory();if(r.exit_code||r.timed_out)throw Error(r.stderr||r.stdout||'Startup flag not set')})})},Promise.resolve())}).then(function(){clearInterval(selfStartupTimer)}).catch(function(){}).finally(function(){selfStartupBusy=false})},5000);if(selfStartupTimer.unref)selfStartupTimer.unref();

// Declare allow.bgservice for the service in the registry where the launcher of this firmware asks for it (see service-metadata.js). Same moment as the
// startup flags above: once the root agent is connected; a result of any kind ends it, only a TV that does not answer is tried again.
var serviceMetadataAttempts=0,serviceMetadataBusy=false,serviceMetadataState=null;var serviceMetadataTimer=setInterval(function(){if(++serviceMetadataAttempts>BOOT_RETRIES){clearInterval(serviceMetadataTimer);return}if(serviceMetadataBusy||!platform.status().agent.connected||!dock.bootSettled())return;serviceMetadataBusy=true;ServiceMetadata.apply(agentExecute).then(function(r){serviceMetadataState=r.state;clearInterval(serviceMetadataTimer)}).catch(function(){}).finally(function(){serviceMetadataBusy=false})},5000);if(serviceMetadataTimer.unref)serviceMetadataTimer.unref();
