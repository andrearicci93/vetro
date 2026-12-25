'use strict';
// A diagnostic report waits 1.5 s between its two CPU samples and starts the other reads at 1.7 s, so they queue behind the second
// sample (downloadDiagnostics in main.js). On a TV that order matters; in a test with fake readers it is only sleep, 1.7 s for each
// report. These two waits run 100 times faster, in the same order. Every other timer, deadlines included, is left alone.
// Load it before service-harness.cjs builds the service.
const real = global.setTimeout;
const SHORT = {1500: 15, 1700: 17};
global.setTimeout = function (fn, ms) {
  const args = Array.prototype.slice.call(arguments);
  if (Object.prototype.hasOwnProperty.call(SHORT, ms)) args[1] = SHORT[ms];
  return real.apply(this, args);
};
