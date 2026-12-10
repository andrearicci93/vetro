'use strict';
// The dashboard's Launcher > Tiles tab: lists the custom tiles, adds, edits and deletes them, and changes their picture; gives any other
// tile of the row its own name and picture.
const assert = require('assert').strict;
const vm = require('vm');
const html = require('../service/dashboard.js')();
const nodes = {}, calls = [];
const el = id => nodes[id] || (nodes[id] = {id, value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, focus() {}});
let tiles = [{id: 'plex', label: 'Plex', actions: [{type: 'key', key: 'KEY_HDMI1'}, {type: 'mqtt', topic: 'vetro', payload: '{"input":"plex"}'}]}];
let looks = {'tile:plex': {picture: '0123456789ab'}};
const dock = {iconLibrary: 'https://icons.example/lib/', installed: true, enabled: true, running: true, mode: 'vetro', busy: false, error: null, apps: null, log: '', entries: [{slug: 'netflix', label: 'Netflix', appId: 'org.example.netflix', key: 'app:org.example.netflix'}, {slug: 'plex', label: 'Plex', appId: 'tile:plex', key: 'tile:plex'}], inputs: [], allApps: [{slug: 'netflix', label: 'Netflix', key: 'app:org.example.netflix'}, {slug: 'stremio', label: 'Stremio', key: 'app:org.example.stremio'}], allAppsHidden: [], maxTiles: 20, maxTileActions: 5};
const sandbox = {document: {getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}}, console, setTimeout() { return 1; }, clearTimeout() {}, setInterval() {},
    fetch: async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        calls.push({url, body});
        let data = {};
        if (url === '/dock' && !body) data = Object.assign({}, dock, {tiles, looks});
        else if (url === '/dock' && body.action === 'row') {
            const known = dock.entries.concat(dock.allApps, dock.allAppsHidden);
            dock.entries = body.row.map(k => known.find(e => e.key === k)); data = Object.assign({}, dock, {tiles, looks});
        } else if (url === '/dock' && body.action === 'allAppsHidden') {
            const every = dock.allApps.concat(dock.allAppsHidden);
            dock.allApps = every.filter(e => body.keys.indexOf(e.key) < 0); dock.allAppsHidden = every.filter(e => body.keys.indexOf(e.key) >= 0);
            data = Object.assign({}, dock, {tiles, looks});
        }
        else if (url === '/plugins/launcher/api/tiles' && body.action === 'save') {
            const tile = Object.assign({id: body.tile.id || body.tile.label.toLowerCase()}, body.tile);
            tiles = tiles.filter(t => t.id !== tile.id).concat([tile]); data = {ok: true, tile, tiles};
        } else if (url === '/plugins/launcher/api/tiles' && body.action === 'delete') { tiles = tiles.filter(t => t.id !== body.id); data = {ok: true, tiles}; }
        else if (url.startsWith('/plugins/launcher/api/picture?key=')) {
            const key = decodeURIComponent(url.split('key=')[1].split('&')[0]);
            looks = Object.assign({}, looks); if (body.png === null) delete looks[key]; else looks[key] = {picture: 'abcdefabcdef'};
            data = {ok: true, tiles, looks};
        } else if (url === '/plugins/launcher/api/name') {
            looks = Object.assign({}, looks); if (body.name === null) delete looks[body.key]; else looks[body.key] = Object.assign({}, looks[body.key], {name: body.name});
            data = {ok: true, tiles, looks};
        }
        else if (url === 'https://icons.example/lib/index.json') return {ok: true, json: async () => LIBRARY};
        else if (url === 'https://icons.example/lib/packs/neon/icons/playstation-5.png') return {ok: true, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer};
        else if (url.startsWith('/apps')) data = {apps: [], summary: {total: 0}};
        else if (url === '/remap') data = {rules: []};
        return {ok: true, json: async () => data};
    }};
