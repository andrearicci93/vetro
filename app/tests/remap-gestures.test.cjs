'use strict';
// Good test: caught a late timer that made the double press window longer (December 2026).
// Double press and Hold on a Remapper shortcut: what the rules may say, how they are kept on disk and in the Settings file, and the
// press detector with a clock the test drives. The service side (main.js) is in remap-gestures-service.test.cjs.
const assert = require('assert').strict;
const remap = require('../service/remap.js');
const gestures = require('../service/remap-gestures.js');
const backup = require('../service/settings-backup.js');
const volumeKeys = require('../service/volume-keys.js'), vetroUi = require('../service/vetro-ui.js');

const single = (code, action, extra) => Object.assign({id: 'physical_' + code, enabled: true, trigger: {type: 'physical', value: code},
    actions: [action || {type: 'launch', appId: 'app.single'}]}, extra || {});
const gesture = (type, code, action, extra) => Object.assign({id: type + '_' + code, enabled: true, trigger: {type: type, value: code},
    actions: [action || {type: 'launch', appId: 'app.' + type}]}, extra || {});

// --- one source for the codes and the times ---
assert.deepEqual(gestures.KEYS.map(k => k.code), ['221', '226', '529', '560', '626', '627']);
assert.equal(gestures.DOUBLE_MS, 350); assert.equal(gestures.HOLD_MS, 700);
assert.deepEqual(gestures.client(), {keys: gestures.KEYS, doubleMs: 350, holdMs: 700});
for (const code of ['164', '207', '1', '158', '102', '172', '66', '67', '68', '140', '130', '59', '28', '103', '116', '358', '999']) {
    assert.equal(gestures.supported(code), false, 'not a gesture key: ' + code);
}

// --- no gesture key is one Vetro takes for itself (Volume bar, 123 pad, Guide, colour keys, the tuner's and the launcher's keys, the
// keys a Shard can take back): the detector runs before the volume branch in main.js, and with these sets apart the order does not
// change what a key does, only keeps the press order (a Vol press during the wait runs the app key's Single press first).
const taken = new Set([].concat(volumeKeys.TOKENS, Object.keys(volumeKeys.KEYS), vetroUi.UI_RESERVED.map(k => k.code),
    vetroUi.UI_TUNER_KEYS.map(k => k.code), vetroUi.UI_TASK_KEYS.map(k => k.code)));
gestures.KEYS.forEach(k => assert.ok(!taken.has(k.code), k.code + ' is not a key Vetro takes for itself'));

// --- validation ---
const ok = remap.validateRules([single('226'), gesture('double', '226'), gesture('hold', '226', {type: 'key', key: 'KEY_MUTE'})]);
assert.deepEqual(ok.map(r => r.trigger), [{type: 'physical', value: '226'}, {type: 'double', value: '226'}, {type: 'hold', value: '226'}], 'each its own rule');
assert.deepEqual(remap.matches(ok, 'physical', '226').map(r => r.id), ['physical_226'], 'a gesture is never a Single press');
// a condition is allowed, and goes last as on any rule; Picture Off and MQTT too
assert.deepEqual(remap.validateRules([single('529'), gesture('hold', '529', {type: 'screenoff'}, {actions: [{type: 'when', screen: 'on'}, {type: 'screenoff'}]})])[1].actions,
    [{type: 'screenoff'}, {type: 'when', screen: 'on'}]);
