'use strict';
// #422: The Frame 2023 (LS03B, Tizen 6.5) leaves memory/system/source_type at -1 on HDMI 2-4 and in Art Mode. The input then comes
// from the text key memory/tvs/sourcetype, and only while tv-viewer is the app on screen (the text keeps the last input in Art Mode).
const assert = require('assert').strict;
const fs = require('fs'), os = require('os'), path = require('path');
const {spawnSync} = require('child_process');
const tv = require('../service/tv-state.js');
const sources = require('../service/input-sources.js');

const line = (key, type, value) => '[memory] ' + key + ' = ' + type + ': ' + value;
const frame = (number, text, front) => [line('memory/system/source_type', 'Int32', number),
    text === undefined ? null : line('memory/tvs/sourcetype', 'String', text),
    front === undefined ? null : line('memory/appfw/current_fullscreen_appid', 'String', front),
    '[system] file/private/sound/volume/Master = Int32: 9'].filter(Boolean).join('\n') + '\n';
const VIEWER = 'org.tizen.tv-viewer';

// The decoder: the text key counts only while the number holds no input and tv-viewer is in front.
for (let n = 1; n <= 4; n++) {
    const d = tv.decodeVconf(frame(-1, 'SOURCE_TYPE_HDMI' + n, VIEWER));
    assert.equal(d.source, 'HDMI' + n); assert.equal(d.sourceType, 12 + n); assert.equal(d.sourceFromText, true);
}
assert.equal(tv.decodeVconf(frame(-1, 'SOURCE_TYPE_TV', VIEWER)).source, 'TV');
assert.deepEqual(tv.decodeVconf(frame(-1, 'SOURCE_TYPE_HDMI2', 'com.samsung.tv.ambient-app')), {volume: 9, muted: null, source: null, sourceType: -1},
    'Art Mode or an app in front: the last input in the text key is not the source');
for (const [text, front, why] of [['SOURCE_TYPE_HDMI2', '', 'no app on screen'], ['SOURCE_TYPE_HDMI2', undefined, 'the app could not be read'],
    ['', VIEWER, 'an empty text key (its stock default)'], ['SOURCE_TYPE_HDMI5', VIEWER, 'a port Vetro has no number for'],
    ['SOURCE_TYPE_DISPLAY_PORT', VIEWER, 'DisplayPort: its number is not checked'], ['SOURCE_TYPE_UNDEFINED', VIEWER, 'undefined'],
    ['source_type_hdmi2', VIEWER, 'not the exact name'], ['SOURCE_TYPE_HDMI2;reboot', VIEWER, 'anything around the name'],
    [undefined, VIEWER, 'no text key']]) {
    const d = tv.decodeVconf(frame(-1, text, front));
    assert.equal(d.source, null, why); assert.equal(d.sourceType, -1, why); assert.equal(d.sourceFromText, undefined, why);
}
assert.deepEqual(tv.decodeVconf(frame(13, 'SOURCE_TYPE_HDMI2', VIEWER)), {volume: 9, muted: null, source: 'HDMI1', sourceType: 13},
    'a number that holds an input always wins (every TV where it works stays as before)');
assert.equal(tv.decodeVconf(frame(0, 'SOURCE_TYPE_HDMI3', VIEWER)).source, 'TV');

