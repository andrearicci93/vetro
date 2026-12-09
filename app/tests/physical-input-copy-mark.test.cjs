'use strict';
// #417 (QN900A): a kernel that refuses the copy's Phys gets the helper's copy marked by /tmp/vetro-remote-copy.inputN instead
// (MarkCopy in rooting/payload/SamsungTvRemoteInputAgent.cs). The inventory must then leave that copy out, or the Remapper offers it
// as a second remote with the real one's name. The command runs in a real sh with /tmp and /proc moved into a sandbox.
const assert = require('assert').strict, fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const {devices, INVENTORY_COMMAND, COPY_MARK} = require('../service/physical-input.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-copy-mark-'));
try {
  const tmp = path.join(dir, 'tmp'), proc = path.join(dir, 'proc');
  fs.mkdirSync(tmp); fs.mkdirSync(path.join(proc, '4242'), {recursive: true}); fs.mkdirSync(path.join(proc, '5151'), {recursive: true});
  fs.writeFileSync(path.join(proc, '4242', 'cmdline'), 'dotnet\0/opt/vetro/SamsungTvRemoteInputAgent.dll\0');
  fs.writeFileSync(path.join(proc, '5151', 'cmdline'), 'sleep\x0030\0');
  fs.writeFileSync(path.join(tmp, 'vetro-remote-copy.input30'), '4242');   // live helper: the copy is Vetro's
  fs.writeFileSync(path.join(tmp, 'vetro-remote-copy.input31'), '5151');   // another process got that pid: not a mark
  fs.writeFileSync(path.join(tmp, 'vetro-remote-copy.input32'), '9999');   // helper gone (killed with -9)
  fs.writeFileSync(path.join(tmp, 'vetro-remote-copy.input33'), '4242; x'); // not a pid
  const list = 'I: Bus=0005 Vendor=04e8 Product=7021 Version=0001\nN: Name="Smart Control 2016"\nP: Phys=\nS: Sysfs=/devices/virtual/input/input7\nH: Handlers=kbd event7\nB: EV=3\nB: KEY=380000 0 10001ffe\n\n' +
    'I: Bus=0005 Vendor=04e8 Product=7021 Version=0001\nN: Name="Smart Control 2016"\nP: Phys=\nS: Sysfs=/devices/virtual/input/input30\nH: Handlers=kbd event30\nB: EV=3\nB: KEY=380000 0 10001ffe\n\n' +
    'I: Bus=0006 Vendor=0000 Product=0000 Version=0001\nN: Name="wt61p807 rc device"\nP: Phys=wt61p807/rc\nS: Sysfs=/devices/virtual/input/input31\nH: Handlers=kbd event2\nB: EV=100013\nB: KEY=10001ffe\n';
  fs.writeFileSync(path.join(dir, 'devices'), list);
  assert.ok(INVENTORY_COMMAND.indexOf(COPY_MARK + 'input*') > 0 && INVENTORY_COMMAND.indexOf('/proc/$p/cmdline') > 0);
  const cmd = INVENTORY_COMMAND.split('/proc/bus/input/devices').join(path.join(dir, 'devices'))
    .split(COPY_MARK).join(path.join(tmp, 'vetro-remote-copy.')).split('"/proc/').join('"' + proc + '/');
  const out = cp.execFileSync('/bin/sh', ['-c', cmd], {encoding: 'utf8'});
  assert.deepEqual(out.split('#vetro-remote-copies')[1].trim().split('\n'), ['input30'], 'only the live helper\'s mark is listed');

  const found = devices(out);
  assert.deepEqual(found.map(d => d.node), ['/dev/input/event7', '/dev/input/event2'], 'the marked copy is not offered');
  assert.equal(found[0].unique, true, 'the real Smart Remote is unique again');
  // Without marks (every TV whose kernel takes the Phys) the list is the same as before.
  const plain = devices(list + '\n#vetro-remote-copies\n');
  assert.equal(plain.length, 3);
  assert.equal(devices(list).length, 3, 'an inventory without the section still parses');
  // The section never names a node itself: only inputN names count, anything else there is ignored.
  assert.equal(devices(list + '\n#vetro-remote-copies\ninput30; rm -rf /\nevent30\n').length, 3);
  console.log('PASS physical input: a helper copy marked by file (#417) is left out of the remotes, stale and foreign marks are not');
} finally {
  fs.rmSync(dir, {recursive: true, force: true});
}
