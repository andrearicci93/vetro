'use strict';
// appzone hides /usr/lib/systemd (dummy bind), but busctl/systemctl are shipped and only need
// libsystemd-shared-244.so. Keep a copy in /dev/shm so root commands with LD_LIBRARY_PATH=/dev/shm work.
var fs = require('fs'), path = require('path');
var SRC = path.join(__dirname, '..', 'native', 'libsystemd-shared-244.so');
var DST = '/dev/shm/libsystemd-shared-244.so';
function ensure() {
    try {
        if (!fs.existsSync('/dev/shm') || !fs.existsSync(SRC)) return false;
        if (fs.existsSync(DST) && fs.statSync(DST).size === fs.statSync(SRC).size) return true;
        var tmp = DST + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, fs.readFileSync(SRC));
        fs.renameSync(tmp, DST);
        return true;
    } catch (e) { return false; }
}
exports.ensure = ensure;
exports.DST = DST;
