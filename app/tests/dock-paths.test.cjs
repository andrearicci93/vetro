'use strict';
// dock-paths.js: the launcher's runtime dir and the derived paths, in both shapes. The gate keys off exactly the
// capability that makes the standalone start necessary — dotnet-launcher-inhouse present, plain dotnet absent.
const assert = require('assert').strict;
const paths = require('../service/dock-paths.js');
const exists = list => p => list.indexOf(p) >= 0;

// The standalone shape: inhouse without dotnet — the root-only, per-boot dir.
const standalone = paths.resolve(exists(['/usr/bin/dotnet-launcher-inhouse']));
assert.equal(standalone.standalone, true, 'inhouse without dotnet: the standalone shape');
assert.equal(standalone.RUN_DIR, '/run/vetro-dock-tu7092');
assert.equal(standalone.PID_FILE, '/run/vetro-dock-tu7092/tvlauncher.pid');
assert.equal(standalone.FIFO, '/run/vetro-dock-tu7092/tvlauncher.fifo');
assert.equal(standalone.LOG_FILE, '/run/vetro-dock-tu7092/tvlauncher.log');
assert.equal(standalone.CLAIM, '/run/vetro-dock-tu7092/tvlauncher.homeclaim');
assert.equal(standalone.GUARD, '/run/vetro-dock-tu7092/tvlauncher.guard');

// Stock: the stock runtime present — the wrapper works there, never standalone even with inhouse beside it.
const stockRuntime = paths.resolve(exists(['/usr/bin/dotnet', '/usr/bin/dotnet-launcher-inhouse']));
assert.equal(stockRuntime.standalone, false, 'dotnet present: the stock start shape');
assert.equal(stockRuntime.RUN_DIR, '/home/owner');

// Neither binary: nothing to run the standalone shape with — stock.
const none = paths.resolve(exists([]));
assert.equal(none.standalone, false, 'no inhouse: no standalone shape');
assert.equal(none.RUN_DIR, '/home/owner');
assert.equal(none.PID_FILE, '/home/owner/tvlauncher.pid');
assert.equal(none.FIFO, '/home/owner/tvlauncher.fifo');
assert.equal(none.LOG_FILE, '/home/owner/tvlauncher.log');
assert.equal(none.CLAIM, '/home/owner/tvlauncher.homeclaim');
assert.equal(none.GUARD, '/home/owner/tvlauncher.guard');

// The module's own resolution is a full shape too (whatever this machine is), and STOCK is the stock shape for
// the wipe that removes both dirs (restore.js).
assert.equal(typeof paths.standalone, 'boolean');
assert.equal(typeof paths.RUN_DIR, 'string');
assert.equal(paths.STOCK.standalone, false);
assert.equal(paths.STOCK.RUN_DIR, '/home/owner');
assert.equal(paths.STOCK.PID_FILE, '/home/owner/tvlauncher.pid');
assert.equal(paths.STOCK.FIFO, '/home/owner/tvlauncher.fifo');
assert.equal(paths.STOCK.LOG_FILE, '/home/owner/tvlauncher.log');
assert.equal(paths.STOCK.CLAIM, '/home/owner/tvlauncher.homeclaim');
assert.equal(paths.STOCK.GUARD, '/home/owner/tvlauncher.guard');

console.log('PASS dock paths: the runtime dir follows the capability — inhouse without dotnet takes the root-only /run dir, every other TV keeps /home/owner, and the stock shape is available for the wipe');