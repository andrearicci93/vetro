'use strict';
// The Remapper's "Send key": a remote key can press another one (HDMI 1, Play/Pause...), not only open an app. Every key it offers
// is one the service can send; the saved rule carries a key action; the shortcut list names the key.
const assert = require('assert').strict, vm = require('vm');
const control = require('../service/control.js'), remap = require('../service/remap.js'), kr = require('../service/key-routing.js');
const html = require('../service/dashboard.js')();

// The list, on the page and in the service.
const offered = /<select id="targetKey">(.*?)<\/select>/.exec(html)[1].match(/KEY_[A-Z0-9]+/g);
['KEY_HDMI1', 'KEY_HDMI4', 'KEY_DISPLAYPORT', 'KEY_POWER', 'KEY_TV', 'KEY_PLAYPAUSE', 'KEY_PLAY', 'KEY_PAUSE', 'KEY_STOP', 'KEY_REWIND', 'KEY_FF', 'KEY_HOME', 'KEY_RETURN']
    .forEach(k => assert.ok(offered.includes(k), k + ' is offered'));
offered.forEach(k => assert.ok(control.injectCommand(control.nativeKey(k)), k + ' is a key the service can send'));
assert.equal(control.injectCommand(control.nativeKey('KEY_POWER')), '/usr/bin/input_keyevent XF86PowerOff', 'Power is the remote\'s power key');
assert.match(control.injectCommand(control.nativeKey('KEY_DISPLAYPORT')), /^\/usr\/bin\/app_launcher -s org\.tizen\.tv-viewer change_source 33 sourceType 33 /, 'DisplayPort is asked of tv-viewer, as the launcher does (#303)');
assert.equal(control.nativeKey('KEY_PLAYPAUSE'), 'XF86PlayBack', 'Play/Pause is the remote\'s own toggle key (code 244)');
assert.equal(control.nativeKey('KEY_FF'), 'XF86AudioForward');
const settings = control.nativeKey('KEY_QUICKSETTINGS');
assert.equal(settings, 'XF86SysMenu');
assert.match(kr.keyCommand(settings, control.injectCommand(settings)), /echo 'hide'.*; fi; \/usr\/bin\/input_keyevent XF86SysMenu$/, 'Settings dismisses the tuner before opening the TV menu');
assert.ok(html.split('id="settingsKeys"')[1].split('</section>')[0].includes(`<button onclick="k('XF86SysMenu')">Settings</button>`));
// #390 by sSpeaker: the colour keys, e.g. for a box on an HDMI input that gets them over HDMI-CEC.
['KEY_RED', 'KEY_GREEN', 'KEY_YELLOW', 'KEY_BLUE'].forEach(k => assert.ok(offered.includes(k), k + ' is offered'));
assert.equal(control.injectCommand(control.nativeKey('KEY_RED')), '/usr/bin/input_keyevent XF86Red', 'red is the 123 pad\'s A key; on an HDMI input the TV passes it on over HDMI-CEC');
assert.equal(control.nativeKey('KEY_CYAN'), 'XF86Blue', 'Samsung\'s own name for the blue key (its network remote API) is KEY_CYAN');
assert.ok(kr.keyCommand(control.nativeKey('KEY_YELLOW'), control.injectCommand('XF86Yellow')).includes("sleep 0.3; fi; /usr/bin/input_keyevent XF86Yellow"), 'a colour key sent by a rule steps the tuner aside first (#372)');
assert.ok(kr.keyCommand('XF86PlayBack', control.injectCommand('XF86PlayBack')).includes("echo 'key 244' >&3"), 'with Vetro TV Tuner on screen, Play/Pause goes to it as the remote\'s key');
const mqttKeys = /<select id="mqttKey">(.*?)<\/select>/.exec(html)[1].match(/KEY_[A-Z0-9]+/g);
assert.deepEqual(mqttKeys, offered, 'the Home Assistant rule editor offers the same keys');

// The page: read the display's inputs, choose "Send key", pick USB-C, save.
const nodes = {}, el = id => nodes[id] || (nodes[id] = {value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, focus() {}, setAttribute() {}});
let saved = null, rules = [];
const sandbox = {document: {getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}}, console, confirm: () => true,
    setTimeout() { return 1; }, clearTimeout() {}, setInterval() {},
    fetch: async (url, opts) => { const body = opts && opts.body ? JSON.parse(opts.body) : null; let data = {};
        if (url === '/remap' && body) { saved = body.rules; rules = remap.validateRules(body.rules); data = {ok: true, rules}; }
        else if (url === '/remap') data = {rules, reserved: []};
        else if (url === '/inputs') data = {items:[{sourceType:13,key:'KEY_INPUT_13',label:'HDMI'},{sourceType:33,key:'KEY_INPUT_33',label:'DisplayPort'},{sourceType:41,key:'KEY_INPUT_41',label:'USB-C'}],currentSourceType:33};
        else if (url.startsWith('/apps')) data = {apps: [], summary: {total: 0}};
        else if (url === '/input') data = {devices: [], status: {events: []}};
        else if (url.startsWith('/monitor')) data = {ts: Date.now(), memory: {}, cpu: {cores: []}, processes: [], network: []};
        return {ok: true, json: async () => data}; }};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const tick = () => new Promise(r => setImmediate(r));
