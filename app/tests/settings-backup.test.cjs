'use strict';
// Save settings / Load settings (#307): only choices go into the file, never what Vetro recorded about the TV or a secret;
// a file is checked before anything is compared; loading lists the dashboard's own requests in a safe order, and what
// needs root is blocked (not queued) while the root agent is away.
const assert = require('assert').strict, EventEmitter = require('events'), path = require('path');
const b = require('../service/settings-backup.js');

const dock = {enabled: true, customApp: null, fixTizenTube: true, noMotion: true, nameLabels: true, closeIdleHome: false, volumePill: true, volumeEdge: 'right', numberPad: false,
    cards: ['tasks', 'shard:clock'], useSourceImages: false, appStore: 'samsung', clock: '24',
    // recorded about this TV: never in the file
    autorunWas: 1, customHomeDisabled: true, since: 123, build: 'x', row: {order: ['app:secret.row'], hidden: [], labels: {}}, lastCards: ['audio']};
const src = {appVersion: '0.7.1', now: '2026-11-23T10:00:00.000Z', root: true, dock, tuner: {enabled: true, since: 5, buildPid: 9},
    rules: [{id: 'r1', enabled: true, trigger: {type: 'key', value: 'KEY_RED'}, actions: [{type: 'launch', appId: 'org.example.app'}]}],
    wins: {firmware: true, quickboot: false, ambient: true, telemetry: false, hbbtv: true, autoupdatePrevious: 7, deliveryApps: ['ledger.app'], firmwareBoot: 'b'},
    multiscreen: false, keyGuides: true, perf: {on: false, keepOpen: ['org.keep'], owned: {motion: true, idleHome: false, wins: ['ambient']}},
    keepRemoved: true, quickOff: ['alexa', 'tvplus'], dns: {enabled: true, domains: ['ads.example'], resolvers: ['192.0.2.1']},
    mqtt: {enabled: true, host: 'broker.lan', port: 1883, tls: false, ca: '', username: 'me', topicPrefix: 'vetro', deviceName: 'TV', hasPassword: true, password: 'hunter2', clientId: 'vetro-abc'},
    shards: {developer: false, list: [{id: 'clock', name: 'Clock', version: '1.0', enabled: true, bundled: false}, {id: 'launcher', bundled: true, enabled: true}]}};

// 1. What goes into the file
const file = b.build(src), text = JSON.stringify(file);
assert.equal(file.format, 'vetro-settings'); assert.equal(file.schemaVersion, 1); assert.deepEqual(file.notRead, {});
['autorunWas', 'customHomeDisabled', 'secret.row', 'autoupdatePrevious', 'ledger.app', 'firmwareBoot', 'owned', 'hunter2', 'password"', 'clientId', 'vetro-abc', 'resolvers', '192.0.2.1', 'buildPid', 'lastCards', 'appliedVolumeEdge']
    .forEach(s => assert.ok(!text.includes(s), 'not in the file: ' + s));
