'use strict';
// Good test: caught the TV Plus tile opening a helper app that shows nothing (November-December 2026).
// The two dead live-TV tiles of the launcher's row.
//
//   * Samsung TV Plus was Samsung's live TV app (org.tizen.tv-viewer) with nothing else. That app is often already the one in front
//     (it plays the antenna and TV Plus alike), and Tizen answers a request to start it with "already running": nothing at all happens.
//     The TV has a standalone TV Plus app of its own, hidden from Home, and the firmware says which one it is
//     (db/tvplus/equivalent_appid_mapping). That id belongs to a region and a Samsung account, so it is read from the TV, never written
//     here, and Samsung's live TV app stays the fallback.
//   * Live TV switches to the TV source, which Samsung's app ignores while it is already on that source with a TV Plus channel playing.
//     The list now also carries the service id of the antenna channel to land on, read from the TV's own channel database.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const catalog = require('../service/dock-catalog.js');

const hex = s => Buffer.from(s).toString('hex');
const STANDALONE = 'HEPsqFNie0.tvplusstandalone';          // the id of the test TV (UN43CU8000FXZA); every TV has its own
const VIEWER = 'org.tizen.tv-viewer';
const SVC_ID = '-8646911284551352320';                      // SRV.srvId is signed 64-bit: the sign must survive
const vconfLine = (key, value) => 'V|' + key + '|' + key + ', value = ' + value + ' (string)';
const READY = [
    vconfLine('db/tvplus/support', 'True'),
    vconfLine('db/mw/number_of_virtualservices', '142'),
    vconfLine('db/tvplus/equivalent_appid_mapping', '{"' + STANDALONE + '":"' + VIEWER + '"}'),
    'B|' + hex(STANDALONE) + '|' + hex('Samsung TV Plus') + '|true',
    'T|' + SVC_ID + '|15|1'
];
// A package list long enough to be believed (MIN_PACKAGES), with the standalone app in it.
const installed = (apps = [STANDALONE]) => apps.concat(Array.from({length: 25}, (_, index) => 'x.app' + index)).map(id => 'A|' + hex(id) + '|false');
const lines = (head, tail) => catalog.parse(['F|csfs', 'O|s/livetv@TVPLUS', 'O|s/livetv@RF'].concat(head || READY, installed(), tail || []).join('\n'));

// ---- what the TV said -------------------------------------------------------------------------------------------------------------
{
    const parsed = lines();
    assert.deepEqual(parsed.tvPlus, {support: true, virtualServices: 142, appIds: [STANDALONE]}, 'the three vconf values are read as they are');
    assert.deepEqual(parsed.antenna, {svcId: SVC_ID, major: 15, minor: 1}, 'the lowest antenna channel, with its signed id');
    assert.equal(catalog.antennaSvcId(parsed), SVC_ID);
    assert.deepEqual(parsed.tvPlusApps[STANDALONE], {label: 'Samsung TV Plus', hidden: true}, 'the hidden package that calls itself TV Plus');
    assert.equal(catalog.tvPlusState({}).support, null, 'a key that could not be read is unknown, never false');
    assert.deepEqual(catalog.tvPlusState({'db/tvplus/equivalent_appid_mapping': 'not json'}).appIds, [], 'a mapping that is not JSON is skipped, not fatal');
    assert.deepEqual(catalog.tvPlusState({'db/tvplus/equivalent_appid_mapping': '{"bad id;rm":"x","' + VIEWER + '":"x"}'}).appIds, [],
        'an id that is not plain, and the live TV app itself, are never candidates');
    assert.equal(catalog.parse('T|not-a-number|15|1').antenna, null, 'only a signed number is a service id');
    assert.equal(catalog.parse('T|12|x|1').antenna, null, 'only a real channel number counts');
    assert.equal(catalog.antennaSvcId(catalog.parse('')), null, 'a TV whose channel database said nothing has no landing channel');
    assert.equal(catalog.validSvcId('-9223372036854775808'), true, 'the ends of the signed 64-bit range are usable');
    assert.equal(catalog.validSvcId('9223372036854775807'), true);
    ['9223372036854775808', '-9223372036854775809', '', '12x', '+12', ' 12', '1e9', null].forEach(v =>
        assert.equal(catalog.validSvcId(v), false, 'the dock could not parse ' + v));
    assert.equal(catalog.antennaSvcId({antenna: {svcId: '9999999999999999999', major: 2, minor: 1}}), null, 'a number too large for the column is not passed on');
}

