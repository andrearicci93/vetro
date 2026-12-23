'use strict';
// The page translations with a file of their own (service/i18n.js, i18n-xx.js) and the texts on the TV (res/lang-xx.tsv), #409.
const assert = require('assert').strict, fs = require('fs'), path = require('path'), os = require('os');
const root = path.join(__dirname, '..', '..'), service = path.join(__dirname, '..', 'service');
const i18n = require('../service/i18n.js');

// Which language: ?lang= first (and remembered), then the remembered one, then the browser's; an unknown one is English.
function win(search, language, saved) {
  const store = saved ? {'vetro.lang': saved} : {};
  return {store, location: {search}, navigator: {language}, localStorage: {getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; }}};
}
const known = ['en', 'cs', 'es'];
assert.equal(i18n.chosen(win('', 'cs-CZ'), known), 'cs');
assert.equal(i18n.chosen(win('', 'cs-CZ', 'en'), known), 'en');
assert.equal(i18n.chosen(win('', 'fr-FR'), known), 'en');
const w = win('?lang=cs', 'en-GB'); assert.equal(i18n.chosen(w, known), 'cs'); assert.equal(w.store['vetro.lang'], 'cs');
assert.equal(i18n.chosen(win('?lang=xx', 'en-GB'), known), 'en');

// The lookup itself, with a dictionary of its own.
const tr = i18n.translator({'Off': 'Vypnuto', '{0} apps': '{0} aplikace^{0} aplikací', '{0} item': '{0} položka', 'Installed: Vetro {0}': 'Nainstalováno: Vetro {0}',
  'Nothing was changed.': 'Nic se nezměnilo.', 'Could not read {0}.': 'Nejde přečíst: {0}.', 'the list': 'seznam', '{0}: partly done': '{0}: jen část', 'Open {0}': 'Otevřít {0}', 'Open': 'Otevřít', 'Open ': 'Otevři '});
assert.equal(tr('Off'), 'Vypnuto');
assert.equal(tr('  Off\n'), '  Vypnuto\n', 'the space around a text stays');
assert.equal(tr('3 apps'), '3 aplikace'); assert.equal(tr('5 apps'), '5 aplikací'); assert.equal(tr('Hidden apps'), 'Hidden apps', 'a count takes a number');
assert.equal(tr('Installed: Vetro 0.7.6'), 'Nainstalováno: Vetro 0.7.6');
assert.equal(tr('Could not read the list. Nothing was changed.'), 'Nejde přečíst: seznam. Nic se nezměnilo.', 'by sentence, and a value that is a text itself');
assert.equal(tr('Off · 5 apps · Netflix'), 'Vypnuto · 5 aplikací · Netflix', 'part by part');
assert.equal(tr('Off · '), 'Vypnuto · ', 'a separator at the end');
assert.equal(tr('Open'), 'Otevřít'); assert.equal(tr('Open '), 'Otevři ', 'a text with markup after it');
assert.equal(tr('Open Plex'), 'Otevřít Plex'); assert.equal(tr('Open at wake on'), 'Open at wake on', 'never half translated');
assert.equal(tr('Not translated yet'), 'Not translated yet'); assert.equal(tr('constructor'), 'constructor');

const holders = s => (s.match(/\{\d+\}/g) || []).filter((x, i, a) => a.indexOf(x) === i).sort().join();
for (const lang of i18n.EXTERNAL) {
  const file = require('../service/i18n-' + lang + '.js'), known = file.texts;
  assert.equal(file.lang, lang);
  for (const [en, own] of Object.entries(known)) {
    assert.ok(own.trim() && own !== en, lang + ': "' + en + '" has no translation');
    own.split('^').forEach(form => assert.equal(holders(form), holders(en), lang + ': values of "' + en + '"'));
    assert.ok(own.split('^').length <= 3, lang + ': "' + en + '"');
    assert.ok(!/[<>]/.test(own.replace(/<[a-z]+>/g, '')) || /[<>]/.test(en), lang + ': no markup in "' + en + '"');
  }
}

// The TV: every text the launcher and the tuner ask Lang for is in each language file, with the same values.
const {LANGUAGES, CHOICES, TvLanguage} = require('../service/tv-language.js');
const sources = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.cs') ? [fs.readFileSync(path.join(dir, e.name), 'utf8')] : []);
for (const part of ['dock', 'tuner']) {
  const code = sources(path.join(root, part, 'src')).join('\n');
  const asked = [...code.matchAll(/Lang\.(?:T|F|Date)\("((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  assert.ok(asked.length > 15, part + ' asks for texts');
  for (const lang of LANGUAGES.filter(l => l !== 'en')) {
    const texts = new Map(fs.readFileSync(path.join(root, part, 'res', 'lang-' + lang + '.tsv'), 'utf8').split('\n').filter(l => l && l[0] !== '#').map(l => {
      assert.equal(l.split('\t').length, 2, part + ' ' + lang + ': one tab in "' + l + '"'); return l.split('\t');
    }));
    asked.forEach(text => assert.ok(texts.has(text), part + ' ' + lang + ': "' + text + '" is missing'));
    texts.forEach((own, en) => assert.equal(holders(own.replace(/:0+\}/g, '}')), holders(en.replace(/:0+\}/g, '}')), part + ' ' + lang + ': values of "' + en + '"'));
  }
}

// The TV's language setting and the start argument made from it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-lang-')), language = new TvLanguage({file: path.join(tmp, 'language')});
assert.deepEqual(CHOICES, ['auto'].concat(LANGUAGES));
assert.equal(language.read(), 'auto'); assert.match(language.arg(), /^ --lang "\$\(vconftool get db\/menu_widget\/language /);
language.write('cs'); assert.equal(language.read(), 'cs'); assert.equal(language.arg(), ' --lang cs');
assert.throws(() => language.write('cs; reboot'), /Invalid value/);
fs.writeFileSync(path.join(tmp, 'language'), '$(reboot)'); assert.equal(language.read(), 'auto', 'only a known language is used');
// The argument as the TV's sh reads it, with a stand-in for vconftool.
const sh = (value, status) => require('child_process').execFileSync('sh', ['-c', "vconftool() { echo '" + value + "'; }; set --" + new TvLanguage({file: path.join(tmp, 'none')}).arg() + '; printf "%s|%s" "$1" "$2"'], {encoding: 'utf8'});
assert.equal(sh('db/menu_widget/language, value = cs_CZ.UTF-8 (string)'), '--lang|cs');
assert.equal(sh('error: key not found'), '--lang|', 'a TV that does not say is English');
fs.rmSync ? fs.rmSync(tmp, {recursive: true}) : 0;
console.log('PASS i18n: choice, lookup, language files of the pages and the TV, the TV language argument');
