'use strict';
const assert = require('assert').strict, vm = require('vm');
const html = require('../service/dashboard.js')();
const nodes = {};
const el = id => nodes[id] || (nodes[id] = {id, value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, focus() {}});
const calls = [];
let tvApps = [];
let wrongDoubleReply = false;
let dock = {installed: true, enabled: false, running: false, busy: false, error: null, apps: null, log: '', fixTizenTube: false,
    entries: [{key: 'app:org.tizen.netflix-app', slug: 'netflix', label: 'Netflix', appId: 'org.tizen.netflix-app', system: false}, {key: 'app:xvvl3S1TT1.TizenTubeStandalone', slug: 'tizentube', label: 'TizenTube', appId: 'xvvl3S1TT1.TizenTubeStandalone', system: false}, {slug: 'settings', label: 'Settings', appId: 'com.samsung.tv.csfs', system: true}]};
const sandbox = {document: {getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}}, console, setTimeout() { return 1; }, clearTimeout() {}, setInterval() {},
    fetch: async (url, opts) => {
        const body = opts && opts.body ? JSON.parse(opts.body) : null;
        calls.push({url, body});
        let data = {};
        if (url === '/dock' && !body) data = dock;
        else if (url === '/dock') {
            if(body.action === 'doubleHome') dock=Object.assign({},dock,{doubleHome:wrongDoubleReply?{enabled:false,mode:'shortcut',appId:null}:body.value});
            if (body.action === 'enable') dock = Object.assign({}, dock, {enabled: true, running: true, apps: {count: 11, skipped: [{item: 'd/webapp@gone', reason: 'Not installed'}]}, log: 'elm_run'});
            if (body.action === 'fixTizenTube') dock = Object.assign({}, dock, {fixTizenTube: body.on});
            if (body.action === 'showHomeSources' || body.action === 'useSourceImages') dock=Object.assign({},dock,{[body.action]:body.on});
            if (body.action === 'disable') dock = Object.assign({}, dock, {enabled: false, running: false, mode: 'off'});   // the service derives mode from the state
            if (body.action === 'enableCustom') dock = Object.assign({}, dock, {mode: 'custom', customApp: body.appId, running: true});
            if (body.action === 'disableCustom') dock = Object.assign({}, dock, {mode: 'off', customApp: null, running: false});
            data = dock;
        } else if (url.startsWith('/apps')) data = {apps: tvApps, summary: {total: tvApps.length}, source: 'package registry + public probe'};
        else if (url === '/hbbtv') data = {value: 19, off: true, canRestore: true, restoreValue: 20};
        else if (url === '/dns') data = {enabled: false, applied: false, domains: [], resolvers: []};
        else if (url === '/leftovers') data = {files: [], packageBytes: 0, storageBefore: {availableBytes: 1}, errors: []};
        else if (url === '/input') data = {devices: [], status: {policy: {mode: 'off'}, events: []}};
        else if (url === '/remap') data = {rules: []};
        return {ok: true, json: async () => data};
    }};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const tick = () => new Promise(r => setImmediate(r));