// ---- the standalone app is resolved, and only when it is usable -------------------------------------------------------------------
{
    assert.equal(catalog.tvPlusStandalone(lines()), STANDALONE, 'the firmware\'s own mapping names the app');
    const noMapping = READY.filter(l => l.indexOf('equivalent_appid_mapping') < 0);
    assert.equal(catalog.tvPlusStandalone(lines(noMapping)), STANDALONE, 'without the mapping, the hidden package labelled Samsung TV Plus');
    assert.equal(catalog.tvPlusStandalone(lines(noMapping.filter(l => l[0] !== 'B')
        .concat(['B|' + hex('com.samsung.tv.tvplus') + '|' + hex('Samsung TV Plus') + '|false']))), null,
        'a TV Plus package Home shows is not the standalone app: the tile stays what it was');
    assert.equal(catalog.tvPlusStandalone(lines(READY.map(l => l.indexOf('tvplus/support') >= 0 ? vconfLine('db/tvplus/support', 'False') : l))), null,
        'TV Plus switched off in the firmware: nothing is resolved');
    assert.equal(catalog.tvPlusStandalone(lines(READY.filter(l => l.indexOf('tvplus/support') < 0))), null,
        'a TV that does not answer that key keeps the tile it has today');
    assert.equal(catalog.tvPlusStandalone(lines(READY.map(l => l.indexOf('number_of_virtualservices') >= 0 ? vconfLine('db/mw/number_of_virtualservices', '0') : l))), null,
        'no TV Plus channels: there is nothing for the app to play');
    assert.equal(catalog.tvPlusStandalone(catalog.parse(['F|csfs'].concat(READY, ['A|' + hex(STANDALONE) + '|true'], installed()).join('\n'))), null,
        'the standalone app disabled on the TV is never started');
    assert.equal(catalog.tvPlusStandalone(catalog.parse(['F|csfs'].concat(READY, installed(), ['A|' + hex('com.samsung.tv.tvplus') + '|true']).join('\n'))), null,
        'Quick settings → Samsung TV Plus off (its app disabled): Vetro does not fight the switch');
    assert.equal(catalog.tvPlusStandalone(catalog.parse(['F|csfs'].concat(READY, installed(), ['A|' + hex('com.samsung.tv.tvPlusDeeplinker') + '|true']).join('\n'))), null,
        'the same when its deep-link helper is the one disabled');
    assert.equal(catalog.tvPlusStandalone(catalog.parse(['F|csfs'].concat(READY, Array.from({length: 25}, (_, i) => 'A|' + hex('x.app' + i) + '|false')).join('\n'))), null,
        'an app the package list does not have is not installed');
    assert.equal(catalog.tvPlusStandalone(catalog.parse(['F|csfs'].concat(READY).join('\n'))), STANDALONE,
        'a package list too short to be believed does not take the app away either');
}

