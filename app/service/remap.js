'use strict';
// Regular expressions compiled once at module load, not on every call.
var RULE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
var KEY_CODE_RE = /^\d{1,3}$/;

// Rules map physical evdev codes, foreground widget keys, or HTTP/MQTT triggers
// to native key injection and app launch through the platform adapter.

var MAX_RULES = 50;
var MAX_ACTIONS = 10;
var KEY_RE = /^KEY_[A-Z0-9_]{1,30}$/;
var APP_RE = /^[A-Za-z0-9_.-]{1,120}$/;
var TOPIC_RE = /^[A-Za-z0-9_\/.-]{1,120}$/;
// 'double' and 'hold' (remap-gestures.js): a Double press or a Hold of an app key, a rule of its own next to the key's Single press
// ('physical') rule. A trigger type and not a field: an older Vetro does not know the type and refuses the rule set, where a field
// would be dropped and the gesture would run as a second Single press.
var gestures = require('./remap-gestures.js');
var TRIGGER_TYPES = ['physical', 'key', 'mqtt', 'http'].concat(gestures.TYPES);
var GESTURE_NAMES = {double: 'Double press', hold: 'Hold'};
// Parts of Samsung's Settings ("CoBA Setting Component", app-facts.js). app_launcher accepts their ID and returns 0, but
// nothing opens (#100). Not offered as "App to open", refused in new rules, and skipped if an older rule has one.
var NOT_LAUNCHABLE_PREFIX = 'com.samsung.tv.coba.setting';
function launchable(appId) {
    var id = String(appId || '');
    return !(id === NOT_LAUNCHABLE_PREFIX || id.indexOf(NOT_LAUNCHABLE_PREFIX + '.') === 0);
}
var NOT_LAUNCHABLE_MESSAGE = 'is part of Samsung\u2019s Settings, not an app: it cannot be opened by its ID';
// Factory, hotel and shop apps (#135, factory-apps.js): a rule runs from a key press or a message, with nobody in front of
// the screen to confirm, so a rule never opens them. packageOf (optional) gives the package ID of an installed app.
var factoryApps = require('./factory-apps.js');
function ruleRisk(appId, packageOf) {
    return factoryApps.risk(appId, typeof packageOf === 'function' ? packageOf(appId) : null);
}

function validateAction(a) {
    if (!a || typeof a !== 'object') throw new Error('invalid action');
    if (a.type === 'key') {
        if (typeof a.key !== 'string' || !KEY_RE.test(a.key)) throw new Error('invalid key: ' + a.key);
        return {type: 'key', key: a.key};
    }
    if (a.type === 'launch') {
        if (typeof a.appId !== 'string' || !APP_RE.test(a.appId)) throw new Error('invalid appId');
        return {type: 'launch', appId: a.appId};
    }
    // Picture Off: the screen goes dark, the sound stays. No arguments; the command is fixed (control.js SCREEN_OFF_COMMAND).
    if (a.type === 'screenoff') return {type: 'screenoff'};
    // Do nothing: the key is held back by the remote interception (every physical rule's key is) and nothing runs, so the key is
    // switched off. Only on a remote key, alone in its rule, without a condition (validateRules).
    if (a.type === 'none') return {type: 'none'};
    // A condition, kept in the action list on purpose: an older Vetro does not know this type and refuses the rule set (a Settings
    // file, a saved rules file) instead of running the rule without its condition. Not an action: runActions never sees it.
    if (a.type === 'when') {
        if (a.screen !== 'on' && a.screen !== 'off') throw new Error('invalid condition: the screen is on or off');
        return {type: 'when', screen: a.screen};
    }
    if (a.type === 'mqtt') {
        if (typeof a.topic !== 'string' || !TOPIC_RE.test(a.topic)) throw new Error('invalid topic');
        var payload = a.payload == null ? '' : String(a.payload);
        if (payload.length > 256) throw new Error('payload too long');
        return {type: 'mqtt', topic: a.topic, payload: payload};
    }
    throw new Error('unknown action type: ' + a.type);
}