const LIBRARY = {format: 'vetro-icon-index', version: 2, packs: [{id: 'vetro', name: 'Vetro'}, {id: 'neon', name: 'Neon'}], icons: [
    {pack: 'vetro', id: 'playstation', label: 'PlayStation', group: 'Consoles', file: 'packs/vetro/icons/playstation.png', keywords: ['playstation', 'ps5']},
    {pack: 'vetro', id: 'playstation-5', label: 'PlayStation 5', group: 'Consoles', file: 'packs/vetro/icons/playstation-5.png', keywords: ['playstation 5']},
    {pack: 'vetro', id: 'nintendo-switch', label: 'Nintendo Switch', group: 'Consoles', file: 'packs/vetro/icons/nintendo-switch.png', keywords: ['switch']},
    {pack: 'neon', id: 'playstation-5', label: 'PlayStation 5', group: 'Consoles', file: 'packs/neon/icons/playstation-5.png', keywords: ['playstation 5']},
    {pack: 'vetro', id: '../evil', label: 'Evil', group: 'Consoles', file: '../evil.png', keywords: ['playstation']},
    {pack: 'ghost', id: 'ghost', label: 'Ghost', group: 'Consoles', file: 'packs/ghost/icons/ghost.png', keywords: ['playstation']},
    {pack: 'vetro', id: 'xbox', label: 'Xbox', group: 'Consoles', file: 'packs/neon/icons/xbox.png', keywords: ['xbox']}]};
sandbox.btoa = s => Buffer.from(s, 'binary').toString('base64');
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const tick = () => new Promise(r => setImmediate(r));
const lastCall = () => calls.filter(c => c.url !== '/dock').slice(-1)[0];
const click = async ds => { await el('dock').onclick({target: {closest: () => ({dataset: ds})}}); await tick(); await tick(); };

