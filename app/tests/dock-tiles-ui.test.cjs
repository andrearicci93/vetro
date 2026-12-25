'use strict';
// Good test: caught Cancel losing the selected tile, and an icon sent without its checksum (December 2026).
// The dashboard's Launcher > Row and All apps tabs: the row as the TV draws it, a panel for the selected tile (name, picture, the icon
// library, place in the row), Add tile (apps, inputs, custom tiles: new, edit, delete), and what All apps lists.
const assert = require('assert').strict;
const vm = require('vm');
const html = require('../service/dashboard.js')();
const nodes = {}, calls = [];
const el = id => nodes[id] || (nodes[id] = {id, value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, focus() {}});
let tiles = [{id: 'plex', label: 'Plex', actions: [{type: 'key', key: 'KEY_HDMI1'}, {type: 'mqtt', topic: 'vetro', payload: '{"input":"plex"}'}]}];
let looks = {'tile:plex': {picture: '0123456789ab'}};
const dock = {iconLibrary: 'https://icons.example/lib/', installed: true, enabled: true, running: true, mode: 'vetro', busy: false, error: null, apps: null, log: '', entries: [{slug: 'netflix', label: 'Netflix', appId: 'org.example.netflix', key: 'app:org.example.netflix'}, {slug: 'plex', label: 'Plex', appId: 'tile:plex', key: 'tile:plex'}], inputs: [], allApps: [{slug: 'netflix', label: 'Netflix', key: 'app:org.example.netflix'}, {slug: 'stremio', label: 'Stremio', key: 'app:org.example.stremio'}, {slug: 'samsung-store', label: 'Samsung app store', appId: 'sys:com.samsung.tv.store', key: 'app:com.samsung.tv.store', system: true}], allAppsHidden: [], maxTiles: 20, maxTileActions: 5};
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
    const row = () => el('dockRow').innerHTML;
    assert.match(html, /id="dockRow" role="tabpanel" aria-labelledby="dtab-row">/, 'the Row panel, open first');
    assert.match(html, /id="dockApps" role="tabpanel" aria-labelledby="dtab-apps" hidden/);
    await sandbox.loadDock(); await tick();
    await click({dockTab: 'tiles'});
    assert.equal(el('dockRow').hidden, false, 'the old Tiles link opens Row');
    // The strip: a button per tile; the first one's panel is open.
    let box = row();
    assert.match(box, /data-row-select="app:org.example.netflix" aria-pressed="true" aria-label="Netflix, 1 of 2"/);
    assert.match(box, /data-row-select="tile:plex"[^>]*><img class="tile-pic" alt="" data-letter="P" src="\/plugins\/launcher\/api\/picture\?key=tile%3Aplex&amp;v=0">/, 'a custom tile with its picture, by row key');
    assert.match(box, /<h3 id="tilePanelTitle">Netflix<\/h3><p class="section-note">App<\/p>/);
    assert.match(box, /data-look-name aria-label="Name for Netflix"/); assert.match(box, /data-look-name-save="app:org.example.netflix"/);
    assert.match(box, /data-picture="app:org.example.netflix"/, 'a picture can be uploaded'); assert.match(box, /data-look-library="app:org.example.netflix"/, 'or chosen from the library');
    assert.match(box, /<\/ol>[^]*data-row-add-open[^]*data-row-step="1" aria-label="Move Netflix right"[^]*id="tilePanelTitle"/, 'Add and move are outside the scrolling list, before the details');
    assert.equal((box.match(/data-row-add-open/g) || []).length, 1);
    // A custom tile's panel: what it does, Edit and Delete instead of a name field.
    await click({rowSelect: 'tile:plex'});
    box = row();
    assert.match(box, /<h3 id="tilePanelTitle">Plex<\/h3><p class="section-note">Custom tile · HDMI 1 · MQTT to vetro<\/p>/, 'what it does');
    assert.match(box, /data-tile-edit="plex"/); assert.match(box, /data-tile-delete="plex"/); assert.doesNotMatch(box, /data-look-name /);
    assert.match(box, /data-picture-remove="tile:plex"[^>]*>Remove picture</);
    await click({rowSelectClose: ''});
    assert.doesNotMatch(row(), /tilePanelTitle/, 'Close: no panel');
    assert.doesNotMatch(row(), /data-row-step/);

    // A new custom tile, from Add tile: the editor, then Save sends the name and the actions.
    await click({rowAddOpen: ''});
    assert.match(row(), /<h3 id="addTileTitle">Add tile<\/h3>/); assert.match(row(), /data-row-add-kind="apps" aria-pressed="true"/);
    await click({rowAddKind: 'tiles'});
    assert.match(row(), /data-name="plex"[^]*On the row · HDMI 1 · MQTT to vetro[^]*data-tile-edit="plex"[^]*data-tile-delete="plex"/, 'the custom tiles, each with Edit and Delete');
    await click({tileNew: ''});
    assert.match(row(), /New custom tile<\/h3>/); assert.match(row(), /data-tile-name/); assert.match(row(), /data-tile-save/);
    sandbox.tileEdit.label = '';
    await click({tileSave: ''});
    assert.match(row(), /Give the tile a name/); assert.equal(calls.filter(c => c.body && c.body.action === 'save').length, 0, 'nothing sent without a name');
    sandbox.tileEdit.label = 'Xbox'; sandbox.tileEdit.actions = [{type: 'key', key: ''}];
    await click({tileSave: ''});
    assert.match(row(), /needs a key, an app or an MQTT topic/);
    sandbox.tileEdit.actions = [{type: 'key', key: 'KEY_HDMI4'}];
    await click({tileSave: ''});
    assert.deepEqual(calls.filter(c => c.body && c.body.action === 'save').map(c => c.body), [{action: 'save', tile: {label: 'Xbox', actions: [{type: 'key', key: 'KEY_HDMI4'}]}}]);
    assert.equal(sandbox.tileEdit, null, 'the editor closes once saved');
    assert.match(row(), /data-name="xbox"[^]*data-row-add="tile:xbox"/, 'back in Add tile, the new tile listed');

    // editing keeps the id
    await click({tileEdit: 'plex'});
    assert.equal(sandbox.tileEdit.id, 'plex'); sandbox.tileEdit.label = 'Plex on the Shield';
    await click({tileSave: ''});
    assert.equal(lastCall().body.tile.id, 'plex');
    // deleting asks first
    await click({tileDelete: 'xbox'});
    assert.match(row(), /Delete Xbox\?/);
    const before = calls.length;
    await click({tileCancel: ''});
    assert.equal(calls.length, before, 'Cancel sends nothing'); assert.doesNotMatch(row(), /Delete Xbox\?/);
    await click({tileDelete: 'xbox'}); await click({tileDeleteConfirm: 'xbox'});
    assert.deepEqual(lastCall().body, {action: 'delete', id: 'xbox'});
    assert.doesNotMatch(row(), /data-name="xbox"/);
    await click({rowAddClose: ''});

    // removing a picture
    await click({rowSelect: 'tile:plex'});
    await click({pictureRemove: 'tile:plex'});
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/picture?key=tile%3Aplex', body: {png: null}});
    assert.doesNotMatch(row(), /api\/picture\?key=tile%3Aplex/, 'the letter again');

    // an app of the row: a name of the user's, then the original again
    await click({rowSelect: 'app:org.example.netflix'});
    sandbox.document.querySelector = sel => sel === '[data-look-name]' ? {value: '  Films ', focus() {}} : null;
    await click({lookNameSave: 'app:org.example.netflix'});
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/name', body: {key: 'app:org.example.netflix', name: 'Films'}});
    assert.match(row(), /<h3 id="tilePanelTitle">Films<\/h3><p class="section-note">App · originally Netflix<\/p>/);
    assert.match(row(), /data-look-name-reset="app:org.example.netflix"/);
    sandbox.document.querySelector = () => null;
    await click({lookNameReset: 'app:org.example.netflix'});
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/name', body: {key: 'app:org.example.netflix', name: null}});
    assert.doesNotMatch(row(), /originally Netflix/);

    // The icon library: suggestions by whole words of the name, the longest match first; a chosen icon goes to the TV as an upload.
    assert.deepEqual(Array.from(sandbox.iconSuggestions('HDMI 1 - PlayStation 5', LIBRARY.icons.slice(0, 3)), e => e.id), ['playstation-5', 'playstation']);
    assert.deepEqual(Array.from(sandbox.iconSuggestions('Nintendo Switcher', LIBRARY.icons.slice(0, 3)), e => e.id), [], 'whole words only');
    const appIcon = {id: 'films', keywords: ['zzzz'], apps: ['org.example.netflix']};
    assert.deepEqual(Array.from(sandbox.iconSuggestions('Netflix', LIBRARY.icons.slice(0, 3).concat([appIcon]), 'app:org.example.netflix'), e => e.id), ['films'], 'an icon that lists the app comes first, whatever the name');
    assert.deepEqual(Array.from(sandbox.iconSuggestions('Netflix', [appIcon], 'app:org.other'), e => e.id), [], 'not for another app');
    await click({lookLibrary: 'app:org.example.netflix'}); await tick();
    let lib = row();
    assert.match(lib, /src="https:\/\/icons.example\/lib\/packs\/vetro\/icons\/playstation-5.png"/, 'the icons, from the library');
    assert.doesNotMatch(lib, /evil|ghost|Xbox/i, 'an entry with a strange id, an unlisted pack or a file outside its pack is left out');
    assert.doesNotMatch(lib, /Matches “Netflix”/, 'no match: no suggestions, the whole library by group');
    assert.match(lib, /<h4>Vetro: Consoles<\/h4>[\s\S]*<h4>Neon: Consoles<\/h4>/, 'with several packs, each group says its pack, the packs in the list’s order');
    assert.match(lib, /data-library-pick="neon\/playstation-5"[^>]* title="PlayStation 5 \(Neon\)"/, 'the same id in two packs stays two icons');
    await click({libraryClose: ''});
    assert.doesNotMatch(row(), /class="icon-lib"/, 'Close');
    sandbox.dockData.looks = Object.assign({}, sandbox.dockData.looks, {'app:org.example.netflix': {name: 'My PS5'}});
    await click({lookLibrary: 'app:org.example.netflix'});
    assert.match(row(), /Matches “My PS5”<\/h4><div class="icon-lib-grid"><button class="icon-lib-pick" data-library-pick="vetro\/playstation"/, 'the name the user gave counts too');
    await click({libraryPick: 'neon/playstation-5', libraryKey: 'app:org.example.netflix'}); await tick(); await tick();
    assert.deepEqual(lastCall(), {url: '/plugins/launcher/api/picture?key=app%3Aorg.example.netflix', body: {png: 'iVBORw=='}}, 'the PNG, as an upload of that tile');
    assert.doesNotMatch(row(), /class="icon-lib"/, 'the library closes once the picture is saved');

    // The row: moves and removals stay in the page until Save, which sends the whole row; Cancel goes back to the TV's row.
    const first = () => (row().match(/data-row-select="([^"]+)"/) || [])[1];
    await click({rowSelect: 'app:org.example.netflix'});
    assert.match(row(), /data-row-step="-1"[^>]* disabled/, 'the first tile cannot move left');
    assert.doesNotMatch(row(), /data-row-save/, 'nothing to save yet');
    const sent = calls.length;
    el('dock').oninput({target: {dataset: {lookName: ''}, value: 'Films & TV'}});
    await click({rowStep: '1'});
    assert.equal(first(), 'tile:plex', 'moved in the page'); assert.equal(calls.length, sent, 'not sent yet');
    assert.match(row(), /data-row-step="1"[^>]* disabled/, 'the last tile cannot move right');
    assert.match(row(), /data-look-name [^>]*value="Films &amp; TV"/, 'moving a tile does not discard an unfinished name');
    assert.match(row(), /data-row-save/);
    assert.match(html, /id="rowAnnouncement" role="status"/);
    assert.equal(el('rowAnnouncement').textContent, 'Netflix moved to position 2.');
    await click({rowCancel: ''});
    assert.equal(first(), 'app:org.example.netflix', 'Cancel: the TV\'s row again');
    await click({rowStep: '1'}); await click({rowStep: '-1'});
    assert.doesNotMatch(row(), /data-row-save/, 'back where it was: nothing to save');
    await click({rowSelect: 'tile:plex'});
    assert.doesNotMatch(row(), /Films &amp; TV/, 'a pending name never transfers to another tile');
    await click({rowSelect: 'app:org.example.netflix'});
    // Dragging in the strip: a mouse or a pen at once, a finger after holding; where it lands is the same reorder.
    assert.match(row(), /class="rs-tile is-sel rs-drag" draggable="false" data-row-select="app:org.example.netflix"/, 'the tiles can be dragged');
    assert.match(row(), /hold .*drag/i);
    assert.deepEqual(Array.from(sandbox.rowReorder(['a', 'b', 'c'], 'a', 2)), ['b', 'c', 'a'], 'to the end');
    assert.deepEqual(Array.from(sandbox.rowReorder(['a', 'b', 'c'], 'c', 0)), ['c', 'a', 'b'], 'to the front');
    assert.deepEqual(Array.from(sandbox.rowReorder(['a', 'b', 'c'], 'b', 1)), ['a', 'b', 'c'], 'back where it was');
    assert.deepEqual(Array.from(sandbox.rowReorder(['a', 'b'], 'x', 0)), ['a', 'b'], 'an unknown tile changes nothing');
    assert.match(row(), />1 of 2</);
    // Add an app from Add tile, take one out, save.
    await click({rowAddOpen: ''});
    assert.match(row(), /data-row-add="app:org.example.stremio"/, 'an app off the row can be added');
    assert.doesNotMatch(row(), /data-row-add="app:org.example.netflix"/, 'one on the row cannot');
    assert.doesNotMatch(row(), /com\.samsung\.tv\.store/, 'Samsung\'s store tile of All apps (a system launch) is not offered for the row');
    await click({rowAdd: 'app:org.example.stremio'});
    assert.match(row(), /data-row-select="app:org.example.stremio" aria-pressed="true"/);
    await click({rowAddClose: ''}); await click({rowCancel: ''});
    assert.match(row(), /data-row-select="app:org.example.netflix" aria-pressed="true"/, 'Cancel leaves a real tile selected');
    assert.equal(calls.length, sent, 'Cancel and reversing a move do not write');
    await click({rowAddOpen: ''});
    await click({rowAdd: 'app:org.example.stremio'});
    await click({rowSelect: 'app:org.example.netflix'}); await click({rowOut: ''});
    await click({rowSave: ''}); await tick();
    assert.deepEqual(calls.filter(c => c.body).slice(-1)[0], {url: '/dock', body: {action: 'row', row: ['tile:plex', 'app:org.example.stremio']}});
    assert.equal(first(), 'tile:plex', 'the saved row');
    assert.doesNotMatch(row(), /data-row-save/, 'the draft is gone once saved');

    // All apps: a switch per app; off hides it there, the whole hidden list each time.
    await click({dockTab: 'apps'});
    let apps = el('dockApps').innerHTML;
    assert.match(apps, /data-app-visible="app:org.example.netflix" checked aria-label="Show Netflix in All apps"/);
    assert.match(apps, /data-app-visible="app:com.samsung.tv.store" checked aria-label="Show Samsung app store in All apps"/, 'it can be hidden from All apps');
    await el('dock').onchange({target: {dataset: {appVisible: 'app:org.example.netflix'}, checked: false}}); await tick(); await tick();
    assert.deepEqual(calls.filter(c => c.body).slice(-1)[0].body, {action: 'allAppsHidden', keys: ['app:org.example.netflix']});
    apps = el('dockApps').innerHTML;
    assert.match(apps, /aria-label="Show Netflix in All apps"><span>Hidden<\/span>/); assert.doesNotMatch(apps, /<small>Hidden<\/small>/); assert.match(apps, /data-apps-filter="hidden" aria-pressed="false">Hidden \(1\)</);
    await click({appsFilter: 'hidden'});
    assert.equal((el('dockApps').innerHTML.match(/data-app-visible=/g) || []).length, 1, 'Hidden: only the hidden ones');
    await el('dock').onchange({target: {dataset: {appVisible: 'app:org.example.netflix'}, checked: true}}); await tick(); await tick();
    assert.deepEqual(calls.filter(c => c.body).slice(-1)[0].body, {action: 'allAppsHidden', keys: []});
    console.log('PASS launcher Row and All apps: the strip and the selected tile, custom tiles added, edited and deleted, names and pictures, the icon library, the row\'s order, All apps');
})().catch(e => { console.error(e); process.exitCode = 1; });