function validateRules(rules) {
    var result = shapeOf(rules);
    var inputs=result.filter(function(r){return r.enabled&&r.trigger.type==='mqtt'}).map(function(r){return r.trigger.value});
    result.forEach(function(r){if(r.enabled&&r.actions.some(function(a){return a.type==='mqtt'&&inputs.indexOf(a.topic)>=0}))throw Error('MQTT action topic overlaps a trigger; loop not allowed');});
    checkGestures(result);
    return result;
}
// Each rule on its own; validateRules adds the checks across the list.
function shapeOf(rules) {
    if (!Array.isArray(rules) || rules.length > MAX_RULES) throw new Error('rules must be an array (max ' + MAX_RULES + ')');
    var ids = {};
    var result=rules.map(function (r) {
        if (!r || typeof r !== 'object') throw new Error('invalid rule');
        if (typeof r.id !== 'string' || !RULE_ID_RE.test(r.id)) throw new Error('invalid rule id');
        if (ids[r.id]) throw new Error('duplicate rule id: ' + r.id);
        ids[r.id] = true;
        var t = r.trigger;
        if (!t || TRIGGER_TYPES.indexOf(t.type) === -1 || typeof t.value !== 'string' || !t.value || t.value.length > 120) {
            throw new Error('invalid trigger in rule ' + r.id);
        }
        if(t.type==='mqtt'&&!TOPIC_RE.test(t.value))throw Error('invalid MQTT trigger topic');
        if(t.payload!=null&&(t.type!=='mqtt'||typeof t.payload!=='string'||t.payload.length>256))throw Error('invalid MQTT trigger payload');
        if (t.type === 'physical' && (!KEY_CODE_RE.test(t.value) || +t.value > 767)) throw new Error('invalid physical input code');
        var gesture = gestures.TYPES.indexOf(t.type) >= 0;
        if (gesture) {
            if (!KEY_CODE_RE.test(t.value)) throw new Error('invalid key code in rule ' + r.id);
            if (!gestures.supported(String(+t.value))) throw new Error('rule ' + r.id + ': ' + GESTURE_NAMES[t.type] + ' works only on the app keys of the remote (' +
                gestures.KEYS.map(function (k) { return k.label + ' ' + k.code; }).join(', ') + ')');
        }
        if (!Array.isArray(r.actions) || !r.actions.length || r.actions.length > MAX_ACTIONS) {
            throw new Error('rule ' + r.id + ' needs 1..' + MAX_ACTIONS + ' actions');
        }
        var checked = r.actions.map(validateAction);
        if (gesture && checked.some(function (a) { return a.type === 'none'; })) throw new Error('rule ' + r.id + ': Do nothing is only for a Single press');
        var guards = checked.filter(function (a) { return a.type === 'when'; });
        if (guards.length > 1) throw new Error('rule ' + r.id + ' has more than one condition');
        if (guards.length && checked.length === 1) throw new Error('rule ' + r.id + ' has a condition but no action');
        if (checked.some(function (a) { return a.type === 'none'; })) {
            if (t.type !== 'physical') throw new Error('rule ' + r.id + ': Do nothing is only for a remote key');
            if (checked.length !== 1) throw new Error('rule ' + r.id + ': Do nothing is the only action of its rule, without a condition');
        }
        // The condition always comes last, so the first action is what the rule does.
        return {
            id: r.id,
            enabled: r.enabled !== false,
            trigger: Object.assign({type:t.type,value:t.type==='physical'||gesture?String(+t.value):t.value},t.payload==null?{}:{payload:t.payload}),
            actions: checked.filter(function (a) { return a.type !== 'when'; }).concat(guards)
        };
    });
    return result;
}
// A Double press or a Hold adds to the key's Single press, it never stands alone: the Single press rule is what the interception holds
// the key back for, so a gesture neither takes a key nor needs one more held. One of each per key. Deleting the Single press, or
// switching it off while a gesture on its key is on, is refused (the page asks first and removes them together).
function gestureProblem(rules, r) {
    var code = r.trigger.value, name = GESTURE_NAMES[r.trigger.type];
    var singles = rules.filter(function (p) { return p.trigger.type === 'physical' && p.trigger.value === code; });
    if (!singles.length) return 'rule ' + r.id + ': a ' + name + ' needs a Single press shortcut on key ' + code + ' first';
    if (r.enabled && !singles.some(function (p) { return p.enabled; })) return 'rule ' + r.id + ': a ' + name + ' needs the Single press shortcut on key ' + code + ' switched on';
    return null;
}
function checkGestures(rules) {
    var seen = {};
    rules.forEach(function (r) {
        if (!gestures.isGesture(r)) return;
        var key = r.trigger.type + ':' + r.trigger.value;
        if (seen[key]) throw new Error('more than one ' + GESTURE_NAMES[r.trigger.type] + ' on key ' + r.trigger.value);
        seen[key] = true;
        var problem = gestureProblem(rules, r);
        if (problem) throw new Error(problem);
    });
}