remap.validateRules([single('560'), gesture('double', '560', {type: 'mqtt', topic: 'tv/tvplus/double', payload: '1'})]);
// a Single press may itself be Do nothing, or have a condition
remap.validateRules([single('221', {type: 'none'}), gesture('double', '221')]);
remap.validateRules([single('221', null, {actions: [{type: 'launch', appId: 'a'}, {type: 'when', screen: 'on'}]}), gesture('hold', '221')]);
const refuse = (rules, re, why) => assert.throws(() => remap.validateRules(rules), re, why);
refuse([single('164'), gesture('double', '164')], /only on the app keys/, 'Play/Pause (Game Bar) is not offered');
refuse([single('102'), gesture('hold', '102')], /only on the app keys/, 'Home');
refuse([single('1'), gesture('double', '1')], /only on the app keys/, 'Back');
refuse([gesture('double', '226')], /Single press/, 'no Single press on the key');
refuse([single('529'), gesture('double', '226')], /Single press/, 'a Single press on another key does not count');
refuse([single('226', null, {enabled: false}), gesture('double', '226')], /switched on/, 'the Single press is off');
remap.validateRules([single('226', null, {enabled: false}), gesture('double', '226', null, {enabled: false})]);   // both off: kept
refuse([single('226'), gesture('double', '226'), Object.assign(gesture('double', '226'), {id: 'other'})], /more than one/, 'one Double press per key');
refuse([single('226'), gesture('double', '226', {type: 'none'})], /Single press/, 'Do nothing on a gesture means nothing');
refuse([single('226'), gesture('double', '226', null, {trigger: {type: 'double', value: '226', payload: 'x'}})], /payload/);
refuse([single('226'), gesture('hold', 'abc')], /code/);
// the Home Assistant panel turning the Single press off, or deleting it, is refused while a gesture needs it
refuse([single('226', null, {enabled: false}), gesture('hold', '226')], /switched on/);

// --- an older Vetro refuses these rules instead of running them as a Single press ---
// What 0.7.5 and every earlier version accept as a trigger (remap.js TRIGGER_TYPES): a list with a gesture fails validation as a
// whole (a Settings file, a saved rules file), it is never read as a Single press.
const OLD_TRIGGERS = ['physical', 'key', 'mqtt', 'http'];
assert.ok(gestures.TYPES.every(t => !OLD_TRIGGERS.includes(t)));
const OLD_ACTIONS = ['key', 'launch', 'screenoff', 'mqtt', 'when', 'none'];

// --- on disk: the gestures under their own key ---
const rules = remap.validateRules([single('226'), gesture('double', '226'), gesture('hold', '226', null, {actions: [{type: 'key', key: 'KEY_MUTE'}, {type: 'when', screen: 'on'}]}),
    single('529', {type: 'none'}), gesture('double', '529'), {id: 'g', trigger: {type: 'http', value: 'x'}, actions: [{type: 'screenoff'}, {type: 'when', screen: 'off'}]}]);
const split = remap.toDisk(rules);
assert.deepEqual(split.gestures.map(r => r.id), ['double_226', 'hold_226', 'double_529']);
assert.deepEqual(split.rules.map(r => r.id), ['physical_226']); assert.deepEqual(split.guarded.map(r => r.id), ['g']); assert.deepEqual(split.blocked.map(r => r.id), ['physical_529']);
[split.rules, split.guarded, split.blocked].forEach(list => assert.ok(list.every(r => OLD_TRIGGERS.includes(r.trigger.type) && r.actions.every(a => OLD_ACTIONS.includes(a.type))),
    'nothing an older Vetro would refuse outside "gestures"'));
const back = remap.fromDisk(split);
assert.deepEqual(back.map(r => r.id).sort(), rules.map(r => r.id).sort(), 'read back together');
assert.deepEqual(remap.toDisk(back), split, 'and written back the same');
assert.deepEqual(remap.fromDisk({rules: split.rules, guarded: split.guarded, blocked: split.blocked}).map(r => r.id).sort(), ['g', 'physical_226', 'physical_529'], 'a file without it');
// a damaged gestures part loses only itself
assert.deepEqual(remap.fromDisk(Object.assign({}, split, {gestures: [{id: 'bad'}]})).map(r => r.id).sort(), ['g', 'physical_226', 'physical_529']);
assert.deepEqual(remap.fromDisk(Object.assign({}, split, {gestures: 'x'})).length, 3);
// a plain rule put under "gestures" by hand is not taken from there
assert.deepEqual(remap.fromDisk(Object.assign({}, split, {gestures: [single('560')]})).map(r => r.id).sort(), ['g', 'physical_226', 'physical_529']);
// after a rollback the older Vetro deleted the Single press of 226: its gestures are dropped, 529's stay
const rolled = remap.fromDisk({rules: [], guarded: split.guarded, blocked: split.blocked, gestures: split.gestures});
assert.deepEqual(rolled.map(r => r.id).sort(), ['double_529', 'g', 'physical_529']);
// ... or switched it off (Home Assistant panel): its gestures come back switched off, not lost and not running
const off = remap.fromDisk({rules: [Object.assign({}, split.rules[0], {enabled: false})], gestures: split.gestures});
assert.deepEqual(off.filter(r => r.trigger.value === '226').map(r => [r.id, r.enabled]), [['physical_226', false], ['double_226', false], ['hold_226', false]]);
remap.validateRules(off);
// a gesture with the id of a rule already read is not doubled
assert.equal(remap.fromDisk({rules: split.rules, gestures: split.gestures.concat([Object.assign({}, split.gestures[0], {id: 'physical_226'})])}).filter(r => r.id === 'physical_226').length, 1);
// the 50 rules limit holds with the gestures in
const many = [];
for (let i = 0; i < 49; i++) many.push({id: 'h' + i, trigger: {type: 'http', value: 'v' + i}, actions: [{type: 'screenoff'}]});
assert.deepEqual(remap.fromDisk({rules: many.concat(split.rules), gestures: split.gestures.slice(0, 2)}).length, 50, 'over the limit: the gestures are left out');

