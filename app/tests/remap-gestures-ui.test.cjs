'use strict';
// Good test: caught a conflict warning worked out from the wrong list of rules (December 2026).
// The Remapper page and Double press / Hold: the Press choice shows only for the app keys, a save adds or replaces that one gesture and
// keeps the others, the list names each gesture right after its key's Single press and says where a press waits, and deleting a
// Single press that gestures need asks first and takes them along.
const assert = require('assert').strict, vm = require('vm');
const remap = require('../service/remap.js'), gestures = require('../service/remap-gestures.js');
const html = require('../service/dashboard.js')();

// one source: the page carries the service's own list and times
assert.ok(html.includes('var PRESS=' + JSON.stringify(gestures.client())));
assert.match(html, /<label class="field" id="pressField" hidden><span>Press<\/span><select id="rulePress"><option value="physical">Single press<\/option><option value="double">Double press<\/option><option value="hold">Hold<\/option><\/select><\/label>/);

const nodes = {}, el = id => nodes[id] || (nodes[id] = {value: '', hidden: true, textContent: '', innerHTML: '', disabled: false, dataset: {}, focus() {}, setAttribute() {}});
let rules = [], posts = 0, said = [], confirms = [], answer = true;
const sandbox = {document: {getElementById: el, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}}, console,
    confirm: m => { confirms.push(m); return answer; }, setTimeout() { return 1; }, clearTimeout() {}, setInterval() {},
    fetch: async (url, opts) => { const body = opts && opts.body ? JSON.parse(opts.body) : null; let data = {};
        if (url === '/remap' && body) { posts++; try { rules = remap.validateRules(body.rules); data = {ok: true, persisted: true, rules}; } catch (e) { return {ok: false, status: 400, json: async () => ({error: e.message})}; } }
        else if (url === '/remap') data = {rules, reserved: []};
        else if (url.startsWith('/apps')) data = {apps: [{appId: 'app.single', name: 'Single'}, {appId: 'app.double', name: 'Double'}, {appId: 'app.hold', name: 'Hold'}], summary: {total: 3}};
        else if (url === '/input') data = {devices: [], status: {events: []}};
        else if (url.startsWith('/monitor')) data = {ts: Date.now(), memory: {}, cpu: {cores: []}, processes: [], network: []};
        return {ok: true, json: async () => data}; }};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], sandbox);
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
const plain = list => JSON.parse(JSON.stringify(list));
async function save(code, press, appId) {
    el('inputCode').value = code; el('inputCode').oninput.call(el('inputCode'));
    if (press) { el('rulePress').value = press; el('rulePress').onchange.call(el('rulePress')); }
    el('ruleAction').value = 'launch'; el('ruleAction').onchange.call(el('ruleAction'));
    el('targetApp').value = appId; el('ruleWhen').value = '';
    await el('saveRule').onclick.call(el('saveRule')); await tick();
}
(async () => {
    await tick();
    const origSay = sandbox.say; sandbox.say = m => { said.push(m); origSay(m); };

    // not an app key: no choice, a Single press as always
    el('inputCode').value = '164'; el('inputCode').oninput.call(el('inputCode'));
    assert.equal(el('pressField').hidden, true, 'Play/Pause: no Press choice');
    el('inputCode').value = '102'; el('inputCode').oninput.call(el('inputCode'));
    assert.equal(el('pressField').hidden, true, 'Home: no Press choice');
    // an app key: the choice shows, and asks for the Single press first
    el('inputCode').value = '226'; el('inputCode').oninput.call(el('inputCode'));
    assert.equal(el('pressField').hidden, false);
    el('rulePress').value = 'double'; el('rulePress').onchange.call(el('rulePress'));
    assert.equal(el('pressNote').hidden, false);
    assert.match(el('pressNote').textContent, /Press Netflix twice quickly.*0\.35 s.*Save a Single press shortcut on this key first/);
    await save('226', 'double', 'app.double');
    assert.equal(posts, 0, 'refused before anything is sent'); assert.match(said.pop(), /Single press shortcut on key 226 first/);

    // the Single press, then the Double press and the Hold: each save keeps the others
    await save('226', 'physical', 'app.single');
    await save('226', 'double', 'app.double');
    await save('226', 'hold', 'app.hold');
    assert.equal(posts, 3);
    assert.deepEqual(plain(rules).map(r => [r.id, r.trigger.type, r.actions[0].appId]),
        [['physical_226', 'physical', 'app.single'], ['double_226', 'double', 'app.double'], ['hold_226', 'hold', 'app.hold']]);
    // replacing the Double press changes only it; saving the Single press again keeps both gestures
    await save('226', 'double', 'app.hold');
    await save('226', 'physical', 'app.double');
    assert.deepEqual(plain(rules).map(r => [r.id, r.actions[0].appId]).sort(), [['double_226', 'app.hold'], ['hold_226', 'app.hold'], ['physical_226', 'app.double']]);
    // after a gesture is saved the choice is back on Single press
    assert.equal(el('rulePress').value, 'physical');
    // Do nothing is for a Single press only: switched off in the list, and refused if it is chosen anyway
    el('ruleAction').value = 'none'; el('ruleAction').onchange.call(el('ruleAction'));
    el('rulePress').value = 'hold'; el('rulePress').onchange.call(el('rulePress'));
    assert.equal(el('ruleActionNone').disabled, true); assert.equal(el('ruleAction').value, 'launch', 'moved off Do nothing');
    el('rulePress').value = 'physical'; el('rulePress').onchange.call(el('rulePress'));
    assert.equal(el('ruleActionNone').disabled, false);
    el('rulePress').value = 'hold'; el('ruleAction').value = 'none';
    await el('saveRule').onclick.call(el('saveRule')); await tick();
    assert.match(said.pop(), /Do nothing is only for a Single press/);
    assert.equal(posts, 5);
    // another key starts from Single press
    el('rulePress').value = 'double'; el('inputCode').value = '529'; el('inputCode').oninput.call(el('inputCode'));
    assert.equal(el('rulePress').value, 'physical');

    // the list: gestures right after their Single press, named; the wait shown on the Single press
    sandbox.showRules();
    const list = el('rules').innerHTML;
    assert.match(list, /Key <code>226<\/code> · Single press → .*Waits 0\.35 s for a second press/);
    assert.doesNotMatch(list, /Runs when you let go/);
    assert.ok(list.indexOf('Single press') < list.indexOf('Double press') && list.indexOf('Double press') < list.indexOf(' · Hold'));
    assert.match(list, /aria-label="Delete shortcut: Double press of key 226"/);
    // a key without gestures has no Press words and no wait
    await save('529', 'physical', 'app.single');
    sandbox.showRules();
    assert.match(el('rules').innerHTML, /Key <code>529<\/code> → /);
    // the note on a Single press of a key with a Double press
    el('inputCode').value = '226'; el('inputCode').oninput.call(el('inputCode')); el('rulePress').value = 'physical'; el('rulePress').onchange.call(el('rulePress'));
    assert.match(el('pressNote').textContent, /has a Double press, so its single press runs 0\.35 s after you let go/);
    el('rulePress').value = 'hold'; el('rulePress').onchange.call(el('rulePress'));
    assert.doesNotMatch(el('pressNote').textContent, /runs when you let go/);
    el('inputCode').value = '529'; el('inputCode').oninput.call(el('inputCode'));
    assert.equal(el('pressNote').hidden, true, 'no note where nothing waits');

    // deleting a gesture deletes only it
    const del = id => { const target = {dataset: {delete: id}, textContent: '', disabled: false}; return el('rules').onclick({target}); };
    answer = false;
    const beforeCancel = posts;
    await del('physical_226'); await tick();
    assert.equal(posts, beforeCancel);
    assert.match(confirms.pop(), /Key 226 also has a Double press and a Hold\./);
    await del('hold_226'); await tick();
    assert.deepEqual(plain(rules).map(r => r.id).sort(), ['double_226', 'physical_226', 'physical_529']);
    // deleting the Single press asks first; no: nothing is sent
    answer = false; const before = posts;
    await del('physical_226'); await tick();
    assert.equal(posts, before); assert.match(confirms.pop(), /Key 226 also has a Double press\. It works only with the Single press, so it is deleted too\. Delete both\?/);
    // yes: both go, and the other key's shortcut stays
    answer = true;
    await del('physical_226'); await tick();
    assert.deepEqual(plain(rules).map(r => r.id), ['physical_529']);
    // a plain shortcut is deleted without a question, as before
    const asked = confirms.length; await del('physical_529'); await tick();
    assert.equal(confirms.length, asked); assert.deepEqual(plain(rules), []);
    console.log('PASS remapper gestures page: choice on app keys only, Single press first, saves keep the other gestures, list and waits, delete asks and takes them along');
})().catch(e => { console.error(e); process.exitCode = 1; });
