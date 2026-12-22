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
// The same file is also tried from a real filesystem once /dev/shm and the interpreter are refused: next to the
// hook's media directory, then on the owner's share, which the dock already writes. Neither is tmpfs, so a refusal
// on /dev/shm cannot decide the answer for them, and a directory that is not writable from this process is skipped
// instead of ending the fallback (the dashboard names what each one said).
var MEDIA_DIRS = ['/opt/usr/media/vprobe', '/opt/usr/home/owner/share'];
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
function mediaFile(dir) { return path.join(dir, 'vetro-dotnet1720'); }
var stagedMedia = null;   // the copy that ran, when it is not /dev/shm, for status()
function stageMedia() {
    var copy = null;
    for (var i = 0; i < MEDIA_DIRS.length; i++) {
        var file = mediaFile(MEDIA_DIRS[i]);
        try {
            if (!fs.existsSync(MEDIA_DIRS[i])) continue;
            if (!executable(file) || sha256(fs.readFileSync(file)) !== DOTNET_SHA) {
                if (copy === null) {
                    copy = fs.readFileSync(source());
                    if (sha256(copy) !== DOTNET_SHA) return null;
                }
                fs.writeFileSync(file, copy);
                fs.chmodSync(file, 493);
            }
            if (!executable(file)) continue;
            stagedMedia = file;
            if (!refused(file)) return file;
        } catch (e) { continue; }
    }
    return null;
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
        if (media) return media;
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
// #478, #480, #482. The service's access check describes its own process. Before
// using the standalone launcher, check the system CLI where the TV apps run.
// Prefer the 0.7.6 command only on a positive answer. A lost connection must
// leave the choice open for the next start. Concurrent starts share the check.
var checkingCli, cliMissing = false;
function checkCli(execute) {
    return Promise.resolve().then(function () {
        return execute('if [ -x ' + CLI + ' ]; then echo cli; else echo missing; fi', 3000);
    }).then(function (r) {
        if (!r || r.exit_code !== 0 || r.timed_out) return false;
        var result = String(r.stdout).trim();
        if (result === 'cli') resolved = CLI;
        else if (result === 'missing') cliMissing = true;
        else return false;
        return true;
    }, function () { return false; });
}
exports.confirmCli = function (execute) {
    if (cliMissing || resolve() !== LAUNCHER + ' --standalone') return Promise.resolve();
    if (checkingCli) return checkingCli;
    // Retry an inconclusive check once, before the launcher's long boot wait.
    checkingCli = checkCli(execute).then(function (answered) {
        if (!answered) return checkCli(execute);
    }).then(function () { checkingCli = null; });
    return checkingCli;
};
// One line for the dashboard and the dock error: which host, and whether the kernel refused its exec.
exports.status = function () {
    var c = resolve();
    if (c === CLI || c === LAUNCHER + ' --standalone') return c;
    var code = refusal(SHM);
    if (!code) return c;
    return SHM + ' (' + code + ') ld=' + word(LOADERS[0]) + '/' + word(LOADERS[1]) +
        ' media=' + MEDIA_DIRS.map(function (d) { return word(mediaFile(d)); }).join('/') +
        (stagedMedia ? '@' + stagedMedia : '') + (c === SHM ? '' : ' via=' + c);
};
// The dock reports these in its own probe so the two sides agree on the file, the loader and the argument.
exports.host = SHM;
exports.probeArg = PROBE;
exports.loaders = LOADERS.slice();
exports.hostLoaderProbe = LOADERS[0] + ' ' + SHM + ' ' + PROBE;
exports.mediaFiles = MEDIA_DIRS.map(mediaFile);
// The same answer as status(), as fixed words and numbers for the diagnostic report: which route runs, the errno when
// /dev/shm is refused, and what the loader and the media directories said. No path and no free text reach the report.
exports.facts = function () {
    var c = resolve(), code = refusal(SHM);
    if (c === CLI) return {route: 'cli', refused: code || null};
    if (c === LAUNCHER + ' --standalone') return {route: 'launcher', refused: code || null};
    var route = c === SHM ? 'shm' : (c === stagedMedia ? 'media' : (/^\/lib\/ld-linux/.test(c) ? 'loader' : 'unknown'));
    return {route: route, refused: code || null,
        loaders: LOADERS.map(word), media: MEDIA_DIRS.map(function (d) { return word(mediaFile(d)); })};
};
exports.ensureShm = ensureShm;