(async () => {
    assert.match(html, /id="dockTiles" role="tabpanel" aria-labelledby="dtab-tiles" hidden/, 'the Tiles panel, closed at first');
    await sandbox.loadDock(); await tick();
    await click({dockTab: 'tiles'});
    assert.equal(el('dockTiles').hidden, false); assert.equal(el('dockBody').hidden, true);
    let box = el('dockTiles').innerHTML;
    assert.match(box, /<h3>Plex<\/h3><p>HDMI 1 · MQTT to vetro<\/p>/, 'each tile with what it does');
    assert.match(box, /src="\/plugins\/launcher\/api\/picture\?key=tile%3Aplex&amp;v=0"/, 'its picture, by row key');
    assert.match(box, /data-picture="tile:plex"/, 'a picture can be chosen');
    assert.match(box, /<h3>Names and pictures<\/h3>/, 'every other tile of the row gets a name and a picture');
    assert.match(box, /data-quick-item="look-app:org.example.netflix"><img class="tile-pic" alt="" data-letter="N" src="\/dock\/icon\?slug=netflix&amp;v=0">/, 'an app of the row, with its icon as the launcher draws it');
    assert.doesNotMatch(box, /data-quick-item="look-tile:plex"/, 'a custom tile is edited above, not twice');

    // a new tile: the editor, then Save sends the name and the actions
    await click({tileNew: ''});
    assert.match(el('dockTiles').innerHTML, /data-tile-name/); assert.match(el('dockTiles').innerHTML, /data-tile-save/);
    assert.match(el('dockTiles').innerHTML, /New tile<\/button>/); assert.match(el('dockTiles').innerHTML, /data-tile-new disabled/, 'one editor at a time');
    sandbox.tileEdit.label = '';
    await click({tileSave: ''});
    assert.match(el('dockTiles').innerHTML, /Give the tile a name/); assert.equal(calls.filter(c => c.body && c.body.action === 'save').length, 0, 'nothing sent without a name');
    sandbox.tileEdit.label = 'Xbox'; sandbox.tileEdit.actions = [{type: 'key', key: ''}];
    await click({tileSave: ''});
    assert.match(el('dockTiles').innerHTML, /needs a key, an app or an MQTT topic/);
    sandbox.tileEdit.actions = [{type: 'key', key: 'KEY_HDMI4'}];
    await click({tileSave: ''});
    assert.deepEqual(calls.filter(c => c.body && c.body.action === 'save').map(c => c.body), [{action: 'save', tile: {label: 'Xbox', actions: [{type: 'key', key: 'KEY_HDMI4'}]}}]);
    assert.equal(sandbox.tileEdit, null, 'the editor closes once saved');
    assert.match(el('dockTiles').innerHTML, /<h3>Xbox<\/h3>/);

    // editing keeps the id
    await click({tileEdit: 'plex'});
    assert.equal(sandbox.tileEdit.id, 'plex'); sandbox.tileEdit.label = 'Plex on the Shield';
    await click({tileSave: ''});
    assert.equal(lastCall().body.tile.id, 'plex');

    // removing the picture, then deleting asks first
    await click({pictureRemove: 'tile:plex'});
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/picture?key=tile%3Aplex', body: {png: null}});
    assert.doesNotMatch(el('dockTiles').innerHTML, /api\/picture\?key=tile%3Aplex/, 'the letter again');

    // an app of the row: rename, back to its name
    await click({lookRename: 'app:org.example.netflix'});
    assert.match(el('dockTiles').innerHTML, /data-look-name aria-label="Name for Netflix"/);
    assert.match(el('dockTiles').innerHTML, /data-look-name-save="app:org.example.netflix"/);
    sandbox.document.querySelector = sel => sel === '[data-look-name]' ? {value: '  Films ', focus() {}} : null;
    await click({lookNameSave: 'app:org.example.netflix'});
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/name', body: {key: 'app:org.example.netflix', name: 'Films'}});
    assert.match(el('dockTiles').innerHTML, /Your name/);
    assert.match(el('dockTiles').innerHTML, /data-look-name-reset="app:org.example.netflix"/);
    sandbox.document.querySelector = () => null;
    await click({lookNameReset: 'app:org.example.netflix'});
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/name', body: {key: 'app:org.example.netflix', name: null}});
    assert.doesNotMatch(el('dockTiles').innerHTML, /Your name/);
    await click({tileDelete: 'xbox'});
    assert.match(el('dockTiles').innerHTML, /Delete Xbox\?/);
    const before = calls.length;
    await click({tileCancel: ''});
    assert.equal(calls.length, before, 'Cancel sends nothing');
    await click({tileDelete: 'xbox'}); await click({tileDeleteConfirm: 'xbox'});
    assert.deepEqual(lastCall().body, {action: 'delete', id: 'xbox'});
    assert.doesNotMatch(el('dockTiles').innerHTML, /<h3>Xbox<\/h3>/);

    // The icon library: suggestions by whole words of the name, the longest match first; a chosen icon goes to the TV as an upload.
    assert.deepEqual(Array.from(sandbox.iconSuggestions('HDMI 1 - PlayStation 5', LIBRARY.icons.slice(0, 3)), e => e.id), ['playstation-5', 'playstation']);
    assert.deepEqual(Array.from(sandbox.iconSuggestions('Nintendo Switcher', LIBRARY.icons.slice(0, 3)), e => e.id), [], 'whole words only');
    assert.match(el('dockTiles').innerHTML, /data-look-library="app:org.example.netflix"/, 'every tile of the row can open the library');
    await click({lookLibrary: 'app:org.example.netflix'}); await tick();
    let lib = el('dockTiles').innerHTML;
    assert.match(lib, /src="https:\/\/icons.example\/lib\/packs\/vetro\/icons\/playstation-5.png"/, 'the icons, from the library');
    assert.doesNotMatch(lib, /evil|ghost|Xbox/i, 'an entry with a strange id, an unlisted pack or a file outside its pack is left out');
    assert.doesNotMatch(lib, /Matches “Netflix”/, 'no match: no suggestions, the whole library by group');
    assert.match(lib, /<h4>Vetro: Consoles<\/h4>[\s\S]*<h4>Neon: Consoles<\/h4>/, 'with several packs, each group says its pack, the packs in the list’s order');
    assert.match(lib, /data-library-pick="neon\/playstation-5"[^>]* title="PlayStation 5 \(Neon\)"/, 'the same id in two packs stays two icons');
    await click({libraryClose: ''});
    assert.doesNotMatch(el('dockTiles').innerHTML, /class="icon-lib"/, 'Close');
    sandbox.dockData.looks = Object.assign({}, sandbox.dockData.looks, {'app:org.example.netflix': {name: 'My PS5'}});
    await click({lookLibrary: 'app:org.example.netflix'});
    assert.match(el('dockTiles').innerHTML, /Matches “My PS5”<\/h4><div class="icon-lib-grid"><button class="icon-lib-pick" data-library-pick="vetro\/playstation"/, 'the name the user gave counts too');
    await click({libraryPick: 'neon/playstation-5', libraryKey: 'app:org.example.netflix'}); await tick(); await tick();
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/picture?key=app%3Aorg.example.netflix', body: {png: 'iVBORw=='}}, 'the PNG, as an upload of that tile');
    assert.doesNotMatch(el('dockTiles').innerHTML, /class="icon-lib"/, 'the library closes once the picture is saved');

    // The row editor: moves and take-outs stay in the page until Save, which sends the whole row; Cancel goes back to the TV's row.
    let tabHtml = el('dockTiles').innerHTML;
    assert.match(tabHtml, /<h2 class="section-title" id="rowEditTitle">Row<\/h2>/);
    assert.match(tabHtml, /data-row-up="0"[^>]* disabled/, 'the first tile cannot move left');
    assert.doesNotMatch(tabHtml, /data-row-save/, 'nothing to save yet');
    const sent = calls.length;
    await click({rowDown: '0'});
    assert.match(el('dockTiles').innerHTML, /<span class="row-pos">1<\/span> Plex/, 'moved in the page');
    assert.equal(calls.length, sent, 'not sent yet');
    await click({rowCancel: ''});
    assert.match(el('dockTiles').innerHTML, /<span class="row-pos">1<\/span> Netflix/, 'Cancel: the TV\'s row again');
    await click({rowDown: '0'}); await click({rowUp: '1'});
    assert.doesNotMatch(el('dockTiles').innerHTML, /data-row-save/, 'back where it was: nothing to save');
    // Add from All apps, take one out, save.
    assert.match(el('dockTiles').innerHTML, /data-row-add="app:org.example.stremio"/, 'an app off the row can be added');
    assert.doesNotMatch(el('dockTiles').innerHTML, /data-row-add="app:org.example.netflix"/, 'one on the row cannot');
    await click({rowAdd: 'app:org.example.stremio'}); await click({rowOut: '0'});
    await click({rowSave: ''}); await tick();
    assert.deepEqual(calls.filter(c => c.body).slice(-1)[0], {url: '/dock', body: {action: 'row', row: ['tile:plex', 'app:org.example.stremio']}});
    assert.match(el('dockTiles').innerHTML, /<span class="row-pos">1<\/span> Plex/, 'the saved row');
    assert.doesNotMatch(el('dockTiles').innerHTML, /data-row-save/, 'the draft is gone once saved');
    // Hide from All apps and show again: the whole hidden list each time.
    await click({appHide: 'app:org.example.netflix'}); await tick();
    assert.deepEqual(calls.filter(c => c.body).slice(-1)[0].body, {action: 'allAppsHidden', keys: ['app:org.example.netflix']});
    assert.match(el('dockTiles').innerHTML, /Hidden from All apps/);
    assert.match(el('dockTiles').innerHTML, /data-app-show="app:org.example.netflix"/);
    await click({appShow: 'app:org.example.netflix'}); await tick();
    assert.deepEqual(calls.filter(c => c.body).slice(-1)[0].body, {action: 'allAppsHidden', keys: []});
    console.log('PASS launcher tiles UI: list, add, edit, picture, delete with confirmation; names and pictures for the row; the icon library; the row editor and All apps');
})().catch(e => { console.error(e); process.exitCode = 1; });