assert.equal(file.sections.mqtt.hadPassword, true, 'only whether a password has to be typed again');
assert.deepEqual(file.sections.launcher.cards, ['tasks', 'shard:clock']); assert.equal(file.sections.launcher.mode, 'vetro');
assert.equal(file.sections.launcher.showOnWake, true, 'Open at wake is a choice in the file');
assert.deepEqual(file.sections.essentials, {wins: {firmware: true, quickboot: false, multiscreen: false, ambient: true, telemetry: false, airplay: false, remotesupport: false, delivery: false, wifipresence: false}, keyGuides: true, hbbtvOff: true});
assert.deepEqual(file.sections.shards.list.map(p => p.id), ['clock'], 'bundled Shards are part of Vetro, not of the file');
// A shortcut for an input of the Odyssey OLED G8 (#314) is an ordinary Remapper rule: it is saved, read again, and the service accepts it.
const g8Rule = {id: 'physical_615', enabled: true, trigger: {type: 'physical', value: '615'}, actions: [{type: 'key', key: 'KEY_INPUT_41'}]};
const g8File = b.parse(JSON.stringify(b.build(Object.assign({}, src, {rules: [g8Rule]}))));
assert.deepEqual(g8File.sections.remapper.rules, [g8Rule]);
assert.deepEqual(require('../service/remap.js').validateRules(g8File.sections.remapper.rules)[0].actions, g8Rule.actions);
// A "Turn off screen" shortcut is saved and read back like any other rule, and the service accepts it.
const offRule = {id: 'physical_116', enabled: true, trigger: {type: 'physical', value: '116'}, actions: [{type: 'screenoff'}]};
const offFile = b.parse(JSON.stringify(b.build(Object.assign({}, src, {rules: [offRule]}))));
assert.deepEqual(offFile.sections.remapper.rules, [offRule]);
assert.deepEqual(require('../service/remap.js').validateRules(offFile.sections.remapper.rules)[0].actions, [{type: 'screenoff'}]);
const noRoot = b.build(Object.assign({}, src, {root: false, quickOff: undefined, dns: undefined}));
assert.deepEqual(noRoot.notRead, {quickSettings: 'needs-root', dns: 'needs-root'});

// 2. Reading a file
assert.throws(() => b.parse('{'), /not valid JSON/);
assert.throws(() => b.parse('x'.repeat(b.MAX_BYTES + 1)), /larger than 256 KB/);
assert.throws(() => b.parse({format: 'vetro-diagnostics', schemaVersion: 1}), /not a Vetro settings file/);
assert.throws(() => b.parse(Object.assign({}, file, {schemaVersion: 2})), /newer Vetro/);
assert.throws(() => b.parse(Object.assign({}, file, {schemaVersion: '1'})), /no valid version/);
const odd = b.parse(Object.assign({}, file, {sections: Object.assign({}, file.sections, {tuner: {enabled: 'yes'}, launcher: Object.assign({}, file.sections.launcher, {cards: ['rm -rf']}), future: {x: 1}})}));
assert.deepEqual(odd.dropped.sort(), ['launcher', 'tuner']); assert.ok(!('future' in odd.sections), 'an unknown section is ignored');

// 3. The same TV: nothing to change
const curOf = (s, extra) => Object.assign({sections: b.build(s).sections, root: s.root, shards: {clock: {enabled: true}},
    quick: {alexa: 'off', tvplus: 'off', 'samsung-home': 'on', gone: 'unavailable'}, quickLabels: {alexa: 'Alexa', tvplus: 'Samsung TV Plus'}, hbbtvValue: 0,
    appliedVolumeEdge: s.dock && s.dock.appliedVolumeEdge}, extra);
const same = b.plan(b.parse(text), curOf(src));
assert.equal(same.steps.length, 0); assert.equal(same.blocked.length + same.skipped.length, 0); assert.equal(same.same.length, b.SECTIONS.length);
{
    const wakeFile = JSON.parse(text); wakeFile.sections.launcher.showOnWake = false;
    const wakePlan = b.plan(b.parse(wakeFile), curOf(src));
    const wakeStep = wakePlan.steps.find(s => s.body && s.body.action === 'showOnWake');
    assert.ok(wakeStep && wakeStep.label === 'Open at wake off' && wakeStep.root === true, 'Open at wake off plans the running-launcher restart');
    const wakeBlocked = b.plan(b.parse(wakeFile), curOf(Object.assign({}, src, {root: false})));
    assert.ok(!wakeBlocked.steps.some(s => s.body && s.body.action === 'showOnWake') && wakeBlocked.blocked.some(s => s.label === 'Open at wake off'),
        'without root the wake change is blocked');
    const withoutWake = JSON.parse(text); delete withoutWake.sections.launcher.showOnWake;
    assert.ok(!b.plan(b.parse(withoutWake), curOf(src)).steps.some(s => s.body && s.body.action === 'showOnWake'), 'an older file without the key leaves it unchanged');
}

