'use strict';
// The Vetro launcher as a bundled plugin (docs/PLUGIN-ARCHITECTURE.md, step 2).
//
// What moved here from main.js: the supervision timer that starts the launcher again after a boot or a crash, and the
// three routes that the dashboard and scripts use. What did not move: the Dock object itself (dock.js), because the
// updater still stops and restarts the launcher around an update; that goes through the plugin's own hooks later.
//
// The old URLs keep working: main.js forwards /dock and /dock/icon to the routes below with host.dispatch(), so no
// client changes. The same routes are also reachable as /plugins/launcher/api/<sub>.
//
//   GET  api/status   the launcher's state and the preview of its list      (was GET /dock)
//   POST api/action   {action: enable|disable|refresh|fixTizenTube|noMotion|nameLabels|homeShortcut|showOnWake|sourcesPage|controlCenterHint|receiverVolume|bluetoothVolume|opticalVolume|clock|cards|resetRow|row|allAppsHidden|appStore|enableCustom|disableCustom|customApi, on, cards, store, appId, row, keys}     (was POST /dock)
//   GET  api/icon     ?slug=<tile>  the PNG of a tile                       (was GET /dock/icon)
//   GET  api/card        ?plugin=<id>  the Control center card of a Shard, as text lines (the launcher has no JSON parser): see dock.js shardCardText
//   POST api/card-select ?plugin=<id>&row=<row id>  choose a row of that card; answers the card as it is after the choice
//   POST api/open     ?slug=<tile>  start the app of a tile a plugin has taken over (the launcher calls this; answers 202 at once)
//   POST api/row      {row: [key...]}  the launcher's row as the user left it (moved, taken out, added from All apps)
//   POST api/relist   an app was installed or removed: the launcher asks for its lists again (answers 202 at once)
//   GET  api/tiles      the custom tiles {tiles, maxTiles, maxTileActions}
//   POST api/tiles      {action: save, tile: {id?, label, actions}} | {action: delete, id}   (the dashboard's Launcher > Tiles)
//   GET  api/picture    ?key=<row key>  the picture uploaded for a tile of the row (an app, an input, Live TV or a custom tile)
//   POST api/picture    ?key=<row key>  {png: <base64>, library?: {library: <pack/id>, librarySha: <sha256>}} a new picture (an icon of the
//                       icon library says which), or {png: null} to go back to the tile's own icon
//   POST api/name       {key, name}  a tile's own name in the launcher, or name null to go back to the app's
//   POST api/tile       ?id=<tile>  the launcher reports a press of a custom tile; its actions run here (from the TV only; answers 202 at once)
//   GET  api/home-wait  ?ms=<1000..30000>  a custom Home app with another app in front waits here for the next Home press: answered
//                       {home: true, id} by that press, {home: false} after ms (from the TV only; one waiter, the newest)
//   POST api/home-press the launcher asks before it launches the custom Home app: {taken: true} when the waiting app took the press
//   POST api/home-ack   ?id=<press>&take=1|0  the waiting app's answer to {home: true}; take=0 (or no answer in time) launches it as before
//                       The app reads these answers only while the owner lets it use Vetro (action customApi, dock.js setCustomApi).
//
// Plain ES5, like every module the TV loads.

// ?slug=... read straight from the query string: the one parameter does not need a URL parser.
var homeCleanup = require('./home-cleanup.js');

