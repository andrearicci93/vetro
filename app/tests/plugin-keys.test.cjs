'use strict';
// ctx.keys (plugin-keys.js): a key a Shard sends the way the remote would takes Vetro's routing. The keyboard Shard sent Vol by name and
// Samsung's volume bar showed while Vetro's was on (Discord report, 2026-12-09). The repeater is volume-keys.js's own, with the launcher's
// FIFO, the root agent and Samsung replaced by recorders.
const assert = require('assert').strict;
const volumeKeys = require('../service/volume-keys.js'), keyRouting = require('../service/key-routing.js'), control = require('../service/control.js');
const pluginKeys = require('../service/plugin-keys.js');

const wait = ms => new Promise(r => setTimeout(r, ms));
let flags = {volume: true, pad: true, guide: true, colour: true};
const words = [], commands = [], reinjected = [], tuner = [], aside = [];
const repeater = volumeKeys.repeater({
    write(path, text) { words.push(text.trim()); },
    reinject(name) { reinjected.push(name); return Promise.resolve(); },
    relay() { return Promise.reject(new Error('not here')); },
    tuner(name) { tuner.push(name); return Promise.resolve(); },
    aside(name) { aside.push(name); return Promise.resolve(); },
    holdMs: 60
});
let exitCode = 0;
const keys = pluginKeys.create({execute(cmd) { commands.push(cmd); return Promise.resolve({exit_code: exitCode}); }, flags: () => flags, repeater});

(async () => {
    // The volume bar on: Vol+ pressed goes to Vetro's launcher, one step; held, it repeats like the remote's until it is let go.
    assert.deepEqual(await keys.send('XF86AudioRaiseVolume'), {route: 'dock'});
    assert.deepEqual(words, ['volup']);
    assert.deepEqual(commands, [], 'nothing by name');
    words.length = 0;
    assert.deepEqual(await keys.send('XF86AudioLowerVolume', 'down', 'kb'), {route: 'dock'});
    await wait(600);
    assert.ok(repeater.active() && words.length > 2 && words.every(w => w === 'voldown'), 'a held Vol repeats: ' + words.join(','));
    await keys.send('XF86AudioLowerVolume', 'up', 'kb');
    const steps = words.length;await wait(200);
    assert.equal(words.length, steps, 'the release ends the repeat');
    assert.equal(repeater.active(), false);
    // Mute and 123: one change per press, nothing on the release.
    words.length = 0;
    await keys.send('XF86AudioMute', 'down', 'kb');await keys.send('XF86AudioMute', 'up', 'kb');await keys.send('XF86More');
    assert.deepEqual(words, ['volmute', 'pad']);

    // Guide with the tuner on: a press to the tuner on its release; held a second, Samsung's channel list (the tuner steps aside).
    assert.deepEqual(await keys.send('XF86ChannelGuide'), {route: 'tuner'});
    assert.deepEqual(tuner, ['XF86ChannelGuide']);
    await keys.send('XF86ChannelGuide', 'down', 'kb');await wait(120);await keys.send('XF86ChannelGuide', 'up', 'kb');
    assert.deepEqual(aside, ['XF86ChannelList']);
    assert.deepEqual(tuner, ['XF86ChannelGuide'], 'a hold is not a press too');

    // The volume bar off: Vol goes the way of POST /control, by name to Samsung; held, by name down and up (Samsung repeats it).
    flags = {volume: false, pad: false, guide: false, colour: false};words.length = 0;
    assert.deepEqual(await keys.send('XF86AudioRaiseVolume'), {route: 'key'});
    assert.deepEqual(commands, [keyRouting.keyCommand('XF86AudioRaiseVolume', control.injectCommand('XF86AudioRaiseVolume'), flags)]);
    assert.equal(commands[0], '/usr/bin/input_keyevent XF86AudioRaiseVolume');
    await keys.send('XF86AudioRaiseVolume', 'down', 'kb');await keys.send('XF86AudioRaiseVolume', 'up', 'kb');
    assert.deepEqual(commands.slice(1), ['/usr/bin/input_keyevent XF86AudioRaiseVolume down', '/usr/bin/input_keyevent XF86AudioRaiseVolume up']);
    assert.deepEqual(words, []);
    // Another key: the routing of /control (Home to the launcher while it holds the key, the tuner's keys to the tuner on screen).
    commands.length = 0;
    await keys.send('XF86Home');await keys.send('Up');
    assert.deepEqual(commands, [keyRouting.keyCommand('XF86Home', control.injectCommand('XF86Home'), flags), keyRouting.keyCommand('Up', control.injectCommand('Up'), flags)]);
    assert.notEqual(commands[0], '/usr/bin/input_keyevent XF86Home', 'Home goes through the launcher check');
    exitCode = 1;
    await assert.rejects(keys.send('Up'), /key not sent/, 'a failed command is reported');
    exitCode = 0;

    // Only the names of control.js's list, only press / down / up: nothing else reaches a shell.
    commands.length = 0;
    await assert.rejects(keys.send('Shift_L'), /unknown key/);
    await assert.rejects(keys.send('XF86Home; reboot'), /unknown key/);
    await assert.rejects(keys.send({}), /unknown key/);
    await assert.rejects(keys.send('Up', 'down; reboot'), /action/);
    await assert.rejects(keys.send('Up', 'constructor'), /action/, 'not a name from Object.prototype');
    assert.deepEqual(commands, []);
    assert.deepEqual(keys.names, control.KEYS.concat(['XF86More']), 'control.js\'s keys and 123');
    // 123 with the pad off: by name, as the remote's goes back to Samsung.
    flags = {volume: false, pad: false, guide: false, colour: false};
    await keys.send('XF86More');
    assert.deepEqual(commands, ['/usr/bin/input_keyevent XF86More']);

    // A Shard switched off with Vol held: its repeat ends at once; another Shard's release does not end it.
    flags = {volume: true, pad: true, guide: true, colour: true};
    await keys.send('XF86AudioRaiseVolume', 'down', 'kb');await wait(450);
    keys.release('other');
    assert.equal(repeater.active(), true);
    keys.release('kb');
    assert.equal(repeater.active(), false);
    // The service lends it to the plugin host with a repeater of the Shards' own (the remote's hold and a Shard's never end each other),
    // the root agent and the parts of Vetro UI that are on.
    let lent = null;
    const service = require('./service-harness.cjs')(require('path').resolve(__dirname, '..'), {listen: false, dependencies: {
        './plugin-keys.js': {create(o) { lent = o; return pluginKeys.create(o); }}}});
    const c = service.context;
    assert.ok(lent && c.plugins.keys === c.pluginKeys);
    assert.equal(lent.execute, c.agentExecute);
    assert.equal(lent.flags, c.keyFlags);
    assert.ok(lent.repeater && lent.repeater !== c.volumeRepeat && typeof lent.repeater.event === 'function');
    console.log('PASS plugin keys: Vol, Mute, 123 and Guide take Vetro\'s path while its parts are on, repeat and hold like the remote, other keys the /control routing, names checked, a Shard switched off lets go');
})().catch(e => { console.error(e); process.exitCode = 1; });