{
    const helper = 'com.samsung.tv.tvPlusDeeplinker', tvPlus = 'com.samsung.tv.tvplus';
    const labelled = id => 'B|' + hex(id) + '|' + hex('Samsung TV Plus') + '|true';
    const q80a = (extra = [], apps = [], supported = true) => catalog.parse([
        'F|csfs', 'O|s/livetv@TVPLUS', 'O|s/livetv@RF',
        vconfLine('db/tvplus/support', supported ? 'True' : 'False'),
        vconfLine('db/mw/number_of_virtualservices', '142'),
        'T|' + SVC_ID + '|15|1', labelled(helper), ...extra,
        ...installed([helper, tvPlus, VIEWER, ...apps])
    ].join('\n'));
    const parsed = q80a();
    assert.equal(catalog.tvPlusStandalone(parsed), null, 'the deep-link helper cannot open TV Plus without data');
    const built = catalog.build(parsed);
    const expected = ['tvplus', 'Samsung TV Plus', VIEWER, '', '', '', '', 'live:TVPLUS', '', '', '', 'tvplus'].join('\t');
    assert.equal(catalog.tsv(built).split('\n')[1], expected, 'the tile uses the viewer without a fallback, and asks the tuner for TV Plus');
    const all = catalog.allAppsTsv(built).split('\n').filter(line => line.split('\t')[7] === 'live:TVPLUS');
    assert.deepEqual(all, [expected], 'All apps uses the same destination');
    const hidden = catalog.build(parsed, {allAppsHidden: ['live:TVPLUS']});
    assert.ok(catalog.allAppsTsv(hidden).includes(catalog.HIDDEN_PREFIX + expected), 'the hidden entry keeps the target');
    assert.equal(built.entries[1].appId, 'source:0', 'Live TV is untouched');
    assert.equal(built.entries[1].svcId, SVC_ID);
    assert.equal(built.skipped.length, 1, 'the page still says the TV Plus app was not found');
    assert.match(built.skipped[0].reason, /asks Vetro TV Tuner for a TV Plus channel$/, 'and that the tuner is asked for a TV Plus channel');
    const later = 'xyzAbc1234.tvplusstandalone';
    assert.equal(catalog.tvPlusStandalone(q80a([labelled(later)], [later])), later, 'skip the helper before a real app');
    const mapping = id => vconfLine('db/tvplus/equivalent_appid_mapping', JSON.stringify({[id]: VIEWER}));
    assert.equal(catalog.tvPlusStandalone(q80a([mapping(STANDALONE), labelled(later)], [later, STANDALONE])), STANDALONE,
        'the firmware mapping wins');
    assert.equal(catalog.tvPlusStandalone(q80a([mapping(helper)])), null, 'even a mapping cannot launch the helper');
    assert.equal(catalog.build(q80a([], [], false)).skipped.length, 0, 'TV Plus off: no missing app notice');
}