{
    assert.equal(file.sections.launcher.closeHomeOnPress, true);
    const saved = JSON.parse(text);
    saved.sections.launcher.closeHomeOnPress = false;
    const plan = b.plan(b.parse(saved), curOf(src));
    const step = plan.steps.find(s => s.body.action === 'closeHomeOnPress');
    assert.deepEqual(step.body, {action: 'closeHomeOnPress', on: false});
    assert.equal(step.root, true, 'the active overlay restarts');
    const offline = b.plan(b.parse(saved), curOf({...src, root: false}));
    assert.ok(offline.blocked.some(s => s.label === step.label));
    const custom = b.plan(b.parse(saved), curOf({...src, root: false, dock: {...dock, enabled: false, customApp: 'Other.App'}}));
    assert.ok(custom.steps.some(s => s.body.action === 'closeHomeOnPress'), 'other launchers do not restart');
    delete saved.sections.launcher.closeHomeOnPress;
    assert.ok(!b.plan(b.parse(saved), curOf({...src, dock: {...dock, closeHomeOnPress: false}})).steps.some(s => s.body.action === 'closeHomeOnPress'));
    saved.sections.launcher.closeHomeOnPress = 'off';
    assert.ok(!b.parse(saved).launcher);
}

// 4. A fresh TV (defaults, Shard not installed yet), with root
const fresh = {appVersion: '0.7.1', root: true, dock: {enabled: false, closeIdleHome: true, volumeEdge: 'left', appStore: 'tvstore', cards: []}, tuner: {enabled: false}, rules: [],
    wins: {}, multiscreen: true, keyGuides: false, perf: {on: true, keepOpen: []}, keepRemoved: true, quickOff: [], dns: {enabled: false, domains: []},
    mqtt: {enabled: false, host: '', port: 1883, tls: false, ca: '', username: '', topicPrefix: 'vetro', deviceName: '', hasPassword: false}, shards: {developer: false, list: []}};
const withSamsungHome = JSON.parse(text); withSamsungHome.sections.quickSettings.off.push('samsung-home', 'gone', 'renamed');
const p = b.plan(b.parse(withSamsungHome), curOf(fresh, {shards: {}, quick: {alexa: 'on', tvplus: 'partial', 'samsung-home': 'on', gone: 'unavailable'}}));
const at = label => p.steps.findIndex(s => s.label === label);
assert.equal(p.steps[0].label, 'Extra performance mode off', 'turning Performance mode off comes first: it undoes what it turned on');
assert.ok(at('Reduce motion on') < at('Turn on the Vetro launcher'), 'switches before the launcher starts with them');
assert.ok(at('Name of the selected tile on') < at('Turn on the Vetro launcher'), 'the names option too, so the launcher starts once');
assert.equal(file.sections.launcher.nameLabels, true, 'the Settings file keeps the name of the selected tile');
assert.equal(file.sections.launcher.sourcesPage, true, 'and the Sources page, on unless it was turned off');
assert.equal(file.sections.launcher.clock, '24', 'and the clock above the bar');
assert.deepEqual(p.steps.find(s => s.label === 'Clock: 24-hour').body, {action: 'clock', clock: '24'}, 'loading sets the clock');
assert.equal(b.build(Object.assign({}, src, {dock: Object.assign({}, dock, {clock: 'sundial'})})).sections.launcher.clock, 'off', 'an unknown clock is saved as off');
{ const bad = JSON.parse(text); bad.sections.launcher.clock = '13'; assert.ok(!b.parse(bad).launcher, 'a file with an unknown clock drops the launcher section'); }
assert.ok(at('Turn on Vetro TV Tuner') > at('Turn on the Vetro launcher'));
assert.deepEqual(p.steps.filter(s => s.section === 'quickSettings').map(s => [s.body.id, s.confirm]), [['alexa', true], ['tvplus', true]], 'partial groups are switched off again, each needs the confirmation');
assert.ok(!p.steps.some(s => s.path === '/quick' && s.body.off !== true), 'loading never switches a group back on');
const reasons = Object.fromEntries(p.skipped.map(s => [s.label, s.reason]));
assert.match(reasons['samsung-home'], /yourself/); assert.match(reasons.gone, /Not installed/); assert.match(reasons.renamed, /Not a Quick settings group/);
assert.match(reasons.Clock, /Not installed/); assert.match(reasons['Control center cards'], /clock/);
assert.match(reasons['MQTT password'], /type it again/);
const mqtt = p.steps.find(s => s.path === '/mqtt'); assert.ok(!('password' in mqtt.body) && !('clientId' in mqtt.body), 'the TV keeps its own password and client id');
assert.deepEqual(p.steps.find(s => s.path === '/hbbtv').body, {off: true, expected: 0}, 'HbbTV carries the value it expects to change');
assert.deepEqual(p.steps.find(s => s.label === 'Disable Multi View autostart off').body, {id: 'multiscreen', on: false});
assert.ok(p.steps.every(s => ['/plugins/clock/enable', '/mqtt', '/remap', '/dock', '/tuner', '/wins', '/hbbtv', '/quick', '/dns', '/keep-removed', '/performance'].indexOf(s.path) >= 0));

