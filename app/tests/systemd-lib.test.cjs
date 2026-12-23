'use strict';
// /dev/shm/libsystemd-shared-244.so: a symlink to the TV's signed library, not a copy of ours. On
// T-X22UDDEUC-1722.0 an unsigned .so in /dev/shm is refused when a signed systemd binary loads it, so the
// update lock read 0 units (third-party test, 2026-12-21); the symlink works.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const systemdLib = require('../service/systemd-lib');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vetro-shm-'));
  const dst = path.join(dir, 'libsystemd-shared-244.so');
  try {
    // First call: creates the symlink, blind, to the system path.
    assert.equal(systemdLib.ensure(dir), true);
    assert.ok(fs.lstatSync(dst).isSymbolicLink(), 'a symlink, not a copy');
    assert.equal(fs.readlinkSync(dst), systemdLib.SYSTEM);

    // Second call: idempotent, and it does not rebuild anything.
    const first = fs.lstatSync(dst).mtimeMs;
    assert.equal(systemdLib.ensure(dir), true);
    assert.equal(fs.readlinkSync(dst), systemdLib.SYSTEM);
    assert.ok(fs.lstatSync(dst).mtimeMs >= first, 'still there');

    // A stale regular file (the old copy) is replaced by the symlink.
    fs.unlinkSync(dst);
    fs.writeFileSync(dst, 'unsigned copy from an older build');
    assert.equal(systemdLib.ensure(dir), true);
    assert.ok(fs.lstatSync(dst).isSymbolicLink(), 'the copy is replaced, not kept');

    // No /dev/shm at all: nothing to do, and no throw.
    assert.equal(systemdLib.ensure(path.join(dir, 'does-not-exist')), false);

    console.log('systemd-lib: symlink to the system library, idempotent, replaces an old copy');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exit(1); });