// ---- no standalone app: the viewer tile asks Vetro TV Tuner for a TV Plus channel, and only then ------------------------------------
{
    const helper = 'com.samsung.tv.tvPlusDeeplinker';
    const ready = [vconfLine('db/tvplus/support', 'True'), vconfLine('db/mw/number_of_virtualservices', '197'), 'T|' + SVC_ID + '|15|1'];
    const parseWith = (head, apps = [helper, VIEWER], tail = []) => catalog.parse(['F|csfs', 'O|s/livetv@TVPLUS', 'O|s/livetv@RF'].concat(head, installed(apps), tail).join('\n'));
    const plainLine = ['tvplus', 'Samsung TV Plus', VIEWER, '', '', '', '', 'live:TVPLUS'].join('\t');
    const flagged = plainLine + '\t\t\t\ttvplus';
    const rowLine = parsed => catalog.tsv(catalog.build(parsed)).split('\n').filter(line => line.split('\t')[7] === 'live:TVPLUS')[0];
    const liveLine = parsed => catalog.tsv(catalog.build(parsed)).split('\n').filter(line => line.split('\t')[7] === 'live:RF')[0];

    const parsed = parseWith(ready);
    assert.equal(catalog.tvPlusViaTuner(parsed), true, 'supported, channels, no standalone app, group on: the tuner path');
    assert.equal(rowLine(parsed), flagged, 'the twelfth column says so; the key stays live:TVPLUS and the app stays the viewer');
    assert.equal(liveLine(parsed), ['livetv', 'Live TV', 'source:0', '', '', '', '', 'live:RF', '', '', SVC_ID].join('\t'), 'Live TV is unchanged');
    const allLine = catalog.allAppsTsv(catalog.build(parsed)).split('\n').filter(line => line.split('\t')[7] === 'live:TVPLUS');
    assert.deepEqual(allLine, [flagged], 'All apps carries the same flag');
    assert.ok(catalog.allAppsTsv(catalog.build(parsed, {allAppsHidden: ['live:TVPLUS']})).includes(catalog.HIDDEN_PREFIX + flagged), 'and so does its hidden line');
    const ordered = catalog.build(parsed, {row: {order: ['live:RF', 'live:TVPLUS'], exact: true}});
    assert.equal(catalog.tsv(ordered).split('\n')[2], flagged, 'the user\'s own row order keeps the flag');

    const without = (label, head, apps, tail) => {
        const other = parseWith(head, apps, tail);
        assert.equal(catalog.tvPlusViaTuner(other), false, label);
        assert.notEqual((rowLine(other) || '').split('\t')[11], 'tvplus', label + ': no flag in the row');
        return other;
    };
    assert.equal(rowLine(without('TV Plus switched off in the firmware', [vconfLine('db/tvplus/support', 'False'), ready[1]])), plainLine, 'the line Vetro has always written');
    assert.equal(rowLine(without('support unknown', [ready[1]])), plainLine);
    assert.equal(rowLine(without('no TV Plus channels', [ready[0], vconfLine('db/mw/number_of_virtualservices', '0')])), plainLine);
    assert.equal(rowLine(without('channel count unknown', [ready[0]])), plainLine);
    require('../service/quick-settings.js').find('tvplus').ids.forEach(id =>
        assert.equal(rowLine(without('Quick settings TV Plus group off (' + id + ' disabled)', ready, [helper, VIEWER], ['A|' + hex(id) + '|true'])), plainLine));
    const mapped = without('a standalone app named by the mapping', ready.concat([vconfLine('db/tvplus/equivalent_appid_mapping', '{"' + STANDALONE + '":"' + VIEWER + '"}')]), [helper, VIEWER, STANDALONE]);
    assert.equal(rowLine(mapped), ['tvplus', 'Samsung TV Plus', STANDALONE, VIEWER, '', '', '', 'live:TVPLUS'].join('\t'), 'the standalone app keeps its line');
    without('a hidden package labelled Samsung TV Plus', ready.concat(['B|' + hex(STANDALONE) + '|' + hex('Samsung TV Plus') + '|true']), [helper, VIEWER, STANDALONE]);
    assert.equal(catalog.tvPlusViaTuner(null), false, 'nothing read: no flag');
    const forged = catalog.build(parsed);
    forged.entries.forEach(entry => { entry.tvPlusTuner = true; });
    assert.deepEqual(catalog.tsv(forged).split('\n').filter(line => line.split('\t')[11] === 'tvplus').map(line => line.split('\t')[2]), [VIEWER],
        'only a line that opens the viewer can carry the word');
}