// --- the Settings file carries them; the restore validates them like a save ---
const file = backup.parse(JSON.stringify(backup.build({dock: null, tuner: null, rules: rules, wins: null})));
assert.deepEqual(remap.validateRules(file.sections.remapper.rules), rules, 'saved and read back');

// --- the detector ---
function clock() {
    const c = {t: 0, timers: [], made: 0};
    c.now = () => c.t;
    c.setTimer = (fn, ms) => { const t = {fn, at: c.t + ms}; c.timers.push(t); c.made++; return t; };
    c.clearTimer = t => { c.timers = c.timers.filter(x => x !== t); };
    c.advance = ms => { const end = c.t + ms; for (;;) { const due = c.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; c.t = due.at; c.clearTimer(due); due.fn(); } c.t = end; };
    return c;
}
function rig(list, tok) {
    const c = clock(), ran = [], state = {token: tok || 0};
    const d = gestures.detector({now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, token: () => state.token, run: r => ran.push(r.map(x => x.id).join('+'))});
    const set = remap.validateRules(list);
    const ev = (action, code, node, decision) => d.event({action, code: +code, node: node || '/dev/input/event5', decision: decision || 'blocked'}, set);
    return {c, ran, d, ev, state, press(code, ms, node) { const a = ev('down', code, node); c.advance(ms == null ? 80 : ms); const b = ev('up', code, node); return a && b; }};
}
const ALL = [single('226'), gesture('double', '226'), gesture('hold', '226'), single('116', {type: 'screenoff'})];
const DOUBLE = [single('226'), gesture('double', '226'), single('116', {type: 'screenoff'})];
const HOLD = [single('226'), gesture('hold', '226'), single('116', {type: 'screenoff'})];

