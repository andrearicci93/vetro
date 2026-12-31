'use strict';
var doubleHome = require('./home-double-press.js');
// Runs the Vetro dock (dock/) on the TV and keeps it running while it is switched on.
//
// The dock is a .NET process that the TV's own `dotnet` runs from this package. It is not a
// Tizen app, so nothing restarts it: the service starts it as root through the agent, checks on
// it now and then, and stops it when the switch goes off. The dock closes Samsung's Home
// (com.samsung.tv.csfs) itself after each Home press, so a dead dock hands the Home key
// straight back to Samsung: the worst case of a crash is the TV as it was before.
//
// State lives in one small file next to the other Vetro settings. In the Vetro launcher mode nothing else on
// the TV is changed: no package is disabled and the default Home is untouched.
//
// The same process also serves the custom launcher mode (the user's own app on the Home key). There it runs
// headless with --home-launch APPID: the Home key opens that app instead of the dock, and the same guard that the
// Vetro launcher uses closes Samsung's Home (and its sidebar and media windows) after each press. Samsung's Home is
// never disabled: on the Q80A the boot script waits for it to start, so a disabled package can keep the TV from
// finishing its boot (verified 2026-11-06). The two modes exclude each other; `customApp` in the state is the
// switch for the second one, `enabled` stays the switch of the first.

var crypto = require('crypto');
var fs = require('fs');
var os = require('os');
var path = require('path');
var catalog = require('./dock-catalog.js');
var atomicFile = require('./atomic-file.js');
var remap = require('./remap.js');
var dotnet = require('./dotnet.js');
// Regular expressions compiled once at module load, not on every call.
var QUOTE_RE = /'/g;
var AUTORUN_VALUE_RE = /value = (\d+)/;
var PROBE_DOCK_RE = /^dock=(\d+)$/m;
var PROBE_HOME_RE = /^home=(\d)$/m;
var PREVIOUS_LOG_RE = /^previous=(.+)$/m;
var TARGET_SYSTEM_RE = /^(?:sys|key|panel):/;
var TARGET_PANEL_RE = /^panel:/;
var TARGET_SOURCE_RE = /^source:/;
var SLUG_RE = /^[a-z0-9_-]{1,40}$/;

var SHARE = '/opt/usr/home/owner/share';
var STATE_FILE = SHARE + '/vetro-dock.json';
var APPS_FILE = SHARE + '/vetro-dock-apps.tsv';
var CUSTOM_APPS_FILE = SHARE + '/vetro-dock-custom.tsv';      // the one-line list of the headless custom mode
var APP_ID_RE = /^[A-Za-z0-9_.-]{1,120}$/;
var RUN_DIR = '/home/owner';                          // the dock's own pid, fifo and log
var PID_FILE = RUN_DIR + '/tvlauncher.pid';
var FIFO = RUN_DIR + '/tvlauncher.fifo';
var LOG_FILE = RUN_DIR + '/tvlauncher.log';
var HOST_FACTS_FILE = '/tmp/vetro-dock-host.txt';
var DLL = 'tvlauncher-dotnet.dll';
var UNIT = 'vetro-dock';                              // the dock's own systemd unit
var HOME_APP = 'com.samsung.tv.csfs';
// 2025 (RSM/CoBA) firmware runs the sidebar and media rows as separate processes that stay on top of the dock
// when only csfs is closed, so the guard and the enable-time kill target all three.
var HOME_KILL = [HOME_APP, 'com.samsung.tv.home.sidebar', 'com.samsung.tv.home.media'];
// Samsung's Home tiles read their previews from this updater (a .NET service started at boot, about 13 MB of real memory). With the dock
// or a custom launcher on Home the tiles are never shown, so it is stopped with them and started again when they go
// off. Measured on a Q80A (2026-11-08): stopped, it stayed off and nothing else noticed.
var PREVIEW_UNIT = 'com.samsung.tv.preview-updater';
var PREVIEW_OFF = 'systemctl stop --no-block ' + PREVIEW_UNIT + '.service >/dev/null 2>&1; app_launcher -k ' + PREVIEW_UNIT + ' >/dev/null 2>&1 || true';
var PREVIEW_ON = 'systemctl start --no-block ' + PREVIEW_UNIT + '.service >/dev/null 2>&1 || true';
var AUTORUN_KEY = 'db/menu/smart_hub/ontvsetting/auto_start';   // Samsung's "Autorun Smart Hub"
var HOME_CODE = 63;                                   // Home on the forwarded remote Vetro creates
var START_WAIT_MS = 15000;
var BOOT_WAIT_MS = 75000;                             // a start in the first minutes after a TV boot is slow
var BOOT_WINDOW_S = 300;
var IDLE_HOME_MS = 600000;                            // close idle Samsung Home after 10 min unused in background
// #41: some TVs start Samsung Home again about 20 s after every close (a 2024 Frame, Tizen 8; a QN90D, Tizen 8). A close after which the
// next check finds Home back in the background doubles the wait before the next close (10, then 20 min); after this many such closes in
// a row Vetro stops closing it, idle or after a wake, until the switch is turned off and on or the service starts again. No new polling.
var IDLE_HOME_RETURNS_MAX = 2;
var HOME_CHECK_INTERVAL_MS = 120000;                  // check Samsung Home background presence at most once per 2 min
var WAKE_HOME_DELAY_MS = 25000;                       // wait 25 s after standby wake so preload settles before one sweep
var WAKE_GAP_MS = 120000;                             // wall-clock gap fallback if tick missed !agentConnected across suspend
var RETRY_FIRST_MS = 30000;
var RETRY_BOOT_MS = 10000;                            // first retry inside the boot window: the TV is still busy, not broken
var BOOT_GATE_MS = 60000;                             // other boot tasks wait for the dock at most this long after the agent connects
var RETRY_MAX_MS = 300000;
// Nothing opens the chosen app but the headless process, so one that keeps failing to start must not leave the Home
// key dead: after this many failed tries (about 12 minutes of back-off) the service turns the mode off and Samsung's
// Home answers the key again. A start the agent could not attempt does not count.
var CUSTOM_MAX_FAILURES = 6;
var APP_CHECK_MS = 60000;                              // the chosen app is looked up about once a minute (by time: the supervision slows down)
var APP_GONE_ROUNDS = 2;                               // and given up on when two lookups in a row say it is gone

function wrap(s) { return 'echo ' + Buffer.from(s).toString('base64') + ' | base64 -d | sh'; }
function q(s) { return "'" + String(s).replace(QUOTE_RE, "'\\''") + "'"; }

// The cheap "is it running" check: the pid file, then the command line of that pid, read with shell builtins only (no
// pipe, no other program), sent as one line without the base64 wrapper, so the root agent starts one shell and nothing
// else (the full probe below starts about ten processes). Same meaning as the probe: the pid is alive AND its command
// line holds our dll. The command line is NUL-separated and bash 3.2 (the TV's sh) keeps only its first field with a
// plain read, so each field is read on its own (read -d ''). A pid that is alive but did not match is reported as
// other=<pid>: the caller then asks the full probe, so a shell that cannot read the fields only costs the full probe.
function runningCheck(pidFile, dll, tag) {
    return 'p=; [ -r ' + pidFile + ' ] && read -r p < ' + pidFile + '; f=; a=; case "$p" in \'\'|*[!0-9]*) p= ;; *) ' +
        '[ -r /proc/$p/cmdline ] && while IFS= read -r -d \'\' a || [ -n "$a" ]; do case "$a" in *' + dll + '*) f=1; break ;; esac; a=; done < /proc/$p/cmdline ;; esac; ' +
        'if [ -n "$f" ]; then echo "' + tag + '=$p"; else echo "' + tag + '="; [ -n "$p" ] && [ -d /proc/$p ] && echo "other=$p"; fi; true';
}
var CHECK_OTHER_RE = /^other=(\d+)$/m;
function parseCheck(out, re) {
    var pid = re.exec(out), other = CHECK_OTHER_RE.exec(out);
    return {running: !!pid, pid: pid ? +pid[1] : null, other: other ? +other[1] : null, cheap: true};
}

// The HDMI tiles of Samsung's Home row always arrive in the row by themselves (0.7.6: no longer a switch; one the user takes out
// stays out, like any tile). Samsung's pictures for HDMI tiles are on unless the user turned them off with the 0.7.6 switch
// (sourceImagesChosen): an older off was the default written into the state, not a choice.
var SOURCE_OPTION_KEYS = ['useSourceImages', 'connectedSourcesOnly', 'hideTvSource'];
function sourceImagesOn(s) { return !(s && s.useSourceImages === false && s.sourceImagesChosen === true); }

function Dock(options) {
    options = options || {};
    this.execute = options.execute;
    this.dir = options.dir || path.join(__dirname, '..', 'native', 'dock');
    this.stateFile = options.stateFile || STATE_FILE;
    this.doubleHomeFile = path.join(RUN_DIR, 'tvlauncher-double-home.tsv');
    this.appsFile = options.appsFile || APPS_FILE;
    this.iconLibrary = options.iconLibrary || null;     // the icon library's base URL, for the dashboard (main.js ICON_LIBRARY)
    // Where the pictures the user uploads for tiles are kept (catalog.picturePath; tests: a temp folder).
    this.pictureDir = options.pictureDir || path.dirname(catalog.PICTURE_PREFIX);
    this.customAppsFile = options.customAppsFile || CUSTOM_APPS_FILE;
    // Custom mode needs two things from the shell: appCheck(appId) -> {ok, label|reason} for the chosen app (rejects
    // when the registry cannot be read now), and home {restore()} to put Samsung's Home back when an earlier build
    // of the mode had disabled it (state flag customHomeDisabled, never set by this version).
    this.home = options.home || null;
    this.appCheck = options.appCheck || null;
    this.shortcutCheck = options.shortcutCheck || null;
    this.onVolumeChange = options.onVolumeChange || null;
    this.onReceiverChange = options.onReceiverChange || null;
    this.port = options.port || null;                         // the service's port (a number or a function), for the launcher's own calls to Vetro
    this.build = options.build || null;                       // this Vetro build: a launcher started by another one is restarted (supervise)
    this.onMotionChange = options.onMotionChange || null;     // Reduce motion changed: the tuner follows the same setting
    this.appCheckedAt = null;     // this.now() of the last lookup of the custom launcher's app
    this.apiAccess = null;        // {appId, packageId} the SMACK rules were written for in this run (allowCustomApi)
    this.goneRounds = 0;
    this.inputsFile = options.inputsFile || path.join(path.dirname(this.appsFile), 'vetro-dock-inputs.tsv');
    this.allAppsFile = options.allAppsFile || path.join(path.dirname(this.appsFile), 'vetro-dock-allapps.tsv');
    // The one-time migration of the two source options reads both lists; it is read once, and only when a state lacks them.
    this.legacySources = null;
    this.stateCache = null;       // the parsed state file and the stat it was read at (readState)
    this.cheapBroken = false;     // the cheap check said "not ours" for a pid the full probe found running: probe in full from then on
    this.changes = 0;             // counts starts and stops: the supervision goes back to its short interval when it moves
    this.sleep = options.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    this.pendingRow = null; this.rowRunning = false; this.rowRetry = null; this.rowReload = false;
    this.relistPending = false; this.relistRetry = null; this.relistTimer = null; this.reloadedAt = null;
    this.relistFollowMs = options.relistFollowMs || 20000;
    this.rowRetryMs = options.rowRetryMs || 1000;
    this.now = options.now || Date.now;
    this.uptime = options.uptime || function () { return os.uptime(); };
    this.busy = false;
    this.failures = 0;
    this.nextTry = 0;
    // Seconds since the TV booted at which this service process began: says whether this run of the service is the one
    // that came up with the TV (boot tasks, closing Samsung's idle Home) or a later restart (an update, a crash).
    this.serviceStart = options.serviceStart !== undefined ? options.serviceStart : Math.round((this.uptime() - process.uptime()) * 10) / 10;
    this.timeline = {serviceStart: this.serviceStart};   // seconds since the TV booted, per step of the first start (see mark())
    this.agentSeenAt = null;     // this.now() when supervise first saw the root agent
    this.upAt = null;            // this.now() when the dock was first seen running
    this.lastError = null;
    this.lastCatalog = null;
    this.refreshPending = false;
    this.refreshing = false;
    this.refreshRetries = 0;
    this.refreshRetryTimer = null;
    this.refreshRetryMs = options.refreshRetryMs || 5000;
    this.shards = null;            // the plugin host, once setShards() has been called
    this.shardTimer = null;
    this.lastShardLaunch = null;
    this.wakeHomePending = false;
    this.wakeSeenAt = null;
    this.lastSuperviseAt = null;
    this.homeCheckedAt = null;
    this.homeIdleSince = null;
    this.idleHomeClosed = false;
    this.idleHomeClears = 0;
    this.idleHomeAt = null;
    this.idleHomeJustClosed = false;   // the last check closed Samsung Home: the next one says whether Samsung started it again at once
    this.idleHomeReturns = 0;          // closes in a row that Samsung undid before the next check (#41)
    this.idleHomeStopped = false;      // given up for this run of the service: Samsung keeps starting its Home again
}

Dock.prototype.installed = function () {
    try { return fs.existsSync(path.join(this.dir, DLL)) && fs.existsSync(path.join(this.dir, 'res', 'glass_tile.png')); }
    catch (e) { return false; }
};