// ---- the row the dock reads -------------------------------------------------------------------------------------------------------
{
    const built = catalog.build(lines());
    const tvplus = built.entries[0], livetv = built.entries[1];
    assert.equal(tvplus.appId, STANDALONE, 'the TV Plus tile opens the TV\'s own TV Plus app');
    assert.equal(tvplus.fallback, VIEWER, 'with Samsung\'s live TV app as the fallback, which is what the tile was');
    assert.equal(tvplus.key, 'live:TVPLUS', 'the row key does not change, so a user\'s own row keeps the tile');
    assert.equal(livetv.appId, 'source:0', 'Live TV still switches to the TV source');
    assert.equal(livetv.svcId, SVC_ID, 'and now says which antenna channel to land on');
    const rows = catalog.tsv(built).trim().split('\n');
    assert.equal(rows[1], ['tvplus', 'Samsung TV Plus', STANDALONE, VIEWER, '', '', '', 'live:TVPLUS'].join('\t'),
        'the fourth column is the fallback app the dock already tries');
    assert.equal(rows[2], ['livetv', 'Live TV', 'source:0', '', '', '', '', 'live:RF', '', '', SVC_ID].join('\t'),
        'the eleventh column is the channel the TV source lands on');

    // A TV with no standalone app: the line is the one Vetro has always written.
    const plain = catalog.build(catalog.parse(['F|csfs', 'O|s/livetv@TVPLUS', 'O|s/livetv@RF'].concat(installed()).join('\n')));
    assert.equal(plain.entries[0].appId, VIEWER, 'no TV Plus app found: Samsung\'s live TV app, exactly as before');
    assert.equal(catalog.tsv(plain).trim().split('\n')[1], ['tvplus', 'Samsung TV Plus', VIEWER, '', '', '', '', 'live:TVPLUS'].join('\t'), 'and the fallback column stays empty');
    assert.equal(catalog.tsv(plain).trim().split('\n')[2], ['livetv', 'Live TV', 'source:0', '', '', '', '', 'live:RF'].join('\t'), 'no channel: the line is unchanged');
    assert.deepEqual(plain.skipped, [], 'a TV without TV Plus is not worth a note');
    assert.equal(catalog.build(lines(READY.filter(l => l.indexOf('number_of_virtualservices') < 0))).skipped.length, 1,
        'a TV that says it supports TV Plus but gives no usable app says why in the page\'s list');

    // The Sources page's TV entry had the same dead press, and lands on the same channel.
    const sources = catalog.parse(['F|csfs', 'S|' + Buffer.from(JSON.stringify({TV: {SourceType: 0}, HDMI1: {SourceType: 13}})).toString('base64')].concat(READY).join('\n'));
    const inputs = catalog.sourceEntries(sources, {});
    assert.equal(inputs[0].svcId, SVC_ID, 'the TV input carries the landing channel');
    assert.deepEqual(inputs.slice(1).map(e => e.svcId), [null, null, null, null], 'the HDMI inputs have no channels');
    const inputRows = catalog.inputsTsv({inputs: inputs}).trim().split('\n');
    assert.equal(inputRows[1], ['in-tv', 'TV', 'source:0', '', '', '', '', 'source:0', '', '', SVC_ID].join('\t'));
    assert.equal(inputRows[2], ['in-hdmi1', 'HDMI 1', 'source:13', '', '', '', '', 'source:13'].join('\t'), 'an HDMI line is unchanged');
    // The TV source put into the row from the Sources page keeps it too.
    const inRow = catalog.build(sources, {row: {order: ['source:0'], exact: true}});
    assert.equal(catalog.tsv(inRow).trim().split('\n')[1].split('\t')[10], SVC_ID, 'a TV tile the user placed in the row lands on the channel as well');
}

// ---- the shell lines, run for real ------------------------------------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-livetv-'));
const script = catalog.script().split('\n');

