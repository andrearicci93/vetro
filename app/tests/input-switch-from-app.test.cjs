'use strict';
// The dashboard's input switch with an app in front (Q80A, 2026-12-13): the TV's own key (input_keyevent XF86DiscretSourceTV) goes to
// the app that has the keys, so YouTube kept the screen and the dashboard said "The display did not confirm the selected input". When the
// key is not confirmed and the input has its icon, the launcher's request (its Live TV and input tiles, which work from YouTube) is tried once.
const assert = require('assert').strict;
const sources = require('../service/input-sources.js');

const line = (key, type, value) => '[memory] ' + key + ' = ' + type + ': ' + value;
const state = n => line('memory/system/source_type', 'Int32', n) + '\n';
const cache = 'CACHE|' + Buffer.from(JSON.stringify({TV: {SourceType: 0}, HDMI1: {SourceType: 13}, HDMI2: {SourceType: 14}})).toString('base64');

function tv(options) {
    let shown = -1;
    const calls = [];
    const execute = async command => {
        calls.push(command);
        if (command.includes('.sourceCache')) return {exit_code: 0, stdout: cache + '\n' + state(shown)};
        if (command.includes('echo ICON_')) return {exit_code: 0, stdout: options.icons ? 'ICON_0\nICON_1\nICON_2\n' : ''};
        if (command.includes('get memory memory/system/source_type')) return {exit_code: 0, stdout: state(shown)};
        if (/input_keyevent XF86Discret/.test(command)) { if (!options.appInFront) shown = 0; return {exit_code: 0, stdout: ''}; }
        if (command.includes(' --switch-source ')) { if (!options.helperFails) shown = +/--switch-source (\d+)/.exec(command)[1]; return {exit_code: options.helperRc || 0, stdout: ''}; }
        throw Error('Unexpected command: ' + command);
    };
    return {execute, calls};
}

(async () => {
    // No app in front: the key works, as before, and the launcher's request is never sent.
    let t = tv({icons: true});
    let r = await sources.select(t.execute, 0);
    assert.equal(r.ok, true); assert.equal(r.currentSourceType, 0);
    assert.equal(t.calls.some(c => c.includes(' --switch-source ')), false, 'a confirmed key is all it takes');
    assert.equal(sources.lastSelection().via, 'key'); assert.equal(sources.lastSelection().ok, true);

    // YouTube in front: the key changes nothing, the launcher's request switches.
    t = tv({icons: true, appInFront: true});
    r = await sources.select(t.execute, 0);
    assert.equal(r.ok, true); assert.equal(r.currentSourceType, 0); assert.equal(r.previousSourceType, -1);
    const key = t.calls.findIndex(c => c.includes('XF86DiscretSourceTV')), helper = t.calls.findIndex(c => c.includes(' --switch-source 0 '));
    assert.ok(key >= 0 && helper > key, 'the key first, then the launcher request once');
    assert.equal(t.calls.filter(c => c.includes(' --switch-source ')).length, 1);
    // The diagnostic report's inputSwitch: the way that worked, confirmed, with its time; never the input's name.
    const last = sources.lastSelection();
    assert.deepEqual(Object.keys(last).sort(), ['at', 'ms', 'ok', 'via']); assert.equal(last.via, 'key-then-launcher'); assert.equal(last.ok, true);
    assert.ok(Number.isInteger(last.ms) && last.ms >= 1000, 'the key was waited for (six checks) before the request');

    // Neither works: the same error as before, after one try of each.
    t = tv({icons: true, appInFront: true, helperFails: true});
    await assert.rejects(sources.select(t.execute, 0), /did not confirm/);
    assert.equal(t.calls.filter(c => c.includes(' --switch-source ')).length, 1);
    assert.equal(sources.lastSelection().via, 'key-then-launcher'); assert.equal(sources.lastSelection().ok, false);
    t = tv({icons: true, appInFront: true, helperRc: 1});
    await assert.rejects(sources.select(t.execute, 0), /selection failed/);

    // No icon for the input: nothing else to try, as before.
    t = tv({icons: false, appInFront: true});
    await assert.rejects(sources.select(t.execute, 0), /did not confirm/);
    assert.equal(t.calls.some(c => c.includes(' --switch-source ')), false);
    assert.equal(sources.lastSelection().via, 'key'); assert.equal(sources.lastSelection().ok, false);
    console.log('PASS dashboard input switch: the launcher request when the TV key is not confirmed (app in front)');
})().catch(e => { console.error(e); process.exitCode = 1; });
