'use strict';
// The copy and decoration rules of the UI (design/DESIGN.md, and the "LLM UI smells" guide adopted for 0.7.6), checked on every
// string and style the TV page, the dashboard, the launcher and the tuner can show: no emoji, no marketing words, no uppercase
// transform or tracked eyebrows, no coloured or thick top border on cards, no violet primaries, no pulsing badges, no all-caps
// tags outside real acronyms, and no implementation words (vconf, systemd, registry, "read back"...) in toasts, chips, titles
// and descriptions. A deliberate exception goes into ALLOW with its reason; an entry that no longer matches fails too.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

function walk(dir, ext, out) {
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'bin' && e.name !== 'obj') walk(p, ext, out); }
    else if (ext.some(x => e.name.endsWith(x))) out.push(p);
  }
  return out;
}
const rel = p => path.relative(root, p).split(path.sep).join('/');
const WEB = ['app/index.html'].concat(walk(path.join(root, 'app/service'), ['.js'], []).map(rel));
const CS = walk(path.join(root, 'dock/src'), ['.cs'], []).concat(walk(path.join(root, 'tuner/src'), ['.cs'], [])).map(rel);
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const lineOf = (text, i) => text.slice(0, i).split('\n').length;

// String literals (JS: '...', "...", `...` without ${}; C#: "...") and HTML text nodes, with comments stripped first.
function stripComments(text) {
  // Line comments only at line start (after spaces) or after ';' / '{' / ',' and a space: avoids eating '//' inside URLs.
  return text.replace(/(^|[\n;{},]\s*)\/\/[^\n]*/g, (m, a) => a + ' '.repeat(m.length - a.length))
             .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));
}
function literals(text, cs) {
  const out = [];
  const re = cs ? /\$?@?"((?:[^"\\\n]|\\.)*)"/g : /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text))) out.push({s: m[1] != null ? m[1] : m[2], i: m.index});
  if (!cs) { const t = />([^<>{}\n]{2,})</g; while ((m = t.exec(text))) out.push({s: m[1], i: m.index}); }
  return out;
}

const checks = {};
function hit(id, file, i, text, what) { (checks[id] = checks[id] || []).push({file, line: lineOf(text, i), what}); }

// Allowlist: file + exact matched text + reason. Every entry must still match (stale entries fail too).
const ALLOW = [
  // id, file, text, reason
  ['spacing', 'app/index.html', 'letter-spacing:.2em', 'the six PIN digits, read from the sofa'],
  ['spacing', 'app/service/auth.js', 'letter-spacing:8px', 'pairing-code input'],
  ['spacing', 'app/index.html', 'letter-spacing:.12em', 'the TV page eyebrows of the approved Fumé mock-up (design/tv-system.html): owner decision pending in 0.7.6'],
  ['caps', 'app/index.html', 'DASHBOARD', 'same: the Fumé mock-up eyebrow above the address'],
  ['caps', 'app/index.html', 'MIC', 'same: the voice tile tag of the Fumé mock-up'],
];
const ACRONYMS = new Set(('TV OK PIN CPU RSS PID RAM ROM USB HDMI MQTT DNS SDB LAN TLS PEM MAC DHCP ACR EPG HTTP HTTPS JSON API IP ' +
  'MB KB GB TB MiB KiB GiB ID IDs UI OSD AI CH VOL HD UHD SD DVB EU UK US AV ARC eARC BT CEC IR UDP TCP SSH URL PC QR SVT ' +
  'WGT CA SWU OTN OTA WAS EMP VD KPI ADB AT-HUB IPv4 IPv6 VLAN CDN NAS RTL USB-C SHA-256 MIT FAQ HbbTV DPMS HDR LED QBE NOW README MTU').split(' '));