// The two launchers exclude each other: the one that is on is turned off first
const toCustom = JSON.parse(text); Object.assign(toCustom.sections.launcher, {mode: 'custom', customApp: 'org.example.home'});
const swap = b.plan(b.parse(toCustom), curOf(src)).steps.filter(s => s.path === '/dock' && /able/.test(s.body.action)).map(s => s.body.action);
assert.deepEqual(swap, ['disable', 'enableCustom']);
const backToVetro = b.plan(b.parse(text), curOf(Object.assign({}, src, {dock: Object.assign({}, dock, {customApp: 'org.example.home'})}))).steps.filter(s => s.path === '/dock' && /able/.test(s.body.action)).map(s => s.body.action);
assert.deepEqual(backToVetro, ['disableCustom', 'enable']);

// Receiver volume (experimental): saved as a switch that is off unless it was on, read back, applied after the bar and before the launcher starts;
// a file from an older Vetro has no such key and never turns it on.
{
    assert.equal(file.sections.launcher.receiverVolume, false, 'off in the file unless it was on');
    const onSrc = Object.assign({}, src, {dock: Object.assign({}, dock, {receiverVolume: true})});
    const onFile = b.parse(JSON.stringify(b.build(onSrc)));
    assert.equal(onFile.sections.launcher.receiverVolume, true);
    assert.equal(b.plan(onFile, curOf(onSrc)).steps.length, 0, 'the same TV: nothing to change');
    const turnOn = b.plan(onFile, curOf(src)).steps.find(s => s.body && s.body.action === 'receiverVolume');
    assert.deepEqual([turnOn.path, turnOn.body, turnOn.label], ['/dock', {action: 'receiverVolume', on: true}, 'Receiver volume (experimental) on']);
    const withOldFile = JSON.parse(text); delete withOldFile.sections.launcher.receiverVolume;
    assert.ok(!b.plan(b.parse(withOldFile), curOf(onSrc)).steps.some(s => s.body && s.body.action === 'receiverVolume'), 'a file without the key leaves the TV as it is');
    const bad = JSON.parse(text); bad.sections.launcher.receiverVolume = 'yes';
    assert.ok(!b.parse(bad).sections.launcher, 'a value that is not a boolean drops the launcher section');
}

