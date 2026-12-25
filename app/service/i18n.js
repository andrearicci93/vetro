// Translations of Vetro's pages (#409): the dashboard, its sign-in page and the app's own screen on the TV load this file in the browser.
//
// The pages are written in English and stay so. A language is one file next to this one, i18n-xx.js: English text -> translation. When
// the page's language has a file, it is loaded here and the page is translated as it is drawn: every text the page writes is looked up,
// and one without a translation shows in English. Nothing that draws a page has to know about it.
//
//  * A key is the English text of one element. {0}, {1}… stand for values ("Installed: Vetro {0}").
//  * Forms that depend on the number are separated by ^: "few^many" or "one^few^many". The first number in the text decides.
//  * A key that ends with a space is a text with markup after it: "Open " before an app's name is not the button "Open".
//  * A text without an entry of its own is tried in parts: what stands between " · ", then sentence by sentence.
(function (root) {
    'use strict';
    var EXTERNAL = ['cs'];                                  // the languages with a file of their own
    var ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt', 'label'];
    var SKIP = {SCRIPT: 1, STYLE: 1, TEXTAREA: 1, PRE: 1, CODE: 1};
    var has = Object.prototype.hasOwnProperty;

    // ?lang=xx (remembered in this browser), then the remembered choice, then the browser's language. The same order as the dashboard's.
    function chosen(win, known) {
        var q = /[?&]lang=([a-z]{2})(?:&|$)/.exec(win.location && win.location.search || ''), saved = null, nav;
        try { if (q && known.indexOf(q[1]) >= 0) win.localStorage.setItem('vetro.lang', q[1]); saved = win.localStorage.getItem('vetro.lang'); } catch (e) { /* no storage */ }
        if (q && known.indexOf(q[1]) >= 0) return q[1];
        if (known.indexOf(saved) >= 0) return saved;
        nav = String(win.navigator && win.navigator.language || '').slice(0, 2).toLowerCase();
        return known.indexOf(nav) >= 0 ? nav : 'en';
    }

    function sentences(s) { return s.replace(/([.!?…])\s+(?=[A-Z“‘])/g, '$1\n').split('\n'); }

    function translator(texts) {
        var patterns = [], cache = {}, cached = 0;
        Object.keys(texts).forEach(function (key) {
            if (key.indexOf('{0}') < 0) return;
            var parts = key.split(/\{\d+\}/), longest = parts.slice().sort(function (a, b) { return b.length - a.length; })[0];
            // A short count ("{0} apps") takes a number only: "Hidden apps" is not one.
            var count = texts[key].indexOf('^') >= 0 || (/^\{0\} [a-z]/.test(key) && key.length < 22 && /^\{0\} /.test(texts[key]));
            var order = (key.match(/\{\d+\}/g) || []).map(function (m) { return +m.slice(1, -1); }), first = true;
            var source = key.split(/(\{\d+\})/).map(function (p) {
                if (!/^\{\d+\}$/.test(p)) return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                var numeric = count && first; first = false;
                return numeric ? '(\\d[\\d.,]*)' : key.charAt(0) === '{' && p === '{0}' && parts[1] === '' ? '(.*?)' : '(.*?\\S|)';
            }).join('');
            patterns.push({test: longest, length: parts.join('').length, short: parts.join('').length < 15 && !/[:“]/.test(key), re: new RegExp('^' + source + '$'), text: texts[key], order: order});
        });
        patterns.sort(function (a, b) { return b.length - a.length; });   // the most specific one first

        function form(text, values) {
            var forms = text.split('^'), n = null;
            if (forms.length < 2) return text;
            values.some(function (v) { if (/^\d+$/.test(v)) { n = +v; return true; } return false; });
            if (forms.length === 2) return n >= 2 && n <= 4 ? forms[0] : forms[1];
            return n === 1 ? forms[0] : n >= 2 && n <= 4 ? forms[1] : forms[2];
        }
        // loose: a value may hold several sentences or parts, which is only right when the text could not be taken apart
        function whole(s, depth, loose) {
            if (has.call(texts, s)) return texts[s];
            for (var i = 0; i < patterns.length; i++) {
                var p = patterns[i], m;
                if (s.indexOf(p.test) < 0 || !(m = p.re.exec(s))) continue;
                if (!loose && m.slice(1).some(function (v) { return / · |[.!?…]\s+[A-Z“‘]/.test(v); })) continue;
                // "Open {0}" is for a name. More of a sentence ("Open at wake on") would come out half translated: rather English, whole.
                if (p.short && m.slice(1).some(function (v) { return /^[a-z]+('s)?\s/.test(v) && look(v, depth + 1) === v; })) continue;
                var values = []; p.order.forEach(function (n, k) { values[n] = m[k + 1]; });
                return form(p.text, values).replace(/\{(\d+)\}/g, function (x, n) { return depth < 3 ? look(values[n] || '', depth + 1) : values[n] || ''; });
            }
            return null;
        }
        function taken(parts, by, depth) {
            var all = parts.map(function (p) { return look(p, depth + 1); }).join(by);
            return all === parts.join(by) ? null : all;
        }
        function look(s, depth) {
            var lead = /^\s*/.exec(s)[0], core = s.slice(lead.length).replace(/\s+$/, ''), tail = s.slice(lead.length + core.length);
            if (!/[A-Za-z]/.test(core)) return s;
            core = core.replace(/[ \n\t]+/g, ' ');
            var found = whole(core, depth, false), parts;
            if (found === null && (parts = core.split(' · ')).length > 1) found = taken(parts, ' · ', depth);
            if (found === null && (parts = sentences(core)).length > 1) found = taken(parts, ' ', depth);
            if (found === null) found = whole(core, depth, true);
            // A separator left at an end of the text by the markup around it ("to choose ·").
            if (found === null && depth === 0 && (parts = /^(· )?(.*?)( ·)?$/.exec(core)) && (parts[1] || parts[3])) {
                found = look(parts[2], 1); found = found === parts[2] ? null : (parts[1] || '') + found + (parts[3] || '');
            }
            return found === null ? s : lead + found + tail;
        }
        return function (s) {
            s = String(s);
            if (has.call(cache, s)) return cache[s];
            if (++cached > 4000) { cache = {}; cached = 0; }
            return (cache[s] = has.call(texts, s) ? texts[s] : look(s, 0));
        };
    }

    // Translates what is under node now, and from then on everything the page adds or changes. The page compares and reuses the markup
    // it wrote, never the text on the screen, so changing the text of a node is not noticed by it.
    function watch(doc, tr) {
        function attributes(el) {
            for (var i = 0; i < ATTRIBUTES.length; i++) {
                var v = el.getAttribute(ATTRIBUTES[i]);
                if (v) { var t = tr(v); if (t !== v) el.setAttribute(ATTRIBUTES[i], t); }
            }
        }
        function text(node) {
            if (node.parentNode && SKIP[node.parentNode.nodeName]) return;
            var t = tr(node.nodeValue); if (t !== node.nodeValue) node.nodeValue = t;
        }
        function visit(node) {
            if (node.nodeType === 3) return text(node);
            if (node.nodeType !== 1 || SKIP[node.nodeName]) return;
            attributes(node);
            var all = node.getElementsByTagName('*'), i, w = doc.createTreeWalker(node, 4, null, false), n;
            for (i = 0; i < all.length; i++) attributes(all[i]);
            while ((n = w.nextNode())) text(n);
        }
        visit(doc.body);
        new root.MutationObserver(function (list) {
            for (var i = 0; i < list.length; i++) {
                var m = list[i];
                if (m.type === 'characterData') text(m.target);
                else if (m.type === 'attributes') attributes(m.target);
                else for (var k = 0; k < m.addedNodes.length; k++) visit(m.addedNodes[k]);
            }
        }).observe(doc.body, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES});
        doc.title = tr(doc.title);
        ['confirm', 'alert'].forEach(function (name) {
            var own = root[name]; if (typeof own === 'function') root[name] = function (message) { return own.call(root, tr(message)); };
        });
    }

    var api = {EXTERNAL: EXTERNAL, chosen: chosen, translator: translator, sentences: sentences};
    if (typeof module === 'object' && module.exports) { module.exports = api; return; }

    // In the page: load the language's file before the page's own script runs, then translate once the page is there.
    // data-known on the script tag names the languages the page has besides these (the dashboard's own dictionary).
    var self = document.currentScript, known = ['en'].concat(EXTERNAL, (self && self.getAttribute('data-known') || '').split(' ').filter(Boolean));
    var lang = chosen(root, known);
    root.VetroI18n = api;
    if (EXTERNAL.indexOf(lang) < 0) return;
    document.write('<script src="' + String(self && self.getAttribute('src') || 'i18n.js').replace('i18n.js', 'i18n-' + lang + '.js') + '"><\/script>');
    document.addEventListener('DOMContentLoaded', function () {
        if (!root.VETRO_TEXTS || typeof root.MutationObserver !== 'function') return;   // the file did not load: English
        document.documentElement.lang = lang;
        watch(document, translator(root.VETRO_TEXTS.texts));
    });
})(typeof window !== 'undefined' ? window : this);
