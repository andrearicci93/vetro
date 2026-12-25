'use strict';
// Good test: caught a built DLL older than its source (November-December 2026).
// SamsungTvRemoteInputAgent: a kernel that refuses UI_SET_PHYS must not end the remote interception (#417: a QE65QN900A, fw 2310.0,
// "UI_SET_PHYS failed with errno 22"). The Phys is optional for a uinput device; it is only how Vetro tells its own copy of the remote
// from the real one (same name and ids, #143). Without it the copy is marked by a file, and no helper reads a marked copy as a remote.
// The agent's ioctl and /proc paths only run on the TV, so this reads the source, as input-agent-screensaver.test.cjs does, and checks
// that the shipped DLL was rebuilt from it.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');

const payload = path.resolve(__dirname, '..', 'payload');
const cs = fs.readFileSync(path.join(payload, 'SamsungTvRemoteInputAgent.cs'), 'utf8');
const dll = fs.readFileSync(path.join(payload, 'SamsungTvRemoteInputAgent.dll'));
const main = fs.readFileSync(path.resolve(__dirname, '..', '..', 'app', 'service', 'main.js'), 'utf8');

function method(name) {
    const at = cs.indexOf(name);
    assert.ok(at >= 0, name + ' present');
    let depth = 0, i = cs.indexOf('{', at);
    for (let j = i; j < cs.length; j++) {
        if (cs[j] === '{') depth++;
        else if (cs[j] === '}' && --depth === 0) return cs.slice(at, j + 1);
    }
    throw new Error('unbalanced ' + name);
}

// 1. A refused UI_SET_PHYS is not fatal: no throw, the forwarder goes on and creates the copy.
assert.ok(!/throw NativeError\("UI_SET_PHYS"\)/.test(cs), 'UI_SET_PHYS no longer throws');
const ctor = method('public UinputForwarder(InputDevice source)');
assert.match(ctor, /bool physical = SetPhysical\(\);/, 'the forwarder asks for the Phys and keeps going');
assert.ok(ctor.indexOf('SetPhysical()') < ctor.indexOf('UiDeviceCreate'), 'the Phys is asked before UI_DEV_CREATE (it cannot be set after)');

// 2. The request numbers: _IOW('U', 108, char *) for a 4- and an 8-byte pointer. The other size is tried only after EINVAL.
function iow(nr, size) { return ((1 << 30) | (size << 16) | (0x55 << 8) | nr) >>> 0; }
assert.match(cs, new RegExp('UiSetPhysical32 = 0x' + iow(108, 4).toString(16) + ';'));
assert.match(cs, new RegExp('UiSetPhysical64 = 0x' + iow(108, 8).toString(16) + ';'));
assert.match(cs, /private const int InvalidArgument = 22;/);
const setPhysical = method('private bool SetPhysical()');
assert.match(setPhysical, /uint own = IntPtr\.Size == 8 \? UiSetPhysical64 : UiSetPhysical32;/, 'first the number of the helper\'s own pointer size');
assert.match(setPhysical, /uint other = IntPtr\.Size == 8 \? UiSetPhysical32 : UiSetPhysical64;/);
assert.match(setPhysical, /int error = Marshal\.GetLastWin32Error\(\);\s*if \(error == InvalidArgument && ioctl_string\(descriptor, other, ForwardedPhys\) == 0\)/,
    'errno read right after the refusal; the other size only after EINVAL');
assert.match(setPhysical, /return false;\s*\}$/, 'neither: false, not an exception');

// 3. Only a copy without the Phys gets a file mark (TVs where the Phys works behave as before), named after its sysfs name.
assert.match(ctor, /if \(!physical\)\s*\{\s*inputName = MarkCopy\(inputName \?\? NewVirtualInput\(before, source\.Name\)\);\s*\}/);
assert.match(ctor, /HashSet<string> before = physical \? null : VirtualInputs\(\);/, 'the virtual devices are listed before UI_DEV_CREATE only when needed');
assert.match(cs, /private const string CopyMarkPrefix = "\/tmp\/vetro-remote-copy\.";/);
assert.match(method('private static bool CopyNameValid'), /\^input\[0-9\]\{1,6\}\$/, 'only "inputN" ever goes into the mark\'s path');
const markCopy = method('private string MarkCopy(string inputName)');
assert.match(markCopy, /File\.Delete\(path\);\s*using \(FileStream mark = new FileStream\(path, FileMode\.CreateNew, FileAccess\.Write\)\)/,
    'created with O_EXCL after removing what was there: a link left in /tmp is never followed');