// Bluetooth volume (experimental): the same, and independent of the receiver switch.
{
    assert.equal(file.sections.launcher.bluetoothVolume, false, 'off in the file unless it was on');
    const onSrc = Object.assign({}, src, {dock: Object.assign({}, dock, {bluetoothVolume: true})});
    const onFile = b.parse(JSON.stringify(b.build(onSrc)));
    assert.equal(onFile.sections.launcher.bluetoothVolume, true); assert.equal(onFile.sections.launcher.receiverVolume, false, 'the receiver switch stays off');
    assert.equal(b.plan(onFile, curOf(onSrc)).steps.length, 0, 'the same TV: nothing to change');
    const turnOn = b.plan(onFile, curOf(src)).steps.find(s => s.body && s.body.action === 'bluetoothVolume');
    assert.deepEqual([turnOn.path, turnOn.body, turnOn.label], ['/dock', {action: 'bluetoothVolume', on: true}, 'Bluetooth volume (experimental) on']);
    assert.ok(!b.plan(onFile, curOf(src)).steps.some(s => s.body && s.body.action === 'receiverVolume'), 'one switch does not move the other');
    const bothSrc = Object.assign({}, src, {dock: Object.assign({}, dock, {receiverVolume: true, bluetoothVolume: true})});
    const both = b.plan(b.parse(JSON.stringify(b.build(bothSrc))), curOf(src)).steps.filter(s => s.body && /Volume$/.test(s.body.action)).map(s => s.body.action + ':' + s.body.on);
    assert.deepEqual(both, ['receiverVolume:true', 'bluetoothVolume:true'], 'both are applied, receiver first');
    assert.equal(b.plan(b.parse(JSON.stringify(b.build(bothSrc))), curOf(bothSrc)).steps.length, 0);
    const withOldFile = JSON.parse(text); delete withOldFile.sections.launcher.bluetoothVolume;
    assert.ok(!b.plan(b.parse(withOldFile), curOf(onSrc)).steps.some(s => s.body && s.body.action === 'bluetoothVolume'), 'a file without the key leaves the TV as it is');
    const bad = JSON.parse(text); bad.sections.launcher.bluetoothVolume = 'yes';
    assert.ok(!b.parse(bad).sections.launcher, 'a value that is not a boolean drops the launcher section');
}

// Optical volume (experimental): the same, independent of the other two.
{
    assert.equal(file.sections.launcher.opticalVolume, false, 'off in the file unless it was on');
    const onSrc = Object.assign({}, src, {dock: Object.assign({}, dock, {opticalVolume: true})});
    const onFile = b.parse(JSON.stringify(b.build(onSrc)));
    assert.deepEqual([onFile.sections.launcher.opticalVolume, onFile.sections.launcher.receiverVolume, onFile.sections.launcher.bluetoothVolume], [true, false, false], 'the other switches stay off');
    assert.equal(b.plan(onFile, curOf(onSrc)).steps.length, 0, 'the same TV: nothing to change');
    const steps = b.plan(onFile, curOf(src)).steps;
    const turnOn = steps.find(s => s.body && s.body.action === 'opticalVolume');
    assert.deepEqual([turnOn.path, turnOn.body, turnOn.label], ['/dock', {action: 'opticalVolume', on: true}, 'Optical volume (experimental) on']);
    assert.ok(!steps.some(s => s.body && (s.body.action === 'receiverVolume' || s.body.action === 'bluetoothVolume')), 'one switch does not move the others');
    const allSrc = Object.assign({}, src, {dock: Object.assign({}, dock, {receiverVolume: true, bluetoothVolume: true, opticalVolume: true})});
    const all = b.plan(b.parse(JSON.stringify(b.build(allSrc))), curOf(src)).steps.filter(s => s.body && /Volume$/.test(s.body.action)).map(s => s.body.action + ':' + s.body.on);
    assert.deepEqual(all, ['receiverVolume:true', 'bluetoothVolume:true', 'opticalVolume:true'], 'all three are applied, optical last');
    assert.equal(b.plan(b.parse(JSON.stringify(b.build(allSrc))), curOf(allSrc)).steps.length, 0);
    const withOldFile = JSON.parse(text); delete withOldFile.sections.launcher.opticalVolume;
    assert.ok(!b.plan(b.parse(withOldFile), curOf(onSrc)).steps.some(s => s.body && s.body.action === 'opticalVolume'), 'a file without the key leaves the TV as it is');
    const bad = JSON.parse(text); bad.sections.launcher.opticalVolume = 'yes';
    assert.ok(!b.parse(bad).sections.launcher, 'a value that is not a boolean drops the launcher section');
}

