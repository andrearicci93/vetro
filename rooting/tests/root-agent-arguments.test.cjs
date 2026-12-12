'use strict';
// #423: the root agent must hand each command to `sh -c` byte for byte. It used to build one Arguments string ("/bin/sh -c " +
// QuoteArgument(command)), which .NET splits with Windows rules: a backslash stays literal unless it comes before a double quote,
// so escaping every backslash doubled each one on the way to sh (printf '%s' 'a\b' printed a\\b). ArgumentList passes the command
// as one argument. The shipped DLLs are checked too, so a source fix without a rebuild fails here.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../tools/samsung-tv-root-master/payloads/common/SamsungTvRootAgent.cs'), 'utf8');
const execute = /private static CommandResult Execute\(string command, int timeout\)\s*\{([\s\S]*?)using \(Process process/.exec(source);
assert.ok(execute, 'Execute() is where it was');
assert.match(execute[1], /start\.ArgumentList\.Add\("\/bin\/sh"\);\s*start\.ArgumentList\.Add\("-c"\);\s*start\.ArgumentList\.Add\(command\);/,
    'sh, -c and the command go in as three separate arguments');
assert.doesNotMatch(source, /\.Arguments\s*=/, 'no command line string for .NET to split');
assert.doesNotMatch(source, /QuoteArgument/, 'no Windows-style quoting left');

for (const dll of ['payload/SamsungTvRootAgent.dll', 'payload/net6/SamsungTvRootAgent.dll']) {
    const bytes = fs.readFileSync(path.join(__dirname, '..', dll));
    // Member names are UTF-8 in the metadata; string literals (ldstr) are UTF-16LE.
    assert.ok(bytes.includes(Buffer.from('get_ArgumentList\0', 'utf8')), dll + ' is built from the ArgumentList source');
    assert.ok(!bytes.includes(Buffer.from('set_Arguments\0', 'utf8')), dll + ' no longer sets Arguments');
    assert.ok(!bytes.includes(Buffer.from('/bin/sh -c ', 'utf16le')), dll + ' no longer builds "/bin/sh -c " + quoted command');
}
console.log('PASS root agent: the command reaches sh -c unchanged (ArgumentList), in the source and in both shipped DLLs (#423)');