(async () => {
    await tick(); await tick();
    assert.match(html, /<nav aria-label="Main">[\s\S]*?Quick settings<\/button><button data-tab="vetroui"[^>]*>[\s\S]*?Vetro UI<span class="chip nav-count">Preview<\/span><\/button><button data-tab="plugins"[^>]*>[\s\S]*?Vetro Shards<\/button><button data-tab="remote"[^>]*>[\s\S]*?Remapper<\/button><\/nav>/, 'Quick settings, Vetro UI (launcher, live TV, on-screen displays), Vetro Shards and Remapper');
    assert.doesNotMatch(html, /data-tab="dock"|data-tab="tuner"/, 'the launcher and the tuner are tabs of Vetro UI, not sidebar entries');
    assert.ok(!calls.some(c => c.url === '/dock'), 'the dock is not read until its tab is opened');
    sandbox.switchPanel('dock'); await tick(); await tick();
    assert.equal(sandbox.currentPanel, 'vetroui', 'the old Launcher entry opens Vetro UI');
    assert.equal(sandbox.uiTab, 'launcher', 'on its Launcher tab');
    const click = ds => el('dock').onclick({target: {closest: () => ({dataset: ds})}});
    const sentBodies = () => calls.filter(c => c.url === '/dock' && c.body).map(c => c.body);
    const settle = async () => { for (let i = 0; i < 4; i++) await tick(); };
    // Four sub-tabs: Row (open first), All apps, Control center, Settings; links that still name 0.7.5's tabs land on the new ones.
    assert.match(html, /role="tab" id="dtab-row" data-dock-tab="row"[^>]*>Row<span id="dtab-row-draft" class="tab-draft" hidden>Unsaved<\/span><\/button><button type="button" role="tab" id="dtab-apps" data-dock-tab="apps"[^>]*>All apps<\/button><button type="button" role="tab" id="dtab-cards" data-dock-tab="cards"[^>]*>Control center<span id="dtab-cards-draft" class="tab-draft" hidden>Unsaved<\/span><\/button><button type="button" role="tab" id="dtab-settings" data-dock-tab="settings"[^>]*>Home and sources<\/button><\/div>/);
    assert.doesNotMatch(html, /id="dockBody"|id="dockLook"|id="dockTiles"|id="dockCustom"/, 'the old panels are gone');
    assert.equal(sandbox.dockTab, 'row', 'Row is the tab open first');
    click({dockTab: 'custom'}); assert.equal(sandbox.dockTab, 'settings'); assert.equal(el('dockSettings').hidden, false); assert.equal(el('dockRow').hidden, true);
    click({dockTab: 'tiles'}); assert.equal(sandbox.dockTab, 'row'); assert.equal(el('dockRow').hidden, false);
    click({dockTab: 'look'}); assert.equal(sandbox.dockTab, 'row');
    click({dockTab: 'vetro'}); assert.equal(sandbox.dockTab, 'settings');

    // Settings, with Samsung's Home on the Home key: one choice of three, nothing to rebuild.
    let page = el('dockSettings').innerHTML;
    assert.match(page, /Home opens Samsung Home\./);
    assert.match(page, /data-home-choice="samsung" aria-pressed="true"/); assert.match(page, /data-home-choice="vetro" aria-pressed="false"[^>]*>Vetro launcher</); assert.match(page, /data-home-choice="custom"[^>]*>Another app</);
    assert.doesNotMatch(page, /Rebuild app list/, 'nothing to rebuild while off');
    assert.match(page, /<h3>Fix TizenTube<\/h3>/); assert.match(page, /closes Samsung’s YouTube first/, 'says what it closes');
    assert.match(page, /data-dock-fix[^>]*aria-label="Fix TizenTube"/); assert.doesNotMatch(page, /data-dock-fix[^>]* checked/);
    // The Row tab says where the row shows, and its controls wait for the launcher.
    let row = el('dockRow').innerHTML;
    assert.match(row, /Home opens Samsung Home\./); assert.match(row, /data-dock-tab="settings">Change Home</);
    assert.match(row, /The row shows on the TV once Home opens the Vetro launcher\./);
    assert.match(row, /data-row-add-open[^>]* disabled/, 'no row changes while the launcher is off');

    // Choosing the Vetro launcher asks first, says what changes, and sends nothing before the answer.
    click({homeChoice: 'vetro'});
    assert.ok(!calls.some(c => c.url === '/dock' && c.body), 'nothing sent yet');
    page = el('dockSettings').innerHTML;
    assert.match(page, /data-home-choice="vetro" aria-pressed="true"/);
    assert.match(page, /Turn on the Vetro launcher\?/); assert.match(page, /instead of Samsung’s Home/);
    assert.match(page, /closes Samsung’s Home each time you press it/); assert.match(page, /goes back to Samsung’s Home by itself/);
    assert.doesNotMatch(page, /Tested on a Q80A only|Nothing of Samsung’s is removed/, 'no disclaimers in the question');
    click({dockCancel: ''});
    assert.doesNotMatch(el('dockSettings').innerHTML, /Turn on the Vetro launcher\?/); assert.match(el('dockSettings').innerHTML, /data-home-choice="samsung" aria-pressed="true"/);
    assert.ok(!calls.some(c => c.url === '/dock' && c.body));
    click({homeChoice: 'vetro'}); await click({dockConfirm: ''}); await settle();
    assert.deepEqual(sentBodies()[0], {action: 'enable'});
    page = el('dockSettings').innerHTML;
    assert.match(page, /Home opens the Vetro launcher\./); assert.match(page, />Running</); assert.match(page, /data-home-choice="vetro" aria-pressed="true"/);
    assert.match(page, /11 apps from Samsung’s Home row/); assert.match(page, /Left out: gone \(not installed\)/);
    assert.match(page, /Rebuild app list/); assert.match(page, /<details><summary>Launcher log<\/summary>/);
    assert.match(sandbox.operationEntries[0].message, /Launcher on and running\. Press Home on the remote to open it\./, 'recorded in Actions');
    // The row as the TV draws it: a button per tile, the first one selected, the pinned pills after a line, the hint under the bar.
    row = el('dockRow').innerHTML;
    assert.match(row, /<ol class="rs-row" aria-label="The launcher’s row">/);
    assert.match(row, /class="rs-tile is-sel rs-drag" draggable="false" data-row-select="app:org\.tizen\.netflix-app" aria-pressed="true" aria-label="Netflix, 1 of 2"/, 'the first tile is selected');
    assert.match(row, /src="\/dock\/icon\?slug=netflix&amp;v=0"/);
    assert.match(row, /data-row-select="app:xvvl3S1TT1\.TizenTubeStandalone"[^>]*aria-label="TizenTube, 2 of 2"/);
    assert.match(row, /<span class="rs-sep" aria-hidden="true"><\/span><span class="rs-pills" aria-hidden="true"><span>Settings<\/span><\/span>/, 'Settings is a pill after the line');
    assert.match(row, /<span>Source<svg/, 'the Source hint under the bar');
    assert.doesNotMatch(row, /The row shows on the TV when/);
    assert.match(row, /<h3 id="tilePanelTitle">Netflix<\/h3>/, 'the selected tile’s panel');

    // Back to Samsung Home: one question, then off.
    click({homeChoice: 'samsung'});
    assert.match(el('dockSettings').innerHTML, /Go back to Samsung Home\?[^]*Your row, tiles and settings are kept/);
    click({homeCancel: ''}); assert.doesNotMatch(el('dockSettings').innerHTML, /Go back to Samsung Home\?/);
    click({homeChoice: 'samsung'}); await click({homeSamsung: ''}); await settle();
    assert.deepEqual(sentBodies().pop(), {action: 'disable'});
    assert.match(el('dockSettings').innerHTML, /Home opens Samsung Home\./);

    // Fix TizenTube is its own switch: no warning, one request, and it stays after a reload.
    const fix = {dataset: {dockFix: ''}, checked: true};
    await el('dock').onchange({target: fix}); await settle();
    assert.deepEqual(sentBodies().pop(), {action: 'fixTizenTube', on: true});
    assert.match(el('dockSettings').innerHTML, /data-dock-fix[^>]* checked/);
    assert.match(sandbox.operationEntries[0].message, /Fix TizenTube on; it applies when the launcher is on\./, 'recorded in Actions');
    fix.checked = false;
    await el('dock').onchange({target: fix}); await settle();
    assert.deepEqual(sentBodies().pop(), {action: 'fixTizenTube', on: false});
    assert.doesNotMatch(el('dockSettings').innerHTML, /data-dock-fix[^>]* checked/);
    dock = Object.assign({}, dock, {enabled: true, running: true, mode: 'vetro', entries: [{key: 'app:org.tizen.netflix-app', slug: 'netflix', label: 'Netflix', appId: 'org.tizen.netflix-app', system: false}]});
    await click({dockReload: ''}); await tick(); await tick();
    assert.match(el('dockSettings').innerHTML, /TizenTube is not in Samsung’s Home row/, 'tells when there is no TizenTube tile to fix');
    // Registry read and no TizenTube anywhere: no switch (unless it is already on, so it can be turned off)
    sandbox.inventory = [{appId: 'org.tizen.netflix-app'}];
    sandbox.dockData = dock; sandbox.renderDock();
    page = el('dockSettings').innerHTML;
    assert.match(page, /TizenTube is not installed on this TV/); assert.doesNotMatch(page, /data-dock-fix/, 'nothing to fix: no switch is shown');
    sandbox.inventory = [{appId: 'xvvl3S1TT1.TizenTubeStandalone'}];
    sandbox.dockData = dock; sandbox.renderDock();
    page = el('dockSettings').innerHTML;
    assert.doesNotMatch(page, /TizenTube is not installed/); assert.match(page, /TizenTube is not in Samsung’s Home row/, 'installed but without a tile: the other chip'); assert.doesNotMatch(page, /data-dock-fix[^>]* disabled/);
    sandbox.inventory = [];

    // A package without the dock cannot be switched on.
    dock = Object.assign({}, dock, {installed: false, enabled: false, mode: 'off'});
    await click({dockReload: ''}); await tick(); await tick();
    page = el('dockSettings').innerHTML;
    assert.match(page, /Not in this package/); assert.match(page, /data-home-choice="vetro"[^>]* disabled/);

    // An error from the service is shown, not hidden.
    dock = Object.assign({}, dock, {installed: true, enabled: false, error: 'The launcher did not start.'});
    await click({dockReload: ''}); await tick(); await tick();
    assert.match(el('dockSettings').innerHTML, /The launcher did not start\./);
    dock = Object.assign({}, dock, {error: null, showHomeSources: false, useSourceImages: false});
    await sandbox.loadDock();

    // Settings > Sources: the Sources page and the three source switches; Samsung's Home-row HDMI tiles always arrive, with no switch.
    page = el('dockSettings').innerHTML;
    assert.doesNotMatch(page, /HDMI sources on Home|data-dock-source-option="showHomeSources"|Restore original choice|data-dock-source-restore/);
    assert.match(page, /<h2 class="section-title" id="setHomeTitle">[^]*Home button<\/h2>[^]*id="setSourcesTitle">[^]*Sources<\/h2>[^]*id="setBehaviourTitle">[^]*Vetro launcher<\/h2>[^]*id="setTroubleTitle">[^]*Troubleshooting<\/h2>[^]*id="customHomeTitle">[^]*Samsung Home<\/h2>/, 'Home button, Sources, Vetro launcher, Troubleshooting, Samsung Home');
    assert.match(page, /Samsung’s pictures for HDMI tiles/); assert.match(page, /data-dock-sources-page/); assert.match(page, /Close idle Samsung Home/);
    assert.doesNotMatch(el('dockRow').innerHTML, /data-dock-source-option|data-dock-sources-page|data-dock-fix/, 'the row has the look of the bar only');
    await el('dock').onchange({target: {dataset: {dockSourceOption: 'useSourceImages'}, checked: true}}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'useSourceImages', on: true});
    assert.equal(sandbox.dockData.useSourceImages, true);
    const source = {slug: 'in-hdmi1', label: 'HDMI 1', appId: 'source:13'};
    assert.match(sandbox.lpMarkup({entries: [source], useSourceImages: false}, ''), /slug=in-hdmi1&images=0/);
    assert.match(sandbox.lpMarkup({entries: [source], useSourceImages: true}, ''), /slug=in-hdmi1&images=1/, 'source artwork choice invalidates the preview image cache');
    await el('dock').onchange({target: {dataset: {dockSourcesPage: ''}, checked: false}}); await tick();
    await el('dock').onchange({target: {dataset: {dockWake: ''}, checked: false}}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'showOnWake', on: false});
    await el('dock').onchange({target: {dataset: {dockSourcesPage: ''}, checked: false}}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'sourcesPage', on: false});

    // Row > The bar: the selected tile's name, the clock and Reduce motion, with the strip above following them.
    sandbox.dockData = Object.assign({}, dock, {mode: 'vetro', enabled: true, sourcesPage: false}); sandbox.renderDock();
    row = el('dockRow').innerHTML;
    assert.match(row, /<h2 class="section-title" id="rowBarTitle">[^]*The bar<\/h2>/);
    assert.match(row, /data-dock-names/); assert.match(row, /data-dock-still/); assert.match(row, /data-dock-clock-on/);
    assert.doesNotMatch(row, /data-dock-clock="12"/, 'clock off: no format choice');
    assert.doesNotMatch(row, /Source<svg/, 'the Sources page is off: no hint');
    await el('dock').onchange({target: {dataset: {dockNames: ''}, checked: true}}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'nameLabels', on: true});
    sandbox.dockData = Object.assign({}, dock, {mode: 'vetro', enabled: true, nameLabels: true, sourcesPage: true}); sandbox.renderDock();
    assert.match(el('dockRow').innerHTML, /<div class="rs-band" aria-hidden="true"><span>Netflix<\/span><span class="rs-hints"><span>Source<svg[^>]*><path[^>]*><\/svg><\/span><\/span><\/div>/, 'the selected tile is named at the left, the hints at the right');
    await el('dock').onchange({target: {dataset: {dockClockOn: ''}, checked: true}}); await tick();
    const clockOn = calls.filter(c => c.body).pop().body;
    assert.equal(clockOn.action, 'clock'); assert.ok(clockOn.clock === '12' || clockOn.clock === '24', clockOn.clock);
    await el('dock').onchange({target: {dataset: {dockClockOn: ''}, checked: false}}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'clock', clock: 'off'});
    dock = Object.assign({}, dock, {clock: '24', mode: 'vetro', enabled: true});
    await click({dockReload: ''}); await tick(); await tick();
    assert.match(el('dockRow').innerHTML, /data-dock-clock="12" aria-pressed="false"/, 'on: the format choice shows');
    assert.match(el('dockRow').innerHTML, /<div class="rs-top" aria-hidden="true">\d\d:\d\d<\/div>/, 'the time above the bar');
    await click({dockClock: '12'}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'clock', clock: '12'});
    // The Overview's picture of the launcher still follows the same switches.
    const two = [{slug: 'netflix', label: 'Netflix', appId: 'org.example.netflix'}, {slug: 'plex', label: 'Plex', appId: 'org.example.plex'}];
    assert.match(sandbox.lpMarkup({entries: two, nameLabels: true}, ''), /<div class="lp-band"><span class="lp-name">Netflix<\/span><span class="lp-hints"><span class="lp-hint">Source/);
    assert.doesNotMatch(sandbox.lpMarkup({entries: two, sourcesPage: false}, ''), /lp-hint|lp-band/);
    assert.match(sandbox.lpMarkup({entries: two, clock: '12'}, ''), /<span class="lp-clock">\d{1,2}:\d\d [AP]M<\/span>/);
    // “Control center” under the bar: its switch is with the cards now.
    assert.match(el('dockCards').innerHTML, /data-dock-cards-hint/); assert.doesNotMatch(el('dockRow').innerHTML, /data-dock-cards-hint/);
    await el('dock').onchange({target: {dataset: {dockCardsHint: ''}, checked: false}}); await tick();
    assert.deepEqual(calls.filter(c => c.body).pop().body, {action: 'controlCenterHint', on: false});

    // Another app on the Home key.
    const reload = async () => { await click({dockReload: ''}); await tick(); await tick(); };
    dock = Object.assign({}, dock, {installed: true, enabled: false, error: null, mode: 'off', customApp: null, running: false});
    await reload();
    // The TV lists the same apps when the page reads them again (it does after the launcher changes, and redraws the Launcher tab).
    sandbox.inventory = tvApps = [
        {appId: 'org.example.launcher', name: 'My Launcher', system: false, removable: true, show: true, disabled: false},
        {appId: 'com.samsung.tv.csfs', name: 'Samsung Home', system: true, removable: false, show: true, disabled: false},
        {appId: 'org.example.hidden', name: 'Hidden Tool', system: false, removable: true, show: false, disabled: false},
        {appId: 'org.example.off', name: 'Switched Off', system: false, removable: true, show: true, disabled: true}];
    sandbox.renderDock();
    click({homeChoice: 'custom'});
    let custom = el('dockSettings').innerHTML;
    assert.match(custom, /<option value="org\.example\.launcher" selected>My Launcher<\/option>/);
    const customOptions = custom.match(/<select data-custom-app[^>]*>[^]*?<\/select>/)[0];
    assert.doesNotMatch(customOptions, /Hidden Tool|Switched Off|value="com\.samsung\.tv\.csfs"/, 'only apps you installed, with a launcher entry, switched on');
    assert.match(custom, /<h2[^>]*id="customHomeTitle"[^>]*>[\s\S]*Samsung Home<\/h2>/, 'the Samsung Home switch lives here, no longer in Quick settings');
    assert.ok(!calls.some(c => c.body && c.body.action === 'enableCustom'));
    click({homeCustomGo: ''});
    custom = el('dockSettings').innerHTML;
    assert.match(custom, /Use My Launcher as the launcher\?/); assert.match(custom, /closes Samsung Home/); assert.match(custom, /Autorun Smart Hub/); assert.match(custom, /Home returns to Samsung Home/);
    click({customCancel: ''});
    assert.doesNotMatch(el('dockSettings').innerHTML, /Use My Launcher as the launcher\?/);
    click({homeChoice: 'custom'}); click({homeCustomGo: ''});
    await click({customConfirm: ''}); await settle();
    assert.deepEqual(sentBodies().pop(), {action: 'enableCustom', appId: 'org.example.launcher'});
    custom = el('dockSettings').innerHTML;
    assert.match(custom, /Home opens My Launcher\./); assert.match(custom, />Running</); assert.match(custom, /data-home-choice="custom" aria-pressed="true"/);
    assert.match(sandbox.operationEntries[0].message, /Custom launcher on and running/);
    assert.equal(sandbox.launcherEnabled, true, 'any launcher on locks the Samsung Home switch');
    // Changing the app needs no second confirmation.
    sandbox.inventory.push({appId: 'org.example.second', name: 'Second Launcher', system: false, removable: true, show: true, disabled: false});
    el('dock').onchange({target: {dataset: {customApp: ''}, value: 'org.example.second'}});
    assert.match(el('dockSettings').innerHTML, /data-custom-change[^>]*>Use Second Launcher</);
    await click({customChange: ''}); await settle();
    assert.deepEqual(sentBodies().pop(), {action: 'enableCustom', appId: 'org.example.second'});
    // From the app to the Vetro launcher: one question that names both.
    click({homeChoice: 'vetro'});
    assert.match(el('dockSettings').innerHTML, /Switch the Home key from Second Launcher to the Vetro launcher\?/);
    click({launcherSwitchCancel: ''}); assert.doesNotMatch(el('dockSettings').innerHTML, /Switch the Home key/);
    // Back to Samsung Home.
    click({homeChoice: 'samsung'}); await click({homeSamsung: ''}); await settle();
    assert.deepEqual(sentBodies().pop(), {action: 'disableCustom'});
    assert.match(el('dockSettings').innerHTML, /Home opens Samsung Home\./); assert.equal(sandbox.launcherEnabled, false);
    // From the Vetro launcher straight to the app: one question, then off and on in that order.
    dock = Object.assign({}, dock, {enabled: true, mode: 'vetro', running: true});
    sandbox.inventory = [{appId: 'org.example.launcher', name: 'My Launcher', system: false, removable: true, show: true, disabled: false}]; // the mock app list is empty, and turning a mode on or off re-reads it
    await reload();
    sandbox.inventory = [{appId: 'org.example.launcher', name: 'My Launcher', system: false, removable: true, show: true, disabled: false}]; sandbox.customChoice = null; sandbox.renderDock();
    click({homeChoice: 'custom'});
    assert.match(el('dockSettings').innerHTML, /data-home-custom-go[^>]*>Use My Launcher</);
    click({homeCustomGo: ''});
    custom = el('dockSettings').innerHTML;
    assert.match(custom, /Switch the Home key from the Vetro launcher to My Launcher\?/); assert.match(custom, /If the second step fails, Home opens Samsung Home/);
    const sent = sentBodies().length;
    click({launcherSwitchCancel: ''});
    assert.doesNotMatch(el('dockSettings').innerHTML, /Switch the Home key/); assert.equal(sentBodies().length, sent, 'Cancel sends nothing');
    click({homeChoice: 'custom'}); click({homeCustomGo: ''});
    await click({launcherSwitchConfirm: ''}); for (let i = 0; i < 8; i++) await tick();
    assert.deepEqual(sentBodies().slice(sent), [{action: 'disable'}, {action: 'enableCustom', appId: 'org.example.launcher'}]);
    assert.equal(sandbox.dockData.mode, 'custom');
    sandbox.inventory = [];
    const actions = el('dockSettings').innerHTML.match(/<select id="doubleHomeApp"[^>]*>[^]*?<\/select>/)[0];
    assert.match(actions, /value="com\.samsung\.tv\.csfs"/, 'Samsung Home is an explicit double-press destination');
    assert.doesNotMatch(actions, /Hidden Tool|Switched Off/);
    const doubleHome={enabled:true,mode:'app',appId:'GlassHome1.Home'};
    sandbox.doubleHomeDraft=doubleHome;
    await sandbox.loadDock();assert.equal(sandbox.doubleHomeDraft.appId,'GlassHome1.Home');
    await sandbox.setDock('doubleHome','Save double-press action',{value:doubleHome});
    assert.equal(sandbox.doubleHomeDraft,null);assert.equal(sandbox.dockData.doubleHome.appId,'GlassHome1.Home');
    assert.match(el('dockSettings').innerHTML,/Choose a different app/);
    await sandbox.setDock('doubleHome','Save double-press action',{value:{enabled:true,mode:'shortcut',appId:null}});
    assert.equal(sandbox.dockData.doubleHome.mode,'shortcut');

    wrongDoubleReply=true;
    await sandbox.setDock('doubleHome','Save double-press action',{value:doubleHome});
    assert.equal(sandbox.doubleHomeDraft.appId,'GlassHome1.Home','unconfirmed save retains destination');
    assert.match(sandbox.doubleHomeError,/different double-press setting/);
    wrongDoubleReply=false;
    await sandbox.setDock('doubleHome','Save double-press action',{value:{enabled:false,mode:'shortcut',appId:null}});
    assert.equal(sandbox.doubleHomeDraft,null);
    assert.equal(sandbox.doubleHomeError,null);

    console.log('PASS launcher UI: four tabs, one Home choice with a question before each change, the row strip, the bar and Sources switches, errors');
})().catch(e => { console.error(e); process.exitCode = 1; });