var SLUG_QUERY_RE = /[?&]slug=([^&#]*)/;
var MS_QUERY_RE = /[?&]ms=([^&#]*)/, TAKE_QUERY_RE = /[?&]take=([^&#]*)/;
var PLUGIN_QUERY_RE = /[?&]plugin=([^&#]*)/, ROW_QUERY_RE = /[?&]row=([^&#]*)/, ID_QUERY_RE = /[?&]id=([^&#]*)/, KEY_QUERY_RE = /[?&]key=([^&#]*)/;
var auth = require('./auth.js');
// A tile's picture is sent as base64 in JSON: 512 KB of PNG is about 683 KB of text.
var PICTURE_BODY = 768 * 1024;
function queryOf(re, rawUrl) {
    var m = re.exec(rawUrl || '');
    if (!m) return undefined;
    try { return decodeURIComponent(m[1].replace(PLUS_RE, ' ')); } catch (e) { return undefined; }
}
var PLUS_RE = /\+/g;
function slugOf(rawUrl) {
    var m = SLUG_QUERY_RE.exec(rawUrl || '');
    if (!m) return undefined;
    try { return decodeURIComponent(m[1].replace(PLUS_RE, ' ')); } catch (e) { return undefined; }
}

var TICK_MS = 2000;          // how often the supervision looks at the root agent
var ROUND_TICKS = 5;         // every 5th tick (10 s) the launcher is checked even if nothing changed
// Once it has been seen running a few rounds in a row nothing changes for hours, so the check slows down: 10 s, then 30 s, then
// 60 s, never longer, so a crash is still noticed within a minute. Back to 10 s at once after anything that changes it: an
// action from the dashboard, the root agent coming back, a round that did not find it running (a failure, a start), and any
// start or stop of the process (its `changes` counter, which also covers the restart after an update).
var SLOW_AFTER = 3;          // rounds in a row found running before each step
function roundTicks(streak) { return streak < SLOW_AFTER ? ROUND_TICKS : streak < 2 * SLOW_AFTER ? 15 : 30; }

// Home over an app, for a custom Home app (api/home-wait, home-press, home-ack). Launched by Home, the app makes the TV treat the
// press as an app switch, and the app in front pauses (its video too) even under a see-through window. Handed the press
// instead, the custom app can draw a bar over the app that goes on playing, as Vetro's own launcher does with its notification
// window. The launcher still launches it when nothing waits, when the app declines (Home again over its own bar) and when it
// does not answer within HOME_ACK_MS, so a stuck app never leaves Home dead.
var HOME_WAIT_MS = 25000, HOME_WAIT_MIN_MS = 1000, HOME_WAIT_MAX_MS = 30000, HOME_ACK_MS = 1200;
function homeWaitMs(raw) {
    var n = parseInt(raw, 10);
    return isFinite(n) ? Math.max(HOME_WAIT_MIN_MS, Math.min(HOME_WAIT_MAX_MS, n)) : HOME_WAIT_MS;
}

// dock: a Dock from dock.js. options.tickMs: the supervision interval (tests). options.runActions(actions): carries out a custom tile's
// actions (main.js runActions, the Remapper's); without it a tile press is answered and does nothing. Everything else the plugin needs from the shell comes in ctx.vetro (bundled plugins only):
//   agentConnected()          whether the root agent is connected
//   json(res, obj, code)      Vetro's JSON answer
//   readJson(req, res, cb)    reads and checks a JSON object body, answers 400/408/413 itself
function definition(dock, options) {
    var tickMs = options && options.tickMs || TICK_MS;
    var timers = options && options.timers || {setInterval: function (f, ms) { return setInterval(f, ms); }, clearInterval: function (t) { clearInterval(t); }};
    return {
        id: 'launcher',
        name: 'Launcher',
        version: '1.1.0',
        apiVersion: 1,
        bundled: true,
        author: 'Vetro',
        description: 'The minimal launcher that replaces Samsung\'s Home while it is switched on.',
        permissions: ['exec'],     // it runs root commands through the agent; a label, as for every plugin
        create: function (ctx) {
            var vetro = ctx.vetro, timer = null, agentWas = false, hadAgent = false, ticks = 0, streak = 0, seenChanges = dock.changes;
            var homeWait = null, homePress = null, homeSeq = 0;
            var setT = options && options.setTimeout || setTimeout, clearT = options && options.clearTimeout || clearTimeout;

            function endHomeWait(answer) {
                var w = homeWait;
                if (!w) return;
                homeWait = null; clearT(w.timer);
                vetro.json(w.res, answer);
            }
            function endHomePress(taken, how) {
                var p = homePress;
                if (!p) return;
                homePress = null; clearT(p.timer);
                dock.lastHomeHandOff = { at: Date.now(), how: how };
                vetro.json(p.res, { taken: !!taken });
            }

            function tick() {
                var up = !!vetro.agentConnected(), edge = up && !agentWas;
                if (edge) {
                    if (hadAgent && typeof dock.noteWake === 'function') dock.noteWake();
                    hadAgent = true;
                }
                agentWas = up;
                if (edge || dock.changes !== seenChanges) { seenChanges = dock.changes; streak = 0; }
                if (edge || ++ticks >= roundTicks(streak)) {
                    ticks = 0;
                    Promise.resolve(dock.supervise(up)).then(function (result) { streak = result === 'running' ? streak + 1 : 0; },
                        function () { streak = 0; /* the next round tries again */ });
                }
            }

            // "Rebuild the list" also takes the Home lines of apps that are gone out of Samsung's Home row (left by uninstalls made
            // with pkgcmd): the launcher's list is built from that row, so this is the one place a user looks when a tile is dead.
            // A failure here never stops the rebuild.
            function rebuild() {
                var sweep = typeof dock.execute === 'function' ? homeCleanup.sweep(dock.execute).catch(function () { return null; }) : Promise.resolve(null);
                return sweep.then(function (cleaned) {
                    return dock.refresh().then(function (status) {
                        return cleaned && cleaned.found && cleaned.found.length ? Object.assign({}, status, {cleaned: cleaned}) : status;
                    });
                });
            }

            function action(p) {
                if (p.action === 'enable') return dock.enable();
                if (p.action === 'disable') return dock.disable();
                if (p.action === 'homeShortcut') return dock.setHomeShortcut(p.appId === null ? null : {appId: p.appId, label: p.label});
                if (p.action === 'refresh') return rebuild();
                if (p.action === 'fixTizenTube') return dock.setFixTizenTube(p.on);
                if (p.action === 'noMotion') return dock.setNoMotion(p.on);
                if (p.action === 'nameLabels') return dock.setNameLabels(p.on);
                if (p.action === 'showOnWake') return dock.setShowOnWake(p.on);
                if (p.action === 'sourcesPage') return dock.setSourcesPage(p.on);
                if (p.action === 'controlCenterHint') return dock.setControlCenterHint(p.on);
                if (p.action === 'clock') return dock.setClock(p.clock);
                if (p.action === 'closeIdleHome') return dock.setCloseIdleHome(p.on);
                if (p.action === 'volumePill') return dock.setVolumePill(p.on);
                if (p.action === 'receiverVolume') return dock.setReceiverVolume(p.on);
                if (p.action === 'bluetoothVolume') return dock.setBluetoothVolume(p.on);
                if (p.action === 'opticalVolume') return dock.setOpticalVolume(p.on);
                if (p.action === 'volumeEdge') return dock.setVolumeEdge(p.edge);
                if (p.action === 'numberPad') return dock.setNumberPad(p.on);
                if (p.action === 'cards') return dock.setCards(p.cards);
                if (p.action === 'resetRow') return dock.resetRow();
                if (p.action === 'row') return dock.editRow(p.row);
                if (p.action === 'allAppsHidden') return dock.setAllAppsHidden(p.keys);
                if (p.action === 'appStore') return dock.setAppStore(p.store);
                if (p.action === 'useSourceImages' || p.action === 'connectedSourcesOnly' || p.action === 'hideTvSource') return dock.setSourceOption(p.action, p.on);
                if (p.action === 'enableCustom') return dock.enableCustom(p.appId);
                if (p.action === 'disableCustom') return dock.disableCustom();
                if (p.action === 'customApi') return dock.setCustomApi(p.on);
                return Promise.reject(new Error('Invalid dock action'));
            }

            return {
                // Switching the plugin on or off only starts or stops the supervision. The launcher process has its own
                // switch (POST api/action), which also handles Samsung's autorun, so stopping here never kills it.
                start: function () {
                    if (timer) return;
                    agentWas = false; hadAgent = false; ticks = 0; streak = 0;
                    timer = timers.setInterval(tick, tickMs);
                    if (timer && timer.unref) timer.unref();
                },
                stop: function () {
                    if (timer) timers.clearInterval(timer);
                    timer = null;
                    endHomeWait({ home: false });
                    endHomePress(false, 'stopped');
                },
                status: function () {
                    var state = dock.readState();
                    return { enabled: !!state.enabled || !!state.customApp, installed: dock.installed() };
                },
                route: function (req, res, sub) {
                    if (sub === 'status' && req.method === 'GET') {
                        dock.status({ preview: true }).then(function (d) { vetro.json(res, d); })
                            .catch(function (e) { vetro.json(res, { error: e.message }, 503); });
                        return true;
                    }
                    if (sub === 'action' && req.method === 'POST') {
                        streak = 0;
                        vetro.readJson(req, res, function (p) {
                            action(p).then(function (d) { vetro.json(res, d); })
                                .catch(function (e) { vetro.json(res, { ok: false, error: e.message }, 409); });
                        });
                        return true;
                    }
                    // The launcher asks for this when a plugin has taken a tile over (a seventh column "shard" in its list). Answers at once
                    // and starts the app afterwards: a plugin may need a minute to get ready, and the launcher must not wait or start it too.
                    // When the root agent is disconnected (boot, standby wake, channel drop), refuse with 503 so the launcher immediately
                    // falls back to app_launcher -s instead of leaving a dead tile behind a 202.
                    if (sub === 'open' && req.method === 'POST') {
                        var slug = slugOf(req.url);
                        if (!dock.shardEntry(slug)) { vetro.json(res, { ok: false, error: 'No plugin tile with that name' }, 404); return true; }
                        if (typeof vetro.agentConnected === 'function' && !vetro.agentConnected()) {
                            vetro.json(res, { ok: false, error: 'Root agent is not connected' }, 503);
                            return true;
                        }
                        vetro.json(res, { ok: true }, 202);
                        dock.openEntry(slug).catch(function () { /* openEntry never rejects; belt and braces */ });
                        return true;
                    }
                    // A Shard's Control center card. Always 200 with text, even when the Shard is off or fails ("status unavailable"): the launcher
                    // reads the answer, never an HTTP error. The Shard's own code runs here, in the service, behind the plugin host's checks and timeouts.
                    if ((sub === 'card' && req.method === 'GET') || (sub === 'card-select' && req.method === 'POST')) {
                        var shard = queryOf(PLUGIN_QUERY_RE, req.url), work = sub === 'card' ? dock.shardCardRead(shard) : dock.shardCardSelect(shard, queryOf(ROW_QUERY_RE, req.url));
                        work.then(function (text) {
                            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
                            res.end(text);
                        }).catch(function () { vetro.json(res, { error: 'card unavailable' }, 500); });
                        return true;
                    }
                    // The launcher sends its row after the user moved a tile, took one out or added one from All apps (row keys in order).
                    if (sub === 'row' && req.method === 'POST') {
                        vetro.readJson(req, res, function (p) {
                            dock.setRow(p && p.row).then(function () { vetro.json(res, { ok: true }); })
                                .catch(function (e) { vetro.json(res, { ok: false, error: e.message }, 409); });
                        });
                        return true;
                    }
                    // The launcher came on screen and found the package manager's database newer than its lists (an app was installed or
                    // removed). It does not wait: the lists are read again here and the launcher is told to reload them when they changed.
                    if (sub === 'relist' && req.method === 'POST') {
                        vetro.json(res, { ok: true }, 202);
                        dock.relist().catch(function () { /* the next time the launcher comes on screen it asks again */ });
                        return true;
                    }
                    if (sub === 'tiles' && req.method === 'GET') {
                        var st = dock.statusTiles();
                        vetro.json(res, st);
                        return true;
                    }
                    if (sub === 'tiles' && req.method === 'POST') {
                        vetro.readJson(req, res, function (p) {
                            var work = p.action === 'save' ? dock.saveTile(p.tile) : p.action === 'delete' ? dock.deleteTile(p.id) : Promise.reject(new Error('Unknown tile action'));
                            work.then(function (d) { vetro.json(res, d); }).catch(function (e) { vetro.json(res, { ok: false, error: e.message }, 409); });
                        });
                        return true;
                    }
                    if (sub === 'picture' && req.method === 'GET') {
                        var pic = dock.picture(queryOf(KEY_QUERY_RE, req.url));
                        if (!pic) { vetro.json(res, { error: 'icon unavailable' }, 404); return true; }
                        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'content-length': pic.length, 'X-Content-Type-Options': 'nosniff' });
                        res.end(pic);
                        return true;
                    }
                    if (sub === 'picture' && req.method === 'POST') {
                        var pictureKey = queryOf(KEY_QUERY_RE, req.url);
                        vetro.readJson(req, res, function (p) {
                            var png = null;
                            if (p.png !== null) {
                                if (typeof p.png !== 'string' || !/^[A-Za-z0-9+\/]+={0,2}$/.test(p.png)) return vetro.json(res, { ok: false, error: 'The picture must be a PNG file' }, 400);
                                png = Buffer.from(p.png, 'base64');
                            }
                            dock.setPicture(pictureKey, png, p.library).then(function (d) { vetro.json(res, d); }).catch(function (e) { vetro.json(res, { ok: false, error: e.message }, 409); });
                        }, PICTURE_BODY);
                        return true;
                    }
                    if (sub === 'name' && req.method === 'POST') {
                        vetro.readJson(req, res, function (p) {
                            if (p.name !== null && typeof p.name !== 'string') return vetro.json(res, { ok: false, error: 'Invalid name' }, 400);
                            dock.setName(p.key, p.name).then(function (d) { vetro.json(res, d); }).catch(function (e) { vetro.json(res, { ok: false, error: e.message }, 409); });
                        });
                        return true;
                    }
                    // The launcher hands over a press of a custom tile (appId tile:<id> in its list). Only the TV itself may ask: the actions
                    // switch inputs, open apps and send MQTT messages. Answers at once, so the launcher never waits on them.
                    if (sub === 'tile' && req.method === 'POST') {
                        if (!auth.fromThisTv(req.socket && req.socket.remoteAddress)) { vetro.json(res, { ok: false, error: 'Tile presses are accepted from the TV only' }, 403); return true; }
                        var actions = dock.tilePressed(queryOf(ID_QUERY_RE, req.url));
                        if (!actions) { vetro.json(res, { ok: false, error: 'No tile with that id' }, 404); return true; }
                        vetro.json(res, { ok: true }, 202);
                        if (options && typeof options.runActions === 'function') {
                            Promise.resolve().then(function () { return options.runActions(actions); })
                                .then(function (r) { dock.lastTilePress.result = r; }, function (e) { dock.lastTilePress.error = e.message; });
                        }
                        return true;
                    }
                    if ((sub === 'home-wait' && req.method === 'GET') || (sub === 'home-press' && req.method === 'POST') || (sub === 'home-ack' && req.method === 'POST')) {
                        if (!auth.fromThisTv(req.socket && req.socket.remoteAddress)) { vetro.json(res, { ok: false, error: 'Home hand-over is for apps on the TV only' }, 403); return true; }
                        if (sub === 'home-wait') {
                            endHomeWait({ home: false, replaced: true });
                            var w = { res: res, timer: null };
                            w.timer = setT(function () { if (homeWait === w) endHomeWait({ home: false }); }, homeWaitMs(queryOf(MS_QUERY_RE, req.url)));
                            homeWait = w;
                            // The app went away (closed, or its request timed out on its side): nothing waits any more.
                            if (typeof res.on === 'function') res.on('close', function () { if (homeWait === w) { clearT(w.timer); homeWait = null; } });
                            return true;
                        }
                        if (sub === 'home-press') {
                            if (!homeWait) { vetro.json(res, { taken: false }); return true; }
                            endHomePress(false, 'superseded');
                            var press = { id: String(++homeSeq), res: res, timer: null };
                            press.timer = setT(function () { if (homePress === press) endHomePress(false, 'no answer'); }, HOME_ACK_MS);
                            homePress = press;
                            endHomeWait({ home: true, id: press.id });
                            return true;
                        }
                        if (!homePress || homePress.id !== queryOf(ID_QUERY_RE, req.url)) { vetro.json(res, { ok: false, error: 'No Home press waits for that answer' }, 409); return true; }
                        var take = queryOf(TAKE_QUERY_RE, req.url) === '1';
                        endHomePress(take, take ? 'taken' : 'declined');
                        vetro.json(res, { ok: true });
                        return true;
                    }
                    if (sub === 'icon' && req.method === 'GET') {
                        var png = dock.iconFile(slugOf(req.url));
                        if (!png) { vetro.json(res, { error: 'icon unavailable' }, 404); return true; }
                        // A tile's picture can change when the list is rebuilt, so it stays a minute in the browser; after that the
                        // browser asks again with the ETag and an unchanged picture is a 304 without the image.
                        var etag = '"' + require('crypto').createHash('sha1').update(png).digest('hex').slice(0, 20) + '"';
                        var headers = { 'content-type': (dock.constructor && dock.constructor.imageType && dock.constructor.imageType(png)) || 'image/png', 'cache-control': 'private, max-age=60', 'etag': etag, 'X-Content-Type-Options': 'nosniff' };
                        if (req.headers && req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
                        headers['content-length'] = png.length;
                        res.writeHead(200, headers);
                        res.end(png);
                        return true;
                    }
                    return false;
                }
            };
        }
    };
}

module.exports = { definition: definition, TICK_MS: TICK_MS, roundTicks: roundTicks };