// The MQTT read: a TV found through the text key never carries the tuner's channel (a TV Plus channel in tv-viewer reads -1 too,
// and the tuner's file then holds the last antenna channel). A TV from the number keeps it.
const channel = 'TUNER|3999\nCHANNEL|{"number":21,"name":"Rai 4","tvPlus":false,"pid":3999,"at":1}\n';
(async () => {
    const viaText = await new tv.Store(async () => ({exit_code: 0, stdout: frame(-1, 'SOURCE_TYPE_TV', VIEWER) + channel})).read();
    assert.equal(viaText.source, 'TV'); assert.equal(viaText.channel, null);
    const viaNumber = await new tv.Store(async () => ({exit_code: 0, stdout: frame(0) + channel})).read();
    assert.equal(viaNumber.source, 'TV'); assert.equal(viaNumber.channel.number, 21);
    const hdmi = await new tv.Store(async () => ({exit_code: 0, stdout: frame(-1, 'SOURCE_TYPE_HDMI4', VIEWER) + channel})).read();
    assert.equal(hdmi.source, 'HDMI4'); assert.equal(hdmi.channel, null);

    // The commands in a real shell, with a stand-in buxton2ctl that logs what it was asked.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-422-'));
    try {
        const log = path.join(dir, 'asked'), fake = path.join(dir, 'buxton2ctl');
        fs.writeFileSync(fake, '#!/bin/sh\necho "$3" >> "' + log + '"\ncase "$3" in\n' +
            ' memory/system/source_type) echo "[memory] $3 = Int32: $NUMBER" ;;\n' +
            ' memory/tvs/sourcetype) echo "[memory] $3 = String: $TEXT" ;;\n' +
            ' memory/appfw/current_fullscreen_appid) echo "[memory] $3 = String: $FRONT" ;;\n' +
            ' *) exit 1 ;;\nesac\n');
        fs.chmodSync(fake, 0o755);
        const run = (command, env) => {
            try { fs.unlinkSync(log); } catch (e) { /* first run */ }
            const r = spawnSync('/bin/sh', ['-c', command], {env: Object.assign({PATH: dir + ':/usr/bin:/bin'}, env), encoding: 'utf8'});
            assert.equal(r.status, 0, r.stderr);
            return {stdout: r.stdout, asked: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []};
        };
        let r = run(tv.sourceRead(fake), {NUMBER: '14', TEXT: 'SOURCE_TYPE_HDMI2', FRONT: VIEWER});
        assert.deepEqual(r.asked, ['memory/system/source_type'], 'a number that holds an input costs one read, as before');
        assert.equal(tv.decodeVconf(r.stdout).source, 'HDMI2');
        r = run(tv.sourceRead(fake), {NUMBER: '-1', TEXT: 'SOURCE_TYPE_HDMI3', FRONT: VIEWER});
        assert.deepEqual(r.asked, ['memory/system/source_type', 'memory/tvs/sourcetype', 'memory/appfw/current_fullscreen_appid']);
        assert.equal(tv.decodeVconf(r.stdout).source, 'HDMI3');
        // The dashboard's read of the selected input (buxton2ctl from PATH, as on the TV).
        const current = 'B=1; ' + sources.readCommand().split('\n').filter(l => l.includes('memory/system/source_type')).join('\n');
        r = run(current, {NUMBER: '-1', TEXT: 'SOURCE_TYPE_HDMI2', FRONT: VIEWER});
        assert.equal(sources.parseCurrent(r.stdout), 14);
        r = run(current, {NUMBER: '-1', TEXT: 'SOURCE_TYPE_HDMI2', FRONT: 'com.samsung.tv.ambient-app'});
        assert.equal(sources.parseCurrent(r.stdout), -1, 'Art Mode stays "no input", as before');
        r = run(current, {NUMBER: '16'});
        assert.equal(sources.parseCurrent(r.stdout), 16);
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }

    // Choosing HDMI 2 on such a TV from the dashboard: the switch is confirmed by the text key once tv-viewer shows it, where
    // the number alone stays -1 and the dashboard said "The display did not confirm the selected input".
    function frameTv(front) {
        let shown = 13;
        const cache = 'CACHE|' + Buffer.from(JSON.stringify({TV: {SourceType: 0}, HDMI1: {SourceType: 13}, HDMI2: {SourceType: 14}})).toString('base64');
        const state = () => shown === 13 ? frame(13) : frame(-1, 'SOURCE_TYPE_HDMI' + (shown - 12), front);
        return async command => {
            if (command.includes('.sourceCache')) return {exit_code: 0, stdout: cache + '\n' + state()};
            if (command.includes('echo ICON_')) return {exit_code: 0, stdout: ''};
            if (command.includes('get memory memory/system/source_type')) return {exit_code: 0, stdout: state()};
            const key = /input_keyevent XF86DiscretHDMI([1-4])/.exec(command);
            if (key) { shown = 12 + +key[1]; return {exit_code: 0, stdout: ''}; }
            throw Error('Unexpected command: ' + command);
        };
    }
    const done = await sources.select(frameTv(VIEWER), 14);
    assert.equal(done.ok, true); assert.equal(done.currentSourceType, 14); assert.equal(done.previousSourceType, 13);
    await assert.rejects(sources.select(frameTv('com.samsung.tv.ambient-app'), 14), /did not confirm/, 'no confirmation from a stale text key');
    console.log('PASS #422: the input from the text key, only while tv-viewer is in front; MQTT, dashboard and switch confirmation');
})().catch(e => { console.error(e); process.exitCode = 1; });