(async () => {
    for (let i = 0; i < 4; i++) await tick();
    await sandbox.loadInputChoices();
    assert.match(el('targetKey').innerHTML, /KEY_INPUT_41/);
    assert.doesNotMatch(el('targetKey').innerHTML, /KEY_HDMI[2-4]/);
    el('ruleAction').value = 'key'; el('ruleAction').onchange.call(el('ruleAction'));
    assert.equal(el('targetKeyField').hidden, false, 'Send key shows the key list');
    assert.equal(el('targetAppField').hidden, true, 'and hides the app list');
    el('inputCode').value = '1056'; el('targetKey').value = 'KEY_INPUT_41';
    await el('saveRule').onclick.call(el('saveRule'));
    assert.equal(saved, null, 'a code past 767 is refused before anything is sent');
    el('inputCode').value = '615';
    await el('saveRule').onclick.call(el('saveRule'));
    for (let i = 0; i < 4; i++) await tick();
    assert.deepEqual(saved, [{id: 'physical_615', enabled: true, trigger: {type: 'physical', value: '615'}, actions: [{type: 'key', key: 'KEY_INPUT_41'}]}]);
    assert.deepEqual(remap.resolve(remap.validateRules(saved), 'physical', '615'), [{type: 'key', key: 'KEY_INPUT_41'}], 'the service accepts it as it is');
    sandbox.showRules();
    assert.match(el('rules').innerHTML, /Key <code>615<\/code> → USB-C input/, 'the list names the selected input');
    assert.match(el('targetKey').innerHTML, /KEY_QUICKSETTINGS">Settings</);
    el('targetKey').value = 'KEY_QUICKSETTINGS';
    await el('saveRule').onclick.call(el('saveRule'));
    for (let i = 0; i < 4; i++) await tick();
    assert.deepEqual(remap.resolve(rules, 'physical', '615'), [{type: 'key', key: 'KEY_QUICKSETTINGS'}]);
    sandbox.showRules();
    assert.match(el('rules').innerHTML, /Key <code>615<\/code> → Settings/);
    // "Turn off screen" needs no target: the note replaces both lists, and the saved rule is a bare screenoff action.
    el('ruleAction').value = 'screenoff'; el('ruleAction').onchange.call(el('ruleAction'));
    assert.equal(el('targetKeyField').hidden, true); assert.equal(el('targetAppField').hidden, true); assert.equal(el('screenOffNote').hidden, false);
    el('inputCode').value = '116'; el('targetKey').value = ''; el('targetApp').value = '';
    await el('saveRule').onclick.call(el('saveRule'));
    for (let i = 0; i < 4; i++) await tick();
    assert.deepEqual(saved.find(r => r.id === 'physical_116'), {id: 'physical_116', enabled: true, trigger: {type: 'physical', value: '116'}, actions: [{type: 'screenoff'}]});
    assert.deepEqual(remap.resolve(remap.validateRules(saved), 'physical', '116'), [{type: 'screenoff'}], 'the service accepts it as it is');
    sandbox.showRules();
    assert.match(el('rules').innerHTML, /Key <code>116<\/code> → Turn off screen/, 'the list names it');
    // "Do nothing" switches the key off: no target, no condition, a bare none action that resolves to nothing to run.
    el('ruleWhen').value = 'on';
    el('ruleAction').value = 'none'; el('ruleAction').onchange.call(el('ruleAction'));
    assert.equal(el('targetKeyField').hidden, true); assert.equal(el('targetAppField').hidden, true);
    assert.equal(el('blockNote').hidden, false); assert.equal(el('ruleWhenField').hidden, true); assert.equal(el('ruleWhen').value, '', 'the condition is cleared');
    el('inputCode').value = '226';
    await el('saveRule').onclick.call(el('saveRule'));
    for (let i = 0; i < 4; i++) await tick();
    assert.deepEqual(saved.find(r => r.id === 'physical_226'), {id: 'physical_226', enabled: true, trigger: {type: 'physical', value: '226'}, actions: [{type: 'none'}]});
    assert.deepEqual(remap.resolve(remap.validateRules(saved), 'physical', '226'), [], 'the service accepts it and runs nothing');
    sandbox.showRules();
    assert.match(el('rules').innerHTML, /Key <code>226<\/code> → Nothing \(key off\)/, 'the list names it');
    el('ruleAction').value = 'launch'; el('ruleAction').onchange.call(el('ruleAction'));
    assert.equal(el('targetAppField').hidden, false, 'Open app brings the app list back');
    console.log('PASS remapper send key: offered keys are sendable, the rule carries a key action, the list names it');
})().catch(e => { console.error(e); process.exitCode = 1; });
