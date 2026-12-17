'use strict';
// Runs a .NET DLL on the TV. TVs with the dotnet CLI keep using it unchanged. On the 1722 family the CLI is
// absent: a recovered 3.1.3-compatible Tizen dotnet host is shipped in native/dotnet1720 and copied (sha256
// checked) to /dev/shm/vetro-dotnet1720, the path proven executable as root with UEP armed. Other sets keep
// the old signed dotnet-launcher fallback.
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var CLI = '/usr/bin/dotnet';
var LAUNCHER = '/usr/bin/dotnet-launcher';
var SHM = '/dev/shm/vetro-dotnet1720';
var DOTNET_SHA = 'ca7a9cf09509674855915abb6b96b8e6af3f087e1bd4a534d3ebf8555a58da22';
function executable(file) {
    try { fs.accessSync(file, 1); return true; } catch (e) { return false; }
}
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function is1722() {
    try {
        var text = fs.readFileSync('/etc/prd_info.ini', 'utf8');
        return /Version\s*=\s*T-[A-Z0-9]+-1722\./i.test(text);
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
exports.command = function () {
    if (executable(CLI)) return CLI;
    if (is1722() && ensureShm()) return SHM;
    if (executable(LAUNCHER)) return LAUNCHER + ' --standalone';
    return CLI;
};
exports.ensureShm = ensureShm;
