'use strict';
// Double press and Hold for a Remapper shortcut, on the app keys of the remote only.
//
// The codes and the two times live here and nowhere else: remap.js validates with them, main.js runs the detector below, and the
// dashboard gets them through dashboard.js (client()).
//
// Why only these keys. Every other key already has a job of its own on the TV that a delay or a second meaning would get in the way of:
// Play/Pause held opens Samsung's Game Bar, Home, Back/Exit, Guide, Volume, 123, the colour keys and the arrows all have their own
// short and long presses. The app keys below open one app and nothing else, and they are the ones read in the TV's own key tables
// (tizen_key_layout.txt.tv) of the Q80A (2310.0) and of the Tizen 6.5 and 9 dumps:
//   221 XF86Amazon, 226 XF86Netflix, 529 XF86KeyYouTube, 560 XF86KeyTVPlus, 626 XF86Disney, 627 XF86Kinopoisk.
// 626 and 627 are only on the remotes that have those buttons. On a Q80A with a 2022 replacement remote, a user found that its
// Disney+ button sends no input event at all: there nothing can wait for it.
// No other code is accepted, known or not.
var KEYS = [
    {code: '221', label: 'Amazon Prime Video'},
    {code: '226', label: 'Netflix'},
    {code: '529', label: 'YouTube'},
    {code: '560', label: 'Samsung TV Plus'},
    {code: '626', label: 'Disney+'},
    {code: '627', label: 'Kinopoisk'}
];
// After a first press, how long the key waits for a second one before its Single press runs (from the release of the first press).
var DOUBLE_MS = 350;
// How long the key is down before its Hold runs. A press held this long is not the first half of a double press either: without a
// Hold its Single press runs then, so a release that never comes (Bluetooth loses one now and then) leaves nothing waiting.
var HOLD_MS = 700;
// The trigger types of the two gestures. A rule of one of these types is a rule of its own, next to the key's Single press rule.
var TYPES = ['double', 'hold'];

function supported(code) {
    var c = String(code);
    return KEYS.some(function (k) { return k.code === c; });
}
function isGesture(rule) {
    return !!rule && !!rule.trigger && TYPES.indexOf(rule.trigger.type) >= 0;
}
function enabledOf(rules, type, code) {
    return (rules || []).filter(function (r) { return r && r.enabled && r.trigger && r.trigger.type === type && r.trigger.value === code; });
}
// What a press of this key can turn into, or null when the key is not one that waits: a key with no Double press or Hold, a key
// outside the list, a key without a Single press that is on (then the interception does not even hold it back).
function plan(rules, code) {
    code = String(code);
    if (!supported(code)) return null;
    var single = enabledOf(rules, 'physical', code);
    if (!single.length) return null;
    var double = enabledOf(rules, 'double', code)[0] || null, hold = enabledOf(rules, 'hold', code)[0] || null;
    return double || hold ? {single: single, double: double, hold: hold} : null;
}

