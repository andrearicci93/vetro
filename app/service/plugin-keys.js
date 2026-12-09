'use strict';
// Remote keys for Shards (ctx.keys, plugin-host.js): a key a Shard sends the way the remote would takes Vetro's routing, not Samsung's.
// Sent by name (input_keyevent, what a Shard could only do on its own), Vol showed Samsung's volume bar while Vetro's was on, and Guide
// opened Samsung's guide over Vetro's tuner (the keyboard Shard, Discord report 2026-12-09).
// - A key that a part of Vetro UI takes from the remote (volume-keys.js: Vol and Mute for the volume bar, 123 for the pad, Guide and the
//   colour keys for the tuner), while that part is on: the remote's own path, with its repeat while held (Vol), one change per press
//   (Mute, 123, the colour keys) and the 1 s hold of Guide (Samsung's channel list).
// - Any other key of control.js's list (or 123 with the pad off): a press goes the way of POST /control and the Remapper's Send key
//   (key-routing.js keyCommand: Home to the launcher while it holds the key, the tuner's keys to the tuner on screen); down and up go by
//   name, and Samsung repeats it.
var volumeKeys = require('./volume-keys.js'), keyRouting = require('./key-routing.js'), control = require('./control.js');

var ACTIONS = {press: true, down: true, up: true};
// The remote's code of each key Vetro can take back, by the name a Shard sends.
var CODES = {};
Object.keys(volumeKeys.KEYS).forEach(function (code) { CODES[volumeKeys.KEYS[code].native] = code; });
// The names a Shard may send: control.js's list and the keys Vetro takes back (123 is XF86More, which is not in control.js's list).
var NAMES = control.KEYS.concat(Object.keys(CODES).filter(function (name) { return control.KEYS.indexOf(name) < 0; }));
function byName(name) { return control.injectCommand(name) || volumeKeys.reinjectCommand(name); }

// opts.execute(cmd, timeoutMs) -> Promise of {exit_code, timed_out}; opts.flags() -> which parts of Vetro UI are on (main.js keyFlags);
// opts.repeater: a volume-keys repeater of the Shards' own. Not the remote's: a Shard's hold must not end the remote's, nor the reverse.
function create(opts) {
    var holder = null;   // the Shard whose key the repeater holds down, so switching that Shard off lets it go
    function run(cmd) {
        return opts.execute(cmd, 5000).then(function (r) { if (!r || r.exit_code || r.timed_out) throw new Error('key not sent'); });
    }
    function held(code, action, id) {
        function step(a) { return Promise.resolve(opts.repeater.event({action: a, code: +code, decision: 'blocked'})); }
        if (action === 'down') holder = id;
        else if (action === 'up' && holder === id) holder = null;
        // The repeater resolves with the way the key went (dock, agent, tuner, native), or nothing when it waits for the release.
        if (action !== 'press') return step(action).then(function (route) { return {route: route || null}; });
        return step('down').then(function (first) { return step('up').then(function (last) { return {route: last || first || null}; }); });
    }
    return {
        names: NAMES.slice(),
        // name: one of names; action: press (the default), down or up; id: the Shard sending it.
        send: function (name, action, id) {
            action = action == null ? 'press' : action;
            if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(ACTIONS, action)) return Promise.reject(new Error('action must be press, down or up'));
            if (typeof name !== 'string' || NAMES.indexOf(name) < 0) return Promise.reject(new Error('unknown key ' + name));
            var code = CODES[name], flags = opts.flags(), inject = byName(name);
            if (code && volumeKeys.enabled(code, flags)) return held(code, action, id);
            if (action === 'press') return run(keyRouting.keyCommand(name, inject, flags)).then(function () { return {route: 'key'}; });
            return run(inject + ' ' + action).then(function () { return {route: 'native'}; });
        },
        // A Shard switched off with one of its keys held: the repeat ends now, not after the repeater's 8 s limit.
        release: function (id) { if (holder !== null && holder === id) { holder = null; opts.repeater.stop(); } }
    };
}

module.exports = {create: create};
