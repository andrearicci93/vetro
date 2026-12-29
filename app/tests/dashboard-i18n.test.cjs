'use strict';
// Dashboard translations (#409): language choice, English fallback, and no stale or misspelt keys.
const assert = require('assert').strict, vm = require('vm');
const html = require('../service/dashboard.js')();
const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
const start = script.indexOf('var I18N='), end = script.indexOf("if(LANG!=='en'");
assert.ok(start >= 0 && end > start, 'the language block is at the top of the page script');
const block = script.slice(start, end);

function load(opts) {
  const store = Object.assign({}, opts.saved ? {'vetro.lang': opts.saved} : {});
  const sandbox = {
    location: {search: opts.search || ''},
    navigator: {language: opts.lang || 'en-GB'},
    localStorage: {getItem: k => store[k] == null ? null : store[k], setItem: (k, v) => { store[k] = String(v); }},
  };
  vm.runInNewContext(block + ';this.LANG=LANG;this.t=t;this.I18N=I18N;', sandbox);
  return Object.assign(sandbox, {store});
}

// The browser's language picks Spanish; anything unknown stays English.
assert.equal(load({lang: 'es-ES'}).LANG, 'es');
assert.equal(load({lang: 'es-419'}).LANG, 'es');
assert.equal(load({lang: 'en-US'}).LANG, 'en');
assert.equal(load({lang: 'fr-FR'}).LANG, 'en', 'a language without a dictionary falls back to English');
// ?lang= wins and is remembered; an unknown ?lang= is ignored.
let s = load({lang: 'en-GB', search: '?lang=es'});
assert.equal(s.LANG, 'es'); assert.equal(s.store['vetro.lang'], 'es');
assert.equal(load({lang: 'es-ES', search: '?lang=en'}).LANG, 'en', 'English can be forced on a Spanish browser');
assert.equal(load({lang: 'es-ES', saved: 'en'}).LANG, 'en', 'the remembered choice wins over the browser');
assert.equal(load({lang: 'en-GB', search: '?lang=xx'}).LANG, 'en');

// t(): known strings are translated, unknown strings come back unchanged, English is untouched.
s = load({lang: 'es-ES'});
assert.equal(s.t('Quick settings'), 'Ajustes rápidos');
assert.equal(s.t('Not translated yet'), 'Not translated yet');
assert.equal(s.t('constructor'), 'constructor', 'object prototype names are not translations');
assert.equal(load({lang: 'en-GB'}).t('Quick settings'), 'Quick settings');

// Every key is English text the page really shows (a renamed string must update its translation), and no value is empty.
for (const [lang, dict] of Object.entries(s.I18N)) {
  for (const [en, tr] of Object.entries(dict)) {
    assert.ok(html.includes(en), lang + ': "' + en + '" is not on the page any more');
    assert.ok(typeof tr === 'string' && tr.trim() && tr !== en, lang + ': "' + en + '" has no translation');
  }
}
// The page titles go through t(), and the frame of the page is translated once the DOM is there.
assert.match(script, /Object\.keys\(titles\)\.forEach\(function\(k\)\{titles\[k\]=titles\[k\]\.map\(t\)\}\)/);
assert.match(script, /\['sidebar','pageTitle','pageSubtitle','quickTabs'\]\.forEach\(function\(id\)\{translateStatic/);
assert.ok(!/pageTitle'\)\.textContent=[^;]*'[A-Z][a-z]/.test(script), 'no page title is written as a fixed English literal');
assert.match(html, /<html lang="en">/, 'the page is served in English; the script switches lang');

// The language picker sits at the foot of the side menu and offers English plus every dictionary, each named in its own language.
const picker = /<footer><div class="lang-row"><span id="langLabel">Language<\/span><div class="segmented lang-pick" id="langPick" role="group" aria-labelledby="langLabel">([\s\S]*?)<\/div><\/div><span id="appVersion"><\/span><\/footer>/.exec(html);
assert.ok(picker, 'the picker is a labelled button group in the side menu footer, above the version');
const offered = [...picker[1].matchAll(/<button type="button" data-lang="(\w+)" lang="\1" title="[^"]+" aria-pressed="false">([A-Z]{2})<\/button>/g)];
assert.deepEqual(offered.map(m => m[1]).sort(), ['en'].concat(Object.keys(s.I18N), require('../service/i18n.js').EXTERNAL).sort(), 'one button per language, no more, no less');
assert.ok(offered.every(m => m[2] === m[1].toUpperCase()), 'each button shows its language code');
// The language in use is pressed; another button reloads the page with ?lang= (which remembers it); the pressed one does nothing.
function button(code) { const a = {'data-lang': code}; return {getAttribute: k => a[k], setAttribute(k, v) { a[k] = v; }, attrs: a}; }
const buttons = [button('en'), button('es')], loc = {search: ''};
vm.runInNewContext(block, {location: loc, navigator: {language: 'es-ES'}, localStorage: {getItem: () => null, setItem() {}},
  document: {getElementById: id => id === 'langPick' ? {querySelectorAll: () => buttons} : null}});
assert.deepEqual(buttons.map(b => b.attrs['aria-pressed']), ['false', 'true']);
buttons[1].onclick(); assert.equal(loc.search, '', 'the language in use does not reload the page');
buttons[0].onclick(); assert.equal(loc.search, '?lang=en');
console.log('PASS dashboard i18n: browser language, ?lang= override remembered, English fallback, keys match the page');
