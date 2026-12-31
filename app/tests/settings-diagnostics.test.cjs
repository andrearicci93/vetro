'use strict';
// Two promises about user choices, checked here so they cannot drift:
// 1. Every choice the Settings file saves (settings-backup.js build()) also shows up in the diagnostic report's `choices`
//    section, cut down to a yes/no, a count or a fixed word: no names, hosts, ids or other free text.
// 2. Every value the launcher and the tuner keep in their state files is either a choice the Settings file saves or a record
//    named in RECORDS below (with the reason it is not a choice). A new switch has to land in one of the two.
const assert = require('assert').strict;
const fs = require('fs');
const os = require('os');
const path = require('path');
const backup = require('../service/settings-backup.js');
const report = require('../service/diagnostic-report.js');

const SECRET = 'S3cr3tValue';
const src = {appVersion: '0.7.6', now: '2026-12-09T00:00:00.000Z', root: true,
    dock: {doubleHome: {enabled: true, mode: 'app', appId: 'app.' + SECRET}, enabled: true, customApp: null, fixTizenTube: true, closeIdleHome: false, volumePill: true, numberPad: true, noMotion: true, nameLabels: true,
        showHomeSources: true, useSourceImages: true, connectedSourcesOnly: true, hideTvSource: true, volumeEdge: 'right', appStore: 'samsung', cards: ['tasks', 'audio']},
    tuner: {enabled: true},
    rules: [{id: 'rule-' + SECRET, enabled: true, name: SECRET}],
    wins: {firmware: true, quickboot: true, ambient: true, telemetry: true, airplay: true, remotesupport: true, delivery: true, wifipresence: true, hbbtv: true},
    multiscreen: true, keyGuides: true,
    perf: {on: true, keepOpen: ['com.' + SECRET]}, keepRemoved: true, quickOff: ['group-' + SECRET],
    dns: {enabled: true, domains: [SECRET + '.example']},
    mqtt: {enabled: true, host: SECRET + '.lan', port: 1883, tls: true, ca: SECRET, username: SECRET, topicPrefix: SECRET, deviceName: SECRET,
        keyEvents: {mode: 'selected', keys: [1, 2]}, hasPassword: true},
    shards: {developer: true, list: [{id: 'shard.' + SECRET, name: SECRET, version: '1.0.0', enabled: true}]}};
const saved = backup.build(src).sections;
assert.deepEqual(Object.keys(saved).sort(), backup.SECTIONS.slice().sort(), 'the fixture fills every section of the Settings file');

const out = report.projectors.choices(saved);
function leaves(o, at, acc) {
    Object.keys(o).forEach(function (k) {
        const v = o[k], p = at.concat(k);
        if (v && typeof v === 'object' && !Array.isArray(v)) leaves(v, p, acc); else acc.push(p);
    });
    return acc;
}
function get(o, p) { return p.reduce(function (x, k) { return x == null ? undefined : x[k]; }, o); }
leaves(saved, [], []).forEach(function (p) {
    const v = get(out, p);
    assert.notEqual(v, undefined, 'the diagnostic report says nothing about the saved choice ' + p.join('.'));
    assert.ok(v === null || typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(v)),
        p.join('.') + ' leaves the report as ' + JSON.stringify(v) + ', not a yes/no, a count or a fixed word');
});
assert.ok(!JSON.stringify(out).includes(SECRET), 'no name, host, id or other free text reaches the report');
assert.ok(!JSON.stringify(out).includes('1883'), 'the MQTT port is configuration, not a choice to report');
// Fixed words and counts keep their meaning.
assert.equal(out.launcher.mode, 'vetro');
assert.deepEqual(out.launcher.doubleHome, {enabled: true, mode: 'app', appId: true});
assert.equal(out.launcher.volumeEdge, 'right');
assert.equal(out.launcher.appStore, 'samsung');
assert.equal(out.launcher.cards, 2);
assert.equal(out.launcher.closeIdleHome, false);
assert.equal(out.launcher.hideTvSource, true);
assert.equal(out.essentials.wins.wifipresence, true);
assert.equal(out.remapper.rules, 1);
assert.equal(out.mqtt.host, true, 'a host is set, without saying which');
assert.equal(out.shards.list, 1);
// An unknown free-text value in a field that is otherwise a fixed word is dropped, not passed on.
assert.equal(report.projectors.choices({launcher: {mode: '/opt/' + SECRET}}).launcher.mode, true);
assert.deepEqual(report.projectors.choices(null), {});

// The report asks for it: the collector is wired in main.js (a section missing there is silently absent from every report).
assert.match(fs.readFileSync(path.join(__dirname, '..', 'service', 'main.js'), 'utf8'), /\n\s+choices: function \(\)/, 'main.js collects the choices section');

// 2. State files: every key is a saved choice or a named record.
const RECORDS = {
    launcher: {
        enabled: 'saved as launcher.mode', customApp: 'saved as launcher.customApp', taskManager: 'derived from cards',
        since: 'when it was switched on', customSince: 'when the custom launcher was chosen', customHomeDisabled: 'what Vetro did, to undo',
        customPackage: 'the custom app\'s package, read from the TV', customApi: 'root-level trust in one app on this TV: never carried to another by a Settings file', customApiGranted: 'the package the TV still grants, until a revoke works',
        row: 'the Home row Vetro keeps, TV-specific', allAppsHidden: 'apps hidden from All apps, by row key, TV-specific like the row', showHomeSources: 'always on since 0.7.6, not a choice', sourceImagesChosen: 'marks an HDMI-pictures off as chosen; the file saves useSourceImages itself', tiles: 'custom tiles, TV-specific like the row', looks: 'names and pictures of tiles; pictures are files, TV-specific like the row', autorunWas: 'what Vetro changed, to put back', build: 'the build that started it',
        buildPid: 'the process it started', dllStamp: 'the installed launcher file', shownCards: 'what the running launcher was started with',
        appliedVolumeEdge: 'the edge the running launcher was started with, to apply a pending change only when needed',
        lastCards: 'the cards to bring back, a record of cards'},
    tuner: {since: 'when it was switched on', build: 'the build that started it', buildPid: 'the process it started', epgLocal: 'the guide clock it was started with, from the TV\'s local set'}};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-choices-'));
try {
    const Dock = require('../service/dock.js').Dock;
    const dockState = new Dock({stateFile: path.join(tmp, 'dock.json'), appsFile: path.join(tmp, 'apps'), inputsFile: path.join(tmp, 'inputs'), dir: tmp}).readState();
    Object.keys(dockState).forEach(function (k) {
        assert.ok(k in saved.launcher || k in RECORDS.launcher, 'dock state "' + k + '" is neither saved by the Settings file nor named as a record');
    });
    const Tuner = require('../service/tuner.js').Tuner;
    const tunerFile = path.join(tmp, 'tuner.json');
    fs.writeFileSync(tunerFile, JSON.stringify({enabled: true, since: 1, build: 'x', buildPid: 2}));
    const tunerState = new Tuner({stateFile: tunerFile, dir: tmp}).readState();
    Object.keys(tunerState).forEach(function (k) {
        assert.ok(k in saved.tuner || k in RECORDS.tuner, 'tuner state "' + k + '" is neither saved by the Settings file nor named as a record');
    });
} finally { fs.rmSync(tmp, {recursive: true, force: true}); }
console.log('settings file and diagnostics: every choice saved, reported and accounted for');