// The volume bar and its opt-ins restart a running launcher only when a start argument appears or goes (dock.changeKeys): an
// argument exists only while the bar is on and its edge is not hidden, and the steps run one at a time, so plan() judges each
// switch against the state the steps before it leave behind. Root is imposed exactly then, for the Vetro and the custom launcher.
{
    const volDock = over => Object.assign({enabled: true, customApp: null, volumePill: true, volumeEdge: 'left', appliedVolumeEdge: 'left', receiverVolume: false, bluetoothVolume: false, opticalVolume: false}, over);
    const volPlan = (fileOver, curOver, noRoot) => {
        const fileSrc = Object.assign({}, src, {dock: Object.assign({}, dock, volDock(fileOver))});
        const curSrc = Object.assign({}, src, {dock: Object.assign({}, dock, volDock(curOver))}, noRoot ? {root: false} : {});
        return b.plan(b.parse(JSON.stringify(b.build(fileSrc))), curOf(curSrc));
    };
    const volStep = (p, action) => p.steps.find(s => s.body && s.body.action === action);
    const volSteps = p => p.steps.filter(s => s.body && (s.body.action === 'volumePill' || s.body.action === 'volumeEdge' || /Volume$/.test(s.body.action))).map(s => [s.body.action, s.root]);
    const CUSTOM = {enabled: false, customApp: 'org.example.home'};

    // The bar going off while an opt-in is on drops its argument: the running launcher is restarted, so the step needs root.
    let p = volPlan({volumePill: false, receiverVolume: true}, {receiverVolume: true});
    assert.ok(volStep(p, 'volumePill').root === true, 'the bar off drops --receiver-volume: the restart needs root');
    assert.ok(!volStep(p, 'receiverVolume'), 'the opt-in itself is unchanged');
    p = volPlan({volumePill: false, receiverVolume: true}, {receiverVolume: true}, true);
    assert.ok(!volStep(p, 'volumePill') && p.blocked.some(x => x.label === 'Volume bar off' && /Needs root/.test(x.reason)), 'without root the step is blocked, not queued');

    // The bar going off with no opt-in on changes no argument: no restart, so no root, and it loads without root.
    p = volPlan({volumePill: false}, {});
    assert.ok(volStep(p, 'volumePill').root === false, 'no argument changes: the bar switch needs no root');
    p = volPlan({volumePill: false}, {}, true);
    assert.ok(volStep(p, 'volumePill') && p.steps.every(s => !s.root) && !p.blocked.some(x => x.label === 'Volume bar off'), 'it loads without root');

    // An opt-in turned on while the bar is off adds no argument: no root, even with the launcher running.
    p = volPlan({volumePill: false, receiverVolume: true}, {volumePill: false});
    assert.ok(volStep(p, 'receiverVolume').root === false, 'the bar is off: no argument, no restart');
    p = volPlan({volumePill: false, receiverVolume: true}, {volumePill: false}, true);
    assert.ok(volStep(p, 'receiverVolume') && p.steps.every(s => !s.root), 'it loads without root');
    // The same with the edge hidden and the opt-in already saved on this TV.
    p = volPlan({volumeEdge: 'hidden', receiverVolume: false}, {volumeEdge: 'hidden', receiverVolume: true});
    assert.ok(volStep(p, 'receiverVolume').root === false, 'the edge is hidden: no argument, no restart');
    // With the bar on and a visible edge the argument appears: the restart needs root, as before.
    p = volPlan({receiverVolume: true}, {});
    assert.ok(volStep(p, 'receiverVolume').root === true, 'the argument appears: the restart needs root');
    p = volPlan({bluetoothVolume: true, opticalVolume: true}, {});
    assert.deepEqual(volSteps(p), [['bluetoothVolume', true], ['opticalVolume', true]], 'Bluetooth and optical follow the same rule, in order');

    // Switches changed together are judged in the order the steps run, not each against the TV as it was.
    p = volPlan({volumePill: false, receiverVolume: true}, {});
    assert.deepEqual(volSteps(p), [['volumePill', false], ['receiverVolume', false]], 'the bar off first leaves no argument for the opt-in to add: neither restarts');
    p = volPlan({volumePill: true, receiverVolume: true}, {volumePill: false});
    assert.deepEqual(volSteps(p), [['volumePill', false], ['receiverVolume', true]], 'the bar on alone adds nothing; the opt-in then adds the argument and restarts');

    // A blocked bar change leaves the actual state in force for the rest of the import.
    p = volPlan({volumePill: false, bluetoothVolume: true}, {receiverVolume: true}, true);
    assert.deepEqual(volSteps(p), [], 'bar still on, so both opt-in changes need root');
    assert.equal(p.blocked.filter(s => s.section === 'launcher').length, 3);
    p = volPlan({opticalVolume: true}, {volumePill: false, receiverVolume: true}, true);
    assert.deepEqual(volSteps(p), [['receiverVolume', false], ['opticalVolume', false]], 'bar still off, so neither switch restarts');

    // The custom launcher runs the same dock: changeKeys restarts it on the same condition, and setVolumeEdge only while the bar is on.
    p = volPlan(Object.assign({receiverVolume: false}, CUSTOM), Object.assign({receiverVolume: true}, CUSTOM));
    assert.ok(volStep(p, 'receiverVolume').root === true, 'custom launcher, bar on: dropping the argument restarts it');
    p = volPlan(Object.assign({volumePill: false, receiverVolume: true}, CUSTOM), Object.assign({volumePill: false}, CUSTOM));
    assert.ok(volStep(p, 'receiverVolume').root === false, 'custom launcher, bar off: no argument, no restart');
    p = volPlan(Object.assign({volumePill: false, volumeEdge: 'right'}, CUSTOM), Object.assign({volumePill: false, volumeEdge: 'left'}, CUSTOM));
    assert.ok(volStep(p, 'volumeEdge').root === false, 'custom launcher, bar off: an edge change restarts nothing');
    p = volPlan(Object.assign({volumePill: true, volumeEdge: 'right'}, CUSTOM), Object.assign({volumePill: false, volumeEdge: 'right', appliedVolumeEdge: 'left'}, CUSTOM));
    assert.ok(volStep(p, 'volumePill').root === true, 'custom launcher: turning the bar on applies an edge left pending while it was off');
    p = volPlan(Object.assign({volumePill: true, volumeEdge: 'right'}, CUSTOM), Object.assign({volumePill: false, volumeEdge: 'right', appliedVolumeEdge: 'left'}, CUSTOM), true);
    assert.ok(!volStep(p, 'volumePill') && p.blocked.some(x => x.label === 'Volume bar on'), 'without root the pending-edge restart is blocked');
    p = volPlan(Object.assign({volumePill: true, volumeEdge: 'right'}, CUSTOM), Object.assign({volumePill: false, volumeEdge: 'right', appliedVolumeEdge: 'right'}, CUSTOM));
    assert.ok(volStep(p, 'volumePill').root === false, 'custom launcher: an already current edge needs no restart');
    p = volPlan(Object.assign({volumePill: true, volumeEdge: 'hidden'}, CUSTOM), Object.assign({volumePill: true, volumeEdge: 'left'}, CUSTOM));
    assert.ok(volStep(p, 'volumeEdge').root === true, 'custom launcher, bar on: moving the edge restarts it');
    p = volPlan(Object.assign({volumePill: true, volumeEdge: 'hidden'}, CUSTOM), Object.assign({volumePill: true, volumeEdge: 'left'}, CUSTOM), true);
    assert.ok(!volStep(p, 'volumeEdge') && p.blocked.some(x => x.label === 'Volume bar position: hidden'), 'without root the edge move is blocked');
    p = volPlan(Object.assign({volumePill: true, volumeEdge: 'right'}, CUSTOM), Object.assign({volumePill: false, volumeEdge: 'left'}, CUSTOM));
    assert.deepEqual(volSteps(p), [['volumePill', false], ['volumeEdge', true]], 'the bar comes on first, so the edge move behind it restarts the custom launcher');
    p = volPlan({volumePill: false, volumeEdge: 'hidden'}, {volumePill: false, volumeEdge: 'left'});
    assert.ok(volStep(p, 'volumeEdge').root === true, 'the Vetro launcher restarts for any edge, even with the bar off');
}