for (const f of WEB.concat(CS)) {
  const raw = read(f), cs = f.endsWith('.cs'), text = stripComments(raw);

  // 1. Emoji (code points and escapes). Arrows (U+2190-21FF), Geometric Shapes (U+25A0-25FF), punctuation are allowed.
  const emo = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]|\\u(?:D83[CDE]|26[0-9A-F]{2}|27[0-9A-B][0-9A-F]|2B[0-9A-F]{2}|FE0F)|\\U0001F/giu;
  for (let m; (m = emo.exec(text));) hit('emoji', f, m.index, text, m[0]);

  // 2. Performative marketing vocabulary, only inside string literals / text nodes.
  const words = /\b(elevate[sd]?|supercharg\w*|unleash\w*|seamless(ly)?|empower\w*|unlock(s|ed)?|effortless(ly)?|revolutioni\w+|game.?chang\w+|next.?level|blazing|lightning.?fast|cutting.?edge|state.of.the.art|world.class|best.in.class|stunning|delightful|magical|robust|streamline[sd]?|harness(es)?|unparalleled|it'?s not just|not just an?)\b/i;
  for (const l of literals(text, cs)) { const m = words.exec(l.s); if (m) hit('marketing', f, l.i, text, m[0] + '  in  ' + l.s.slice(0, 90)); }

  if (!cs) {
    // 3. Uppercase transform anywhere in CSS.
    for (let m, re = /text-transform\s*:\s*uppercase/g; (m = re.exec(text));) hit('uppercase', f, m.index, text, m[0]);
    // 4. Wide tracking (the eyebrow look): >= .06em or >= 2px.
    for (let m, re = /letter-spacing\s*:\s*(\d*\.?\d+)(em|px)/g; (m = re.exec(text));) {
      const v = parseFloat(m[1]); if ((m[2] === 'em' && v >= 0.06) || (m[2] === 'px' && v >= 2)) hit('spacing', f, m.index, text, m[0]);
    }
    // 6. Coloured or thick top border (owner rule). 1px in a neutral token is a separator and allowed.
    for (let m, re = /border-top(-color)?\s*:\s*([^;}"']+)/g; (m = re.exec(text));) {
      const v = m[2]; if (/^\s*(0|none)\b/.test(v)) continue; const w = /(\d+)px/.exec(v), neutral = /var\(--(border|vetro-border)\)/.test(v);
      if (m[1] || (w && +w[1] >= 3) || !neutral) hit('topborder', f, m.index, text, m[0].slice(0, 70));
    }
    // 7. Violet / indigo primaries: 6-digit hex in a CSS colour position only (issue refs like #308 are not colours).
    for (let m, re = /(?:color|background|border|fill|stroke|stop-color)[\w-]*\s*[:=]\s*["']?[^;"'}]*?#([0-9a-f]{6})\b/gi; (m = re.exec(text));) {
      const h = m[1], r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4), 16) / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2, s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
      let hue = !d ? 0 : mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4); if (hue < 0) hue += 360;
      if (hue >= 245 && hue <= 300 && s > 0.35 && l > 0.25 && l < 0.8) hit('violet', f, m.index, text, '#' + h + ' hue ' + Math.round(hue));
    }
    // 8. Pulsing / blinking animation on a badge or dot.
    for (let m, re = /@keyframes\s+([\w-]*(pulse|blink|ping|breath|glow)[\w-]*)/gi; (m = re.exec(text));) hit('pulse', f, m.index, text, m[0]);
  }

  // 5. All-caps words in visible copy (eyebrows, tags): HTML text nodes and UI fields only, outside the acronym list.
  if (!cs) {
    const sinks = [];
    for (let m, re = />([^<>{}\n]{2,})</g; (m = re.exec(text));) sinks.push({s: m[1], i: m.index});
    for (let m, re = /\b(?:tag|title|label|hint|val|note|btn|desc)\s*[:=]\s*'((?:[^'\\]|\\.)*)'|\b(?:chip|toast|say)\(\s*'((?:[^'\\]|\\.)*)'/g; (m = re.exec(text));) sinks.push({s: m[1] || m[2] || '', i: m.index});
    // A "text node" that is really a JS concatenation fragment (' + ICONS[x] + ') is code, not copy.
    const isCode = s => /'\s*\+|\+\s*'|\[|\$\(|\/dev\//.test(s);
    for (const l of sinks) if (!isCode(l.s)) for (let m, re = /\b[A-Z]{3,}\b/g; (m = re.exec(l.s));) if (!ACRONYMS.has(m[0])) hit('caps', f, l.i, text, m[0] + '  in  ' + l.s.slice(0, 80));
  } else {
    // C#: literals handed to a text setter on the same line.
    for (let m, re = /(?:Text|Label|SetText|SetEmpty|BuildChrome|Foot|Header|Hint)\w*\s*\(\s*"((?:[^"\\]|\\.)*)"/g; (m = re.exec(text));)
      for (let k, r2 = /\b[A-Z]{3,}\b/g; (k = r2.exec(m[1]));) if (!ACRONYMS.has(k[0])) hit('caps', f, m.index, text, k[0] + '  in  ' + m[1].slice(0, 80));
  }

  // 9. Implementation words in UI sinks (web only): chip(), toast(), say(), resultLabel, mark(), textContent=, title/desc of winCopy.
  if (!cs) {
    const sink = /(?:\bchip|\btoast|\bsay|\bmark|\bproblem|\bnotice)\(\s*'((?:[^'\\]|\\.)*)'|resultLabel\s*:\s*(?:[^,']*\?\s*)?'((?:[^'\\]|\\.)*)'|\b(?:title|desc|scope)\s*:\s*'((?:[^'\\]|\\.)*)'|textContent\s*=\s*(?:[^;']*\?\s*)?'((?:[^'\\]|\\.)*)'/g;
    const impl = /\b(vconf|buxton2?|d-?bus|sdbd|daemon|systemd|unmask(ed|s)?|mask(ed|s)?|registry|probe|connman|pkgmgr|pkgcmd|appinstall|csfs|smack|sqlite|loopback|update key|read back|tvs-daemon|data-service|\.net runtime)\b/i;
    for (let m; (m = sink.exec(text));) { const s = m[1] || m[2] || m[3] || m[4] || ''; const w = impl.exec(s); if (w) hit('implementation', f, m.index, text, w[0] + '  in  ' + s.slice(0, 100)); }
  }
}

// Apply the allowlist.
const used = new Set();
for (const id of Object.keys(checks)) {
  checks[id] = checks[id].filter(h => {
    const a = ALLOW.findIndex(x => x[0] === id && x[1] === h.file && h.what.indexOf(x[2]) === 0);
    if (a >= 0) { used.add(a); return false; }
    return true;
  });
}
const ORDER = ['emoji', 'marketing', 'uppercase', 'spacing', 'caps', 'topborder', 'violet', 'pulse', 'implementation'];
const problems = [];
for (const id of ORDER) (checks[id] || []).forEach(h => problems.push(id + ': ' + h.file + ':' + h.line + '  ' + h.what));
ALLOW.forEach((a, i) => { if (!used.has(i)) problems.push('stale allowlist entry: ' + a.join(' | ')); });
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
if (WEB.length < 50 || CS.length < 50) { console.error('source folders not found'); process.exit(1); }
console.log('UI copy: ' + WEB.length + ' web and ' + CS.length + ' C# files without emoji, marketing words, eyebrows, coloured top borders, violet, pulsing badges or implementation words in UI strings');