{ // a key without a gesture: not taken, no timer, no wait
    const r = rig([single('226'), single('529'), gesture('double', '529')]);
    assert.equal(r.ev('down', 226), false); assert.equal(r.ev('repeat', 226), false); assert.equal(r.ev('up', 226), false);
    assert.equal(r.c.made, 0); assert.deepEqual(r.ran, []);
    assert.equal(r.ev('down', 164), false, 'a key outside the list');
    assert.equal(r.ev('down', 529, null, 'native'), false, 'a key the interception passed on');
    assert.equal(r.c.made, 0);
}
{ // Double press set: a single tap waits DOUBLE_MS from its release, then runs the Single press once
    const r = rig(DOUBLE);
    assert.equal(r.press(226, 90), true);
    assert.deepEqual(r.ran, []);
    r.c.advance(349); assert.deepEqual(r.ran, []);
    r.c.advance(1); assert.deepEqual(r.ran, ['physical_226']);
    r.c.advance(5000); assert.deepEqual(r.ran, ['physical_226']); assert.equal(r.c.timers.length, 0);
}
{ // two taps: only the Double press, at the second down, and the second tap held is still only the Double press
    const r = rig(ALL);
    r.press(226, 90); r.c.advance(200);
    r.ev('down', 226); assert.deepEqual(r.ran, ['double_226']);
    for (let i = 0; i < 20; i++) { r.c.advance(100); r.ev('repeat', 226); }
    r.ev('up', 226); r.c.advance(3000);
    assert.deepEqual(r.ran, ['double_226'], 'no Single press, no Hold');
    assert.equal(r.c.timers.length, 0);
}
{ // three taps: Double press, then a fresh press (its Single press after the window); never a cascade of doubles
    const r = rig(DOUBLE);
    r.press(226); r.c.advance(100); r.press(226); r.c.advance(100); r.press(226); r.c.advance(400);
    assert.deepEqual(r.ran, ['double_226', 'physical_226']);
}
{ // a second press after the window: two Single presses
    const r = rig(DOUBLE);
    r.press(226); r.c.advance(351); r.press(226); r.c.advance(351);
    assert.deepEqual(r.ran, ['physical_226', 'physical_226']);
}
{
    const latePress = rig(ALL);
    latePress.press(226);
    latePress.c.t += gestures.DOUBLE_MS + 50;
    latePress.ev('down', 226);
    latePress.ev('up', 226);
    latePress.c.advance(1000);
    assert.deepEqual(latePress.ran, ['physical_226', 'physical_226'], 'a late timer must not extend the double press window');

    const lateRelease = rig(ALL);
    lateRelease.ev('down', 226);
    lateRelease.c.t += gestures.HOLD_MS + 40;
    lateRelease.ev('up', 226);
    lateRelease.c.advance(1000);
    assert.deepEqual(lateRelease.ran, ['hold_226'], 'a release after the hold deadline wins over a delayed timer only once');
}
{ // Hold: once at HOLD_MS from the down, repeats and release do nothing more; a short press runs the Single press at its release
    const r = rig(HOLD);
    r.ev('down', 226); r.c.advance(699); assert.deepEqual(r.ran, []);
    r.c.advance(1); assert.deepEqual(r.ran, ['hold_226']);
    for (let i = 0; i < 30; i++) { r.c.advance(100); r.ev('repeat', 226); }
    r.ev('up', 226); r.c.advance(1000); assert.deepEqual(r.ran, ['hold_226']);
    r.press(226, 120); assert.deepEqual(r.ran, ['hold_226', 'physical_226'], 'no window without a Double press');
    assert.equal(r.c.timers.length, 0);
}
{ // a remote that reports no duration (down and up at once even while the button is held): Single press, never Hold
    const r = rig(HOLD);
    r.press(226, 0); r.c.advance(2000);
    assert.deepEqual(r.ran, ['physical_226']);
}
{ // Double press and Hold: long press = Hold, short = wait then Single press, two taps = Double press
    const r = rig(ALL);
    r.press(226, 900); r.c.advance(1000); r.press(226, 100); r.c.advance(400); r.press(226, 100); r.c.advance(50); r.press(226, 100); r.c.advance(400);
    assert.deepEqual(r.ran, ['hold_226', 'physical_226', 'double_226']);
}
{ // Double press only, a long press: not the first half of a double, its Single press runs at the release with no extra wait
    const r = rig(DOUBLE);
    r.press(226, 700); assert.deepEqual(r.ran, ['physical_226']);
    assert.equal(r.c.timers.length, 0);
}
{ // another key in between: the pending press is decided first (Single press), then the other key goes on as before
    const r = rig(DOUBLE);
    r.press(226); r.c.advance(100);
    assert.equal(r.ev('down', 116), false, 'the other key is left to main.js');
    assert.deepEqual(r.ran, ['physical_226']);
    r.c.advance(1000); assert.deepEqual(r.ran, ['physical_226']);
    // alternating gesture keys
    const a = rig([single('226'), gesture('double', '226'), single('529'), gesture('double', '529')]);
    a.press(226); a.press(529); a.press(226); a.c.advance(400);
    assert.deepEqual(a.ran, ['physical_226', 'physical_529', 'physical_226']);
    // a key the TV keeps (not held back) also decides it, so the order on screen stays the order pressed
    const b = rig(DOUBLE);
    b.press(226); b.ev('down', 103, null, 'native'); assert.deepEqual(b.ran, ['physical_226']);
    // while the key is still down (Hold not yet reached)
    const h = rig(HOLD);
    h.ev('down', 226); h.c.advance(200); h.ev('down', 116); assert.deepEqual(h.ran, ['physical_226']);
    h.c.advance(2000); h.ev('up', 226); assert.deepEqual(h.ran, ['physical_226'], 'no Hold after it was decided');
}
{ // the same press on a second link (IR beside Bluetooth) after the 300 ms the duplicate filter covers: an echo, not a Double press
    const r = rig(DOUBLE);
    r.press(226, 80, '/dev/input/event5'); r.c.advance(30);
    r.ev('down', 226, '/dev/input/event9'); r.ev('repeat', 226, '/dev/input/event9'); r.ev('up', 226, '/dev/input/event9');
    r.c.advance(400);
    assert.deepEqual(r.ran, ['physical_226']);
}
{ // a release lost on the way (Double press only): read as a long press, the Single press runs at HOLD_MS, nothing is left waiting
    const r = rig(DOUBLE);
    r.ev('down', 226); r.c.advance(699); assert.deepEqual(r.ran, []);
    r.c.advance(1); assert.deepEqual(r.ran, ['physical_226']);
    r.c.advance(10000); assert.equal(r.c.timers.length, 0);
    assert.equal(r.ev('down', 116), false); assert.deepEqual(r.ran, ['physical_226'], 'nothing runs late at the next key');
}
{ // after a Hold whose release was lost, the same key from the other link is an echo only for DOUBLE_MS, then a press of its own
    const r = rig(HOLD);
    r.ev('down', 226, '/dev/input/event5'); r.c.advance(700); assert.deepEqual(r.ran, ['hold_226']);
    r.c.advance(200); r.ev('down', 226, '/dev/input/event9'); r.c.advance(50); r.ev('up', 226, '/dev/input/event9');
    assert.deepEqual(r.ran, ['hold_226'], 'an echo right after');
    r.c.advance(3000);
    r.press(226, 80, '/dev/input/event9');
    assert.deepEqual(r.ran, ['hold_226', 'physical_226'], 'seconds later it counts');
    // and after a Double press: the other link's copy of the second press is not a new press
    const d = rig(DOUBLE);
    d.press(226); d.c.advance(100); d.ev('down', 226); d.c.advance(40); d.ev('down', 226, '/dev/input/event9'); d.ev('up', 226, '/dev/input/event9'); d.ev('up', 226);
    d.c.advance(1000); assert.deepEqual(d.ran, ['double_226']);
}
{ // a release that never came, then the same key again: the first press is decided, the new one starts
    const r = rig(HOLD);
    r.ev('down', 226); r.c.advance(100); r.ev('down', 226);
    assert.deepEqual(r.ran, ['physical_226']);
    r.c.advance(700); assert.deepEqual(r.ran, ['physical_226', 'hold_226']);
}
{ // the bridge stopped, the remote was lost, or the rules were saved: nothing pending runs, no timer is left
    for (const at of ['down', 'gap']) {
        const r = rig(ALL);
        r.ev('down', 226); if (at === 'gap') { r.c.advance(50); r.ev('up', 226); }
        assert.equal(r.c.timers.length, 1, 'one timer at most');
        r.d.cancel();
        assert.equal(r.c.timers.length, 0); assert.equal(r.d.pending(), null);
        r.c.advance(5000); r.ev('up', 226); r.ev('down', 116);
        assert.deepEqual(r.ran, [], at);
    }
    // a timer from an older bridge runs nothing even if it was not cleared
    const r = rig(DOUBLE);
    r.press(226); r.state.token = 1; r.c.advance(400); assert.deepEqual(r.ran, []);
}
{ // at most one press pending and one timer, whatever comes
    const r = rig([single('226'), gesture('double', '226'), gesture('hold', '226'), single('529'), gesture('hold', '529')]);
    const nodes = ['/dev/input/event5', '/dev/input/event9'], codes = [226, 529, 116];
    let seed = 7;
    const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 2000; i++) {
        r.ev(['down', 'repeat', 'up'][rnd(3)], codes[rnd(3)], nodes[rnd(2)]);
        r.c.advance(rnd(500));
        assert.ok(r.c.timers.length <= 1);
    }
    r.d.cancel(); assert.equal(r.c.timers.length, 0);
}

console.log('PASS remapper gestures: app keys only, Single press required and on, kept apart on disk and refused by older versions, Settings file, double/hold/echo/interrupt/cancel, bounded timers');
