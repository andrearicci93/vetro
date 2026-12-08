'use strict';
// Close apps at boot (boot-cleanup.js): the real module against a fake TV that answers the read with what runs and
// confirms every close. Nothing here was tried on a TV.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path');
const {BootCleanup, chooseTargets} = require('../service/boot-cleanup.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-boot-cleanup-'));
const STATE = path.join(dir, 'state.json');
const NETFLIX = 'org.tizen.netflix-app';

// The fake TV: the read answers with readOut, the close script confirms every app it was asked about.
let readOut = '', calls = 0, closeBatches = [];
const execute = function (command) {
    calls++;
    const m = /^echo (.+) \| base64 -d \| sh$/.exec(command);
    assert.ok(m, 'the command is base64-wrapped');
    const script = Buffer.from(m[1], 'base64').toString('utf8');
    if (script.indexOf('current_fullscreen_appid') >= 0) return Promise.resolve({exit_code: 0, stdout: readOut});
    if (script.indexOf('app_launcher -t') >= 0) {
        const ids = [], re = /app_launcher -t ([A-Za-z0-9_.-]+)/g;
        let mm;
        while ((mm = re.exec(script)) !== null) ids.push(mm[1]);
        closeBatches.push(ids);
        return Promise.resolve({exit_code: 0, stdout: ids.map(function (id) { return 'CLOSED|' + id; }).join('\n') + '\n'});
    }
    throw new Error('unexpected script: ' + script.slice(0, 60));
};

const fresh = function (bootId) {
    return new BootCleanup(execute, {
        file: STATE,
        bootId: bootId || function () { return 'boot1'; },
        sleep: function () { return Promise.resolve(); },
        choices: function () { return [{appId: NETFLIX, name: 'Netflix'}, {appId: 'com.samsung.tv.prime', name: 'Prime Video'}]; }
    });
};
const saved = function () { return JSON.parse(fs.readFileSync(STATE, 'utf8')); };
const reset = function () { calls = 0; closeBatches = []; };
const bg = function (id, pid) { return {id: id, pid: pid, adj: 600, cg: true}; };
const st = function (over) { return Object.assign({fg: null, background: [], audioPids: [], playing: []}, over || {}); };

