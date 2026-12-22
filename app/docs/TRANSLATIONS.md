# Translations

Vetro is written in English. A language is added next to the code, and a text without a translation shows in English.

| Where | File | Chosen by |
| --- | --- | --- |
| Dashboard, sign-in page, the app's screen on the TV | `app/service/i18n-xx.js` (how it works: `app/service/i18n.js`) | the picker in the side menu, else the browser's language |
| Launcher, Control center, number pad, Sources | `dock/res/lang-xx.tsv` | Vetro UI, Language on the TV: the TV's menu language, or a fixed one |
| Vetro TV Tuner: Banner, Channel list, Channel pad, TV guide, Info, Audio | `tuner/res/lang-xx.tsv` | the same setting |

The Spanish side menu is a small dictionary inside `dashboard.js`.

To add a language: copy the three Czech files, translate the right side, then add the code to `EXTERNAL` in `i18n.js`, to `LANGUAGES` in
`tv-language.js`, and to the picker and `TV_LANGUAGES` in `dashboard.js`. The TV files need no rebuild: the programs read them at start.

New text in the C# code goes through `Lang.T("…")`, or `Lang.F("… {0}", value)` when it holds a value. `app/tests/i18n.test.cjs` fails when a
TV text is missing from a language file, or when a translation loses one of its values. On the pages nothing has to be marked.
