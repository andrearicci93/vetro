'use strict';
// Good test: caught a new icon without its copy in design/assets (December 2026).
// Every picture the TV screens draw (dock/res, tuner/res) has a byte-identical copy in design/assets/<dock|tuner>/, which the
// mock-ups in design/ use: a new or changed asset that skips the design folder fails here instead of drifting apart.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');

const repo = path.join(__dirname, '..', '..');
function pngs(dir) {
    return fs.readdirSync(dir, {withFileTypes: true}).reduce(function (all, e) {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? all.concat(pngs(p)) : /\.png$/i.test(e.name) ? all.concat(p) : all;
    }, []);
}
let count = 0;
['dock', 'tuner'].forEach(function (project) {
    const res = path.join(repo, project, 'res');
    if (!fs.existsSync(res)) return;
    pngs(res).forEach(function (file) {
        const copy = path.join(repo, 'design', 'assets', project, path.basename(file));
        const rel = path.relative(repo, file);
        assert.ok(fs.existsSync(copy), rel + ' has no copy in design/assets/' + project + '/ (copy it there and use it in the mock-ups)');
        assert.ok(fs.readFileSync(file).equals(fs.readFileSync(copy)), rel + ' and its copy in design/assets/' + project + '/ differ');
        count++;
    });
});
assert.ok(count > 40, 'the asset folders were found (' + count + ' pictures)');
console.log('design assets: ' + count + ' TV pictures mirrored in design/assets');
