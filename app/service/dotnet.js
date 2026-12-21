'use strict';
// Runs a .NET DLL on the TV. TVs with the dotnet CLI keep using it unchanged. On the 1722 family and on
// T-PTMLWWC-1740.0 / T-PTMWWC-1740.1 the CLI is absent: a recovered 3.1.3-compatible Tizen dotnet host
// is shipped in native/dotnet1720 and copied (sha256 checked) to /dev/shm/vetro-dotnet1720, the path
// proven executable as root with UEP armed. Other sets keep the old signed dotnet-launcher fallback.
//
// The host is a dynamically linked PIE, and a file can be executable and still be refused by the kernel
// when it needs its interpreter: on X22UD T-X22UDDEUC-1722.0 exec of /dev/shm/vetro-dotnet1720 fails with
// EPERM while the static ELFs staged next to it run. So the recovered host is probed once per process and,
// when exec is refused, the same file is started through its own ELF interpreter or from a copy into the
// hook's media directory. A host that already runs keeps the exact command it has today.
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var child = require('child_process');
var CLI = '/usr/bin/dotnet';
var LAUNCHER = '/usr/bin/dotnet-launcher';
var SHM = '/dev/shm/vetro-dotnet1720';
var MEDIA = '/opt/usr/media/vprobe/vetro-dotnet1720';
var LOADERS = ['/lib/ld-linux.so.3', '/lib/ld-linux-armhf.so.3'];
var PROBE = '--vetro-host-probe';
var DOTNET_SHA = 'ca7a9cf09509674855915abb6b96b8e6af3f087e1bd4a534d3ebf8555a58da22';
function executable(file) {
    try { fs.accessSync(file, 1); return true; } catch (e) { return false; }
}
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function usesRecoveredHost() {
    try {
        var text = fs.readFileSync('/etc/prd_info.ini', 'utf8');
        return /Version\s*=\s*T-[A-Z0-9]+-1722\./i.test(text)
            || /Version\s*=\s*T-(?:PTMLWWC|PTMWWC)-1740\./i.test(text);
    } catch (e) { return false; }
}
function source() { return path.join(__dirname, '..', 'native', 'dotnet1720'); }
function ensureShm() {
    try {
        if (executable(SHM) && sha256(fs.readFileSync(SHM)) === DOTNET_SHA) return true;
    } catch (e) {}
    try {
        if (!fs.existsSync('/dev/shm')) return false;
        var src = source(), data = fs.readFileSync(src);
        if (sha256(data) !== DOTNET_SHA) return false;
        var tmp = SHM + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, data);
        fs.chmodSync(tmp, 493);
        fs.renameSync(tmp, SHM);
        return executable(SHM) && sha256(fs.readFileSync(SHM)) === DOTNET_SHA;
    } catch (e) { return false; }
}
// Only a refusal is meaningful: a missing file or a host that runs and exits non-zero both mean "cannot
// tell", and an unreadable answer must never take away the path that works on the other TVs. The errno itself
// is kept because it is the whole answer on a TV where the host is there and the kernel says no.
function refusal(file, args) {
    var r;
    try {
        r = child.spawnSync(file, args || [], {timeout: 3000, stdio: 'ignore'});
    } catch (e) { return null; }
    var code = r && r.error && r.error.code;
    return code === 'EPERM' || code === 'EACCES' || code === 'ENOEXEC' || code === 'ETXTBSY' ? code : null;
}
function refused(file, args) { return refusal(file, args) !== null; }
// What a fallback path looks like from here: its errno (ENOENT), or x / no-x for a file that is there.
function word(file) {
    try {
        fs.statSync(file);
    } catch (e) { return e.code || 'ERR'; }
    return executable(file) ? 'x' : 'no-x';
}
function stageMedia() {
    try {
        if (!fs.existsSync(path.dirname(MEDIA))) return null;
        if (executable(MEDIA)) { try { if (sha256(fs.readFileSync(MEDIA)) === DOTNET_SHA) return MEDIA; } catch (e) {} }
        var data = fs.readFileSync(source());
        if (sha256(data) !== DOTNET_SHA) return null;
        fs.writeFileSync(MEDIA, data);
        fs.chmodSync(MEDIA, 493);
        return executable(MEDIA) ? MEDIA : null;
    } catch (e) { return null; }
}
function pick() {
    if (executable(CLI)) return CLI;
    if (usesRecoveredHost() && ensureShm()) {
        if (!refused(SHM)) return SHM;
        // Dynamic ELF refused where a static one runs: hand the file to its own loader.
        for (var i = 0; i < LOADERS.length; i++) {
            if (executable(LOADERS[i]) && !refused(LOADERS[i], [SHM, PROBE])) return LOADERS[i] + ' ' + SHM;
        }
        var media = stageMedia();
        if (media && !refused(media)) return media;
        return SHM;
    }
    if (executable(LAUNCHER)) return LAUNCHER + ' --standalone';
    return CLI;
}
var resolved;
function resolve() {
    if (resolved === undefined) resolved = pick();
    return resolved;
}
exports.command = function () { return resolve(); };
// One line for the dashboard and the dock error: which host, and whether the kernel refused its exec.
exports.status = function () {
    var c = resolve();
    if (c === CLI || c === LAUNCHER + ' --standalone') return c;
    var code = refusal(SHM);
    if (!code) return c;
    return SHM + ' (' + code + ') ld=' + word(LOADERS[0]) + '/' + word(LOADERS[1]) + ' media=' + word(MEDIA) +
        (c === SHM ? '' : ' via=' + c);
};
// The dock reports these in its own probe so the two sides agree on the file, the loader and the argument.
exports.host = SHM;
exports.probeArg = PROBE;
exports.loaders = LOADERS.slice();
exports.hostLoaderProbe = LOADERS[0] + ' ' + SHM + ' ' + PROBE;
exports.ensureShm = ensureShm;