// The launcher's clock above the bar (the dock's --clock): none, 12-hour or 24-hour.
var CLOCKS = ['off', '12', '24'];
var VOLUME_EDGES = ['left', 'right', 'top', 'bottom', 'hidden'];   // where the volume bar sits (the dock's --volume-edge); hidden: the level changes, no bar
// Experimental receiver volume (the dock's --receiver-volume): the bar shows the reported level of a receiver on plain HDMI ARC/eARC. It is an
// opt-in that only means something while the bar itself is on and drawn, so the launcher is started with it only then.
function receiverActive(state) { return !!state && state.receiverVolume === true && state.volumePill === true && state.volumeEdge !== 'hidden'; }
// Experimental Bluetooth volume (--bluetooth-volume): the same kind of opt-in, independent of the receiver one. Samsung keeps Vol for the
// Bluetooth device; the bar only shows a level the TV reports for one device, so it too needs the bar on and drawn.
function bluetoothActive(state) { return !!state && state.bluetoothVolume === true && state.volumePill === true && state.volumeEdge !== 'hidden'; }
// Experimental optical volume (--optical-volume): the same kind of opt-in, independent of the other two. Samsung keeps Vol and Mute for the
// plain optical output; the bar only shows a level the TV reports (or a + or - for a command it detects), so it too needs the bar on and drawn.
function opticalActive(state) { return !!state && state.opticalVolume === true && state.volumePill === true && state.volumeEdge !== 'hidden'; }
// Which of the three start arguments a state gives: a running launcher is restarted only when this changes.
function volumeArgs(state) { return (receiverActive(state) ? ' --receiver-volume' : '') + (bluetoothActive(state) ? ' --bluetooth-volume' : '') + (opticalActive(state) ? ' --optical-volume' : ''); }
// The Control center's cards (Down on the apps row), in the order they stand on screen; at most four (3 visible at once, scrollable).
var CARDS = ['tasks', 'audio', 'picture', 'sleep'], MAX_CARDS = 4;
// A Shard (plugin) can add one card (manifest "controlCenter"): it is named "shard:<plugin id>". A saved list keeps such a name even while
// its Shard is off or gone, so the choice comes back with the Shard; what the launcher is started with (cardsArg) only has the running ones.
var SHARD_CARD_RE = /^shard:([a-z][a-z0-9-]{1,31})$/;
function cleanCards(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (c) { if ((CARDS.indexOf(c) >= 0 || (typeof c === 'string' && SHARD_CARD_RE.test(c))) && out.indexOf(c) < 0 && out.length < MAX_CARDS) out.push(c); });
    return out;
}
// A card's label on the launcher's command line: every byte outside [A-Za-z0-9.-] as =HH (UTF-8), so it needs no quoting in a shell and
// no % for systemd. The launcher decodes it (ControlCenter.Parse).
function hexLabel(text) {
    var bytes = Buffer.from(String(text), 'utf8'), out = '';
    for (var i = 0; i < bytes.length; i++) {
        var b = bytes[i];
        out += (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 46 || b === 45 ? String.fromCharCode(b) : '=' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
    }
    return out;
}
// The user's own row: Vetro's order of the tiles and the ones taken out of it, by row key (dock-catalog ROW_KEY), plus
// custom names. Samsung's own Home row is never written; it stays the base the user's row is laid over.
var MAX_ROW = 40;
function cleanRow(r) {
    if (!r || typeof r !== 'object') return null;
    function keys(list) { var out = []; (Array.isArray(list) ? list : []).forEach(function (k) { if (typeof k === 'string' && catalog.ROW_KEY.test(k) && out.indexOf(k) < 0 && out.length < 120) out.push(k); }); return out; }
    var labels = {};
    if (r.labels && typeof r.labels === 'object') Object.keys(r.labels).forEach(function (k) { if (catalog.ROW_KEY.test(k) && typeof r.labels[k] === 'string') labels[k] = catalog.cleanLabel(r.labels[k], ''); });
    return {order: keys(r.order).slice(0, MAX_ROW), hidden: keys(r.hidden), labels: labels};
}
// Custom tiles: {id, label, actions, icon}. The actions are the Remapper's (remap.validateAction: a key such as KEY_HDMI1, an app to open,
// an MQTT message) and run in the service when the tile is pressed. Its picture is the one of its row key tile:<id> (looks, below).
var MAX_TILES = 20, MAX_TILE_ACTIONS = 5;
var PICTURE_MAX_BYTES = 512 * 1024, PICTURE_MIN_SIDE = 32, PICTURE_MAX_SIDE = 1024, MAX_LOOKS = 60;
// A picture chosen from the icon library remembers which icon it is (pack/id) and that icon's sha256, so the dashboard can offer the
// icon again when the library's copy changes. An upload of the user's own forgets both.
var LIBRARY_REF = /^([a-z0-9][a-z0-9-]{0,39}\/)?[a-z0-9][a-z0-9-]{0,39}$/, LIBRARY_SHA = /^[0-9a-f]{64}$/;
function libraryOf(v) { return v && typeof v.library === 'string' && LIBRARY_REF.test(v.library) && typeof v.librarySha === 'string' && LIBRARY_SHA.test(v.librarySha) ? {library: v.library, librarySha: v.librarySha} : null; }
var PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// A tile runs only what its editor offers: a key, an app, an MQTT message. The Remapper's other actions (Do nothing, Turn off screen, a
// condition) answer a key press and mean nothing on a tile.
var TILE_ACTION_TYPES = ['key', 'launch', 'mqtt'];
function validateTileAction(a) {
    var v = remap.validateAction(a);
    if (TILE_ACTION_TYPES.indexOf(v.type) < 0) throw new Error('A tile cannot use the action ' + v.type);
    return v;
}
function cleanTile(t) {
    if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !catalog.TILE_ID.test(t.id)) return null;
    var label = catalog.cleanLabel(t.label, ''), actions = [];
    (Array.isArray(t.actions) ? t.actions : []).forEach(function (a) {
        if (actions.length >= MAX_TILE_ACTIONS) return;
        try { actions.push(validateTileAction(a)); } catch (e) { /* a saved action this build does not know is left out */ }
    });
    return label && actions.length ? {id: t.id, label: label, actions: actions} : null;
}
function cleanTiles(list) {
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function (t) { var c = cleanTile(t); if (c && !seen[c.id] && out.length < MAX_TILES) { seen[c.id] = true; out.push(c); } });
    return out;
}
// A new tile's id: its name as a slug, numbered when another tile has it. It never changes afterwards, so a rename keeps the tile's place in the row.
function newTileId(label, tiles) {
    var base = catalog.slugify(label).slice(0, 20), id = base, n = 2;
    while (tiles.some(function (t) { return t.id === id; })) id = base + '-' + n++;
    return id;
}
// A PNG the launcher can draw: the file's own signature and its IHDR size, read here so a wrong file is refused at upload, not on the TV.
function checkPicture(png) {
    if (!Buffer.isBuffer(png) || png.length < 33 || !png.slice(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('The picture must be a PNG file');
    if (png.length > PICTURE_MAX_BYTES) throw new Error('The picture must be at most ' + (PICTURE_MAX_BYTES / 1024) + ' KB');
    var w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    if (w < PICTURE_MIN_SIDE || h < PICTURE_MIN_SIDE || w > PICTURE_MAX_SIDE || h > PICTURE_MAX_SIDE) throw new Error('The picture must be between ' + PICTURE_MIN_SIDE + ' and ' + PICTURE_MAX_SIDE + ' pixels on each side');
}
// The name and picture the user gave a tile of the row, by row key (app:, live:, source:, tile:): {name} and/or {picture: <12 hex, the
// file's hash>}, with {library, librarySha} for a picture from the icon library. Kept apart from the row, so Use Samsung's row again keeps them. A custom tile's name is its own (saveTile).
function cleanLooks(o) {
    var out = {}, n = 0;
    if (!o || typeof o !== 'object') return out;
    Object.keys(o).forEach(function (k) {
        var v = o[k], look = {};
        if (n >= MAX_LOOKS || !catalog.ROW_KEY.test(k) || !v || typeof v !== 'object') return;
        var name = k.indexOf('tile:') === 0 ? '' : catalog.cleanLabel(v.name, '');
        if (name) look.name = name;
        if (typeof v.picture === 'string' && catalog.PICTURE_HASH.test(v.picture) && catalog.iconPathOk(catalog.picturePath(k, v.picture))) look.picture = v.picture;
        var lib = look.picture && libraryOf(v);
        if (lib) { look.library = lib.library; look.librarySha = lib.librarySha; }
        if (look.name || look.picture) { out[k] = look; n++; }
    });
    return out;
}
// Before the Control center there was one switch, the Task manager: it reads as that card alone.
// The row the user left (keys in order) over Samsung's row: their order, and every Samsung tile they left out as taken out.
// A tile they put back is no longer taken out; custom names stay.
// Row keys, each once, at most 120: the apps hidden from All apps.
function cleanKeys(list) { var out = []; (Array.isArray(list) ? list : []).forEach(function (k) { if (typeof k === 'string' && catalog.ROW_KEY.test(k) && out.indexOf(k) < 0 && out.length < 120) out.push(k); }); return out; }
function rowAfter(before, list, samsungKeys) {
    var hidden = (before && before.hidden || []).filter(function (k) { return list.indexOf(k) < 0; });
    samsungKeys.forEach(function (k) { if (k && list.indexOf(k) < 0 && hidden.indexOf(k) < 0) hidden.push(k); });
    return cleanRow({order: list, hidden: hidden, labels: before && before.labels || {}});
}
function stateCards(s) { return s && Array.isArray(s.cards) ? cleanCards(s.cards) : (s && s.taskManager === true ? ['tasks'] : []); }

// Read on every remote key the bridge forwards (volume, 123) and by most routes, so the parsed file is kept and read again
// only when the file changed: a write through writeState drops it, and a write by anyone else changes the file's inode
// (atomic writes rename a new file), its size or its modification time. A missing file is read again each time.
Dock.prototype.readStateFile = function () {
    var st = fs.statSync(this.stateFile);
    var key = st.ino + ':' + st.size + ':' + (st.mtimeMs !== undefined ? st.mtimeMs : +st.mtime);
    if (this.stateCache && this.stateCache.key === key) return this.stateCache.value;
    var value = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    this.stateCache = {key: key, value: value};
    return value;
};


Dock.prototype.readState = function () {
    try {
        var s = this.readStateFile();
        var doublePress; try { doublePress = doubleHome.normalize(s && s.doubleHome); } catch (ignored) { doublePress = doubleHome.normalize(null); }
        return {doubleHome: doublePress, enabled: s && s.enabled === true, since: typeof s.since === 'number' ? s.since : null, fixTizenTube: s && s.fixTizenTube === true,
            noMotion: s && s.noMotion === true, nameLabels: s && s.nameLabels === true, showOnWake: !(s && s.showOnWake === false), sourcesPage: !(s && s.sourcesPage === false), controlCenterHint: !(s && s.controlCenterHint === false), clock: s && CLOCKS.indexOf(s.clock) > 0 ? s.clock : 'off', volumePill: s && s.volumePill === true, receiverVolume: s && s.receiverVolume === true, bluetoothVolume: s && s.bluetoothVolume === true, opticalVolume: s && s.opticalVolume === true, volumeEdge: s && VOLUME_EDGES.indexOf(s.volumeEdge) >= 0 ? s.volumeEdge : 'left', appliedVolumeEdge: s && VOLUME_EDGES.indexOf(s.appliedVolumeEdge) >= 0 ? s.appliedVolumeEdge : null, numberPad: s && s.numberPad === true, taskManager: stateCards(s).indexOf('tasks') >= 0, cards: stateCards(s), closeIdleHome: s && typeof s.closeIdleHome === 'boolean' ? s.closeIdleHome : true, row: cleanRow(s && s.row), tiles: cleanTiles(s && s.tiles), looks: cleanLooks(s && s.looks), allAppsHidden: cleanKeys(s && s.allAppsHidden), autorunWas: s && s.autorunWas === 1 ? 1 : null,
            customApp: s && typeof s.customApp === 'string' && APP_ID_RE.test(s.customApp) ? s.customApp : null,
            customPackage: s && typeof s.customPackage === 'string' && SMACK_PKG_RE.test(s.customPackage) ? s.customPackage : null,   // its package id, for allowCustomApi
            customApi: s && s.customApi === true,   // the owner let this app use Vetro's API (setCustomApi); off for every new app
            // the package the rules were last written for, until a revoke is known to have worked (revokeStaleApi retries it)
            customApiGranted: s && typeof s.customApiGranted === 'string' && SMACK_PKG_RE.test(s.customApiGranted) ? s.customApiGranted : null,
            customSince: s && typeof s.customSince === 'number' ? s.customSince : null,
            customHomeDisabled: s && s.customHomeDisabled === true,
            build: s && typeof s.build === 'string' ? s.build : null,
            buildPid: s && typeof s.buildPid === 'number' ? s.buildPid : null,
            dllStamp: s && typeof s.dllStamp === 'string' ? s.dllStamp : null,
            // The --cards the running launcher was started with (null: started by a Vetro that did not note it).
            shownCards: s && typeof s.shownCards === 'string' ? s.shownCards.slice(0, 512) : null,
            // The cards the Control center had when it was last on: switching it off and on again (the TV screen's Vetro UI tile) brings them back.
            lastCards: s && Array.isArray(s.lastCards) ? cleanCards(s.lastCards) : [],
            showHomeSources: true,
            useSourceImages: sourceImagesOn(s), sourceImagesChosen: s && s.sourceImagesChosen === true,
            // Sources lists only the inputs with something plugged in (off: TV and HDMI 1-4 always, as before).
            connectedSourcesOnly: s && s.connectedSourcesOnly === true,
            // Sources leaves out TV (Samsung reports it connected with or without an antenna); the input itself stays usable.
            hideTvSource: s && s.hideTvSource === true,
            // The store pill of All apps: TV-Store when it is installed (the default), or Samsung's store.
            appStore: s && s.appStore === 'samsung' ? 'samsung' : 'tvstore'};
    } catch (e) { return {doubleHome: doubleHome.normalize(null), enabled: false, since: null, fixTizenTube: false, noMotion: false, nameLabels: false, showOnWake: true, sourcesPage: true, controlCenterHint: true, clock: 'off', volumePill: false, receiverVolume: false, bluetoothVolume: false, opticalVolume: false, volumeEdge: 'left', appliedVolumeEdge: null, numberPad: false, taskManager: false, cards: [], closeIdleHome: true, shownCards: null, row: null, tiles: [], looks: {}, allAppsHidden: [], autorunWas: null, customApp: null, customPackage: null, customApi: false, customApiGranted: null, customSince: null, customHomeDisabled: false,
        showHomeSources: true, useSourceImages: true, sourceImagesChosen: false, connectedSourcesOnly: false, hideTvSource: false, appStore: 'tvstore'}; }
};

// Source-option migration must never overwrite an unreadable or malformed existing state.
Dock.prototype.validateSourcePreferenceState = function () {
    try {
        var state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('Invalid launcher state');
    } catch (e) {
        if (e.code !== 'ENOENT') throw new Error('Cannot read launcher preferences: ' + e.message);
    }
};

// Change some fields of the saved state and keep the rest.
Dock.prototype.patchState = function (patch) {
    this.writeState(Object.assign({}, this.readState(), patch));
};

// Samsung's "Autorun Smart Hub" (power-on shows Samsung's Home) would put Samsung's Home in front of
// the launcher at every boot. Turning the launcher on switches it off; the value it had is kept so that
// turning the launcher off puts it back. Only a change made here is ever undone here.
Dock.prototype.readAutorun = function () {
    return this.execute(wrap('vconftool get ' + AUTORUN_KEY + ' 2>&1'), 6000).then(function (r) {
        var m = AUTORUN_VALUE_RE.exec(check(r, 'Autorun read'));
        if (!m) throw new Error('Autorun Smart Hub could not be read');
        return +m[1];
    });
};
Dock.prototype.setAutorun = function (v) {
    var self = this;
    return this.execute(wrap('vconftool set -f -t int ' + AUTORUN_KEY + ' ' + v), 6000).then(function (r) {
        check(r, 'Autorun write');
        return self.readAutorun();
    }).then(function (now) { if (now !== v) throw new Error('Autorun Smart Hub did not change'); });
};
Dock.prototype.turnOffAutorun = function () {
    var self = this;
    return this.readAutorun().then(function (was) {
        if (was !== 1) return null;
        self.patchState({autorunWas: 1});          // remembered before the change, so a failure cannot lose it
        return self.setAutorun(0).then(function () { return 1; });
    });
};
Dock.prototype.restoreAutorun = function () {
    var self = this;
    if (this.readState().autorunWas !== 1) return Promise.resolve();
    return this.readAutorun().then(function (now) {
        return now === 0 ? self.setAutorun(1) : null;     // already on again (the user did it): nothing to put back
    }).then(function () { self.patchState({autorunWas: null}); });
};

// The file also holds `autorunWas`, the only record that Samsung's Autorun Smart Hub was switched off by Vetro: a truncated
// write would lose it and leave that TV setting off for good. Written whole or not at all, and no temporary file is left behind.
Dock.prototype.writeState = function (state) {
    this.stateCache = null;
    try { atomicFile.write(fs, this.stateFile, JSON.stringify(state)); }
    catch (e) { throw new Error('The dock setting could not be saved: ' + e.message); }
};

function check(r, what) {
    if (!r || r.exit_code || r.timed_out) throw new Error((r && (r.stderr || r.stdout)) || what + ' failed');
    return r.stdout || '';
}

// What is running right now. Only the dock's own pid counts, and only if that pid is our dll.
Dock.prototype.probe = function () {
    var script = [
        'p=$(cat ' + PID_FILE + ' 2>/dev/null)',
        'if [ -n "$p" ] && tr "\\0" " " < /proc/$p/cmdline 2>/dev/null | grep -q ' + DLL + '; then echo "dock=$p"; else echo "dock="; fi',
        // Samsung's Home is a .NET app: its process is the TV's dotnet launcher and its name the tail of the app id after "DN_"
        // (DN_sung.tv.csfs on a 2021 TV), so pidof never finds it and the name is not "csfs" alone. Both spellings count.
        // Its media hub and sidebar count too: on 2022 and later TVs the media hub is the Home on screen (#40) and the bigger process.
        'if pidof ' + HOME_KILL.join(' ') + ' >/dev/null 2>&1 || grep -qE "(^|[._])(csfs|home\\.media|home\\.sidebar)$" /proc/[0-9]*/comm 2>/dev/null; then echo "home=1"; else echo "home=0"; fi',
        // No log file yet is normal. Without || true the missing file failed the whole read, and the user saw its raw
        // output, "dock= home=0 log:", as the error (#82).
        'echo "log:"; tail -n 6 ' + LOG_FILE + ' 2>/dev/null || true'
    ].join('\n');
    return this.execute(wrap(script), 8000).then(function (r) {
        var out = check(r, 'Status');
        var pid = PROBE_DOCK_RE.exec(out), home = PROBE_HOME_RE.exec(out);
        return {running: !!pid, pid: pid ? +pid[1] : null, samsungHome: home ? home[1] === '1' : null,
            log: out.split('log:\n')[1] ? out.split('log:\n')[1].trim() : ''};
    });
};

// Only "is it running": {running, pid, other, cheap: true}. See runningCheck().
Dock.prototype.check = function () {
    var self = this;
    return this.execute(runningCheck(PID_FILE, DLL, 'dock') + '; (' + HOME_PICTURE_SCRIPT + ') 2>/dev/null | sed -n "s/^cleared$/homepicture=cleared/p"; true', 6000).then(function (r) {
        var out = check(r, 'Status');
        if (/^homepicture=cleared$/m.test(out)) { self.homePictureClears = (self.homePictureClears || 0) + 1; self.homePictureAt = self.now(); }
        return parseCheck(out, PROBE_DOCK_RE);
    });
};

// What the supervision and the start wait use: the cheap check, and the full probe when the check cannot tell (a live pid
// that did not match). When the full probe then finds that very pid running, the cheap check does not work on this TV and
// the full probe is used from then on.
Dock.prototype.runningNow = function () {
    var self = this;
    if (this.cheapBroken) return this.probe();
    return this.check().then(function (c) {
        self.cheapFails = 0;
        if (c.running || !c.other) return c;
        return self.probe().then(function (p) {
            if (p.running && p.pid === c.other) self.cheapBroken = true;
            return p;
        });
    }, function () {
        // The check itself failed (a shell that refuses the line, a timeout). The full probe answers instead; when it
        // works twice in a row where the check did not, the check is given up for this run of the service.
        return self.probe().then(function (p) {
            self.cheapFails = (self.cheapFails || 0) + 1;
            if (self.cheapFails >= 2) self.cheapBroken = true;
            return p;
        });
    });
};

// The page shows a preview before the launcher has ever been turned on, so the list is read from Samsung's
// Home once (the same read a start does) when there is none yet. Only the page asks for it; a failed read is
// not an error here and the page shows an example row instead.
Dock.prototype.previewList = function () {
    var self = this;
    if (this.entries().length || this.busy) return Promise.resolve();
    if (!this.listing) this.listing = this.writeCatalog().catch(function () {}).then(function () { self.listing = null; });
    return this.listing;
};

Dock.prototype.status = function (options) {
    var self = this;
    if (!(options && options.preview)) return Promise.resolve().then(function () { return self.statusNow(); });
    // The dashboard's read also says where the TV's sound goes, for its note on what Vetro's volume bar can do there.
    return Promise.all([this.previewList(), this.audioOutput()]).then(function (r) { return Promise.resolve(self.statusNow()).then(function (s) { return Object.assign(s, {audioOutput: r[1]}); }); });
};

// Where the TV's sound goes: Samsung's speaker selection (SoundTvOutputRoute: 0 TV speakers, 1 optical, 2 receiver on HDMI...),
// ext_volume (-1 / -2 once Samsung's universal remote, mbr-daemon, has sent an IR Vol+ / Vol- to a soundbar since boot; Ghidra,
// Tizen 9, 2026-11-20) and whether mbr-daemon runs. One root read, kept AUDIO_TTL_MS; null when it cannot be read,
// and never longer than AUDIO_WAIT_MS, so the status never waits on it.
var AUDIO_TTL_MS = 30000, AUDIO_WAIT_MS = 4000;
Dock.prototype.audioOutput = function () {
    var self = this, now = this.now();
    if (this.audioCache && now - this.audioCache.at < AUDIO_TTL_MS) return Promise.resolve(this.audioCache.value);
    if (!this.audioRead) {
        var v = function (k) { return '$(vconftool get ' + k + ' 2>/dev/null | sed -n "s/.*value = \\(.*\\) (.*)$/\\1/p" | head -n 1)'; };
        this.audioRead = Promise.resolve().then(function () {
            if (typeof self.execute !== 'function') return null;
            return self.execute('echo "S|' + v('file/private/sound/feature/SpeakerSelection') + '"; echo "E|' + v('memory/tv-viewer/ext_volume') +
                '"; echo "M|$(pgrep -x mbr-daemon >/dev/null 2>&1 && echo 1 || echo 0)"', 5000).then(function (r) { return parseAudio(r && r.stdout); });
        }).catch(function () { return null; }).then(function (value) {
            self.audioRead = null;
            if (value) self.audioCache = {at: self.now(), value: value};
            return value;
        });
    }
    var read = this.audioRead;
    return new Promise(function (resolve) {
        var t = setTimeout(function () { resolve(null); }, AUDIO_WAIT_MS);
        read.then(function (v) { clearTimeout(t); resolve(v); });
    });
};
function parseAudio(text) {
    var out = {};
    String(text || '').split('\n').forEach(function (l) { var m = /^([SEM])\|(.*)$/.exec(l.trim()); if (m) out[m[1]] = m[2].trim(); });
    var sel = /^-?\d{1,3}$/.test(out.S || '') ? +out.S : null;
    if (sel === null) return null;
    var ext = /^-?\d{1,6}$/.test(out.E || '') ? +out.E : out.E === 'True' || out.E === 'true' ? true : out.E === 'False' || out.E === 'false' ? false : null;
    return {selection: sel, extVolume: ext, mbr: out.M === '1' ? true : out.M === '0' ? false : null};
}

// Boot timeline: seconds since the TV booted at which each step of the first start happened. Kept in memory and shown
// with the status, so one reboot is enough to see where the time goes. Each step is recorded once.
Dock.prototype.up = function () { if (this.upAt === null) { this.upAt = this.now(); this.mark('running'); } };

Dock.prototype.mark = function (step, value) {
    if (this.timeline[step] === undefined) this.timeline[step] = value === undefined ? Math.round(this.uptime() * 10) / 10 : value;
};

// True when other boot tasks may use the (serial) root agent: the launcher is off or already up, or it has had
// BOOT_GATE_MS since the agent connected. Their long commands would otherwise queue in front of the dock's start.
Dock.prototype.bootSettled = function () {
    try {
        var state = this.readState();
        if ((!state.enabled && !state.customApp) || !this.installed()) return true;
        if (this.upAt !== null) return true;
        return this.agentSeenAt !== null && this.now() - this.agentSeenAt > BOOT_GATE_MS;
    } catch (e) { return true; }      // it runs inside timers: never throw, never hold the other boot tasks back by mistake
};

Dock.prototype.statusNow = function () {
    var self = this, state = this.readState();
    var base = {doubleHome: state.doubleHome, installed: this.installed(), enabled: state.enabled, since: state.since, busy: this.busy,
        error: this.lastError, failures: this.failures, homePictureClears: this.homePictureClears || 0, homePictureAgoSeconds: this.homePictureAt ? Math.round((this.now() - this.homePictureAt) / 1000) : null, apps: this.lastCatalog, fixTizenTube: state.fixTizenTube, noMotion: state.noMotion, nameLabels: state.nameLabels, showOnWake: state.showOnWake, sourcesPage: state.sourcesPage, controlCenterHint: state.controlCenterHint, clock: state.clock, volumePill: state.volumePill, receiverVolume: state.receiverVolume, receiverVolumeActive: receiverActive(state), bluetoothVolume: state.bluetoothVolume, bluetoothVolumeActive: bluetoothActive(state), opticalVolume: state.opticalVolume, opticalVolumeActive: opticalActive(state), volumeEdge: state.volumeEdge, numberPad: state.numberPad, taskManager: state.taskManager, cards: this.cardsEffective(state), cardChoices: this.cardChoices(), cardShards: this.cardShards(), cardsPaused: this.cardsPaused(state), maxCards: MAX_CARDS, visibleCards: 3, closeIdleHome: state.closeIdleHome, idleHomeClears: this.idleHomeClears || 0, idleHomeReturns: this.idleHomeReturns || 0, idleHomeStopped: !!this.idleHomeStopped, rowCustomised: !!state.row, showHomeSources: state.showHomeSources, useSourceImages: state.useSourceImages, connectedSourcesOnly: state.connectedSourcesOnly, hideTvSource: state.hideTvSource, appStore: state.appStore, autorunSwitchedOff: state.autorunWas === 1,
        mode: state.customApp ? 'custom' : state.enabled ? 'vetro' : 'off', customApp: state.customApp, customSince: state.customSince,
        customApi: state.customApi, customApiActive: !!(this.apiAccess || state.customApiGranted),
        customHomeDisabled: state.customHomeDisabled,
        tiles: state.tiles, looks: state.looks, maxTiles: MAX_TILES, maxTileActions: MAX_TILE_ACTIONS, lastTilePress: this.lastTilePress || null, lastHomeHandOff: this.lastHomeHandOff || null, iconLibrary: this.iconLibrary,
        entries: this.entries(), inputs: this.inputEntries(), allApps: this.allAppEntries(), allAppsHidden: this.hiddenAppEntries(), lastShardLaunch: this.lastShardLaunch, bootTimeline: this.timeline,
        runningCheck: this.cheapBroken ? 'full' : 'cheap',   // which check the supervision uses (see runningNow)
        // The .NET host the launcher (and the tuner, and the input helpers) run on, and the last control execs the dock made
        // when a start failed: the answer to "the dock did not start" without another round trip (dotnet.js facts).
        host: dotnet.facts(), hostFacts: this.hostFactsLast || null};
    return this.probe().then(function (p) {
        return Object.assign(base, {running: p.running, pid: p.pid, samsungHome: p.samsungHome, log: p.log});
    }).catch(function (e) {
        return Object.assign(base, {running: null, pid: null, samsungHome: null, log: '', probeError: e.message});
    });
};

function servicePort(port) {
    var n = typeof port === 'function' ? port() : port;
    return typeof n === 'number' && n % 1 === 0 && n >= 1024 && n <= 65535 ? n : null;
}

// --- the Control center's cards, with the Shards' ones ---------------------------------------------------------------------------
// {"shard:<id>": label} for the running Shards that have a card.
Dock.prototype.cardShards = function () {
    var out = {};
    if (!this.shards || typeof this.shards.cards !== 'function') return out;
    var list;
    try { list = this.shards.cards() || []; } catch (e) { return out; }
    list.forEach(function (c) { if (c && typeof c.plugin === 'string' && typeof c.label === 'string') out['shard:' + c.plugin] = c.label; });
    return out;
};
// What can be switched on now: the four cards of Vetro and one for each running Shard that has one.
Dock.prototype.cardChoices = function () { return CARDS.concat(Object.keys(this.cardShards())); };
// The saved cards the launcher shows now: a Shard's card only while that Shard runs.
Dock.prototype.cardsEffective = function (state) {
    var shards = this.cardShards();
    return (state || this.readState()).cards.filter(function (c) { return CARDS.indexOf(c) >= 0 || Object.prototype.hasOwnProperty.call(shards, c); });
};
// Saved Shard cards that are not shown now, with the label the Shard gave and why: [{card, label, why}].
Dock.prototype.cardsPaused = function (state) {
    var self = this, shards = this.cardShards();
    return (state || this.readState()).cards.filter(function (c) { return SHARD_CARD_RE.test(c) && !Object.prototype.hasOwnProperty.call(shards, c); }).map(function (c) {
        var id = SHARD_CARD_RE.exec(c)[1], st = null;
        try { st = self.shards && self.shards.status(id); } catch (e) { st = null; }
        return {card: c, label: st && st.controlCenter ? st.controlCenter.label : id, why: !st ? 'The Shard is not installed' : st.state === 'running' ? 'The Shard has no card' : 'The Shard is switched off'};
    });
};
// The value of the launcher's --cards: "tasks,shard:home-assistant:Home=20Assistant" ('' when no card shows).
Dock.prototype.cardsArg = function (state) {
    var shards = this.cardShards();
    return this.cardsEffective(state).map(function (c) { return SHARD_CARD_RE.test(c) ? c + ':' + hexLabel(shards[c]) : c; }).join(',');
};
// True when the launcher that runs was started with the cards it should show now.
Dock.prototype.cardsShown = function () {
    var state = this.readState(), want = this.cardsArg(state);
    return state.shownCards === null ? want.indexOf('shard:') < 0 : state.shownCards === want;
};

// The launch line. Paths are fixed constants or come from this package's own folder, and are quoted.
//
// The dock runs as its own systemd service (a transient unit made by systemd-run), NOT as a child of the
// root agent: the agent lives in sdbd's cgroup, and the TV stops sdbd whenever it goes to standby, which
// kills everything in that cgroup (measured: the dock died at every standby and came back only after the
// agent had been relaunched at wake). In its own unit it survives standby. KillSignal is SIGKILL because the
// dock does not leave on SIGTERM. Restart=on-failure (#335) starts it again after 200 ms when it dies on a signal or exits non-zero, where the
// 60 s supervisor would take up to a minute; a stop from Vetro (systemctl stop) is not a failure, so it stays down, and systemd's own limit
// (5 starts in 10 s) ends a crash loop, which the supervisor then clears with reset-failed. If systemd-run is missing or refuses, the old detached start is used.
Dock.prototype.startScript = function () {
    // No .NET diagnostics IPC socket and thread, and no debugger thread, in the launcher (#278, #403): nothing attaches a debugger on a TV.
    // .NET Core 3.1 (Tizen 6.0 and 6.5) reads only COMPlus_EnableDiagnostics; .NET 6 and 8 (Tizen 9 and 10) read both spellings.
    var env = 'HOME=/home/owner XDG_RUNTIME_DIR=/run WAYLAND_DISPLAY=wayland-0 TVLAUNCHER_ENGINE=egl TVLAUNCHER_DIR=' + RUN_DIR + ' DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0';
    var state = this.readState();
    var run = dotnet.command();
    // Custom mode: headless. The one-line list only gives the process something to load; the window is never shown.
    var args = DLL + ' --apps ' + q(state.customApp ? this.customAppsFile : this.appsFile) + ' --inputs ' + q(this.inputListPath()) +
        (!state.customApp && fs.existsSync(this.allAppsFile) ? ' --all-apps ' + q(this.allAppsFile) : '') +
        // Claim the Home key at the compositor in both Vetro and custom launcher modes (#184), so Samsung's Home no longer
        // flashes or triggers its transition before the dock or custom Home app appears; the guard stays armed as fallback.
        ' --hidden --claim-home' + (state.customApp ? ' --no-premap --no-warmup --home-launch ' + state.customApp : '') +
        // The launcher calls Vetro for a tile a plugin took over and to save the row: on the port this build answers on.
        (servicePort(this.port) ? ' --service-port ' + servicePort(this.port) : '') +
        ' --home-code ' + HOME_CODE + ' --kill-on-home ' + HOME_KILL.join(',') + (state.noMotion && !state.customApp ? ' --no-motion' : '') + (state.clock !== 'off' && !state.customApp ? ' --clock ' + state.clock : '') + (state.nameLabels && !state.customApp ? ' --name-labels' : '') + (state.showOnWake && !state.customApp ? ' --show-on-wake' : '') + (!state.sourcesPage && !state.customApp ? ' --no-sources' : '') + (!state.controlCenterHint && !state.customApp ? ' --no-cards-hint' : '') + ' --volume-edge ' + state.volumeEdge + volumeArgs(state) +
        // The Control center (Down from the apps row) is opt-in: without a card the dock looks and acts as before.
        (!state.customApp && this.cardsArg(state) ? ' --cards ' + this.cardsArg(state) : ' --no-tasks');
    if (!state.customApp && state.doubleHome.enabled) args += state.doubleHome.mode === 'shortcut' ? ' --double-home-shortcut' : ' --double-home-app ' + state.doubleHome.appId;
    args += ' --double-home-settings ' + q(this.doubleHomeFile);
    return [
        this.stopLines(),
        // The log survives upgrades. Remember the final timestamped line after the
        // previous process stops, without deleting its diagnostic history (#478).
        'echo "previous=$(tail -n 1 ' + LOG_FILE + ' 2>/dev/null)"',
        'rm -f ' + FIFO,
        'cd ' + q(this.dir),
        'systemd-run --unit=' + UNIT + ' --collect -p WorkingDirectory=' + q(this.dir) + ' -p KillSignal=SIGKILL -p Nice=-10 -p StandardOutput=null -p StandardError=null -p Restart=on-failure -p RestartSec=200ms ' +
            '/usr/bin/env ' + env + ' ' + run + ' ' + args + ' >/dev/null 2>&1 || ' +
        '{ ' + env + ' nice -n -10 setsid nohup ' + run + ' ' + args + ' </dev/null >/dev/null 2>&1 & }',
        PREVIEW_OFF,
        'echo started'
    ].join('\n');
};

// The dock ignores SIGTERM, so it takes kill -9; only a pid that is really our dll is touched.
// --no-block avoids blocking on Tizen 9 systemd/SMACK D-Bus JobRemoved; poll is-active text so deactivating still waits.
Dock.prototype.stopLines = function () {
    return 'systemctl stop --no-block ' + UNIT + '.service >/dev/null 2>&1; ' +
        'i=0; while [ $i -lt 30 ]; do case "$(systemctl is-active ' + UNIT + '.service 2>/dev/null)" in active|activating|deactivating|reloading) sleep 0.1; i=$((i+1)) ;; *) break ;; esac; done; ' +
        'systemctl reset-failed ' + UNIT + '.service >/dev/null 2>&1 || true; ' +
        'p=$(cat ' + PID_FILE + ' 2>/dev/null || true); if [ -n "$p" ] && tr "\\0" " " < /proc/$p/cmdline 2>/dev/null | grep -q ' + DLL +
        '; then kill -9 $p; sleep 0.3; fi; rm -f ' + PID_FILE + '; ' +
        // SIGKILL skips the shutdown handler. Go back may already have replaced the DLL with an older one.
        // Match only our pending request and keep its marker for startup if the readback fails.
        // Bluetooth and optical request only volume. Keep the existing marker for rollback compatibility.
        'if [ -f /run/vetro-bluetooth-volume.pending ]; then ' +
        "if app_launcher -s org.tizen.volume-app enable volume called_app vetrotvapp.svc >/dev/null 2>&1; then " +
        'sleep 0.3; case "$(vconftool get memory/volume-app/disabled_state 2>/dev/null)" in ' +
        '*"value = 0 ("*|*"value = 1 ("*|*"value = 4 ("*|*"value = 5 ("*) rm -f /run/vetro-bluetooth-volume.pending ;; esac; fi; fi; ' +
        'if [ -f /run/vetro-receiver-volume.pending ]; then ' +
        "if app_launcher -s org.tizen.volume-app enable 'mute|volume' called_app vetrotvapp.svc >/dev/null 2>&1; then " +
        'sleep 0.3; case "$(vconftool get memory/volume-app/disabled_state 2>/dev/null)" in ' +
        '*"value = 0 ("*|*"value = 4 ("*) rm -f /run/vetro-receiver-volume.pending ;; esac; fi; fi';
};

Dock.prototype.writeCatalog = function () {
    var self = this;
    var state = this.readState();
    // Persist defaults/migration before generating lists, so a fresh preview cannot be mistaken for legacy data later.
    try { this.validateSourcePreferenceState(); this.patchState({useSourceImages: state.useSourceImages}); } catch (e) { return Promise.reject(e); }
    return catalog.load(this.execute, this.catalogOptions(state)).then(function (c) {
        self.saveLists(c);
        return c;
    });
};

// What every read of the Home data is built with, from the saved state: one place, so no caller forgets a setting (a row saved from the
// launcher that left the store choice out would put TV-Store back on a TV where the user chose Samsung's store).
Dock.prototype.catalogOptions = function (state, row) {
    return {fixTizenTube: state.fixTizenTube, showHomeSources: state.showHomeSources, useSourceImages: state.useSourceImages, connectedSourcesOnly: state.connectedSourcesOnly, hideTvSource: state.hideTvSource,
        intercepted: this.shards ? this.shards.intercepted() : {}, row: row === undefined ? state.row : row, appStore: state.appStore, tiles: state.tiles, looks: state.looks, allAppsHidden: state.allAppsHidden};
};
// Writes the three lists the launcher reads. Returns true when one of them is not what was there before.
Dock.prototype.saveLists = function (c) {
    var files = [[this.appsFile, c.tsv], [this.inputsFile, c.inputsTsv], [this.allAppsFile, c.allAppsTsv]];
    var changed = files.some(function (f) { try { return fs.readFileSync(f[0], 'utf8') !== f[1]; } catch (e) { return true; } });
    try { files.forEach(function (f) { atomicFile.write(fs, f[0], f[1]); }); }
    catch (e) { throw new Error('The app list could not be saved: ' + e.message); }
    this.lastCatalog = {count: c.count, skipped: c.skipped, at: this.now(), appStore: c.appStore || 'samsung', tvStoreInstalled: !!c.tvStoreInstalled};
    return changed;
};

// The one thing dotnet.js cannot see: why the kernel refuses the host. Three control execs separate "this file"
// from "this directory" (a copy of the system's own dynamic env in /dev/shm), test the loader route, and try the
// same copy on a real filesystem, the only route left where /dev/shm refuses dynamic loading outright, so the
// dashboard names a cause instead of a refusal. Read-only: the copy is removed again and the dock is not started.
Dock.prototype.hostFacts = function () {
    var self = this;
    var script = [
        '{',
        'echo "mounts:"; grep \' /dev/shm \' /proc/mounts 2>/dev/null | head -n 1',
        'echo "loaders:"; ls -l ' + dotnet.loaders.join(' ') + ' 2>&1',
        'cp /usr/bin/env /dev/shm/vetro-facts 2>/dev/null; chmod 755 /dev/shm/vetro-facts 2>/dev/null',
        'd=0; /dev/shm/vetro-facts true 2>/dev/null || d=$?; rm -f /dev/shm/vetro-facts; echo "dyn=$d"',
        'l=0; ' + dotnet.hostLoaderProbe + ' 2>/dev/null || l=$?; echo "ldroute=$l"',
        // The media route: the same signed dynamic binary as dyn, on a real filesystem instead of tmpfs. "none" means
        // no candidate directory is there at all, which is the answer on a TV where the hook never ran.
        'm=none; for f in ' + dotnet.mediaFiles.join(' ') + '; do d=${f%/*}; [ -d "$d" ] || continue; ' +
            'if cp /usr/bin/env "$f" 2>/dev/null && chmod 755 "$f" 2>/dev/null; then m=0; "$f" true 2>/dev/null || m=$?; fi; ' +
            'rm -f "$f"; m="$m@$d"; break; done; echo "media=$m"',
        '} > ' + HOST_FACTS_FILE + ' 2>&1',
        'tail -n 3 ' + HOST_FACTS_FILE
    ].join('\n');
    return this.execute(wrap(script), 8000).then(function (r) {
        if (!r || r.exit_code || r.timed_out) return '';
        var text = String(r.stdout || '').replace(/\s+/g, ' ').trim();
        // The same three answers as numbers, so the diagnostic report can carry them without the text: the exit code of a
        // signed dynamic binary on tmpfs, through its interpreter, and on a real filesystem (with the directory it used).
        var facts = {}, m = /\bdyn=(-?\d{1,3})/.exec(text);
        if (m) facts.dyn = +m[1];
        m = /\bldroute=(-?\d{1,3})/.exec(text);
        if (m) facts.ldroute = +m[1];
        m = /\bmedia=(none|-?\d{1,3})@([A-Za-z0-9_./-]{0,80})/.exec(text);
        if (m) { facts.media = m[1] === 'none' ? null : +m[1]; facts.mediaDir = m[2] === '/opt/usr/media/vprobe' ? 'vprobe' : m[2] === '/opt/usr/home/owner/share' ? 'share' : 'other'; }
        self.hostFactsLast = Object.keys(facts).length ? facts : null;
        return text;
    }, function () { return ''; });
};

// The three control execs answer "does this TV run an unsigned program at all", and on X22UD (T-X22UDDEUC-1722.0,
// Tizen 6.5, 2026-12-21) the answer is no: a signed dynamic binary copied to /dev/shm exits 126 AND the same copy on a
// real filesystem exits 126, so the media fallback cannot rescue the host. When both agree, say that instead of
// leaving a tester with three numbers: the only route on that firmware is a signed package.
Dock.prototype.hostVerdict = function (facts) {
    if (!facts) return '';
    var dir = facts.mediaDir === 'vprobe' ? '/opt/usr/media/vprobe' : facts.mediaDir === 'share' ? '/opt/usr/home/owner/share' : 'a real filesystem';
    if (facts.dyn === 126 && facts.media === 126)
        return 'this TV refuses to run any program Vetro writes to disk (126 on /dev/shm and on ' + dir + '), so the launcher needs a signed package here';
    if (facts.dyn === 126)
        return 'this TV refuses Vetro\'s own .NET host on /dev/shm (126), so the launcher needs a signed package here';
    return '';
};

// Right after a boot the TV is still starting dozens of services, so a start that is slow but
// alive is not a failure: it gets a long wait, and the next supervision tick finds it by its pid.
Dock.prototype.waitRunning = function (previousLine) {
    var self = this, deadline = this.now() + (this.uptime() < BOOT_WINDOW_S ? BOOT_WAIT_MS : START_WAIT_MS);
    // One probe that fails (the agent reconnecting, a probe out of time while the TV is busy) is not the dock failing to
    // start: it counts as "not seen yet". The wait between probes grows (1, 2, 3 s): each probe is a handful of processes
    // on a TV that is already busy starting.
    // Each poll is the cheap check (one shell); the full probe comes last, for its log lines and as the last word.
    var round = 0;
    function full(p) { return p.cheap ? self.probe().catch(function () { return {running: false, log: ''}; }) : Promise.resolve(p); }
    function poll() {
        return self.runningNow().catch(function () { return {running: false, log: ''}; }).then(function (p) {
            if (p.running) return p;
            if (self.now() > deadline) return full(p).then(function (f) {
                if (f.running) return f;
                if (f.log) {
                    var lines = f.log.split('\n'), last = lines.lastIndexOf(previousLine);
                    if (last === lines.length - 1) throw new Error('The dock did not start. No new log lines. Host: ' + dotnet.status());
                    throw new Error('The dock did not start. Last log lines: ' + lines.slice(last + 1).slice(-2).join(' | '));
                }
                return self.hostFacts().then(function (facts) {
                    var verdict = self.hostVerdict(facts);
                    throw new Error('The dock did not start. It wrote no log. Host: ' + dotnet.status() + (facts ? '; ' + facts : '') + (verdict ? ' — ' + verdict : ''));
                });
            });
            return self.sleep(Math.min(3000, 1000 * ++round)).then(poll);
        });
    }
    return this.sleep(1500).then(poll);
};

// `quick` is the start after a boot or a crash: it uses the list saved by the last start, so the
// slow Home read does not sit in front of the dock, and the list is refreshed once the dock is up.
Dock.prototype.launch = function (quick) {
    var self = this, custom = this.readState().customApp, saved = !custom && quick && this.hasSavedApps();
    this.changes++;
    return (custom ? this.writeCustomList(custom) : saved ? Promise.resolve() : this.writeCatalog()).then(function () {
        return dotnet.confirmCli(self.execute);
    }).then(function () {
        // Right after a boot systemd answers slowly, so the start script gets the long wait; a start that still runs
        // out of time is not a failure either (the dock usually comes up from that same attempt): waitRunning() decides.
        self.mark('startIssued');
        var boot = self.uptime() < BOOT_WINDOW_S, t0 = self.now();
        return self.execute(wrap(self.startScript()), boot ? BOOT_WAIT_MS : 10000).then(function (r) {
            self.mark('startCallMs', self.now() - t0);
            return r;
        });
    }).then(function (r) {
        var previous;
        if (r && r.timed_out) self.mark('startTimedOut', true);
        else previous = PREVIOUS_LOG_RE.exec(check(r, 'Start'));
        return self.waitRunning(previous && previous[1].trim());
    }).then(function (p) {
        if (saved) self.refreshPending = true;
        // Which build of Vetro started this process (see supervise): never a reason to fail a start that worked.
        // Kept in memory too: if the state cannot be saved, the launcher must still be restarted only once per run.
        self.startedHere = true;
        if (self.build) { try { self.rememberBuild(p); } catch (e) {} }
        try {
            var st = self.readState(), applied = {appliedVolumeEdge: st.volumeEdge};
            if (!st.customApp) applied.shownCards = self.cardsArg(st);
            self.patchState(applied);
        } catch (e) { /* a state-write failure must not fail a start that worked */ }
        return p;
    });
};

Dock.prototype.dllStamp = function () {
    try { return crypto.createHash('sha1').update(fs.readFileSync(path.join(this.dir, DLL))).digest('hex').slice(0, 12); }
    catch (e) { return null; }
};
// The build that started the launcher, the DLL binary stamp, and the process it started. The pid matters after "go back, then
// update again to the same version"; the DLL stamp catches .wgt reinstalls where the version string stays the same (e.g. 0.7.1).
Dock.prototype.rememberBuild = function (p) {
    var state = this.readState(), pid = p && typeof p.pid === 'number' ? p.pid : null, stamp = this.dllStamp();
    if (state.build !== this.build || state.buildPid !== pid || state.dllStamp !== stamp) {
        this.patchState({build: this.build, buildPid: pid, dllStamp: stamp});
    }
};
// True when the launcher that runs was not started by this build or this DLL binary, or this build is named for another process.
// Never true for a launcher this run of the service started.
Dock.prototype.otherBuild = function (state, p) {
    if (!this.build || this.startedHere) return false;
    var stamp = this.dllStamp();
    return state.build !== this.build
        || (!!stamp && state.dllStamp !== stamp)
        || (!!state.buildPid && !!p && typeof p.pid === 'number' && state.buildPid !== p.pid);
};

// The saved list is rebuilt once the TV has settled: in the first minutes Samsung's Home may still
// be rewriting its own row, and a half-written read must not replace the good list.
// Resolves when the lists are written (or the try failed and a retry is set); it never rejects. The supervision waits for it
// while it holds the launcher (busy), so no other change writes the same lists meanwhile (#250).
var REFRESH_MAX_RETRIES = 5;
Dock.prototype.refreshCatalogLater = function () {
    if (!this.refreshPending || this.refreshing || this.refreshRetryTimer || this.uptime() < BOOT_WINDOW_S) return Promise.resolve();
    this.refreshPending = false;
    this.refreshing = true;
    var self = this;
    // The running launcher is told too: these lists may also hold an app installed meanwhile, and once they are written the launcher's
    // own check (its lists newer than the package database) would not ask for them any more.
    return this.writeCatalog().then(function () {
        self.refreshRetries = 0;
        return self.tellReload();
    }).then(function () {
        self.refreshing = false;
    }, function () {
        self.refreshing = false;
        if (++self.refreshRetries <= REFRESH_MAX_RETRIES) {
            self.refreshPending = true;
            var delay = Math.min(60000, self.refreshRetryMs * self.refreshRetries);
            if (!self.refreshRetryTimer) {
                self.refreshRetryTimer = setTimeout(function () {
                    self.refreshRetryTimer = null;
                    if (!self.busy && self.refreshPending) self.refreshCatalogLater();
                }, delay);
                if (self.refreshRetryTimer.unref) self.refreshRetryTimer.unref();
            }
        }
    });
};

// Plugins that claim an app's tile (manifest "intercepts"). `host` is the plugin host: intercepted() says which apps are claimed,
// launch(appId) starts one through its plugin. When a claiming plugin starts or stops, the list is rebuilt so the tile follows;
// in the first minutes after a boot, and while another change is under way, the rebuild waits for the normal later pass.
Dock.prototype.setShards = function (host) {
    var self = this;
    this.shards = host;
    if (!host || typeof host.onInterceptChange !== 'function') return;
    host.onInterceptChange(function () {
        var state = self.readState();
        if (!state.enabled || state.customApp) return;
        if (self.busy || self.uptime() < BOOT_WINDOW_S) { self.refreshPending = true; self.refreshRetries = 0; return; }
        if (self.shardTimer) clearTimeout(self.shardTimer);
        self.shardTimer = setTimeout(function () {
            self.shardTimer = null;
            if (self.busy) { self.refreshPending = true; self.refreshRetries = 0; return; }
            // Plugins start with the service, so this runs at every service start: when the row already shows what
            // the plugins claim, there is nothing to rebuild and the launcher must not be restarted for it.
            if (self.claimsShown() && self.cardsShown()) return;
            // A rebuild that fails here (the root agent not connected yet, right after a service restart) is tried again
            // by the supervision once the launcher is seen running; it is not an error to show on the Launcher page.
            self.refresh().catch(function () { self.refreshPending = true; self.refreshRetries = 0; self.lastError = null; });
        }, 1500);
        if (self.shardTimer.unref) self.shardTimer.unref();
    });
};

// True when the saved row (and All apps list when present) marks as taken exactly the apps that running plugins claim now.
Dock.prototype.claimsShown = function () {
    var claimed;
    try { claimed = this.shards.intercepted() || {}; } catch (e) { return false; }
    var entries = this.entries();
    if (!entries.length) return false;
    var all = entries.concat(this.allAppEntries());
    for (var i = 0; i < all.length; i++) {
        var e = all[i];
        if (e.system || e.panel || e.source !== null) continue;
        if (e.shard !== !!catalog.shardTargetAppId(claimed, e.appId)) return false;
    }
    return true;
};

// The tile of this slug when a plugin has taken it over (on the main row or All apps), else null.
Dock.prototype.shardEntry = function (slug) {
    if (!SLUG_RE.test(String(slug))) return null;
    var all = this.entries().concat(this.allAppEntries());
    var found = all.filter(function (e) { return e.slug === slug && e.shard && APP_ID_RE.test(e.appId); })[0];
    return found || null;
};

// Starts the app of a plugin tile: through the plugin that claims it, otherwise the plain way. The decision is made here and not in
// the launcher, so the launcher never starts the app a second time while a plugin is still preparing. Always resolves.
Dock.prototype.openEntry = function (slug) {
    var self = this, entry = this.shardEntry(slug);
    if (!entry) return Promise.resolve({ok: false, via: null, reason: 'No such tile'});
    var targetId = entry.appId;
    if (this.shards && typeof this.shards.intercepted === 'function') {
        try { targetId = catalog.shardTargetAppId(this.shards.intercepted() || {}, entry.appId) || entry.appId; } catch (e) { /* keep entry.appId */ }
    }
    var asked;
    try { asked = this.shards ? Promise.resolve(this.shards.launch(targetId)) : Promise.resolve({handled: false, reason: 'Plugins are not available'}); }
    catch (e) { asked = Promise.reject(e); }
    // A host that fails is the same as a plugin that cannot: the app still has to start.
    return asked.then(null, function (e) { return {handled: false, reason: String(e && e.message || e)}; }).then(function (r) {
        if (r && r.handled) { self.lastShardLaunch = {slug: slug, appId: entry.appId, via: r.plugin, reason: null, at: self.now()}; return {ok: true, via: r.plugin}; }
        var reason = r && r.reason || 'The plugin did not start it';
        return self.execute('app_launcher -s ' + entry.appId, 15000).then(function () {
            self.lastShardLaunch = {slug: slug, appId: entry.appId, via: null, reason: reason, at: self.now()};
            return {ok: true, via: null, reason: reason};
        });
    }).catch(function (e) {
        self.lastShardLaunch = {slug: slug, appId: entry.appId, via: null, reason: String(e && e.message || e), at: self.now()};
        return {ok: false, via: null, reason: self.lastShardLaunch.reason};
    });
};

Dock.prototype.hasSavedApps = function () {
    try { return fs.statSync(this.appsFile).size > 0; } catch (e) { return false; }
};

// Turn the dock on: build the app list from Samsung's Home, start the dock, and only then
// remember that it is on. If anything fails nothing has changed.
Dock.prototype.enable = function () {
    var self = this;
    if (this.busy) return Promise.reject(new Error('Another dock change is in progress'));
    if (!this.installed()) return Promise.reject(new Error('The dock files are not in this Vetro package'));
    if (this.readState().customApp) return Promise.reject(new Error('Turn off the custom launcher before turning on the Vetro launcher'));
    this.busy = true; this.lastError = null;
    return this.launch().then(function () {
        self.patchState({enabled: true, since: self.now()});
        self.failures = 0; self.nextTry = 0;
        // Not fatal: the launcher works either way, only the picture at power-on differs.
        return self.turnOffAutorun()
            .catch(function (e) { self.lastError = 'The launcher is on, but Autorun Smart Hub could not be switched off: ' + e.message; });
    }).then(function () {
        // Samsung's Home is idle in the background; closing it frees its memory, and Settings or
        // Source opened from the dock start it again on demand.
        return self.execute(HOME_KILL.map(function (id) { return 'app_launcher -k ' + id; }).join('; '), 8000).catch(function () {});
    }).then(function () { return self.status(); }).catch(function (e) {
        self.lastError = e.message;
        return self.stopDock().catch(function () {}).then(function () { throw e; });
    }).finally(function () { self.busy = false; });
};

Dock.prototype.stopDock = function () {
    var self = this;
    this.changes++;
    return this.execute(wrap(this.stopLines()), 8000).then(function (r) { check(r, 'Stop'); }).then(function () {
        // Best effort: Samsung's Home needs its preview updater back once the dock no longer covers it.
        return self.execute(wrap(PREVIEW_ON), 8000).catch(function () {});
    });
};

// Turn the dock off. The setting goes first, so a failed stop cannot bring it back by itself.
Dock.prototype.disable = function () {
    var self = this;
    if (this.busy) return Promise.reject(new Error('Another dock change is in progress'));
    this.busy = true; this.lastError = null;
    try { this.patchState({enabled: false}); }
    catch (e) { this.busy = false; return Promise.reject(e); }
    return this.stopDock().then(function () {
        return self.restoreAutorun().catch(function (e) { self.lastError = 'The launcher is off, but Autorun Smart Hub was not put back: ' + e.message; });
    }).then(function () { return self.status(); })
        .finally(function () { self.busy = false; });
};

// Rebuild the app list and restart: after installing or removing an app.
Dock.prototype.refresh = function () {
    var self = this;
    if (this.busy) return Promise.reject(new Error('Another dock change is in progress'));
    var state = this.readState();
    if (!state.enabled && !state.customApp) return Promise.reject(new Error('The dock is off'));
    this.busy = true; this.lastError = null;
    return this.launch().then(function () { return self.status(); }).catch(function (e) {
        self.lastError = e.message; throw e;
    }).finally(function () { self.busy = false; });
};

// For a setting that restarts the launcher. When the restart is not seen in time, the setting is put back (undo) only if
// the launcher really is not running: one that came up late was started with the NEW setting, and putting the old one
// back would leave the saved setting and the running process disagreeing, under an error that nothing clears.
Dock.prototype.refreshOr = function (undo) {
    var self = this;
    return this.refresh().catch(function (e) {
        return self.runningNow().then(function (p) { return !!p.running; }, function () { return false; }).then(function (running) {
            if (running) { self.lastError = null; return self.status(); }
            try { undo(); } catch (e2) {}
            throw e;
        });
    });
};

// After a self-update: the launcher is started again with the new files, unless the supervision has already done it
// (it restarts a launcher that another build started).
Dock.prototype.restartAfterUpdate = function () {
    var self = this;
    if (this.busy) return Promise.reject(new Error('Another dock change is in progress'));
    if (!this.build) return this.refresh();
    return this.runningNow().then(function (p) { return p.running && !self.otherBuild(self.readState(), p) ? self.status() : self.refresh(); });
};

// ---- Custom launcher: the user's own app on the Home key --------------------------------------------------------
//
// One switch does two things: the Home key opens the chosen app (the headless dock, with the same unit, the same
// supervision and the same standby survival as the Vetro launcher, and the same guard that closes Samsung's Home
// after each press), and Autorun Smart Hub is switched off so that the TV does not power on to Samsung's Home.
// Samsung's Home itself is left alone, so a reboot, a power cut or a failed update can never leave the TV without
// the first screen its boot waits for. Everything is undone in the opposite order, and only what this mode changed.

// Which installed apps can be the custom launcher: the ones the user installed, with a launcher entry, switched on.
// This function is also sent to the dashboard as text, so it cannot call anything outside itself.
function customCandidate(row) {
    return !!row && row.system === false && row.removable === true && row.show === true && row.disabled === false &&
        /^[A-Za-z0-9_.-]{1,120}$/.test(row.appId || '') && !/^vetrotvapp(\.|$)/.test(row.appId);
}
// The same rule on the registry rows. strict: at the moment of choosing, an unreadable state is a no; when the
// app is looked up again later it is given the benefit of the doubt.
function customAppCheck(rows, appId, strict) {
    var row = (rows || []).filter(function (r) { return r && r.appId === appId; })[0];
    if (!row) return {ok: false, reason: 'the app is not installed any more.'};
    if (row.disabled === true) return {ok: false, reason: 'the app is disabled.'};
    if (typeof row.disabled !== 'boolean') return strict ? {ok: false, reason: 'the state of the app could not be read.'} : {ok: true, label: row.name || appId, packageId: row.packageId || null};
    if (!customCandidate(row)) return {ok: false, reason: 'only an app you installed yourself, with a launcher entry, can be the custom launcher.'};
    return {ok: true, label: row.name || appId, packageId: row.packageId || null};
}

function customLine(appId) { return 'custom\tCustom launcher\t' + appId + '\n'; }

Dock.prototype.writeCustomList = function (appId) {
    var self = this;
    return new Promise(function (resolve, reject) {
        try { atomicFile.write(fs, self.customAppsFile, customLine(appId)); resolve(); }
        catch (e) { reject(new Error('The custom launcher list could not be saved: ' + e.message)); }
    });
};

Dock.prototype.requireCustomParts = function () {
    if (!this.installed()) return new Error('The dock files are not in this Vetro package');
    if (!this.appCheck) return new Error('The custom launcher is not available in this build');
    return null;
};

// The custom launcher may use Vetro's API from the TV itself (no Origin, see auth.js selfTv): it is the face, Vetro the engine.
// Tizen's SMACK keeps apart the sockets of different packages, so the service's replies to that app on 127.0.0.1 are dropped
// (dmesg: smack_socket_sock_rcv_skb denied, subject User::Pkg::vetrotvapp, object User::Pkg::<the app's package>, w). Two rules,
// write only, one each way between Vetro's package and the chosen app's, let the two talk over the loopback and nothing else.
// The app gets the same rights over Vetro as the TV itself (auth.js selfTv): every route, /exec and its root shell included.
// So the rules are written only when the owner turns on customApi for this app (setCustomApi), never by choosing it.
// They live in the kernel only: written once per run of the service while the mode is on (a failed write is tried again on the next supervision round), taken out when it ends or the app
// changes, and gone after a restart anyway. Best effort: without them the launcher works, it just cannot reach Vetro.
var VETRO_SMACK = 'User::Pkg::vetrotvapp';
var SMACK_PKG_RE = /^[A-Za-z0-9_.-]{1,120}$/;
function apiAccessScript(packageId, allow) {
    if (!SMACK_PKG_RE.test(packageId || '') || /^vetrotvapp$/.test(packageId)) throw new Error('Not a package id: ' + packageId);
    var app = 'User::Pkg::' + packageId, access = allow ? ' w -' : ' - w';
    return "printf '%s' '" + VETRO_SMACK + ' ' + app + access + "' > /sys/fs/smackfs/change-rule && " +
        "printf '%s' '" + app + ' ' + VETRO_SMACK + access + "' > /sys/fs/smackfs/change-rule";
}

// The package id is kept in the state (customPackage) when the app is chosen, so a start of the service needs no registry
// lookup to write the rules; a state written by an older build gets it from the lookup made about once a minute (checkCustomApp).
Dock.prototype.allowCustomApi = function () {
    var self = this, state = this.readState(), appId = state.customApp, pkg = state.customPackage;
    if (!state.customApi || !appId || !pkg || /^vetrotvapp$/.test(pkg) || (this.apiAccess && this.apiAccess.packageId === pkg)) return Promise.resolve(null);
    // An older package whose revoke failed comes first: one record (customApiGranted), so no new grant hides it.
    return this.revokeStaleApi().then(function () {
        var g = self.readState().customApiGranted;
        if (g && g !== pkg) return null;
        return self.execute(apiAccessScript(pkg, true), 8000).then(function (r) {
            if (!r || r.exit_code !== 0) return null;
            self.apiAccess = {appId: appId, packageId: pkg};
            try { self.patchState({customApiGranted: pkg}); } catch (e) { /* the rules hold; a revoke still finds them through apiAccess */ }
            return 'allowed';
        });
    }).catch(function () { return null; });
};

// packageId: the package to take access from when this run wrote no rules (the service restarted while they were on); else the
// one kept as customApiGranted. That record is cleared only by a revoke that worked: a failed one (no agent, a refused write) is
// tried again on every supervision round (revokeStaleApi), so the app does not keep root once the switch is off.
Dock.prototype.revokeCustomApi = function (packageId) {
    var a = this.apiAccess, pkg = a ? a.packageId : packageId || this.readState().customApiGranted;
    this.apiAccess = null;
    return this.revokePackage(pkg);
};

Dock.prototype.revokePackage = function (pkg) {
    var self = this;
    if (!pkg || !SMACK_PKG_RE.test(pkg) || /^vetrotvapp$/.test(pkg)) return Promise.resolve(null);
    return this.execute(apiAccessScript(pkg, false), 8000).then(function (r) {
        if (!r || r.exit_code !== 0) return null;
        if (self.readState().customApiGranted === pkg) try { self.patchState({customApiGranted: null}); } catch (e) { /* tried again next round */ }
        return 'revoked';
    }, function () { return null; });
};

// Rules still granted to a package that should not have them (switch off, mode ended, app changed) after a revoke that failed.
Dock.prototype.revokeStaleApi = function () {
    var state = this.readState(), g = state.customApiGranted;
    if (!g || (state.customApi && state.customApp && state.customPackage === g)) return Promise.resolve(null);
    if (this.apiAccess && this.apiAccess.packageId === g) this.apiAccess = null;
    return this.revokePackage(g);
};

// The owner's switch: let the custom launcher's app use Vetro's API (rules written at once), or take it away.
Dock.prototype.setCustomApi = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (!state.customApp) return Promise.reject(new Error('Turn on the custom launcher first'));
    try { this.patchState({customApi: on}); }
    catch (e) { return Promise.reject(e); }
    var change = on ? this.allowCustomApi() : this.revokeCustomApi(state.customPackage);
    return change.then(function () { return self.status(); });
};

// Turn the custom launcher on, or change its app when it is on already. Order: the app is checked, the headless
// process is started and seen running, and Autorun Smart Hub is switched off. The intent is written before the
// start, as autorunWas is, so that a crash in the middle leaves something the service can finish or undo.
Dock.prototype.enableCustom = function (appId) {
    var self = this, before = this.readState();
    if (typeof appId !== 'string' || !APP_ID_RE.test(appId)) return Promise.reject(new Error('Choose an app from the list'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var missing = this.requireCustomParts();
    if (missing) return Promise.reject(missing);
    if (before.enabled) return Promise.reject(new Error('Turn off the Vetro launcher before turning on the custom launcher'));
    if (before.customApp === appId) return this.status();
    this.busy = true; this.lastError = null;
    var changing = !!before.customApp;
    return this.appCheck(appId, true).then(function (c) {
        if (!c || c.ok !== true) throw new Error((c && c.reason) || 'This app cannot be used as a launcher');
        // Written first: if this process dies now, supervision starts the headless dock for this app.
        self.patchState({customApp: appId, customPackage: c.packageId || null, customApi: false, customSince: changing ? before.customSince : self.now()});
        return self.launch();
    }).then(function () {
        self.failures = 0; self.nextTry = 0; self.goneRounds = 0;
        return (before.customPackage && before.customPackage !== self.readState().customPackage ? self.revokeCustomApi(before.customPackage) : Promise.resolve())
            .then(function () { return self.allowCustomApi(); });
    }).then(function () {
        if (changing) return null;
        return self.turnOffAutorun()
            .catch(function (e) { self.lastError = 'The custom launcher is on, but Autorun Smart Hub could not be switched off: ' + e.message; });
    }).then(function () {
        if (changing) return null;
        // Samsung's Home is idle in the background; closing it frees its memory and clears the screen for the app.
        return self.execute(HOME_KILL.map(function (id) { return 'app_launcher -k ' + id; }).join('; '), 8000).catch(function () {});
    }).then(function () { return self.status(); }).catch(function (e) {
        self.lastError = e.message;
        return self.undoCustomStart(before).then(function () { throw e; });
    }).finally(function () { self.busy = false; });
};

// A start that failed half way: back to the state before it.
Dock.prototype.undoCustomStart = function (before) {
    var self = this;
    function failed(label) { return function (e) { self.lastError = (self.lastError ? self.lastError + ' · ' : '') + label + ': ' + e.message; }; }
    if (before.customApp) {                          // it was a change of app: the old app goes back
        try { self.patchState({customApp: before.customApp, customPackage: before.customPackage, customApi: before.customApi === true}); } catch (e) { return Promise.resolve(); }
        return self.launch().catch(failed('The previous app was not started again'));
    }
    try { self.patchState({customApp: null, customPackage: null, customApi: false, customSince: null, customHomeDisabled: false}); } catch (e) { failed('The setting was not cleared')(e); }
    return self.revokeCustomApi().then(function () { return self.stopDock(); }).catch(function () {}).then(function () { return self.restoreAutorun(); }).catch(failed('Autorun Smart Hub was not put back'));
};

// Turn the custom launcher off. If an earlier build had disabled Samsung's Home, it goes back first: when it cannot
// be put back the mode stays on and keeps working, which is better than a Home key that opens nothing.
// options.keepHome leaves that to the caller (Restore the TV does it as its next step).
Dock.prototype.disableCustom = function (options) {
    var self = this, state = this.readState();
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    if (!state.customApp) return this.status();
    this.busy = true; this.lastError = null;
    return this.leaveCustom(options).then(function () { return self.status(); }).finally(function () { self.busy = false; });
};

Dock.prototype.leaveCustom = function (options) {
    var self = this, state = this.readState();
    var home = state.customHomeDisabled && !(options && options.keepHome) ? (this.home ? this.home.restore() : Promise.reject(new Error('Samsung Home cannot be put back from here'))) : Promise.resolve();
    return home.then(function () {
        self.patchState({customApp: null, customPackage: null, customApi: false, customSince: null, customHomeDisabled: false});
        self.failures = 0; self.nextTry = 0; self.goneRounds = 0;
        return self.revokeCustomApi(state.customPackage).then(function () { return self.stopDock(); });
    }).then(function () {
        return self.restoreAutorun().catch(function (e) { self.lastError = 'The custom launcher is off, but Autorun Smart Hub was not put back: ' + e.message; });
    });
};

// The chosen app is gone (uninstalled or disabled) or the process cannot be started: the Home key goes back to Samsung.
Dock.prototype.giveUpCustom = function (reason) {
    var self = this;
    // The mode ends here without enable/disable being called: the remote bridge must be told too, or it keeps holding
    // back the volume and 123 keys for a launcher that is no longer there to answer them.
    return this.leaveCustom().then(function () {
        self.lastError = 'The custom launcher was turned off and Samsung’s Home answers the Home key again: ' + reason;
        return 'reverted';
    }, function (e) {
        self.lastError = reason + ' Samsung’s Home could not be put back: ' + e.message;
        return 'failed';
    }).then(function (result) { return self.keysChanged().then(function () { return result; }); });
};

// The list the dock was last given, as the page's preview shows it. Icons are served by iconFile().
function parseTsv(text) {
    return String(text || '').split('\n').filter(function (l) { return l.trim() && l.trim()[0] !== '#'; }).map(function (l) {
        var f = l.split('\t'), target = f[2] || '';
        return {slug: f[0], label: f[1], appId: target, icon: f[4] || null, killFirst: f[5] || null, shard: f[6] === 'shard', key: f[7] || null,
            system: TARGET_SYSTEM_RE.test(target), panel: TARGET_PANEL_RE.test(target), source: TARGET_SOURCE_RE.test(target) ? +target.slice(7) : null};
    }).filter(function (e) { return SLUG_RE.test(e.slug || '') && e.label; });
}
Dock.prototype.entries = function () {
    try { return parseTsv(fs.readFileSync(this.appsFile, 'utf8')); } catch (e) { return []; }
};
Dock.prototype.allAppEntries = function () {
    try { return parseTsv(fs.readFileSync(this.allAppsFile, 'utf8')); } catch (e) { return []; }
};
// The apps hidden from All apps, from the comment lines of its list.
Dock.prototype.hiddenAppEntries = function () {
    var text;
    try { text = fs.readFileSync(this.allAppsFile, 'utf8'); } catch (e) { return []; }
    return parseTsv(text.split('\n').filter(function (l) { return l.indexOf(catalog.HIDDEN_PREFIX) === 0; }).map(function (l) { return l.slice(catalog.HIDDEN_PREFIX.length); }).join('\n'));
};
Dock.prototype.inputListPath = function () {
    return fs.existsSync(this.inputsFile) ? this.inputsFile : path.join(this.dir, 'res', 'inputs.tsv');
};
Dock.prototype.inputEntries = function () {
    try { return parseTsv(fs.readFileSync(this.inputListPath(), 'utf8')); } catch (e) { return []; }
};

// Like Fix TizenTube, source switches save a boolean and rebuild the launcher list.
Dock.prototype.setSourceOption = function (key, on) {
    var self = this;
    if (SOURCE_OPTION_KEYS.indexOf(key) < 0 || typeof on !== 'boolean') return Promise.reject(new Error('Invalid source option'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    try { this.validateSourcePreferenceState(); } catch (e) { return Promise.reject(e); }
    var before = this.readState();
    if (before[key] === on) return this.status();
    var patch = {};
    patch[key] = on;
    if (key === 'useSourceImages') patch.sourceImagesChosen = true;
    try { this.patchState(patch); } catch (e) { return Promise.reject(e); }
    this.busy = true; this.lastError = null;
    function rebuild() { return before.enabled ? self.launch() : self.writeCatalog(); }
    return Promise.resolve().then(rebuild).then(function () {
        if (self.readState()[key] !== on) throw new Error('Source option readback failed');
        return self.status();
    }).catch(function (error) {
        try { self.writeState(before); } catch (restoreError) { throw new Error(error.message + '; settings restore failed: ' + restoreError.message); }
        return Promise.resolve().then(rebuild).catch(function (restoreError) {
            self.lastError = error.message + '; catalog restore failed: ' + restoreError.message;
            throw new Error(self.lastError);
        }).then(function () { throw error; });
    }).finally(function () { self.busy = false; });
};
// Apply double-press settings to the running launcher before persisting them.
Dock.prototype.setDoubleHome = function (value) {
    var self = this, setting;
    try { setting = doubleHome.normalize(value); this.validateSourcePreferenceState(); } catch (e) { return Promise.reject(e); }
    if (this.busy) return Promise.reject(Error('Another launcher change is in progress'));
    var previous = this.readState(), livePid = null, attempted = false, saved = false;
    this.busy = true;
    var needsCheck = setting.enabled && setting.mode === 'app' && setting.appId !== HOME_APP;
    var check = needsCheck && this.shortcutCheck ? Promise.resolve().then(function () { return self.shortcutCheck(setting.appId, true); }) : Promise.resolve({ok: !needsCheck});
    return check.then(function (result) {
        if (!result.ok) throw Error('Choose an installed, enabled app for double press');
        if (!previous.enabled || previous.customApp) return;
        return self.probe().then(function (p) {
            if (!p.running) throw Error('The launcher is not running. Wait for it to reconnect, then save again');
            livePid = p.pid; attempted = true;
            return self.applyDoubleHome(setting, livePid);
        });
    }).then(function () {
        self.patchState({doubleHome: setting}); saved = true;
        return self.status();
    }).catch(function (error) {
        if (saved) self.patchState({doubleHome: previous.doubleHome});
        if (!attempted) throw error;
        return self.applyDoubleHome(previous.doubleHome, livePid).then(function () { throw error; }, function (restore) {
            throw Error(error.message + '; previous setting is saved, but the running launcher could not confirm recovery: ' + restore.message);
        });
    }).finally(function () { self.busy = false; });
};

Dock.prototype.applyDoubleHome = function (setting, pid) {
    return doubleHome.apply(setting, {pid: pid, file: this.doubleHomeFile, runDir: RUN_DIR,
        dll: path.join(this.dir, DLL), execute: this.execute});
};

// Turn the TizenTube fix on or off. It only changes the list, so a running dock is rebuilt.
Dock.prototype.setFixTizenTube = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    try { this.patchState({fixTizenTube: on}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.writeCatalog().catch(function () {}).then(function () { return self.status(); });   // the preview follows the choice
    return this.refreshOr(function () { self.patchState({fixTizenTube: state.fixTizenTube}); });
};

// Which store the store pill of All apps opens: 'tvstore' (TV-Store when it is installed, Samsung's store otherwise) or 'samsung'.
// It only changes the lists, rebuilt like Fix TizenTube does.
Dock.prototype.setAppStore = function (store) {
    var self = this;
    if (catalog.APP_STORES.indexOf(store) < 0) return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (state.appStore === store) return this.status();
    try { this.patchState({appStore: store}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.writeCatalog().catch(function () {}).then(function () { return self.status(); });
    return this.refreshOr(function () { self.patchState({appStore: state.appStore}); });
};

// Still selection: the focus jumps between tiles and the icons keep their size (the dock's --no-motion).
// It is a start argument, so a running dock is restarted.
Dock.prototype.setNoMotion = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    function tell() { if (self.onMotionChange) { try { self.onMotionChange(); } catch (e) {} } }
    try { this.patchState({noMotion: on}); }
    catch (e) { return Promise.reject(e); }
    tell();
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({noMotion: state.noMotion}); tell(); });
};

// Names under icons: the focused tile's name is written under it (the dock's --name-labels). Off, the bar is as it always was.
// It is a start argument, so a running dock is restarted; a failed restart puts the old choice back.
Dock.prototype.setNameLabels = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (state.nameLabels === on) return this.status();
    try { this.patchState({nameLabels: on}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({nameLabels: state.nameLabels}); });
};

// Open at wake (#122): the launcher opens when the TV wakes from standby (Instant On), over Live TV or an input, as it does once after a
// cold boot (showAtPowerOn). The launcher watches deviced's display state itself (dock WakeShow): no root command, no service timer. On by
// default; a start argument like Names under icons, so a running dock is restarted and a failed restart puts the old choice back.
Dock.prototype.setShowOnWake = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (state.showOnWake === on) return this.status();
    try { this.patchState({showOnWake: on}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({showOnWake: state.showOnWake}); });
};

// Sources page: Up on the row opens the Sources page. Off (--no-sources), Up does nothing and the bar says nothing about it; the
// inputs stay on the row and in the TV's own Source menu. A start argument like Names under icons.
Dock.prototype.setSourcesPage = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (state.sourcesPage === on) return this.status();
    try { this.patchState({sourcesPage: on}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({sourcesPage: state.sourcesPage}); });
};

// Clock above the bar ('off', '12' or '24'): the time at the bar's top right, above the pinned pills (--clock 12|24). A start argument like Names under icons.
Dock.prototype.setClock = function (mode) {
    var self = this;
    if (CLOCKS.indexOf(mode) < 0) return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (state.clock === mode) return this.status();
    try { this.patchState({clock: mode}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({clock: state.clock}); });
};

// Control center name under the bar: off (--no-cards-hint), the bar no longer writes "Control center" (or its only card's name) under
// it; Down still opens the cards. A start argument like Names under icons.
Dock.prototype.setControlCenterHint = function (on) {
    var self = this;
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    if (state.controlCenterHint === on) return this.status();
    try { this.patchState({controlCenterHint: on}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({controlCenterHint: state.controlCenterHint}); });
};

Dock.prototype.setCloseIdleHome = function (on) {
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    try { this.patchState({closeIdleHome: on}); }
    catch (e) { return Promise.reject(e); }
    this.homeCheckedAt = null;
    this.homeIdleSince = null;
    this.idleHomeClosed = false;
    // Turning the switch off and on again is the way to try once more on a TV where Vetro gave up (#41).
    this.idleHomeJustClosed = false;
    this.idleHomeReturns = 0;
    this.idleHomeStopped = false;
    if (!on) this.wakeHomePending = false;
    return this.status();
};

// The Control center: Down from the apps row shows up to four cards (3 visible at once, scrollable). A start
// argument (--cards, or --no-tasks when there is none), so a running Vetro launcher is restarted.
Dock.prototype.setCards = function (list) {
    var self = this;
    if (!Array.isArray(list)) return Promise.reject(new Error('Unknown card'));
    var state = this.readState(), shards = this.cardShards();
    // A Shard's card can be chosen while its Shard runs; one that was saved earlier may be put back at any time (the TV screen's tile does).
    var known = state.cards.concat(state.lastCards);
    if (list.some(function (c) { return CARDS.indexOf(c) < 0 && !(SHARD_CARD_RE.test(c) && (Object.prototype.hasOwnProperty.call(shards, c) || known.indexOf(c) >= 0)); })) return Promise.reject(new Error('Unknown card'));
    var cards = cleanCards(list);
    if (cards.length !== list.length) return Promise.reject(new Error('At most ' + MAX_CARDS + ' cards, each once'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    // A Shard card whose Shard is off stays saved, behind the cards just chosen and while there is room (it comes back with the Shard).
    var saved = cards.slice();
    if (cards.length) state.cards.forEach(function (c) {
        if (SHARD_CARD_RE.test(c) && !Object.prototype.hasOwnProperty.call(shards, c) && saved.indexOf(c) < 0 && saved.length < MAX_CARDS) saved.push(c);
    });
    var last = saved.length ? saved : state.cards.length ? state.cards : state.lastCards;
    try { this.patchState({cards: saved, taskManager: saved.indexOf('tasks') >= 0, lastCards: last}); }
    catch (e) { return Promise.reject(e); }
    if (!state.enabled) return this.status();
    return this.refreshOr(function () { self.patchState({cards: state.cards, taskManager: state.taskManager, lastCards: state.lastCards}); });
};

// The card of a Shard for the launcher, as text (the launcher has no JSON parser): lines of tab-separated fields, always answered, so that
// the launcher shows "Not available" and goes on whatever the Shard does. READ and SELECT answer the same way (docs/plugins.md).
//   status<TAB>ok|unavailable   [result<TAB>ok|fail (a choice)]   note<TAB>text   choosable<TAB>1|0   row<TAB>id<TAB>label<TAB>value<TAB>ticked 0|1
function shardCardText(card, extra) {
    var lines = [];
    if (!card || card.ok !== true) {
        lines.push('status\tunavailable');
        if (extra && extra.result) lines.push('result\t' + extra.result);
        lines.push('note\t' + ((extra && extra.note) || (card && card.reason) || 'Not available'));
        lines.push('choosable\t0');
    } else {
        lines.push('status\tok');
        if (extra && extra.result) lines.push('result\t' + extra.result);
        var note = extra && extra.note || card.note;
        if (note) lines.push('note\t' + note);
        lines.push('choosable\t' + (card.choosable ? 1 : 0));
        card.rows.forEach(function (r) { lines.push('row\t' + r.id + '\t' + r.label + '\t' + r.value + '\t' + (r.ticked ? 1 : 0)); });
    }
    return lines.join('\n') + '\n';
}

Dock.prototype.shardCardRead = function (id) {
    if (!this.shards || typeof this.shards.cardOf !== 'function') return Promise.resolve(shardCardText({ok: false, reason: 'Plugins are not available'}));
    return Promise.resolve(this.shards.cardOf(id)).then(null, function (e) { return {ok: false, reason: String(e && e.message || e)}; }).then(function (card) { return shardCardText(card); });
};

Dock.prototype.shardCardSelect = function (id, rowId) {
    var self = this;
    if (!this.shards || typeof this.shards.selectCard !== 'function') return Promise.resolve(shardCardText({ok: false, reason: 'Plugins are not available'}, {result: 'fail'}));
    return Promise.resolve(this.shards.selectCard(id, rowId)).then(null, function (e) { return {ok: false, note: String(e && e.message || e), card: null}; }).then(function (r) {
        if (r && r.unavailable) return shardCardText(r, {result: 'fail'});
        var note = r && r.note || (r && r.ok ? '' : 'It did not work');
        // Without a card after a failed action, the card is read again: the rows must still be on screen.
        return (r && r.card ? Promise.resolve(r.card) : self.shards.cardOf(id)).then(function (card) { return shardCardText(card, {result: r && r.ok ? 'ok' : 'fail', note: note}); });
    });
};

// The launcher sends the row as the user left it (moved, a tile taken out or added from All apps), always whole, and does not wait for
// the answer. Only the newest row matters, so a row that arrives while another change is under way waits as "pending" and replaces any
// older pending one; it is applied as soon as the launcher is free (a quick second hold on All apps is not lost). One read of the Home
// data gives both the lists to write and Samsung's row, from which the tiles left out are remembered as taken out. The running launcher
// already shows the row, so it is not restarted, and the Home row cleanup does not run.
Dock.prototype.setRow = function (list, fromDashboard) {
    if (!Array.isArray(list) || !list.length || list.length > MAX_ROW || list.some(function (k) { return typeof k !== 'string' || !catalog.ROW_KEY.test(k); })) return Promise.reject(new Error('Invalid row'));
    var state = this.readState();
    if (!state.enabled || state.customApp) return Promise.reject(new Error('The Vetro launcher is off'));
    this.pendingRow = list.slice();
    // The launcher already shows a row it sent; one from the dashboard (Launcher > Tiles) it is told to read once it is saved.
    if (fromDashboard) this.rowReload = true;
    if (this.rowRunning) return Promise.resolve({queued: true});
    return this.drainRows();
};

Dock.prototype.drainRows = function () {
    var self = this;
    if (!this.pendingRow) return Promise.resolve({ok: true});
    if (this.busy) {
        // Another launcher change (enable, refresh, a card switch) is running: try again shortly, for up to a minute.
        if (!this.rowRetry) {
            var tries = 0;
            this.rowRetry = setInterval(function () {
                if (self.busy && ++tries < 60000 / self.rowRetryMs) return;
                clearInterval(self.rowRetry); self.rowRetry = null;
                if (!self.busy) self.drainRows().catch(function (e) { self.lastError = 'The launcher row was not saved: ' + e.message; });
            }, this.rowRetryMs);
            if (this.rowRetry.unref) this.rowRetry.unref();
        }
        return Promise.resolve({queued: true});
    }
    var list = this.pendingRow, state = this.readState(), before = state.row;
    this.pendingRow = null;
    this.rowRunning = true; this.busy = true;
    return catalog.load(this.execute, this.catalogOptions(state, {order: list, hidden: [], exact: true, labels: before && before.labels || {}})).then(function (c) {
        self.saveLists(c);
        self.patchState({row: rowAfter(before, list, c.samsungKeys || [])});
    }).finally(function () {
        self.busy = false; self.rowRunning = false;
    }).then(function () {
        // A relist that read the row before this one arrived may have sent the launcher its lists, with the old row: they are
        // sent again (the launcher does nothing when they are what it shows).
        var resend = !self.pendingRow && (self.rowReload || (self.reloadedAt !== null && self.now() - self.reloadedAt < 60000));
        if (!self.pendingRow) self.rowReload = false;
        return (resend ? self.tellReload() : Promise.resolve()).then(function () { return self.pendingRow ? self.drainRows() : {ok: true}; });
    }, function (e) {
        if (self.pendingRow) return self.drainRows();
        throw e;
    });
};

// --- custom tiles (the dashboard's Launcher > Tiles) -------------------------------------------------------------------------------------
// After a change the launcher's lists are written again and, when it runs, it is told to read them (relist): no restart, no rebuild.
// With the launcher off only the preview's lists are written, when there are any.
Dock.prototype.tilesChanged = function () {
    var state = this.readState();
    if (state.enabled && !state.customApp) return this.relist(true);
    if (this.busy || !this.entries().length) return Promise.resolve({ok: true});
    return this.writeCatalog().then(function () { return {ok: true}; }, function () { return {ok: true}; });
};
// New ({label, actions}) or changed ({id, label, actions}). The actions are checked as a new Remapper rule's are: no factory, hotel or shop
// app, no part of Samsung's Settings (remap.checkLaunchable). Answers the saved tile.
Dock.prototype.saveTile = function (input) {
    var self = this, state = this.readState(), tiles = state.tiles.slice();
    if (!input || typeof input !== 'object') return Promise.reject(new Error('Invalid tile'));
    var label = catalog.cleanLabel(input.label, '');
    if (!label) return Promise.reject(new Error('A tile needs a name'));
    if (!Array.isArray(input.actions) || !input.actions.length || input.actions.length > MAX_TILE_ACTIONS) return Promise.reject(new Error('A tile needs 1 to ' + MAX_TILE_ACTIONS + ' actions'));
    var actions;
    try { actions = input.actions.map(validateTileAction); remap.checkLaunchable([{actions: actions}], this.packageOf); }
    catch (e) { return Promise.reject(e); }
    var at = -1;
    if (input.id !== undefined && input.id !== null) {
        tiles.forEach(function (t, i) { if (t.id === input.id) at = i; });
        if (at < 0) return Promise.reject(new Error('No tile with that id'));
    } else if (tiles.length >= MAX_TILES) return Promise.reject(new Error('At most ' + MAX_TILES + ' tiles'));
    var tile = {id: at >= 0 ? tiles[at].id : newTileId(label, tiles), label: label, actions: actions};
    if (at >= 0) tiles[at] = tile; else tiles.push(tile);
    try { this.patchState({tiles: tiles}); } catch (e) { return Promise.reject(e); }
    return this.tilesChanged().then(function () { return {ok: true, tile: tile, tiles: self.readState().tiles}; });
};
// Deletes the tile, its picture and its place in the user's row.
Dock.prototype.deleteTile = function (id) {
    var self = this, state = this.readState(), key = 'tile:' + id;
    if (!state.tiles.some(function (t) { return t.id === id; })) return Promise.reject(new Error('No tile with that id'));
    var row = state.row ? {order: state.row.order.filter(function (k) { return k !== key; }), hidden: state.row.hidden.filter(function (k) { return k !== key; }), labels: Object.assign({}, state.row.labels)} : null;
    if (row) delete row.labels[key];
    var looks = Object.assign({}, state.looks), old = looks[key];
    delete looks[key];
    try { this.patchState({tiles: state.tiles.filter(function (t) { return t.id !== id; }), row: row, looks: looks}); } catch (e) { return Promise.reject(e); }
    if (old && old.picture) this.removePicture(key, old.picture);
    return this.tilesChanged().then(function () { return {ok: true, tiles: self.readState().tiles}; });
};
// --- names and pictures of the row's tiles (Launcher > Tiles) ----------------------------------------------------------------------------
Dock.prototype.picturePath = function (key, hash) { return path.join(this.pictureDir, catalog.pictureName(key, hash)); };
Dock.prototype.removePicture = function (key, hash) { try { fs.unlinkSync(this.picturePath(key, hash)); } catch (e) { /* already gone */ } };
// A tile of the row the user can give a name or a picture: any row key; a custom tile only while it exists.
function lookKeyError(state, key) {
    if (typeof key !== 'string' || !catalog.ROW_KEY.test(key)) return 'No tile with that key';
    if (key.indexOf('tile:') === 0 && !state.tiles.some(function (t) { return 'tile:' + t.id === key; })) return 'No tile with that id';
    return null;
}
Dock.prototype.patchLook = function (state, key, change) {
    var looks = Object.assign({}, state.looks), look = Object.assign({}, looks[key] || {}, change);
    Object.keys(look).forEach(function (k) { if (look[k] === null || look[k] === undefined) delete look[k]; });
    if (look.name || look.picture) {
        if (!looks[key] && Object.keys(looks).length >= MAX_LOOKS) throw new Error('At most ' + MAX_LOOKS + ' tiles can have their own name or picture');
        looks[key] = look;
    } else delete looks[key];
    this.patchState({looks: looks});
};
// A tile's picture (a PNG Buffer), or null to go back to its own icon (a custom tile: the launcher's letter). The file is named after
// the picture's hash, so the launcher, which keeps what it has drawn by path, shows a new picture at once. from: {library, librarySha}
// when the picture is an icon of the library (see LIBRARY_REF); anything else leaves the picture as the user's own.
Dock.prototype.setPicture = function (key, png, from) {
    var self = this, state = this.readState(), bad = lookKeyError(state, key), old = state.looks[key] && state.looks[key].picture, hash = null;
    if (bad) return Promise.reject(new Error(bad));
    try {
        if (png) {
            checkPicture(png);
            hash = crypto.createHash('sha1').update(png).digest('hex').slice(0, 12);
            atomicFile.write(fs, this.picturePath(key, hash), png);
        }
        var lib = png ? libraryOf(from) : null;
        this.patchLook(state, key, {picture: hash, library: lib ? lib.library : null, librarySha: lib ? lib.librarySha : null});
    } catch (e) {
        if (hash && hash !== old) this.removePicture(key, hash);
        return Promise.reject(e.code ? new Error('The picture could not be saved: ' + e.message) : e);
    }
    if (old && old !== hash) this.removePicture(key, old);
    return this.tilesChanged().then(function () { return self.statusTiles(); }).then(function (st) { st.ok = true; return st; });
};
// A tile's own name in the launcher, or null (or '') to go back to the app's. A custom tile is renamed in its editor (saveTile).
Dock.prototype.setName = function (key, name) {
    var self = this, state = this.readState(), bad = lookKeyError(state, key);
    if (bad) return Promise.reject(new Error(bad));
    if (key.indexOf('tile:') === 0) return Promise.reject(new Error('Rename a custom tile in its editor'));
    var clean = name === null || name === undefined ? '' : catalog.cleanLabel(name, '');
    if (name && !clean) return Promise.reject(new Error('That name cannot be shown'));
    try { this.patchLook(state, key, {name: clean || null}); } catch (e) { return Promise.reject(e); }
    return this.tilesChanged().then(function () { return self.statusTiles(); }).then(function (st) { st.ok = true; return st; });
};
Dock.prototype.picture = function (key) {
    var look = typeof key === 'string' ? this.readState().looks[key] : null;
    if (!look || !look.picture) return null;
    try { var png = fs.readFileSync(this.picturePath(key, look.picture)); return png.slice(0, 8).equals(PNG_SIGNATURE) ? png : null; } catch (e) { return null; }
};
Dock.prototype.statusTiles = function () { var st = this.readState(); return {tiles: st.tiles, looks: st.looks, maxTiles: MAX_TILES, maxTileActions: MAX_TILE_ACTIONS, lastTilePress: this.lastTilePress || null}; };
// The actions of the tile the launcher reports pressed (null for a tile that is gone). runActions (main.js) carries them out.
Dock.prototype.tilePressed = function (id) {
    var tile = this.readState().tiles.filter(function (t) { return t.id === id; })[0];
    if (!tile) return null;
    this.lastTilePress = {id: id, at: this.now()};
    return tile.actions;
};

// Back to Samsung's row as it is (the dashboard's Reset), without restarting the launcher: the next start shows it.
Dock.prototype.resetRow = function () {
    var self = this;
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    try { this.patchState({row: null}); } catch (e) { return Promise.reject(e); }
    var state = this.readState();
    return (state.enabled && !state.customApp ? this.refresh() : this.status());
};

// The dashboard's row editor (Launcher > Tiles): the whole row in its new order, without the tiles taken out. It goes the way the launcher's
// own row goes (setRow), so a row the launcher sends meanwhile simply replaces it, and the launcher is then told to read its lists.
Dock.prototype.editRow = function (order) {
    var self = this;
    return this.setRow(order, true).then(function () { return self.status(); });
};
// Apps hidden from All apps, by row key (the whole list each time). They stay on the row when they are there; the launcher reads its lists
// again (no restart). Kept apart from the row, so a row the launcher sends never brings them back.
Dock.prototype.setAllAppsHidden = function (keys) {
    var self = this;
    if (!Array.isArray(keys) || keys.length > 120 || keys.some(function (k) { return typeof k !== 'string' || !catalog.ROW_KEY.test(k); })) return Promise.reject(new Error('Invalid app list'));
    try { this.patchState({allAppsHidden: cleanKeys(keys)}); } catch (e) { return Promise.reject(e); }
    return this.tilesChanged().then(function () { return self.status(); });
};

// An app was installed or removed (from any store, Apps2Samsung, pkgcmd): the launcher found the package manager's database newer than
// its lists when it came on screen, and asks for this. The Home data is read again with the saved row and settings, the lists are always
// written (their date tells the launcher the change has been looked at) and the launcher is always told to read them again, without a
// restart: it compares them with what it shows and does nothing when they are the same, so a "reload" lost on the way (the agent
// reconnecting) or lists written meanwhile by another path are still delivered by the next pass. One more pass follows a little later: Samsung's web app registry can get the new app's row after the
// package manager has it. While another launcher change runs, the relist waits for it (up to a minute).
Dock.prototype.relist = function (followUp) {
    var self = this, state = this.readState();
    if (!state.enabled || state.customApp) return Promise.resolve({ok: false, error: 'The Vetro launcher is off'});
    if (this.busy) { this.relistPending = true; this.relistWhenFree(); return Promise.resolve({queued: true}); }
    this.busy = true; this.relistPending = false;
    var changed = false;
    return catalog.load(this.execute, this.catalogOptions(state)).then(function (c) {
        changed = self.saveLists(c);
    }).finally(function () {
        self.busy = false;
    }).then(function () {
        if (!followUp) self.relistLater();
        return self.tellReload();
    }).then(function () {
        if (self.pendingRow) self.drainRows().catch(function (e) { self.lastError = 'The launcher row was not saved: ' + e.message; });
        return {ok: true, changed: changed};
    });
};
Dock.prototype.relistWhenFree = function () {
    var self = this, tries = 0;
    if (this.relistRetry) return;
    this.relistRetry = setInterval(function () {
        if (self.busy && ++tries < 60000 / self.rowRetryMs) return;
        clearInterval(self.relistRetry); self.relistRetry = null;
        if (!self.busy && self.relistPending) self.relist().catch(function () {});
    }, this.rowRetryMs);
    if (this.relistRetry.unref) this.relistRetry.unref();
};
Dock.prototype.relistLater = function () {
    var self = this;
    if (this.relistTimer) clearTimeout(this.relistTimer);
    this.relistTimer = setTimeout(function () { self.relistTimer = null; self.relist(true).catch(function () {}); }, this.relistFollowMs);
    if (this.relistTimer.unref) this.relistTimer.unref();
};
// "reload" down the launcher's control pipe, when it runs: it reads its three lists again and makes its pages again if they changed.
Dock.prototype.tellReload = function () {
    this.reloadedAt = this.now();
    var line = 'p=$(cat ' + PID_FILE + ' 2>/dev/null); if [ -n "$p" ] && [ -d /proc/$p ] && [ -p ' + FIFO + ' ]; then ( exec 3<>' + FIFO + ' && echo reload >&3 ); fi; true';
    return this.execute(line, 5000).catch(function () {});
};

// The launcher's process draws Vetro UI's volume bar and number pad, so when it comes or goes (from the dashboard, the TV screen's tile,
// Restore the TV or the supervision) the keys the remote bridge holds back change too: the service is told, and the answer waits for it.
Dock.prototype.keysChanged = function () {
    var follow = null;
    if (this.onVolumeChange) { try { follow = this.onVolumeChange(); } catch (e) {} }
    return Promise.resolve(follow).catch(function () {});
};
['enable', 'disable', 'enableCustom', 'disableCustom'].forEach(function (name) {
    var inner = Dock.prototype[name];
    Dock.prototype[name] = function () {
        var self = this;
        return inner.apply(this, arguments).then(function (status) {
            return self.keysChanged().then(function () { return status; });
        }, function (error) {
            return self.keysChanged().then(function () { throw error; });
        });
    };
});

// Glass volume pill: the dock draws it for Vol+ and Vol- (the bridge holds those keys back). Only a change to the external volume arguments restarts the dock.
// onVolumeChange lets the service restart the remote bridge so the new key list takes effect.
Dock.prototype.setVolumePill = function (on) { return this.setKeyOption('volumePill', on); };
// Which edge of the screen the pill sits on. It is a start argument, so a running dock is restarted.
Dock.prototype.setVolumeEdge = function (edge) {
    var self = this;
    if (VOLUME_EDGES.indexOf(edge) < 0) return Promise.reject(new Error('Invalid value'));
    if (this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var state = this.readState();
    try { this.patchState({volumeEdge: edge}); }
    catch (e) { return Promise.reject(e); }
    // A custom launcher runs the same dock with the Vetro launcher off: restart it when a visible bar changes edge.
    if (!state.enabled && !(state.customApp && state.volumePill && state.volumeEdge !== edge)) return this.status();
    return this.refreshOr(function () { self.patchState({volumeEdge: state.volumeEdge}); }).then(function (status) {
        if (self.onReceiverChange && receiverActive(state) !== receiverActive(status)) self.onReceiverChange();
        return status;
    });
};
// The same for the number pad that replaces Samsung's 123 pad.
Dock.prototype.setNumberPad = function (on) { return this.setKeyOption('numberPad', on); };
Dock.prototype.setKeyOption = function (name, on) {
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    var patch = {}; patch[name] = on;
    return this.changeKeys(patch, on);
};
// Experimental: the volume bar also follows the level of a receiver on plain HDMI ARC/eARC (a start argument of the launcher).
Dock.prototype.setReceiverVolume = function (on) { return this.setKeyOption('receiverVolume', on); };
// Experimental: the same for one Bluetooth device that reports its own level (Vol only; Mute stays with Samsung).
Dock.prototype.setBluetoothVolume = function (on) { return this.setKeyOption('bluetoothVolume', on); };
// Experimental: the same for the plain optical output (Vol up/down on the TV remote; Samsung keeps the keys and Mute).
Dock.prototype.setOpticalVolume = function (on) { return this.setKeyOption('opticalVolume', on); };

// Saves the key switches, tells the service (the answer waits for that, so the page reads the result: it may turn the remote interception
// on for these keys) and restarts the running launcher, the Vetro one or the custom one, only when --receiver-volume, --bluetooth-volume or --optical-volume has to appear or go:
// the pill itself needs no restart. A restart that fails with the launcher down puts the old switches back and tells the service again.
Dock.prototype.changeKeys = function (patch, on) {
    var self = this, before = this.readState(), after = Object.assign({}, before, patch);
    var argsChanged = volumeArgs(before) !== volumeArgs(after);
    // The edge is a start argument. If it changed while a custom launcher's bar was off, turning the bar on must
    // restart only when the running process still has the old edge; an already current process is left alone.
    var edgeRestart = !!before.customApp && after.volumePill && before.appliedVolumeEdge !== after.volumeEdge &&
        (patch.volumePill !== undefined || argsChanged);
    var restart = (before.enabled || !!before.customApp) && (argsChanged || edgeRestart);
    if (restart && this.busy) return Promise.reject(new Error('Another launcher change is in progress'));
    var old = {}; Object.keys(patch).forEach(function (k) { old[k] = before[k]; });
    try { this.patchState(patch); }
    catch (e) { return Promise.reject(e); }
    function tell() {
        var follow = null;
        if (patch.receiverVolume === undefined && patch.bluetoothVolume === undefined && patch.opticalVolume === undefined && self.onVolumeChange) { try { follow = self.onVolumeChange(on); } catch (e) {} }
        return Promise.resolve(follow).catch(function () {});
    }
    if (!restart) return tell().then(function () { return self.status(); });
    return tell().then(function () {
        return self.refreshOr(function () { self.patchState(old); });
    }).then(function (status) {
        if (patch.receiverVolume !== undefined && self.onReceiverChange && receiverActive(before) !== receiverActive(status)) self.onReceiverChange();
        return status;
    }).catch(function (e) {
        return tell().then(function () { throw e; });
    });
};

// The volume bar and the number pad together (the TV screen's Vetro UI tile): one save, and the remote bridge is told once.
Dock.prototype.setKeys = function (on) {
    if (typeof on !== 'boolean') return Promise.reject(new Error('Invalid value'));
    return this.changeKeys({volumePill: on, numberPad: on}, on);
};

// The kind of picture a preview icon is, from its first bytes: a PNG, or a WebP (Samsung's own pictures for HDMI inputs on 2025 TVs, Tizen 9
// and 10, are WebP and a browser draws them; #297). Anything else is not served.
function imageType(data) {
    if (data.length >= 8 && data.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
    if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}
Dock.imageType = imageType;
Dock.volumeArgs = volumeArgs;
Dock.receiverActive = receiverActive;
Dock.bluetoothActive = bluetoothActive;
Dock.opticalActive = opticalActive;

// The file behind one tile of the preview: the app's own icon when the list names one that is a
// safe path, else the dock's packaged icon. Returns a Buffer (PNG or WebP) or null.
Dock.prototype.iconFile = function (slug) {
    if (!SLUG_RE.test(String(slug))) return null;
    var all = this.entries().concat(this.inputEntries(), this.allAppEntries(), this.hiddenAppEntries()), entry = all.filter(function (e) { return e.slug === slug; })[0];
    var systemIcon = slug === 'settings' || slug === 'samsunghome';
    if (!entry && !systemIcon) return null;
    var files = [];
    if (entry && entry.icon && catalog.iconPathOk(entry.icon)) files.push(entry.icon);
    files.push(path.join(this.dir, 'res', 'icons', slug + '.png'));
    // Local app-only runs use source assets; WGTs carry the same files under native/dock/res.
    if (systemIcon) files.push(path.join(__dirname, '..', '..', 'dock', 'res', 'icons', slug + '.png'));
    for (var i = 0; i < files.length; i++) {
        try {
            var data = fs.readFileSync(files[i]);
            if (data.length <= 1048576 && imageType(data)) return data;
        } catch (e) { /* next */ }
    }
    return null;
};

// Samsung's Home on screen as the window manager sees it. On 2021 (Q80A) and Tizen 9 (S90C) firmware the fullscreen app key can keep
// naming the app under Samsung Home (cobalt-yt or org.tizen.tv-viewer), so csfs's own window is asked too: shown, it is mapped (Map V),
// visible (Vis 1), not iconified (Icon 0) and not fully covered (Vsbt not 2, not negative); after Back it stays mapped with Icon 1 and
// Vsbt 2. A csfs window that is not mapped (Map N, Vis 0, Vsbt -1: the Q80A's own capture of 2026-11-17 has one) is not on screen.
// The row is anchored on Map (V or N) followed by Frame (0 or 1), which sits at NF-4, or at NF-5 when the TP column of 2022 and later
// firmware is filled; whatever the HWC_ST column holds. A row with no such anchor (a layout not seen yet) falls back to the older rule
// that counted Icon and Vsbt from the end, so an unknown layout keeps Home rather than closing it. Only csfs's window counts: on 2022
// and later the key names the Home already, and a preloaded media hub window must not keep the Home open. A TV without
// enlightenment_info answers from the key alone.
var HOME_ON_SCREEN_AWK = '$NF ~ /com[.]samsung[.]tv[.]csfs.bin.csfs[.]dll$/ { m = 0; if (NF >= 8 && $(NF-4) ~ /^[VN]$/ && $(NF-3) ~ /^[01]$/) m = NF - 4; else if (NF >= 9 && $(NF-5) ~ /^[VN]$/ && $(NF-4) ~ /^[01]$/) m = NF - 5; if (m) { if ($m == "V" && $(m-1) == "1" && $(m-2) == "0" && $(m-3) ~ /^[0-9]+$/ && $(m-3) != 2) f = 1 } else if (NF >= 8 && $(NF-6) == 0 && $(NF-7) != 2) f = 1 } END { exit !f }';

function idleHomeScript(allowKill) {
    var kill = allowKill ? (PREVIEW_OFF + '; ' + HOME_KILL.concat([PREVIEW_UNIT]).map(function (id) { return 'app_launcher -k ' + id + ' >/dev/null 2>&1'; }).join('; ') + '; ') : '';
    return [
        'f=$(vconftool get memory/appfw/current_fullscreen_appid 2>/dev/null | sed -n "s/.*value = \\([^ (]*\\).*/\\1/p")',
        'case "$f" in com.samsung.tv.csfs|com.samsung.tv.home.*|com.samsung.tv.coba.*) echo fg; exit 0;; esac',
        'h=$(vconftool get memory/avoc/home_shown 2>/dev/null | sed -n "s/.*value = \\(-*[0-9][0-9]*\\).*/\\1/p"); [ "$h" = "1" ] && { echo fg; exit 0; }',
        'enlightenment_info -topvwins 2>/dev/null | awk \'' + HOME_ON_SCREEN_AWK + '\' && { echo fg; exit 0; }',
        'csfs=0; help=0',
        'if pidof ' + HOME_APP + ' >/dev/null 2>&1 || grep -qE "(^|[._])csfs$" /proc/[0-9]*/comm 2>/dev/null; then csfs=1; fi',
        'if pidof com.samsung.tv.home.sidebar com.samsung.tv.home.media ' + PREVIEW_UNIT + ' >/dev/null 2>&1 || grep -qE "(home\\.sidebar|home\\.media|view-updater)$" /proc/[0-9]*/comm 2>/dev/null; then help=1; fi',
        'if [ "$csfs" -eq 0 ] && [ "$help" -eq 0 ]; then echo off; exit 0; fi',
        allowKill ? (kill + 'if [ "$csfs" -eq 1 ]; then echo closed:csfs; else echo closed:helpers; fi')
            : 'if [ "$csfs" -eq 1 ]; then echo bg:csfs; else echo bg:helpers; fi'
    ].join('\n');
}

Dock.prototype.noteWake = function () {
    this.wakeHomePending = true;
    this.wakeSeenAt = this.now();
};

Dock.prototype.maintainIdleHome = function (state) {
    if (!state || !state.enabled || state.customApp || state.closeIdleHome === false) return Promise.resolve();
    if (this.uptime() < BOOT_WINDOW_S) return Promise.resolve();
    // Given up (#41): Samsung started its Home again right after each of the last closes. No more checks or closes in this run.
    if (this.idleHomeStopped) { this.wakeHomePending = false; return Promise.resolve(); }
    var now = this.now();
    if (this.homeCheckedAt === null) this.homeCheckedAt = now;
    var wakeDue = !!(this.wakeHomePending && this.wakeSeenAt !== null && now - this.wakeSeenAt >= WAKE_HOME_DELAY_MS);
    var pollDue = now - this.homeCheckedAt >= HOME_CHECK_INTERVAL_MS;
    if (!wakeDue && !pollDue) return Promise.resolve();
    this.homeCheckedAt = now;
    // Each close Samsung undid doubles the wait: 10 min, then 20.
    var idleDue = !this.idleHomeClosed && this.homeIdleSince !== null && now - this.homeIdleSince >= IDLE_HOME_MS * Math.pow(2, this.idleHomeReturns);
    var allowKill = wakeDue || idleDue;
    var self = this;
    return this.execute(wrap(idleHomeScript(allowKill)), 8000).then(function (r) {
        if (!r || r.exit_code || r.timed_out) return;
        var out = String(r.stdout || '').trim();
        var t = self.now();
        if (wakeDue) self.wakeHomePending = false;
        // Samsung's Home running again at the first check after a close (in the background, or closed again by a wake sweep) is
        // Samsung starting it at once, not the user: count it, and stop after IDLE_HOME_RETURNS_MAX in a row.
        var undone = self.idleHomeJustClosed && (out === 'bg:csfs' || out === 'closed:csfs');
        self.idleHomeJustClosed = false;
        if (undone) {
            self.idleHomeReturns = (self.idleHomeReturns || 0) + 1;
            if (self.idleHomeReturns >= IDLE_HOME_RETURNS_MAX) self.idleHomeStopped = true;
        }
        if (out === 'fg' || out === 'off') {
            self.homeIdleSince = null;
            self.idleHomeClosed = false;
            self.idleHomeReturns = 0;   // Home stayed closed, or the user has it on screen: the count starts again
            return;
        }
        if (out.indexOf('closed') === 0) {
            self.idleHomeClosed = true;
            self.homeIdleSince = null;
            self.idleHomeClears = (self.idleHomeClears || 0) + 1;
            self.idleHomeAt = t;
            self.idleHomeJustClosed = true;
            return;
        }
        if (out === 'bg:csfs') {
            if (self.idleHomeClosed) {
                self.idleHomeClosed = false;
                self.homeIdleSince = t;
            } else if (self.homeIdleSince === null) {
                self.homeIdleSince = t;
            }
            return;
        }
        if (out === 'bg:helpers') {
            if (!self.idleHomeClosed && self.homeIdleSince === null) self.homeIdleSince = t;
        }
    }).catch(function () {});
};

// After a boot Samsung's own Home is started by the TV and sits idle (~140 MB); the dock closes it only after a Home press,
// and enable() only when the switch is turned on. So once per service run, when the dock is up and the boot has settled, close
// it. Never during the boot window (the Q80A stalls without it), and only once: opening it again from the dock is deliberate.
// From #278 by swiezaczek: never while Samsung's Home is the app on screen (memory/appfw/current_fullscreen_appid), Home's
// sidebar and media hub too (on 2022 and later TVs the media hub is the Home you see, 63-118 MiB in the diagnostics) and the preview
// updater, with idleHomeScript; and done only once the command ran: a Home on screen, a busy agent or a failure is asked again
// at the next round. The probe counts the media hub and the sidebar as Samsung's Home as well.
Dock.prototype.closeHomeOnce = function (samsungHome) {
    if (this.homeClosed || this.uptime() < BOOT_WINDOW_S) return Promise.resolve();
    // Only the run of the service that came up with the TV does it: after a later restart (an update, a crash) a Samsung
    // Home on screen is one the user opened from the launcher, and closing it would take it away from them.
    if (!samsungHome || this.serviceStart >= BOOT_WINDOW_S) { this.homeClosed = true; return Promise.resolve(); }
    var self = this;
    return this.execute(wrap(idleHomeScript(true)), 8000).then(function (r) {
        if (!r || r.exit_code || r.timed_out || String(r.stdout || '').trim() === 'fg') return;
        self.homeClosed = true;
    }).catch(function () {});
};

// The Vetro launcher at power-on (#206; the owner's choice of 2026-11-19). Firmware that boots through a "root app" (2022 and later:
// it has get_root_app) puts tv-viewer in front at every cold boot while Autorun Smart Hub is off, which the launcher needs (or
// Samsung's Home comes up over it): the TV powered on into Live TV or the last input, and Live TV sat in Samsung's "Now playing".
// So Vetro opens its own launcher once, as soon as it runs after the boot, while tv-viewer is still the app in front (the user has
// chosen nothing yet). Only the run of the service that came up with the TV, only in the first minutes, only in the Vetro launcher
// mode, never on 2021 firmware (there the same setting only shows the last input, as before).
var POWER_ON_WINDOW_S = 420;
Dock.prototype.showAtPowerOn = function (state) {
    if (this.powerOnShown || !state || state.customApp || state.enabled !== true || this.serviceStart >= BOOT_WINDOW_S || this.uptime() > POWER_ON_WINDOW_S) return Promise.resolve();
    this.powerOnShown = true;
    var line = '[ -e /usr/bin/get_root_app ] || exit 0; ' +
        'case "$(vconftool get memory/window_system/screensaver_on_off 2>/dev/null)" in *"value = True"*|*"value = TRUE"*|*"value = 1 "*) exit 0;; esac; ' +
        'case "$(vconftool get memory/appfw/current_fullscreen_appid 2>/dev/null)" in *"value = org.tizen.tv-viewer ("*) ;; *) exit 0;; esac; ' +
        'p=$(cat ' + PID_FILE + ' 2>/dev/null); if [ -n "$p" ] && [ -d /proc/$p ] && [ -p ' + FIFO + ' ]; then ( exec 3<>' + FIFO + ' && echo show >&3 ) && echo shown; fi; true';
    var self = this;
    return this.execute(wrap(line), 6000).then(function (r) { if (r && /shown/.test(r.stdout || '')) self.mark('shownAtPowerOn'); }).catch(function () {});
};

// Called every few seconds by the service, and at once when the root agent connects. Starts the
// dock after a boot or a crash while it is switched on. It never switches the setting off: a slow
// boot must not cost the user the launcher for good, so after repeated failures it keeps trying
// every few minutes and reports the reason.
// Samsung's picture mode for its Home (avocd "NewHome", picture mode 327705, memory/avoc/home_shown 1): csfs sets it while its Home is
// on screen and hands it back (AvocSetNewHome(0)) when another app takes the screen, from a fullscreen-app callback it drops when it
// stops. With Vetro's launcher on Home csfs is closed or never shown, so the flag can stay on under every app: on an S95C the video then
// played in Home's mode with motion smoothing off (export with the launcher on: 327705, home_shown 1, motionPlus 0; off: Movie, 0, 2).
// This does what csfs does: when the flag is on and the app on screen is not Samsung's Home, SetNewHome 0. Tizen 6.0 has neither the
// key nor the method, so there it does nothing. It rides on the supervision's cheap check (one root command per round, 10-60 s) and the
// launcher runs it too, 3 s after it hides (Program.cs HomePictureOff). Ghidra/ilspy: csfs FSAVMuteControl.AvocSettingOffByAppId, libavoc SetNewHome (i).
var HOME_PICTURE_SCRIPT = 'h=$(vconftool get memory/avoc/home_shown 2>/dev/null | sed -n "s/.*value = \\(-*[0-9][0-9]*\\).*/\\1/p"); ' +
    'f=$(vconftool get memory/appfw/current_fullscreen_appid 2>/dev/null | sed -n "s/.*value = \\([^ ]*\\).*/\\1/p"); ' +
    '[ "$h" = 1 ] || exit 0; case "$f" in com.samsung.tv.csfs|com.samsung.tv.home.*|com.samsung.tv.coba.*) exit 0;; esac; ' +
    'busctl --timeout=3 call org.tizen.tv.avoc /org/tizen/tv/avoc org.tizen.tv.avoc.AvOutputControl SetNewHome i 0 >/dev/null 2>&1 && echo cleared';

// Each round first takes back API access a failed revoke left behind (revokeStaleApi), in every mode, Vetro launcher and off included.
Dock.prototype.supervise = function (agentConnected) {
    var self = this;
    if (!agentConnected || this.busy || !this.readState().customApiGranted) return this.superviseRound(agentConnected);
    return this.revokeStaleApi().catch(function () { return null; }).then(function () { return self.superviseRound(agentConnected); });
};

Dock.prototype.superviseRound = function (agentConnected) {
    var self = this, state = this.readState(), custom = !!state.customApp;
    if ((!state.enabled && !custom) || this.busy || !agentConnected || this.now() < this.nextTry) return Promise.resolve(null);
    if (!this.installed()) return Promise.resolve(null);
    var supNow = this.now();
    if (this.lastSuperviseAt !== null && supNow - this.lastSuperviseAt >= WAKE_GAP_MS) this.noteWake();
    this.lastSuperviseAt = supNow;
    this.busy = true;
    if (this.agentSeenAt === null) { this.agentSeenAt = supNow; this.mark('agentSeen'); }
    return this.healHome(state).then(function () { return self.runningNow(); }).then(function (c) {
        // The cheap check is enough while the launcher runs. "Not running" is confirmed by the full probe before anything is
        // started, and once after the boot window the full probe says whether Samsung's idle Home is up (closeHomeOnce).
        if (!c.cheap) return c;
        if (!c.running || (!self.homeClosed && self.uptime() >= BOOT_WINDOW_S && self.serviceStart < BOOT_WINDOW_S)) return self.probe();
        return c;
    }).then(function (p) {
        // A warning left by an earlier failed supervision round is stale once the dock is seen running.
        // The launcher lives in its own unit, so it survives the service: after the package was installed again over a
        // running Vetro (an upgrade through the installer, not through self-update) the process found here is the OLD
        // build, which knows neither the new start options nor the new command words. It is started again, once.
        var stale = p.running && self.otherBuild(state, p);
        // The other way the old lists reach a new launcher: the TV restarted after such an install, and the quick start after the boot
        // used the lists the older Vetro had written. They have no All apps list (this build always writes one next to the apps list)
        // and no row keys, so All apps is nearly empty and no tile can be moved. Once the boot has settled the launcher is started
        // again, once per run, from lists this build reads from Samsung's Home.
        var oldLists = p.running && !custom && !self.relisted && self.uptime() >= BOOT_WINDOW_S && self.hasSavedApps() && !fs.existsSync(self.allAppsFile);
        if (stale || oldLists) {
            self.relisted = true; self.refreshPending = false;
            return self.launch(false).then(function () { self.failures = 0; self.superviseFailed = false; self.lastError = null; self.up(); return 'started'; });
        }
        if (p.running) { self.failures = 0; if (self.superviseFailed) { self.superviseFailed = false; self.lastError = null; } self.up(); return self.closeHomeOnce(p.samsungHome).then(function () { return self.maintainIdleHome(state); }).then(function () { return self.showAtPowerOn(state); }).then(function () { return self.refreshCatalogLater(); }).then(function () { return 'running'; }); }
        return self.launch(true).then(function () { self.failures = 0; self.superviseFailed = false; self.lastError = null; self.up(); return self.refreshCatalogLater(); }).then(function () { return 'started'; });
    }).then(function (result) {
        if (!custom) return result;
        return self.checkCustomApp(state.customApp).then(function (gone) {
            return gone || self.allowCustomApi().then(function () { return result; });
        });
    }).catch(function (e) {
        self.failures++; self.superviseFailed = true;
        var first = self.uptime() < BOOT_WINDOW_S ? RETRY_BOOT_MS : RETRY_FIRST_MS;
        self.nextTry = self.now() + Math.min(RETRY_MAX_MS, first * Math.pow(2, Math.min(self.failures, 8) - 1));
        if (custom && self.failures >= CUSTOM_MAX_FAILURES) return self.giveUpCustom('the launcher process did not start after ' + self.failures + ' tries. ' + e.message);
        self.lastError = (self.failures >= 4 ? 'The dock has not started after ' + self.failures + ' tries; Vetro keeps trying. ' : '') + e.message;
        return 'failed';
    }).finally(function () { self.busy = false; });
};

// A build of the custom mode before 0.5.0 final disabled Samsung's Home and flagged it in the state. That package must
// never stay disabled across a boot, so the first supervision round with the agent connected puts it back and clears
// the flag. A failure is kept for the next round and does not stop the supervision.
Dock.prototype.healHome = function (state) {
    var self = this;
    if (!state.customHomeDisabled || !this.home || typeof this.home.restore !== 'function') return Promise.resolve();
    return this.home.restore().then(function () { self.patchState({customHomeDisabled: false}); }).catch(function (e) {
        self.lastError = 'Samsung Home was disabled by an earlier version and could not be put back yet: ' + e.message;
    });
};

// Custom mode only: about once a minute the chosen app is looked up. Two lookups in a row that say it is gone
// (uninstalled, disabled) end the mode, since the Home key would open nothing. A lookup that fails is not an answer.
// The minute is counted from the first supervision round of this run, by the clock: the rounds slow down while the
// launcher keeps running (plugin-launcher.js), and a count of rounds would stretch the minute with them.
Dock.prototype.checkCustomApp = function (appId) {
    var self = this, now = this.now();
    if (!this.appCheck) return Promise.resolve(null);
    if (this.appCheckedAt === null) { this.appCheckedAt = now; return Promise.resolve(null); }
    if (now - this.appCheckedAt < APP_CHECK_MS) return Promise.resolve(null);
    this.appCheckedAt = now;
    return this.appCheck(appId).then(function (c) {
        if (c && c.ok === true) {
            self.goneRounds = 0;
            // A state from a build that did not keep the package id: learned here, used by allowCustomApi on this round.
            if (c.packageId && SMACK_PKG_RE.test(c.packageId) && self.readState().customPackage !== c.packageId) try { self.patchState({customPackage: c.packageId}); } catch (e) { /* tried again in a minute */ }
            return null;
        }
        if (++self.goneRounds < APP_GONE_ROUNDS) return null;
        return self.giveUpCustom((c && c.reason) || 'the app is no longer available.');
    }, function () { return null; });
};

module.exports = {MAX_TILES: MAX_TILES, MAX_LOOKS: MAX_LOOKS, checkPicture: checkPicture, cleanTiles: cleanTiles, cleanLooks: cleanLooks, HOME_PICTURE_SCRIPT: HOME_PICTURE_SCRIPT, HOME_ON_SCREEN_AWK: HOME_ON_SCREEN_AWK, idleHomeScript: idleHomeScript, parseAudio: parseAudio, rowAfter: rowAfter, cleanRow: cleanRow, Dock: Dock, runningCheck: runningCheck, parseCheck: parseCheck, STATE_FILE: STATE_FILE, APPS_FILE: APPS_FILE, CUSTOM_APPS_FILE: CUSTOM_APPS_FILE,
    customCandidate: customCandidate, customAppCheck: customAppCheck, apiAccessScript: apiAccessScript, hexLabel: hexLabel, LOG_FILE: LOG_FILE, shardCardText: shardCardText, cleanCards: cleanCards};