assert.match(markCopy, /getpid\(\)/, 'the mark holds the helper\'s pid');
const dispose = method('public void Dispose()');
assert.ok(dispose.indexOf('UiDeviceDestroy') < dispose.indexOf('File.Delete(copyMark)'), 'the mark goes after the copy, never before');

// 4. No helper reads a marked copy as a remote: FindInputDevice skips it after the Phys check, and only while its helper lives.
const find = method('private static InputDevice FindInputDevice(string expectedName)');
assert.ok(find.indexOf('ForwardedPhys') >= 0 && find.indexOf('IsMarkedCopy(') > find.indexOf('ForwardedPhys'), 'marked copies skipped beside the Phys ones');
const sysfs = /Regex\.Match\(block, "((?:[^"\\]|\\.)*)"\);\s*if \(sysfsMatch\.Success && IsMarkedCopy/.exec(find);
assert.ok(sysfs, 'the sysfs name comes from the block\'s S: line');
const sysfsRe = new RegExp(JSON.parse('"' + sysfs[1] + '"'));
assert.equal(sysfsRe.exec('N: Name="Smart Control"\nS: Sysfs=/devices/virtual/input/input57\nH: Handlers=kbd event30\n')[1], 'input57');
assert.equal(sysfsRe.exec('S: Sysfs=/devices/virtual/rc/rc1/input2\nU: Uniq=\n')[1], 'input2', 'a real rc device, on the Q80A');
assert.equal(sysfsRe.exec('S: Sysfs=/devices/virtual/input/input5')[1], 'input5', 'last line of a block');
assert.equal(sysfsRe.exec('S: Sysfs=/devices/virtual/input/input5/event5\n'), null, 'only the device folder itself');
const marked = method('private static bool IsMarkedCopy(string inputName)');
assert.match(marked, /if \(!CopyNameValid\(inputName\)\)\s*\{\s*return false;/);
assert.match(marked, /File\.ReadAllText\("\/proc\/" \+ pid \+ "\/cmdline"\)\.Contains\("SamsungTvRemoteInputAgent"\)/, 'a mark counts only while its helper lives');
assert.match(marked, /File\.Delete\(path\);[\s\S]*return false;\s*\}$/, 'a dead helper\'s mark is removed (input numbers come back)');

// 5. The log lines start with "remocon ", so the service's last words (grep -v "^remocon ") still end on the exception, and the
// diagnostics read them apart.
for (const line of ['remocon phys: set', 'remocon phys: set other size', 'remocon phys: unset errno ', 'remocon copy: marked', 'remocon copy: unmarked']) {
    assert.ok(cs.includes('"' + line + '"'), line);
}
// (Each node's helper has its own log, /tmp/vetro-input-eventN.log; app/tests/diagnostic-input.test.cjs runs the command that reads them.)
assert.ok(main.includes('grep -v "^remocon " "$f"'), 'the service keeps the remocon lines out of the helpers\' last words');
assert.ok(main.includes("'grep -h \"remocon ' + word + ': \" '") && main.includes("remocon('phys')") && main.includes("remocon('copy')"), 'and reads these two for the diagnostics');

// 6. The shipped DLL is built from this source (the strings are in its user-string heap, UTF-16).
for (const text of ['remocon phys: unset errno ', 'remocon copy: marked', '/tmp/vetro-remote-copy.']) {
    assert.ok(dll.includes(Buffer.from(text, 'utf16le')), 'SamsungTvRemoteInputAgent.dll has "' + text + '": rebuild it');
}
assert.ok(!dll.includes(Buffer.from('UI_SET_PHYS', 'utf16le')), 'the DLL no longer throws on UI_SET_PHYS');

console.log('PASS input agent: a refused UI_SET_PHYS is not fatal, the other size is tried after EINVAL, a copy without its Phys is marked and never read');