// The vconf line with a stand-in vconftool that answers like Samsung's (privacy.js reads the same shape).
{
    const vline = script.filter(l => l.indexOf('db/tvplus/equivalent_appid_mapping') >= 0);
    assert.equal(vline.length, 1, 'one vconf line in the catalog script');
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'vconftool'), ['#!/bin/sh', 'case "$2" in',
        'db/tvplus/support) echo "db/tvplus/support, value = True (string)";;',
        'db/mw/number_of_virtualservices) echo "db/mw/number_of_virtualservices, value = 142 (int)";;',
        'db/tvplus/equivalent_appid_mapping) echo \'db/tvplus/equivalent_appid_mapping, value = {"' + STANDALONE + '":"' + VIEWER + '"} (string)\';;',
        'esac', 'exit 0'].join('\n'));
    fs.chmodSync(path.join(bin, 'vconftool'), 0o755);
    const r = cp.spawnSync('sh', ['-c', vline[0]], {encoding: 'utf8', env: Object.assign({}, process.env, {PATH: bin + ':' + process.env.PATH})});
    assert.equal(r.status, 0, 'the line itself never fails');
    const state = catalog.parse(r.stdout).tvPlus;
    assert.deepEqual(state, {support: true, virtualServices: 142, appIds: [STANDALONE]}, 'read back through the real shell line');
    // No vconftool anywhere (a TV whose firmware does not have that key, and this machine): the line stays quiet and succeeds.
    const none = cp.spawnSync('sh', ['-c', vline[0]], {encoding: 'utf8'});
    assert.equal(none.status, 0, 'a TV without vconftool does not fail the catalog read');
    assert.deepEqual(catalog.parse(none.stdout).tvPlus, {support: null, virtualServices: null, appIds: []}, 'and says nothing, so the tile stays as it is');
}

// The channel query against a channel database of the real shape (SRV), with and without the hidden columns.
if (cp.spawnSync('sqlite3', ['-version']).status !== 0) console.log('dock-livetv-tvplus: sqlite3 not installed, the channel query is not run here');
else {
    const tline = script.filter(l => l.indexOf(catalog.ATSC_DB) >= 0);
    assert.equal(tline.length, 1, 'one channel line in the catalog script');
    const run = (file, sql) => {
        const db = path.join(tmp, file);
        const made = cp.spawnSync('sqlite3', [db, sql]);
        assert.equal(made.status, 0, String(made.stderr));
        const r = cp.spawnSync('sh', ['-c', tline[0].split(catalog.ATSC_DB).join(db)], {encoding: 'utf8'});
        return catalog.parse(r.stdout).antenna;
    };
    // The schema of the test TV: srvId signed, channel numbers major.minor, hidden channels flagged.
    const full = 'CREATE TABLE SRV (srvId INTEGER PRIMARY KEY, chId INTEGER, major INTEGER, minor INTEGER, srvName TEXT, srvType INTEGER, hidden INTEGER, hideGuide INTEGER);';
    assert.deepEqual(run('atsc-full', full + "INSERT INTO SRV VALUES (-8646911284551352320, 1, 15, 1, 'WXYZ', 1, 0, 0), (-8646911284551352319, 2, 9, 1, 'HIDE', 1, 1, 0), (-8646911284551352318, 3, 21, 1, 'WABC', 1, 0, 0), (12, 4, 0, 0, 'NONE', 1, 0, 0);"),
        {svcId: SVC_ID, major: 15, minor: 1}, 'the lowest channel the TV does not hide, with its negative service id');
    assert.deepEqual(run('atsc-plain', 'CREATE TABLE SRV (srvId INTEGER PRIMARY KEY, chId INTEGER, major INTEGER, minor INTEGER, srvName TEXT, srvType INTEGER);' +
        "INSERT INTO SRV VALUES (7, 1, 21, 1, 'WABC', 1), (8, 2, 15, 2, 'WXYZ', 1);"),
        {svcId: '8', major: 15, minor: 2}, 'firmware without the hidden columns still answers (the plain query)');
    assert.equal(run('atsc-empty', full), null, 'a TV that has never been scanned has no landing channel');
    assert.equal(run('atsc-other', 'CREATE TABLE OTHER (x INTEGER);'), null, 'a database of another shape is not guessed at');
    assert.equal(catalog.parse(cp.spawnSync('sh', ['-c', tline[0].split(catalog.ATSC_DB).join(path.join(tmp, 'nothing-here'))], {encoding: 'utf8'}).stdout).antenna,
        null, 'and a TV without that database at all is simply quiet');
}

fs.rmSync(tmp, {recursive: true, force: true});
console.log('PASS live TV: the TV\'s own TV Plus app id and the antenna channel the TV source lands on');
