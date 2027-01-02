'use strict';
// busctl and systemctl need libsystemd-shared-244.so, which the appzone container hides on some firmware. Two routes:
//
// path    /dev/shm/libsystemd-shared-244.so is a symlink to the TV's own copy, found through LD_LIBRARY_PATH=/dev/shm.
//         A copy of the packaged .so used to go there. On T-X22UDDEUC-1722.0 an unsigned library in /dev/shm is refused
//         when a signed systemd binary loads it - the update lock then read 0 units - while a symlink to
//         /usr/lib/systemd/libsystemd-shared-244.so works (third-party test, 2026-12-21). The path is created blind: appzone
//         cannot see the target, and only the root command that loads it needs to.
// loader  On T-PTMUABC-1722.1 and T-PTMDEUC-1722.1 (#558) the root agent does not see the TV's copy either (/usr/lib/systemd is an
//         empty read-only mount) and the dynamic loader ignores LD_LIBRARY_PATH, even with a real file there. The program is
//         handed to the loader instead: <loader> --library-path <dir> /usr/bin/busctl ..., with a checked copy of the
//         packaged library in <dir>.
//
// The loader route is only used where the root shell itself finds no libsystemd-shared on the TV: the loader exists on every
// 32-bit TV, so its presence alone must not move a TV that works today (or one with another systemd version) to our library.
//
// What the loader route does not give: systemctl answers "Host is down" in a container that hides /run/systemd/system, whatever
// library it has. busctl reaches systemd over the bus there, which is what system-monitor.js uses.
var fs = require('fs'), path = require('path'), crypto = require('crypto');
var NAME = 'libsystemd-shared-244.so';
var SRC = path.join(__dirname, '..', 'native', NAME);
var SHA = '19a05e0af8a865a9f6d00baf99ca4bc5addce44d6466424be249d86150ed03e1';
var DST = '/dev/shm/' + NAME;
var SYSTEM = '/usr/lib/systemd/' + NAME;
var DIR = '/dev/shm/vetro-sysd';
var LOADERS = ['/lib/ld-linux.so.3', '/lib/ld-linux-armhf.so.3'];
var USES_RE = /\b(?:busctl|systemctl)\b/;
var staged = null;   // {loader, dir} once the copy is in place; null keeps every command exactly as it was

function ensure(dir) {
    var shm = dir || '/dev/shm';
    var dst = path.join(shm, NAME);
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

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
// Root loads code from this folder, and /dev/shm is writable by every app: only a real folder and file that belong to this
// process or to root, and that nobody else can write, are accepted.
function trusted(st) {
    return (st.uid === 0 || !process.getuid || st.uid === process.getuid()) && (st.mode & 18) === 0;   // 18 = 022
}
function goodCopy(file) {
    try {
        var st = fs.lstatSync(file);
        return st.isFile() && trusted(st) && (st.mode & 511) === 493 && sha256(fs.readFileSync(file)) === SHA;   // 0777, 0755
    } catch (e) { return false; }
}
// Puts the checked copy in place. options (tests): dir, loaders, source. Returns the route, or null where there is none.
function stage(options) {
    var o = options || {}, dir = o.dir || DIR, file = path.join(dir, NAME);
    staged = null;
    var loader = (o.loaders || LOADERS).filter(function (f) { try { fs.accessSync(f, 1); return true; } catch (e) { return false; } })[0];
    if (!loader) return null;
    try {
        try { fs.mkdirSync(dir, 493); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        var st = fs.lstatSync(dir);
        if (!st.isDirectory() || !trusted(st)) return null;
        if (!goodCopy(file)) {
            var data = fs.readFileSync(o.source || SRC);
            if (sha256(data) !== SHA) return null;
            var tmp = file + '.' + process.pid + '.tmp';
            fs.writeFileSync(tmp, data);
            fs.chmodSync(tmp, 493);
            fs.renameSync(tmp, file);
            if (!goodCopy(file)) return null;
        }
    } catch (e) { return null; }
    staged = {loader: loader, dir: dir};
    return staged;
}

// Shell text put before a script. Run by the root shell, which decides with its own view of the TV: where it finds the TV's
// library nothing changes. Otherwise busctl and systemctl become functions that go through the loader. VETRO_BUSCTL and
// VETRO_SYSTEMCTL hold the same command for a child shell (setsid sh -c), which does not inherit functions.
function prelude(route) {
    return 'VETRO_SD=loader; for f in /usr/lib/systemd/libsystemd-shared-*.so /lib/systemd/libsystemd-shared-*.so; do if [ -e "$f" ]; then VETRO_SD=path; fi; done\n' +
        'if [ ! -x ' + route.loader + ' ] || [ ! -f ' + route.dir + '/' + NAME + ' ] || [ ! -x /usr/bin/busctl ] || [ ! -x /usr/bin/systemctl ]; then VETRO_SD=path; fi\n' +
        'if [ $VETRO_SD = loader ]; then\n' +
        'VETRO_LD="' + route.loader + ' --library-path ' + route.dir + '"\n' +
        'if [ ! -S /run/dbus/system_bus_socket ] && [ -e /sys/fs/kdbus/0-system/bus ]; then VETRO_LD="env DBUS_SYSTEM_BUS_ADDRESS=kernel:path=/sys/fs/kdbus/0-system/bus $VETRO_LD"; fi\n' +
        'VETRO_BUSCTL="$VETRO_LD /usr/bin/busctl"; VETRO_SYSTEMCTL="$VETRO_LD /usr/bin/systemctl"; export VETRO_BUSCTL VETRO_SYSTEMCTL\n' +
        'busctl() { $VETRO_BUSCTL "$@"; }\n' +
        'systemctl() { $VETRO_SYSTEMCTL "$@"; }\n' +
        'fi\n';
}
// Every script that names busctl or systemctl goes through here. Apply it to the text before it is base64-wrapped.
function script(text) {
    return staged && USES_RE.test(text) ? prelude(staged) + text : text;
}

exports.ensure = ensure;
exports.stage = stage;
exports.script = script;
exports.prelude = prelude;
exports.available = function () { return !!staged; };
exports.DST = DST;
exports.SYSTEM = SYSTEM;
exports.DIR = DIR;
exports.LOADERS = LOADERS.slice();
exports.SHA = SHA;