// The enabled rules matching the trigger, in rule order.
function matches(rules, type, value, payload) {
    return rules.filter(function (r) {
        return r.enabled && r.trigger.type === type && r.trigger.value === value && (r.trigger.payload==null||r.trigger.payload===payload);
    });
}
// The rule's condition ('on' or 'off': what the screen must be), or null.
function guardOf(rule) {
    var g = (rule.actions || []).filter(function (a) { return a.type === 'when'; })[0];
    return g ? g.screen : null;
}
// What a rule does: its actions without the condition. Do nothing does nothing, so it is not one.
function actionsOf(rule) {
    return rule.actions.filter(function (a) { return a.type !== 'when' && a.type !== 'none'; });
}
// A rule that only switches its key off (Do nothing).
function blocksOnly(rule) {
    return !!rule && Array.isArray(rule.actions) && rule.actions.some(function (a) { return a && a.type === 'none'; });
}
// Actions of every enabled rule matching the trigger, in rule order. A rule with a condition is left out: its condition needs the
// TV's state, which the caller reads (main.js guardedActions); a caller that cannot read it never runs it unguarded.
function resolve(rules, type, value, payload) {
    var out = [];
    matches(rules, type, value, payload).forEach(function (r) {
        if (guardOf(r)) return;
        actionsOf(r).forEach(function (a) { out.push(a); });
    });
    return out;
}

// On disk the rules with a condition live under their own key ("guarded"), next to "rules". A Vetro from before the condition
// validates "rules" all or nothing, and one entry it does not know would make it drop every shortcut, and the next save would erase them.
// Kept apart, it loads the plain rules, never sees the guarded ones, saves the whole file back with the key it does not know, and the
// conditioned rules are still there when this version comes back. In memory and in the API all of them stay in one list.
// The same for the rules that switch a key off ("blocked"): Vetro 0.7.2 and 0.7.3 know "guarded" and would drop a Do nothing rule
// from it (and the conditioned ones with it), but keep a key they do not know.
// The Double press and Hold rules ("gestures") too, with or without a condition: every older Vetro refuses their trigger type, and
// keeps the key it does not know when it saves the file again.
function toDisk(rules) {
    var own = rules.filter(function (r) { return !gestures.isGesture(r); });
    return {
        rules: own.filter(function (r) { return !guardOf(r) && !blocksOnly(r); }),
        guarded: own.filter(function (r) { return !!guardOf(r) && !blocksOnly(r); }),
        blocked: own.filter(blocksOnly),
        gestures: rules.filter(gestures.isGesture)
    };
}
// What the file holds, as one valid list. A bad "guarded" part loses only the conditioned rules, never the plain ones.
function fromDisk(store) {
    var plain = [], guarded = [], blocked = [];
    try { plain = validateRules((store && store.rules) || []); } catch (e) { return []; }
    function fresh(list, taken) { return (list || []).filter(function (r) { return !taken.some(function (p) { return r && p.id === r.id; }); }); }
    try { guarded = validateRules(fresh(store && store.guarded, plain)).filter(function (r) { return !!guardOf(r); }); } catch (e) { guarded = []; }
    var all = plain.concat(guarded);
    if (all.length > MAX_RULES) all = plain;
    try { blocked = validateRules(fresh(store && store.blocked, all)).filter(blocksOnly); } catch (e) { blocked = []; }
    all = all.concat(blocked).length > MAX_RULES ? all : all.concat(blocked);
    // The gestures last, checked against what was read: an older Vetro may have deleted the key's Single press (its gestures are
    // dropped, they would do nothing) or switched it off (they come back switched off). A bad part loses only the gestures.
    var kept = [], seen = {};
    try {
        shapeOf(fresh(store && store.gestures, all)).filter(gestures.isGesture).forEach(function (r) {
            var key = r.trigger.type + ':' + r.trigger.value, singles = all.filter(function (p) { return p.trigger.type === 'physical' && p.trigger.value === r.trigger.value; });
            if (seen[key] || !singles.length) return;
            seen[key] = true;
            kept.push(r.enabled && !singles.some(function (p) { return p.enabled; }) ? Object.assign({}, r, {enabled: false}) : r);
        });
    } catch (e) { kept = []; }
    if (!kept.length || all.length + kept.length > MAX_RULES) return all;
    try { return validateRules(all.concat(kept)); } catch (e) { return all; }
}

// New rules only: rules saved by an older version still load (validateRules), and runActions skips the action.
function checkLaunchable(rules, packageOf) {
    (rules || []).forEach(function (r) { (r.actions || []).forEach(function (a) {
        if (a.type !== 'launch') return;
        if (!launchable(a.appId)) throw new Error(a.appId + ' ' + NOT_LAUNCHABLE_MESSAGE);
        var level = ruleRisk(a.appId, packageOf);
        if (level) throw new Error(a.appId + ' ' + (level === 'blocked' ? factoryApps.BLOCKED_MESSAGE : factoryApps.RULE_MESSAGE));
    }); });
    return rules;
}
module.exports = {validateRules: validateRules, validateAction: validateAction, resolve: resolve, matches: matches, toDisk: toDisk, fromDisk: fromDisk, guardOf: guardOf, actionsOf: actionsOf, blocksOnly: blocksOnly, launchable: launchable,
    checkLaunchable: checkLaunchable, ruleRisk: ruleRisk, NOT_LAUNCHABLE_PREFIX: NOT_LAUNCHABLE_PREFIX};