// 5. Without root: what needs it is blocked, the rest still loads
const q = b.plan(b.parse(text), Object.assign(curOf(Object.assign({}, fresh, {root: false, quickOff: undefined, dns: undefined, multiscreen: undefined})), {root: false, hbbtvValue: null}));
assert.ok(q.steps.length && q.steps.every(s => !s.root));
['Turn on the Vetro launcher', 'Block firmware and software updates on', 'HbbTV off', 'Quick settings', 'DNS blocking', 'Disable Multi View autostart off', 'Samsung’s pictures for HDMI tiles off']
    .forEach(l => assert.ok(q.blocked.some(x => x.label === l), 'blocked without root: ' + l));
assert.ok(q.steps.some(s => s.path === '/remap') && q.steps.some(s => s.path === '/mqtt') && q.steps.some(s => s.label === 'Fix TizenTube on'));

// A file saved by 0.7.5 still has HDMI sources on Home (no longer a switch in 0.7.6): it loads, and the key is ignored
{
    const old = JSON.parse(text); Object.assign(old.sections.launcher, {showHomeSources: false});
    const parsed = b.parse(old);
    assert.ok(parsed.sections ? parsed.sections.launcher : parsed.launcher || parsed, 'the launcher section is kept');
    const steps = b.plan(parsed, curOf(src)).steps;
    assert.ok(!steps.some(s => s.body && s.body.action === 'showHomeSources'), 'no step for the old switch');
}