(async () => {
    try {
        // chooseTargets: only a chosen app that runs in the background, is not on screen, plays nothing and is not the TV's own.
        assert.deepEqual(chooseTargets(st({background: [bg(NETFLIX, 1)]}), [NETFLIX]), [{id: NETFLIX, pid: 1}], 'a chosen background app is a target');
        assert.deepEqual(chooseTargets(st({fg: NETFLIX, background: [bg(NETFLIX, 1)]}), [NETFLIX]), [], 'the app on screen is not touched');
        assert.deepEqual(chooseTargets(st({background: [bg('org.tizen.tv-viewer', 2)]}), ['org.tizen.tv-viewer']), [], 'the TV own apps are not touched');
        assert.deepEqual(chooseTargets(st({background: [bg('com.samsung.tv.prime', 3)], audioPids: [3]}), ['com.samsung.tv.prime']), [], 'an app playing sound is not touched');
        assert.deepEqual(chooseTargets(st({background: [bg('com.samsung.tv.youtube', 4)], playing: ['com.samsung.tv.youtube']}), ['com.samsung.tv.youtube']), [], 'an app reporting playback is not touched');
        assert.deepEqual(chooseTargets(st({background: [bg('com.samsung.tv.amazon', 5)]}), [NETFLIX]), [], 'an app that was not chosen is not touched');

        // An empty list: the boot pass and the cleanup do nothing.
        reset();
        let b = fresh();
        assert.deepEqual(await b.boot(), [], 'empty list: no pass');
        assert.equal(calls, 0, 'empty list: no TV call');

        // The cleanup ends the chosen app that runs.
        reset();
        readOut = 'FG|com.samsung.tv.home.media\nBG|' + NETFLIX + '|1234|600|1\n';
        b = fresh();
        b.save({apps: [NETFLIX]});
        assert.deepEqual(await b.cleanup(), [NETFLIX], 'the running chosen app is closed');
        assert.deepEqual(closeBatches, [[NETFLIX]], 'the close script asked for the chosen app');

        // The app on screen stays, even when it is chosen.
        reset();
        readOut = 'FG|' + NETFLIX + '\nBG|' + NETFLIX + '|1234|600|1\n';
        b = fresh();
        b.save({apps: [NETFLIX]});
        assert.deepEqual(await b.cleanup(), [], 'the app on screen is left alone');
        assert.equal(closeBatches.length, 0, 'no close for the app on screen');

        // The boot pass runs once per boot and remembers the boot it ran in.
        reset();
        readOut = 'FG|com.samsung.tv.home.media\n';   // nothing of the list runs
        fs.rmSync(STATE, {force: true});
        b = fresh(function () { return 'bootA'; });
        b.save({apps: [NETFLIX]});
        calls = 0;
        await b.boot();
        assert.ok(calls > 0, 'the pass looked at the TV');
        assert.equal(saved().lastBoot, 'bootA', 'the boot is remembered');
        calls = 0;
        await b.boot();
        assert.equal(calls, 0, 'the same boot does not run again');
        b = fresh(function () { return 'bootB'; });   // a new boot runs it again
        calls = 0;
        await b.boot();
        assert.ok(calls > 0, 'a new boot runs the pass again');

        // Setting the list saves it, closes the chosen apps right away and answers with the list and the choices.
        reset();
        readOut = 'FG|com.samsung.tv.home.media\nBG|' + NETFLIX + '|1234|600|1\n';
        fs.rmSync(STATE, {force: true});
        b = fresh();
        const r = await b.setApps([NETFLIX, 'com.samsung.tv.prime', NETFLIX]);
        assert.deepEqual(saved().apps, [NETFLIX, 'com.samsung.tv.prime'], 'duplicates are dropped, the list is saved');
        assert.deepEqual(r.apps, [NETFLIX, 'com.samsung.tv.prime']);
        assert.deepEqual(r.choices.map(function (c) { return c.appId; }), [NETFLIX, 'com.samsung.tv.prime']);
        assert.deepEqual(closeBatches, [[NETFLIX]], 'only the running chosen app was closed right away');

        // A bad list is refused and leaves the saved one alone.
        await assert.rejects(b.setApps('nope'), /Invalid app list/);
        await assert.rejects(b.setApps(['bad id!']), /Invalid app list/);
        assert.deepEqual(saved().apps, [NETFLIX, 'com.samsung.tv.prime'], 'the saved list is untouched by a refused change');

        // A missing or broken state file is an empty list; invalid entries are filtered out.
        fs.writeFileSync(STATE, '{"apps": ["' + NETFLIX + '", "bad id", 42], "lastBoot": "x"}');
        b = fresh();
        assert.deepEqual(b.load().apps, [NETFLIX], 'invalid entries are filtered');
        fs.writeFileSync(STATE, 'not json');
        assert.deepEqual(b.load().apps, [], 'a broken file is an empty list');

        // The TV does not answer: the pass looks, closes nothing and does not throw.
        const downExecute = function () { return Promise.reject(new Error('The TV agent is not connected')); };
        const bd = new BootCleanup(downExecute, {file: STATE, bootId: function () { return 'bootC'; }, sleep: function () { return Promise.resolve(); }});
        bd.save({apps: [NETFLIX]});
        assert.deepEqual(await bd.cleanup(), [], 'a TV that does not answer closes nothing');
        assert.deepEqual(await bd.boot(), [], 'the boot pass does not throw when the TV is down');

        console.log('PASS boot cleanup: choice, once-per-boot pass, list handling and state, all against a fake TV');
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
})().catch(e => { console.error(e); process.exit(1); });