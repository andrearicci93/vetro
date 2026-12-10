'use strict';
// Custom tiles (the dashboard's Launcher > Tiles): saved with the Remapper's actions, written into the launcher's lists as tile:<id>, laid
// over the row like any tile, and run in the service when the launcher reports a press. Any tile of the row can get its own name and
// picture (looks, by row key). Synthetic apps only.
const assert = require('assert').strict;
const fs = require('fs'), os = require('os'), path = require('path');
const catalog = require('../service/dock-catalog.js');
const {Dock, checkPicture, cleanTiles, cleanLooks} = require('../service/dock.js');
const launcher = require('../service/plugin-launcher.js');
const {PluginHost} = require('../service/plugin-host.js');

const hex = s => Buffer.from(s).toString('hex');
const reg = (id, title, appId) => 'R|' + hex(id) + '|' + hex(title) + '|' + hex(appId) + '|0|1';
const HOME = ['F|csfs', 'O|d/webapp@net', reg('net', 'Netflix', 'org.example.netflix'), 'A|' + hex('org.example.netflix')].join('\n');
// A PNG header that says w x h (the signature and IHDR are all checkPicture reads).
function png(w, h, extra) {
    const b = Buffer.alloc(33 + (extra || 0));
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
    b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return b;
}

// --- the catalog: tiles join Samsung's row at its end, carry tile:<id>, and their uploaded picture
{
    const parsed = catalog.parse(HOME);
    const tiles = [{id: 'plex', label: 'Plex', actions: [{type: 'key', key: 'KEY_HDMI1'}]}, {id: 'xbox', label: 'Xbox', actions: [{type: 'key', key: 'KEY_HDMI4'}]},
        {id: 'Bad ID', label: 'Bad', actions: []}];
    const looks = {'tile:plex': {picture: '0123456789ab'}};
    const built = catalog.build(parsed, {tiles, looks});
    assert.deepEqual(built.entries.map(e => e.key), ['app:org.example.netflix', 'tile:plex', 'tile:xbox'], 'after Samsung\'s row; a bad id is left out');
    const lines = catalog.tsv(built).trim().split('\n');
    assert.equal(lines[2], 'plex\tPlex\ttile:plex\t\t/opt/usr/home/owner/share/vetro-icon-tile_plex-0123456789ab.png\t\t\ttile:plex', 'appId tile:<id>, the uploaded picture, the row key');
    assert.equal(lines[3], 'xbox\tXbox\ttile:xbox\t\t\t\t\ttile:xbox', 'no picture: the launcher draws its letter');
    assert.ok(catalog.allAppsTsv(built).includes('\ttile:plex\t'), 'All apps lists the tiles, so one taken out of the row can be added again');
    assert.ok(catalog.ROW_KEY.test('tile:plex') && !catalog.ROW_KEY.test('tile:a;b'), 'tile row keys');
    assert.ok(catalog.iconPathOk('/opt/usr/home/owner/share/vetro-icon-tile_plex-0123456789ab.png') && !catalog.iconPathOk('/opt/usr/home/owner/share/vetro-dock.json.png')
        && !catalog.iconPathOk('/opt/usr/home/owner/share/vetro-icon-../vetro-auth.png'), 'only uploaded pictures from Vetro\'s folder');
    assert.equal(catalog.pictureName('app:org.example.netflix', 'abcdefabcdef'), 'vetro-icon-app_org.example.netflix-abcdefabcdef.png');

    // a name and a picture for an app's tile (and an input's): the user's over Samsung's, the app's own icon kept as the fallback
    const named = catalog.build(parsed, {looks: {'app:org.example.netflix': {name: 'Films', picture: 'abcdefabcdef'}, 'tile:plex': {name: 'Ignored'}}, tiles});
    const net = named.entries.filter(e => e.key === 'app:org.example.netflix')[0];
    assert.equal(net.label, 'Films');
    assert.equal(net.icon, '/opt/usr/home/owner/share/vetro-icon-app_org.example.netflix-abcdefabcdef.png');
    assert.equal(named.entries.filter(e => e.key === 'tile:plex')[0].label, 'Plex', 'a custom tile keeps the name of its editor');
    assert.ok(named.allApps.some(e => e.label === 'Films'), 'All apps shows the same name');
    const looked = catalog.build(parsed, {looks: {'app:org.example.netflix': {picture: 'abcdefabcdef'}}});
    assert.equal(looked.entries[0].label, 'Netflix', 'a picture alone keeps the app\'s name');

    // an input's name and picture also reach the Sources page's own list
    const withSources = catalog.parse(HOME + '\nS|' + Buffer.from(JSON.stringify({HDMI1: {DetectedName: 'Console'}})).toString('base64'));
    const src = catalog.build(withSources, {looks: {'source:13': {name: 'PS5', picture: 'abcdefabcdef'}}});
    const line = catalog.inputsTsv(src).split('\n').filter(l => /\tsource:13\t/.test(l))[0];
    assert.ok(line, 'HDMI 1 is on the Sources page');
    assert.equal(line.split('\t')[1], 'PS5', 'with the user\'s name');
    assert.equal(line.split('\t')[4], '/opt/usr/home/owner/share/vetro-icon-source_13-abcdefabcdef.png', 'and picture');

    // the user's own row places them like any tile, and one they took out stays out
    const row = catalog.build(parsed, {tiles, row: {order: ['tile:xbox', 'app:org.example.netflix'], hidden: ['tile:plex'], labels: {}}});
    assert.deepEqual(row.entries.map(e => e.key), ['tile:xbox', 'app:org.example.netflix']);
    assert.ok(row.samsungKeys.indexOf('tile:plex') >= 0, 'a tile counts as part of the base row, so the launcher taking it out hides it');
}

