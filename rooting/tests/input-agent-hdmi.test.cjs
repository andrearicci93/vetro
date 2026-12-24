'use strict';
// The TV provides vconf and the forwarded remote. Check the opt-in and press lifetime in
// the shipping helper, alongside the service dispatch tests in vetro-ui.test.cjs.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const helper = path.resolve(__dirname, '../payload/SamsungTvRemoteInputAgent');
const cs = fs.readFileSync(helper + '.cs', 'utf8');
const dll = fs.readFileSync(helper + '.dll');
assert.match(cs, /bool hdmiVolume = filter && Environment.GetEnvironmentVariable\("VETRO_HDMI_VOLUME"\) == "1";/);
assert.match(cs, /if \(!enabled \|\| code < 66 \|\| code > 68\) return false;/);
assert.ok(cs.includes('VconfGetInt("file/private/sound/feature/SpeakerSelection", out output) == 0 && output == 2 && !LauncherDrivesReceiver()'));
// The launcher's mark holds its process id; a mark of a launcher that is gone does not count.
assert.match(cs, /int\.TryParse\(File\.ReadAllText\("\/run\/vetro-receiver-direct"\)\.Trim\(\), out pid\) && pid > 0 && Directory\.Exists\("\/proc\/" \+ pid\)/);
assert.match(cs, /if \(value == 1\)\s*\{[^{}]*block = first && !PassHdmiVolume\(code, hdmiVolume\);\s*pressedBlocked\[code\] = block;\s*\}\s*else if \(pressedBlocked.TryGetValue\(code, out original\)\)\s*\{\s*block = original;/);
const forward = cs.indexOf('forwarder.Forward(buffer)');
assert.ok(forward >= 0 && forward < cs.indexOf('wake ? "wake" : block ? "blocked" : "native"'));
assert.match(cs, /if \(value == 0\)\s*\{\s*pressedBlocked.Remove\(code\);/);
for (const word of ['VETRO_HDMI_VOLUME', 'file/private/sound/feature/SpeakerSelection'])
    assert.ok(dll.includes(Buffer.from(word, 'utf16le')), 'shipped helper contains ' + word);
console.log('PASS HDMI volume: opt-in, HDMI only, same route through release, shipped helper');
