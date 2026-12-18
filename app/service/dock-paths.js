'use strict';
// Where the launcher's own runtime files live — its pid, control FIFO and log, the Home-key claim and the guard
// file — computed once, here, so every module that names them takes the same answer (#455 review point 4: dock.js
// moved the dock's files to a root-only dir while key-routing.js, volume-keys.js and restore.js still named
// /home/owner, so Home routing, the volume keys and the wipe missed the dock there).
//
// The gate is a capability check, not a model guess. A TV with no /usr/bin/dotnet but with
// /usr/bin/dotnet-launcher-inhouse cannot run the stock start shape: dotnet-launcher hands the request to
// launchpad-process-pool and the child it spawns gets nothing (measured on a TU7092-class AKUC build), while
// dotnet-launcher-inhouse --standalone — Samsung's own policy-checker unit shape — does. On such a TV the dock
// runs as root, and its files live in a root-only dir under /run (per boot, tmpfs): the CLR drops capabilities,
// so only root can reach them, and the uid-5001 service gets to the FIFO through the root agent instead of a
// direct open (volume-keys.js falls back to the relay on EACCES, and stays on it). Every other TV keeps
// /home/owner and the stock start — this module resolves the same paths dock.js used to hardcode there.
//
// The gate is synchronous on purpose: device-info.js resolves the firmware and the model async (root agent + TV
// API), and the start script is built at module load, before any of that can arrive. The resolved firmware/model
// can be cross-logged from the diagnostic report for auditability, but nothing here blocks on them, and a TV
// whose model does not match the capability still takes the branch the capability says — the gate is documented
// for testers: a TV with inhouse-but-no-dotnet takes the standalone shape whatever its model is.
var fs = require('fs');

// exists(path) -> bool: fs.existsSync on the TV, a stub in tests. The shape is keyed off exactly the capability
// that makes the standalone start possible (dotnet-launcher-inhouse present) with the stock one gone (dotnet
// absent); both must hold, so a TV with the stock runtime never takes it even when inhouse sits beside it.
function resolve(exists) {
    var standalone = !exists('/usr/bin/dotnet') && exists('/usr/bin/dotnet-launcher-inhouse');
    var RUN_DIR = standalone ? '/run/vetro-dock-tu7092' : '/home/owner';
    return {
        standalone: standalone,
        RUN_DIR: RUN_DIR,
        PID_FILE: RUN_DIR + '/tvlauncher.pid',
        FIFO: RUN_DIR + '/tvlauncher.fifo',
        LOG_FILE: RUN_DIR + '/tvlauncher.log',
        CLAIM: RUN_DIR + '/tvlauncher.homeclaim',
        GUARD: RUN_DIR + '/tvlauncher.guard'
    };
}

var paths = resolve(fs.existsSync);
module.exports = {
    resolve: resolve,
    standalone: paths.standalone,
    RUN_DIR: paths.RUN_DIR,
    PID_FILE: paths.PID_FILE,
    FIFO: paths.FIFO,
    LOG_FILE: paths.LOG_FILE,
    CLAIM: paths.CLAIM,
    GUARD: paths.GUARD,
    // The stock shape whatever this TV resolves to: a standalone TV may still carry the /home/owner copies from a
    // stock-shaped build, and Restore's wipe removes both dirs (restore.js). An exists() that answers nothing is
    // a TV with neither binary — the stock shape.
    STOCK: resolve(function () { return false; })
};