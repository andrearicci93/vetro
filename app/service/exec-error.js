'use strict';
// Diagnostic reports carry a failure code from a fixed vocabulary, never the
// command output. Readers attach it to the Error they already throw.
var CODES = ['no-root-agent', 'command-timeout', 'command-missing', 'command-failed', 'incomplete', 'unreadable', 'not-requested', 'agent-busy', 'ta-refused'];
function failed(r, message) {
    var error = new Error(message);
    // 127 is the shell's "command not found": on a TV whose systemd was built without busctl every settings,
    // network and dns read ends there, and "command-failed" sends the reader looking for a bug in the command
    // (UN43BU8000GXZD, T-KSU2EBUABC-1722.0: busctlRc=127, three sections unavailable).
    error.code = r && r.timed_out ? 'command-timeout' : r && r.exit_code === 127 ? 'command-missing' : 'command-failed';
    if (r && !r.timed_out && Number.isInteger(r.exit_code)) error.exitCode = r.exit_code;
    return error;
}
function coded(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
}
module.exports = {CODES: CODES, failed: failed, coded: coded};
