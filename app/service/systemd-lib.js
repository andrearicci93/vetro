'use strict';
// appzone hides /usr/lib/systemd (dummy bind), but busctl/systemctl are shipped and only need
// libsystemd-shared-244.so. Point /dev/shm at the TV's own copy so root commands with
// LD_LIBRARY_PATH=/dev/shm work.
//
// A copy of the packaged .so used to go there. On T-X22UDDEUC-1722.0 an unsigned library in /dev/shm is
// refused when a signed systemd binary loads it - the update lock then read 0 units - while a symlink to
// /usr/lib/systemd/libsystemd-shared-244.so works (third-party test, 2026-12-21). The path is created blind:
// appzone cannot see the target, and only the root command that loads it needs to.
var fs = require('fs'), path = require('path');
var SRC = path.join(__dirname, '..', 'native', 'libsystemd-shared-244.so');
var DST = '/dev/shm/libsystemd-shared-244.so';
var SYSTEM = '/usr/lib/systemd/libsystemd-shared-244.so';
function ensure(dir) {
    var shm = dir || '/dev/shm';
    var dst = path.join(shm, 'libsystemd-shared-244.so');
    try {
        if (!fs.existsSync(shm)) return false;
        try { if (fs.lstatSync(dst).isSymbolicLink()) return true; } catch (e) { }
        try { fs.unlinkSync(dst); } catch (e) { }
        fs.symlinkSync(SYSTEM, dst);
        return true;
    } catch (e) {
        // A symlink can fail where a copy does not (a /dev/shm on another mount, a stale file we may not
        // unlink). The copy is worth trying: it is useless under UEP, not harmful.
        try {
            if (!fs.existsSync(SRC)) return false;
            var tmp = dst + '.' + process.pid + '.tmp';
            fs.writeFileSync(tmp, fs.readFileSync(SRC));
            fs.renameSync(tmp, dst);
            return true;
        } catch (e2) { return false; }
    }
}
exports.ensure = ensure;
exports.DST = DST;
exports.SYSTEM = SYSTEM;