// --- saved tiles: checks, ids, row clean-up, pictures
(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-tiles-'));
    const dock = new Dock({execute: () => Promise.reject(new Error('the TV is not asked while the launcher is off and has no lists')),
        dir: tmp, stateFile: path.join(tmp, 'state.json'), appsFile: path.join(tmp, 'apps.tsv'), pictureDir: tmp});
    const pictures = () => fs.readdirSync(tmp).filter(f => f.indexOf('vetro-icon-') === 0).sort();

    let r = await dock.saveTile({label: 'Plex', actions: [{type: 'key', key: 'KEY_HDMI1'}, {type: 'mqtt', topic: 'vetro', payload: '{"input":"plex"}'}]});
    assert.equal(r.ok, true); assert.equal(r.tile.id, 'plex'); assert.equal(r.tile.icon, undefined, 'the picture is a look, not part of the tile');
    r = await dock.saveTile({label: 'Plex', actions: [{type: 'key', key: 'KEY_HDMI2'}]});
    assert.equal(r.tile.id, 'plex-2', 'a second tile of the same name gets its own id');
    r = await dock.saveTile({id: 'plex-2', label: 'SNES', actions: [{type: 'key', key: 'KEY_HDMI2'}]});
    assert.equal(r.tile.id, 'plex-2', 'a rename keeps the id, so the tile keeps its place');
    assert.deepEqual(dock.readState().tiles.map(t => t.label), ['Plex', 'SNES']);

    const refused = async (tile, re, why) => { await assert.rejects(dock.saveTile(tile), re, why); };
    await refused({label: '  ', actions: [{type: 'key', key: 'KEY_HDMI1'}]}, /needs a name/, 'a name is required');
    await refused({label: 'X', actions: []}, /1 to 5 actions/, 'at least one action');
    await refused({label: 'X', actions: Array(6).fill({type: 'key', key: 'KEY_HDMI1'})}, /1 to 5 actions/, 'at most five');
    await refused({label: 'X', actions: [{type: 'key', key: 'rm -rf'}]}, /invalid key/, 'the Remapper\'s key check');
    await refused({label: 'X', actions: [{type: 'mqtt', topic: 'a b'}]}, /invalid topic/, 'the Remapper\'s topic check');
    await refused({label: 'X', actions: [{type: 'launch', appId: 'com.samsung.tv.coba.setting.x'}]}, /Samsung/, 'a part of Samsung\'s Settings is not an app');
    await refused({label: 'X', actions: [{type: 'none'}]}, /cannot use the action none/, 'Do nothing is for a remote key, not a tile');
    await refused({label: 'X', actions: [{type: 'key', key: 'KEY_HDMI1'}, {type: 'when', screen: 'on'}]}, /cannot use the action when/, 'a condition is not a tile action');
    await refused({id: 'nope', label: 'X', actions: [{type: 'key', key: 'KEY_HDMI1'}]}, /No tile/, 'an unknown id is not created');
    assert.equal(dock.readState().tiles.length, 2, 'nothing was saved by the refused ones');

    // the press: the tile's actions, for main.js runActions
    assert.deepEqual(dock.tilePressed('plex'), [{type: 'key', key: 'KEY_HDMI1'}, {type: 'mqtt', topic: 'vetro', payload: '{"input":"plex"}'}]);
    assert.equal(dock.lastTilePress.id, 'plex');
    assert.equal(dock.tilePressed('gone'), null);

    // pictures, by row key
    assert.doesNotThrow(() => checkPicture(png(256, 256)));
    assert.throws(() => checkPicture(Buffer.from('GIF89a........................................')), /PNG/);
    assert.throws(() => checkPicture(png(16, 16)), /between 32 and 1024/);
    assert.throws(() => checkPicture(png(2048, 512)), /between 32 and 1024/);
    assert.throws(() => checkPicture(png(256, 256, 600 * 1024)), /512 KB/);
    r = await dock.setPicture('tile:plex', png(256, 256));
    assert.equal(r.ok, true); assert.match(r.looks['tile:plex'].picture, /^[0-9a-f]{12}$/);
    assert.ok(dock.picture('tile:plex').equals(png(256, 256)), 'served back for the dashboard');
    const first = pictures();
    assert.equal(first.length, 1); assert.match(first[0], /^vetro-icon-tile_plex-[0-9a-f]{12}\.png$/);
    await assert.rejects(dock.setPicture('tile:plex', Buffer.from('not a png')), /PNG/);
    assert.ok(dock.picture('tile:plex'), 'a refused picture leaves the old one');
    await dock.setPicture('tile:plex', png(128, 128));
    assert.equal(pictures().length, 1, 'a new picture replaces the old file');
    assert.notEqual(pictures()[0], first[0], 'under a new name, so the launcher cannot show the one it kept');
    await dock.setPicture('tile:plex', null);
    assert.equal(dock.picture('tile:plex'), null); assert.deepEqual(pictures(), [], 'removed from disk');
    assert.deepEqual(dock.readState().looks, {}, 'nothing left of it in the state');
    // a picture from the icon library remembers which icon it is; the user's own upload forgets it
    const sha = 'a'.repeat(64);
    r = await dock.setPicture('tile:plex', png(256, 256), {library: 'vetro/playstation', librarySha: sha});
    assert.equal(r.looks['tile:plex'].library, 'vetro/playstation'); assert.equal(r.looks['tile:plex'].librarySha, sha);
    assert.equal(dock.readState().looks['tile:plex'].library, 'vetro/playstation', 'kept in the saved state');
    r = await dock.setPicture('tile:plex', png(128, 128), {library: '../x', librarySha: sha});
    assert.equal(r.looks['tile:plex'].library, undefined, 'a bad reference is not kept');
    r = await dock.setPicture('tile:plex', png(256, 256), {library: 'playstation', librarySha: sha});
    assert.equal(r.looks['tile:plex'].library, 'playstation', 'a version 1 list has no pack');
    r = await dock.setPicture('tile:plex', png(64, 64));
    assert.deepEqual(Object.keys(r.looks['tile:plex']), ['picture'], 'an upload of your own forgets the library icon');
    await dock.setPicture('tile:plex', null);
    await assert.rejects(dock.setPicture('tile:gone', png(64, 64)), /No tile/, 'a custom tile that does not exist');
    await assert.rejects(dock.setPicture('app:a;b', png(64, 64)), /No tile/, 'a key that is not a row key');

    // names and pictures for any tile of the row
    r = await dock.setPicture('app:org.example.netflix', png(96, 96));
    r = await dock.setName('app:org.example.netflix', '  Films ');
    assert.deepEqual(Object.keys(r.looks['app:org.example.netflix']).sort(), ['name', 'picture']); assert.equal(r.looks['app:org.example.netflix'].name, 'Films');
    await assert.rejects(dock.setName('tile:plex', 'P'), /in its editor/, 'a custom tile is renamed in its editor');
    r = await dock.setName('app:org.example.netflix', null);
    assert.deepEqual(Object.keys(r.looks['app:org.example.netflix']), ['picture'], 'back to the app\'s name, the picture stays');
    await dock.setName('source:13', 'PS5');
    dock.patchState({row: null});
    assert.equal(dock.readState().looks['source:13'].name, 'PS5', 'Use Samsung\'s row again keeps names and pictures');
    await dock.setPicture('app:org.example.netflix', null);
    await dock.setName('source:13', null);
    assert.deepEqual(dock.readState().looks, {});
    assert.deepEqual(cleanLooks({'app:x.y': {name: 'X', picture: 'nothex'}, 'tile:t': {name: 'T'}, 'bad key': {name: 'B'}, 'live:TVPLUS': {picture: 'abcdefabcdef'}}),
        {'app:x.y': {name: 'X'}, 'live:TVPLUS': {picture: 'abcdefabcdef'}}, 'a bad hash, a custom tile\'s name and a bad key are dropped');

    // deleting takes the tile out of the user's row and its picture off the disk
    await dock.setPicture('tile:plex', png(64, 64));
    dock.patchState({row: {order: ['tile:plex', 'app:org.example.netflix'], hidden: ['tile:plex-2'], labels: {'tile:plex': 'P'}}});
    r = await dock.deleteTile('plex');
    assert.deepEqual(r.tiles.map(t => t.id), ['plex-2']);
    assert.deepEqual(dock.readState().row, {order: ['app:org.example.netflix'], hidden: ['tile:plex-2'], labels: {}});
    assert.deepEqual(pictures(), []); assert.deepEqual(dock.readState().looks, {});
    await assert.rejects(dock.deleteTile('plex'), /No tile/);

    // other launcher settings keep the tiles (every write goes through readState)
    dock.patchState({noMotion: true});
    assert.equal(dock.readState().tiles.length, 1);
    assert.deepEqual(cleanTiles([{id: 'a', label: 'A', actions: [{type: 'teleport'}]}, {id: 'b', label: 'B', actions: [{type: 'key', key: 'KEY_TV'}, {type: 'teleport'}]}]),
        [{id: 'b', label: 'B', actions: [{type: 'key', key: 'KEY_TV'}]}], 'a saved action this build does not know is dropped; a tile left with none is dropped');

    // --- the launcher plugin's routes
    const ran = [];
    const json = (res, obj, code) => { res.code = code || 200; res.body = obj; res.headersSent = true; };
    const readJson = (req, res, cb) => cb(req.body);
    const host = new PluginHost({dir: path.join(tmp, 'plugins'), external: false, services: {agentConnected: () => false, json, readJson}})
        .register(launcher.definition(dock, {tickMs: 100000, runActions: actions => { ran.push(actions); return Promise.resolve({sent: actions.length}); }}));
    host.start();
    const call = (method, sub, url, body, address) => {
        const o = {code: 0, body: null, headersSent: false, setHeader() {}, writeHead(c) { this.code = c; }, end(b) { this.raw = b; }};
        host.dispatch('launcher', {method, url, headers: {}, body, socket: {remoteAddress: address || '127.0.0.1'}}, o, sub, json);
        return o;
    };
    const tick = () => new Promise(r => setTimeout(r, 5));

    let o = call('POST', 'tile', '/plugins/launcher/api/tile?id=plex-2'); await tick();
    assert.equal(o.code, 202); assert.deepEqual(ran, [[{type: 'key', key: 'KEY_HDMI2'}]], 'the press runs the tile\'s actions');
    o = call('POST', 'tile', '/plugins/launcher/api/tile?id=plex-2', undefined, '192.168.1.20'); await tick();
    assert.equal(o.code, 403); assert.equal(ran.length, 1, 'only the TV itself may press a tile');
    o = call('POST', 'tile', '/plugins/launcher/api/tile?id=gone'); assert.equal(o.code, 404);

    o = call('POST', 'tiles', '/plugins/launcher/api/tiles', {action: 'save', tile: {label: 'Xbox', actions: [{type: 'key', key: 'KEY_HDMI4'}]}}); await tick();
    assert.equal(o.body.ok, true); assert.equal(o.body.tile.id, 'xbox');
    o = call('POST', 'tiles', '/plugins/launcher/api/tiles', {action: 'save', tile: {label: '', actions: []}}); await tick();
    assert.equal(o.code, 409); assert.match(o.body.error, /name/);
    o = call('GET', 'tiles', '/plugins/launcher/api/tiles');
    assert.deepEqual(o.body.tiles.map(t => t.id), ['plex-2', 'xbox']); assert.equal(o.body.maxTiles, 20);

    o = call('POST', 'picture', '/plugins/launcher/api/picture?key=tile%3Axbox', {png: png(128, 128).toString('base64')}); await tick();
    assert.equal(o.body.ok, true);
    o = call('GET', 'picture', '/plugins/launcher/api/picture?key=tile%3Axbox');
    assert.equal(o.code, 200); assert.ok(o.raw.equals(png(128, 128)));
    o = call('POST', 'picture', '/plugins/launcher/api/picture?key=tile:xbox', {png: 'not base64!'}); assert.equal(o.code, 400);
    o = call('POST', 'name', '/plugins/launcher/api/name', {key: 'app:org.example.netflix', name: 'Films'}); await tick();
    assert.equal(o.body.ok, true); assert.equal(o.body.looks['app:org.example.netflix'].name, 'Films');
    o = call('POST', 'name', '/plugins/launcher/api/name', {key: 'app:org.example.netflix', name: 7}); assert.equal(o.code, 400);
    o = call('POST', 'name', '/plugins/launcher/api/name', {key: 'app:org.example.netflix', name: null}); await tick();
    assert.deepEqual(o.body.looks, {'tile:xbox': o.body.looks['tile:xbox']});
    o = call('POST', 'tiles', '/plugins/launcher/api/tiles', {action: 'delete', id: 'xbox'}); await tick();
    assert.deepEqual(o.body.tiles.map(t => t.id), ['plex-2']);
    host.stop();

    console.log('PASS dock tiles: saved with the Remapper\'s checks, laid over the row, names and pictures by row key, presses run from the TV only');
})().catch(e => { console.error(e); process.exitCode = 1; });
