'use strict';
// USB drives on Sources: the Sources list gets one "usb:" line for Samsung's My Contents, only when a package list read whole holds it
// and it is not disabled; the dock puts a tile there for each drive mounted when Sources opens (dock/tests/UsbSourcesTests.cs). The
// apps row and All apps never carry it. Synthetic data.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const catalog = require('../service/dock-catalog.js');

const LINE = 'in-usb\tUSB\tusb:com.samsung.tv.mycontents';
const hex = s => Buffer.from(s).toString('hex');
const reg = (id, title, appId) => 'R|' + hex(id) + '|' + hex(title) + '|' + hex(appId) + '|0|1';
const fillers = n => Array.from({length: n}, (_, i) => 'org.filler.app' + i);
function read(packages, sources) {
    return catalog.parse(['F|csfs', 'O|d/webapp@rai', 'S|' + Buffer.from(JSON.stringify(sources || {TV: {SourceType: 0}, HDMI1: {SourceType: 13}})).toString('base64'),
        reg('rai', 'RaiPlay', 'org.example.rai')].concat(packages).join('\n'));
}
const pkg = (id, disabled) => 'A|' + hex(id) + (disabled ? '|true' : '|false');
const usbLines = tsv => tsv.split('\n').filter(l => l.split('\t')[2] && l.split('\t')[2].indexOf('usb:') === 0);

const withMc = read(['org.example.rai', catalog.MY_CONTENTS].concat(fillers(20)).map(id => pkg(id)));
const built = catalog.build(withMc, {});
const inputs = catalog.inputsTsv(built).trim().split('\n');
assert.equal(inputs[inputs.length - 1], LINE, 'My Contents installed: the USB line ends Sources');
assert.equal(usbLines(catalog.inputsTsv(built)).length, 1, 'once');
assert.deepEqual(inputs.slice(1, -1).map(l => l.split('\t')[2]), ['source:0', 'source:13', 'source:14', 'source:15', 'source:16'], 'the inputs stay as they were, before it');
assert.equal(usbLines(catalog.tsv(built)).length + usbLines(catalog.allAppsTsv(built)).length, 0, 'never in the apps row or All apps');
assert.ok(!/\t(?:app|source|live):/.test(LINE) && LINE.split('\t').length === 3, 'no row key: a drive tile never goes in the row');

assert.equal(usbLines(catalog.inputsTsv(catalog.build(read(['org.example.rai'].concat(fillers(20)).map(id => pkg(id))), {}))).length, 0,
    'no My Contents: Sources as before');
assert.equal(usbLines(catalog.inputsTsv(catalog.build(read(['org.example.rai'].concat(fillers(20)).map(id => pkg(id)).concat(pkg(catalog.MY_CONTENTS, true))), {}))).length, 0,
    'My Contents disabled: no USB line');
assert.equal(usbLines(catalog.inputsTsv(catalog.build(read([pkg(catalog.MY_CONTENTS)]), {}))).length, 0,
    'a package list that came back short says nothing about My Contents');
assert.equal(usbLines(catalog.inputsTsv({inputs: []})).length, 0, 'a hand-built list (no package list) has no USB line');

const none = catalog.build(withMc, {connectedSourcesOnly: true, hideTvSource: true});
none.inputs.forEach(e => { e.present = false; });
assert.deepEqual(catalog.inputsTsv(none).trim().split('\n').slice(1), [LINE], 'nothing connected: the USB line alone (the dock then shows its own inputs and the drives)');

const repo = path.join(__dirname, '..', '..');
const icon = path.join(repo, 'dock', 'res', 'icons', 'in-usb.png');
const png = fs.readFileSync(icon);
assert.equal(png.readUInt32BE(16), 112, 'the USB picture is 112 wide');
assert.equal(png.readUInt32BE(20), 112, 'and 112 tall, like the other inputs');
assert.equal(png[24], 8, '8 bits per channel');
assert.equal(png[25], 6, 'RGBA');
assert.equal(png[28], 0, 'not interlaced');
console.log('PASS USB drives on Sources: My Contents line only when installed and enabled, never in the row, picture in place');