// 4-card Control center round-trip + plan emission, and 5-card rejection
{
    const card4Src = Object.assign({}, src, {dock: Object.assign({}, dock, {cards: ['picture', 'shard:clock', 'sleep', 'tasks']})});
    const card4File = b.build(card4Src);
    assert.deepEqual(card4File.sections.launcher.cards, ['picture', 'shard:clock', 'sleep', 'tasks']);
    const card4Parsed = b.parse(JSON.stringify(card4File));
    assert.deepEqual(card4Parsed.dropped, [], '4 Control center cards must not drop launcher section');
    const card4Plan = b.plan(card4Parsed, curOf(src));
    assert.ok(card4Plan.steps.some(s => s.path === '/dock' && s.body.action === 'cards' && s.body.cards.length === 4));

    const tooManyCards = JSON.parse(JSON.stringify(card4File));
    tooManyCards.sections.launcher.cards.push('audio');
    assert.deepEqual(b.parse(JSON.stringify(tooManyCards)).dropped, ['launcher'], '5 cards must drop launcher section');
}

// 6. The routes (service harness: no root agent, empty files)
const {router} = require('./service-harness.cjs')(path.resolve(__dirname, '..'));
function call(method, url, body) {
    return new Promise(resolve => { const r = new EventEmitter(); r.method = method; r.url = url; r.headers = {}; let status;
        router(r, {setHeader() {}, writeHead(n) { status = n; }, end(data) { resolve({status, body: JSON.parse(data)}); }});
        if (body !== undefined) { r.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))); r.emit('end'); } });
}
(async () => {
    const saved = await call('GET', '/settings-file');
    assert.equal(saved.status, 200); assert.equal(saved.body.format, 'vetro-settings'); assert.equal(saved.body.notRead.quickSettings, 'needs-root');
    assert.equal((await call('POST', '/settings-file', {})).status, 405);
    const bad = await call('POST', '/settings-file/plan', {file: {format: 'nope'}});
    assert.equal(bad.status, 400); assert.match(bad.body.error, /not a Vetro settings file/);
    const planned = await call('POST', '/settings-file/plan', {file: JSON.parse(text)});
    assert.equal(planned.status, 200); assert.ok(Array.isArray(planned.body.steps)); assert.equal(planned.body.root, false);
    assert.ok(planned.body.blocked.some(x => x.section === 'quickSettings'));
    console.log('PASS settings file: choices only, no ledger or secret, file checks, safe order, blocked without root, routes');
})().catch(e => { console.error(e); process.exitCode = 1; });
