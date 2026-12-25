'use strict';
// The language of the texts Vetro draws on the TV (#409): the launcher with its Control center and number pad (dock.js) and Vetro TV
// Tuner (tuner.js). Both read res/lang-xx.tsv next to their program and take the language as a start argument, --lang.
//
// 'auto' (the default) is the language of the TV's own menu, read by the start script on the TV; a language Vetro has no texts for shows in
// English. The choice is one file next to the other Vetro settings, so Restore the TV clears it with them. The dashboard's own language is
// another setting: it belongs to the browser that opens the page.
var fs = require('fs');
var atomicFile = require('./atomic-file.js');
var FILE = '/opt/usr/home/owner/share/vetro-language';
// English and every language with a file in dock/res and tuner/res, by its own name.
var NAMES = {en: 'English', cs: 'Čeština'};
var LANGUAGES = Object.keys(NAMES);
var CHOICES = ['auto'].concat(LANGUAGES);

function TvLanguage(options) { this.file = options && options.file || FILE; }

TvLanguage.prototype.read = function () {
    try { var s = fs.readFileSync(this.file, 'utf8').trim(); return CHOICES.indexOf(s) >= 0 ? s : 'auto'; }
    catch (e) { return 'auto'; }
};

TvLanguage.prototype.write = function (language) {
    if (CHOICES.indexOf(language) < 0) throw new Error('Invalid value');
    try { atomicFile.write(fs, this.file, language + '\n'); }
    catch (e) { throw new Error('The language could not be saved: ' + e.message); }
};

// The start argument, for a script sh runs on the TV. The TV keeps its menu language as "cs_CZ.UTF-8" in a vconf key; when it cannot be
// read the argument is empty, which the programs take as English.
TvLanguage.prototype.arg = function () {
    var language = this.read();
    return ' --lang ' + (language === 'auto'
        ? '"$(vconftool get db/menu_widget/language 2>/dev/null | sed -n "s/.*value = \\([a-z][a-z]\\)_.*/\\1/p" | head -n 1)"'
        : language);
};

module.exports = {TvLanguage: TvLanguage, NAMES: NAMES, LANGUAGES: LANGUAGES, CHOICES: CHOICES, FILE: FILE};
