'use strict';
// The list of components Vetro disabled (disabled-ledger.js), its commands run in a real sh against a folder of the test's own.
const assert = require('assert').strict, cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const ledger = require('../service/disabled-ledger.js');

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-ledger-')), file = path.join(box, 'disabled-by-vetro');
function run(cmd) {
  const script = Buffer.from(cmd.split(' ')[1], 'base64').toString().split(ledger.DIR).join(box);
  // stdin is given (empty) so a grep left without a pattern list reads it at once instead of waiting for ever.
  const r = cp.spawnSync('sh', ['-c', script], {encoding: 'utf8', input: '', timeout: 10000});
  assert.equal(r.error, undefined, 'the command finished');
  return r;
}
const read = () => fs.readFileSync(file, 'utf8');

run(ledger.addCommand('a.b')); run(ledger.addCommand('c.d')); run(ledger.addCommand('a.b'));
assert.equal(read(), 'a.b\nc.d\n', 'added once each');
run(ledger.removeCommand(['a.b']));
assert.equal(read(), 'c.d\n');
// #250 (swiezaczek): an empty list removes nothing. Before, grep got no pattern, took the file name as one, read stdin and wrote
// that (nothing) over the list, so "Restore the TV" no longer knew what Vetro had disabled.
run(ledger.removeCommand([]));
assert.equal(read(), 'c.d\n', 'an empty removal leaves the list as it is');
run(ledger.removeCommand('c.d'));
assert.equal(read(), '', 'the last one removed');
fs.rmSync(box, {recursive: true, force: true});
console.log('PASS disabled ledger: add once, remove some, an empty removal changes nothing (real sh)');
