'use strict';
// The Remapper's "Do nothing": a remote key Vetro holds back and runs nothing for, so the key is switched off (the app buttons at the
// bottom of the remote, for one). Only on a remote key, alone in its rule; on disk under its own key so an older Vetro keeps the rest.
const assert = require('assert').strict;
const remap = require('../service/remap.js');

const block = {id: 'physical_226', trigger: {type: 'physical', value: '226'}, actions: [{type: 'none', command: 'rm -rf /'}]};
const rules = remap.validateRules([block, {id: 'p', trigger: {type: 'physical', value: '116'}, actions: [{type: 'screenoff'}]},
    {id: 'g', trigger: {type: 'http', value: 'go'}, actions: [{type: 'key', key: 'KEY_MUTE'}, {type: 'when', screen: 'on'}]}]);
assert.deepEqual(rules[0], {id: 'physical_226', enabled: true, trigger: {type: 'physical', value: '226'}, actions: [{type: 'none'}]}, 'nothing else kept');
assert.deepEqual(remap.resolve(rules, 'physical', '226'), [], 'nothing to run');
assert.equal(remap.matches(rules, 'physical', '226').length, 1, 'but the rule matches, so its key is one the interception holds back');
assert.deepEqual(remap.actionsOf(rules[0]), []);
assert.equal(remap.blocksOnly(rules[0]), true); assert.equal(remap.blocksOnly(rules[1]), false);

// --- refused where it means nothing ---
assert.throws(() => remap.validateRules([{id: 'h', trigger: {type: 'http', value: 'go'}, actions: [{type: 'none'}]}]), /only for a remote key/);
assert.throws(() => remap.validateRules([{id: 'm', trigger: {type: 'mqtt', value: 'a/b'}, actions: [{type: 'none'}]}]), /only for a remote key/);
assert.throws(() => remap.validateRules([{id: 'w', trigger: {type: 'physical', value: '226'}, actions: [{type: 'none'}, {type: 'when', screen: 'on'}]}]), /only action/);
assert.throws(() => remap.validateRules([{id: 'x', trigger: {type: 'physical', value: '226'}, actions: [{type: 'none'}, {type: 'screenoff'}]}]), /only action/);

// --- on disk: Do nothing rules under "blocked", out of "rules" and "guarded" (0.7.1 to 0.7.3 refuse an action they do not know) ---
const OLD_ACTIONS = ['key', 'launch', 'screenoff', 'mqtt', 'when'];
const split = remap.toDisk(rules);
assert.deepEqual(split.blocked.map(r => r.id), ['physical_226']);
assert.deepEqual(split.rules.map(r => r.id), ['p']); assert.deepEqual(split.guarded.map(r => r.id), ['g']);
[split.rules, split.guarded].forEach(list => assert.ok(list.every(r => r.actions.every(a => OLD_ACTIONS.includes(a.type))), 'nothing an older Vetro would refuse'));
assert.deepEqual(remap.fromDisk(split).map(r => r.id).sort(), ['g', 'p', 'physical_226'], 'read back together');
assert.deepEqual(remap.fromDisk({rules: split.rules, guarded: split.guarded}).map(r => r.id).sort(), ['g', 'p'], 'a file without it');
assert.deepEqual(remap.fromDisk({rules: split.rules, guarded: split.guarded, blocked: [{id: 'z', trigger: {type: 'http', value: 'x'}, actions: [{type: 'none'}]}]}).map(r => r.id).sort(), ['g', 'p'], 'a damaged blocked part loses only itself');
// After a rollback the older Vetro saved a shortcut of its own on the same key: its rule wins, the switched-off copy is not doubled.
const mine = {id: 'physical_226', enabled: true, trigger: {type: 'physical', value: '226'}, actions: [{type: 'launch', appId: 'org.tizen.browser'}]};
assert.deepEqual(remap.fromDisk({rules: split.rules.concat(mine), guarded: split.guarded, blocked: split.blocked}).filter(r => r.id === 'physical_226'), [mine]);

console.log('PASS remapper do nothing: key held back, nothing runs, physical only, kept apart on disk');
