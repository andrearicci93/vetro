'use strict';
// Every *.test.cjs in its own Node process, several at a time, with the application tests' runner (30 s per suite here).
// VETRO_TEST_JOBS=1 runs them one after another.
require('../../app/tests/run.cjs').run(__dirname, {timeoutMs: 30000,
  slowFirst: ['update-compat.test.cjs', 'sdb-tunnel.test.cjs', 'root-preflight-capture.test.cjs', 'root-agent.test.cjs']});