// The detector works on the events main.js already has: after the duplicate press of a second link is dropped, and only on keys the
// interception holds back for a Single press rule. It never asks for a key, never holds one back and never sends one.
//
// At most one press is pending at a time, with at most one timer. opts:
//   run(rules)  hands the rules that won to main.js, which queues them like any shortcut (conditions, Do nothing, the queue's limit);
//   token()     what the bridge is now (main.js inputGeneration): a timer from an older bridge runs nothing;
//   now(), setTimer(fn, ms), clearTimer(t)  the clock, so the tests can drive it.
//
// A press (down, repeats, up) of a key with a Double press or a Hold:
//   down          the press starts, and a HOLD_MS timer with it (from the down, not from repeats: Bluetooth remotes send none).
//   HOLD_MS       the key is still down: its Hold runs, once, or its Single press when it has no Hold. Repeats and the release
//                 then do nothing. A release lost on the way is read the same way, as a long press.
//   up            before HOLD_MS: with a Double press, the key waits DOUBLE_MS for a second press; otherwise the Single press runs now.
//   second down   within DOUBLE_MS, same key, same remote, after a release: the Double press runs now, never the Single press too.
//                 Held, it is still only the Double press. A third press starts again from the beginning.
//   window ends   the Single press runs.
//   other key     (any key down, held back or not) the pending press is decided first: a press not yet decided runs its Single press,
//                 then the other key goes on as before. The same key again without a release in between does the same.
//   same key from another remote or link while a press is pending, or within DOUBLE_MS of a Double press or a Hold that ran: an echo
//   (the duplicate filter only covers 300 ms), ignored. After that it is a press of its own.
//   cancel()      the bridge stopped, a remote was lost, the rules were saved again: nothing pending runs, the timer is cleared.
function detector(opts) {
    var now = opts.now || Date.now, setTimer = opts.setTimer || setTimeout, clearTimer = opts.clearTimer || clearTimeout;
    var token = opts.token || function () { return 0; };
    var seq = null;   // {code, node, phase: 'down'|'gap'|'done', at, plan, timer, token}
    var waiting = false;
    function syncWaiting() {
        var next = !!(seq && (seq.phase === 'down' || seq.phase === 'gap'));
        if (next === waiting) return;
        waiting = next;
        if (typeof opts.onWaiting === 'function') { try { opts.onWaiting(waiting); } catch (e) {} }
    }
    function stopTimer(s) { if (s && s.timer) { clearTimer(s.timer); s.timer = null; } }
    function fire(s, rules) { if (rules && rules.length && s.token === token()) opts.run(rules); }
    function decide() {
        var s = seq; seq = null;
        if (!s) return;
        stopTimer(s);
        syncWaiting();
        if (s.phase === 'down' || s.phase === 'gap') fire(s, s.plan.single);
    }
    function expire(press) {
        if (press.phase === 'gap') return decide();
        stopTimer(press);
        press.phase = 'done';
        press.at = now();
        syncWaiting();
        fire(press, press.plan.hold ? [press.plan.hold] : press.plan.single);
    }
    function arm(press, ms) {
        press.at = now();
        press.timer = setTimer(function () { if (seq === press) expire(press); }, ms);
        if (press.timer && press.timer.unref) press.timer.unref();
    }
    function start(plan, event) {
        seq = {code: String(event.code), node: event.node, phase: 'down', plan: plan, timer: null, token: token()};
        arm(seq, HOLD_MS);
        syncWaiting();
    }
    // True when the event belongs to a key that waits (the caller then does nothing more with it).
    function event(ev, rules) {
        if (seq && seq.timer && now() - seq.at >= (seq.phase === 'down' ? HOLD_MS : DOUBLE_MS)) expire(seq);
        var code = String(ev.code), p = ev.decision === 'blocked' ? plan(rules, code) : null;
        if (!p) {
            if (ev.action === 'down' && seq) decide();
            return false;
        }
        if (ev.action === 'down') {
            if (seq && seq.code === code && seq.node !== ev.node && (seq.phase !== 'done' || now() - seq.at < DOUBLE_MS)) return true;
            if (seq && seq.code === code && seq.phase === 'gap') {
                var s = seq;
                stopTimer(s); s.phase = 'done'; s.at = now();
                syncWaiting();
                fire(s, [s.plan.double]);
                return true;
            }
            if (seq) decide();
            start(p, ev);
            return true;
        }
        if (!seq || seq.code !== code || seq.node !== ev.node || ev.action !== 'up') return true;
        if (seq.phase === 'done') { seq = null; syncWaiting(); return true; }
        if (seq.phase !== 'down') return true;
        var cur = seq;
        stopTimer(cur);
        if (cur.plan.double) {
            cur.phase = 'gap';
            arm(cur, DOUBLE_MS);
        } else {
            seq = null;
            syncWaiting();
            fire(cur, cur.plan.single);
        }
        return true;
    }
    return {
        event: event,
        cancel: function () { var s = seq; seq = null; stopTimer(s); syncWaiting(); },
        // For the diagnostics and the tests: what is pending, without the rules.
        pending: function () { return seq ? {code: seq.code, phase: seq.phase, timer: !!seq.timer} : null; }
    };
}

// What the dashboard needs, as plain data.
function client() {
    return {keys: KEYS.map(function (k) { return {code: k.code, label: k.label}; }), doubleMs: DOUBLE_MS, holdMs: HOLD_MS};
}

module.exports = {KEYS: KEYS, DOUBLE_MS: DOUBLE_MS, HOLD_MS: HOLD_MS, TYPES: TYPES, supported: supported, isGesture: isGesture, plan: plan,
    detector: detector, client: client};
