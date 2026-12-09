'use strict';

// Tizen 10 vddebugmenu bootstrap. This is deliberately opt-in: the sequence
// is firmware-specific and must never be selected from a model/year guess.
var SENTINEL = 'VETRO_VDDEBUG_DONE_';
var BEGIN = 'VETRO_VDDEBUG_BEGIN_';
var END = 'VETRO_VDDEBUG_END_';

// vddebugmenu echoes stdin. A marker embedded in the echoed command is not
// proof that the privileged command ran. The official tvroot.sh waits for a
// line beginning with the marker (not necessarily ending there): this TV can
// append the menu separator to the same line. Accept that suffix, but never
// accept a marker occurring after `echo ` in the echoed input.
function hasMarkerLine(output, marker) {
    var lines = output.replace(/\r/g, '').split('\n');
    for (var i = 0; i < lines.length; i++) if (lines[i].indexOf(marker) === 0) return true;
    return false;
}

// Firmware 1722.x and 1740.x (Tizen 6.5, late 2026) check the task name and answer this instead of running it, for any
// name holding a shell character. Every line Vetro sends at the task prompt holds some, so the same answer comes on every
// attempt: the run ends at once with its own code (vddebugTaskRefused) instead of a desync or a timeout. Older menus print
// only "[VDDEBUG] Invalid Task Name" (a name too long or unreadable), never this suffix; our echoed input never holds it.
var TASK_REFUSED = 'Invalid Task Name (contains forbidden characters)';

// The menu prints its titles and prompts itself; none of these strings can come
// from echoing our own input, so they prove the menu moved to that stage. The
// first entry is the top menu: on some builds the password line alone shows the
// menu, on others `Please Select a menu` comes first — accept either.
var PACED_PLAN = [
    {send: '20089999\n', label: 'password', wait: {text: ['[ VDTizen Debug Menu ]', 'Please Select a menu']}},
    {send: '94\n', label: 'logging', wait: {text: ['Logging Framework Menu']}},
    {send: '7\n', label: 'bypass', wait: {text: ['Dlog ByPass List Menu']}},
    {send: '1\n', label: 'register-1', wait: {text: ['Please Select TASK NAME']}},
    {send: 'x;pkill -f dlogd_sdb;#\n', label: 'kill-dlog', wait: {text: ['Dlog ByPass List Menu']}},
    {send: '1\n', label: 'register-2', wait: {text: ['Please Select TASK NAME']}}
    // the task step and the exit step are appended at run time (they need the markers)
];

function run(client, command, options) {
    options = options || {};
    var trace = typeof options.log === 'function' ? options.log : function () {};
    var rawTrace = typeof options.rawLog === 'function' ? options.rawLog : function () {};
    var timeout = options.timeout || 30000;
    var paced = !!options.paced;
    var stepTimeout = options.stepTimeout || 8000;
    var stream;
    // The CLI command `shell 0 hyperuart_vddebugmenu` maps to the wire
    // service `shell:0 hyperuart_vddebugmenu`. Without the shell: prefix the
    // TV closes the local stream before sending OKAY/open.
    var service = 'shell:0 hyperuart_vddebugmenu';
    trace('stream-create', service);
    try { stream = client.createStream(service); }
    catch (e) { trace('stream-create-error', String(e.message || e)); return Promise.reject(e); }
    return new Promise(function (resolve, reject) {
        var output = '', settled = false, timer, stepTimer, stepTimers = [];
        // Keep the task markers short: the menu can echo oversized task names
        // without executing them.
        var id = Math.random().toString(16).slice(2, 8);
        var begin = 'VB' + id;
        var end = 'VE' + id;
        var done = 'VD' + id;
        trace('markers', 'begin=' + begin + ' end=' + end + ' done=' + done);
        function finish(error) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(stepTimer);
            stepTimers.forEach(clearTimeout);
            try { stream.removeAllListeners(); stream.close(); } catch (ignored) {}
            if (error) {
                trace('diagnosis', JSON.stringify({
                    code: error.code || error.message || String(error),
                    bytes: output.length,
                    paced: paced,
                    echoedDone: output.indexOf('echo ' + done + ';#') >= 0,
                    markerLineDone: hasMarkerLine(output, done),
                    markerLineBegin: hasMarkerLine(output, begin),
                    markerLineEnd: hasMarkerLine(output, end)
                }));
            }
            trace('finish', error ? (error.code || error.message || String(error)) : 'sentinel');
            rawTrace('event', 'finish ' + (error ? (error.code || error.message || String(error)) : 'sentinel'));
            if (error) reject(error); else resolve(output);
        }
        timer = setTimeout(function () {
            var e = new Error('vddebugmenu timeout'); e.code = 'vddebugTimeout'; finish(e);
        }, timeout);
        // Paced mode: after a line is written, wait for the menu text that the
        // next line depends on. Matching only the bytes that arrived since this
        // step was sent keeps a menu title printed in an earlier stage from
        // satisfying the wait (e.g. "Dlog ByPass List Menu" appears twice).
        var waiter = null;
        function checkWaiter() {
            if (!waiter || settled) return;
            var segment = output.slice(waiter.from);
            var hit = false, i;
            if (waiter.marker) hit = hasMarkerLine(segment, waiter.marker);
            else for (i = 0; i < waiter.text.length; i++) if (segment.indexOf(waiter.text[i]) >= 0) { hit = true; break; }
            if (!hit) return;
            var matched = waiter;
            waiter = null;
            clearTimeout(stepTimer);
            stepTimer = null;
            trace('step-ok', matched.label);
            advance(matched.next);
        }
        function sendStep(step, next) {
            if (settled) return;
            waiter = {from: output.length, text: step.wait && step.wait.text, marker: step.wait && step.wait.marker, label: step.label, next: next};
            // A step with no wait (the final exit lines) needs nothing after it.
            if (!waiter.text && !waiter.marker) {
                waiter = null;
                stream.write(step.send, function (error) {
                    rawTrace('tx', step.send);
                    trace('step-write', 'label=' + step.label + ' bytes=' + step.send.length + (error ? ' error=' + String(error.message || error) : ' ok'));
                    if (error) finish(error);
                });
                return;
            }
            stepTimer = setTimeout(function () {
                var e = new Error('vddebugmenu desync at ' + step.label);
                e.code = 'vddebugDesync';
                e.step = step.label;
                finish(e);
            }, stepTimeout);
            stream.write(step.send, function (error) {
                rawTrace('tx', step.send);
                trace('step-write', 'label=' + step.label + ' bytes=' + step.send.length + (error ? ' error=' + String(error.message || error) : ' ok'));
                if (error) return finish(error);
            });
        }
        var plan = null;
        function advance(i) {
            if (settled) return;
            if (i >= plan.length) return;
            sendStep(plan[i], i + 1);
        }
        stream.on('data', function (chunk) {
            var text = chunk.toString();
            output += text;
            rawTrace('rx', text);
            trace('data', 'bytes=' + chunk.length + ' total=' + output.length + ' tail=' + JSON.stringify(output.slice(-160)));
            if (hasMarkerLine(output, done)) {
                trace('done-marker', 'received marker-line bytes=' + output.length);
                finish(null);
                return;
            }
            if (output.indexOf(TASK_REFUSED) >= 0) {
                var refused = new Error('vddebugmenu refused the task name');
                refused.code = 'vddebugTaskRefused';
                finish(refused);
                return;
            }
            checkWaiter();
        });
        stream.on('error', function (e) { trace('stream-error', String(e.message || e)); e.code = e.code || 'vddebugStreamError'; finish(e); });
        stream.on('end', function () { trace('stream-end', 'settled=' + settled); if (!settled) { var e = new Error('vddebugmenu closed'); e.code = 'vddebugClosed'; finish(e); } });
        stream.on('open', function () {
            trace('stream-open', 'profile=' + (paced ? 'paced' : 'generic'));
            // The menu must finish each transition before receiving the next
            // line. The generic profile uses the published one-shot sequence;
            // paced mode sends one line per prompt, which also recovers TVs
            // whose top menu eats a line of the batch and then exits (#397).
            var task = 'x;echo ' + begin + ';' + command + ';echo ' + end + ';echo ' + done + ';#\n';
            if (!paced) {
                var steps = ['20089999\n94\n7\n1\nx;pkill -f dlogd_sdb;#\n1\n' + task + '99\n99\n99\n'];
                function send(i) {
                    if (settled || i >= steps.length) return;
                    stream.write(steps[i], function (error) {
                        rawTrace('tx', steps[i]);
                        trace('step-write', 'index=' + i + ' bytes=' + steps[i].length + (error ? ' error=' + String(error.message || error) : ' ok'));
                        if (error) return finish(error);
                        if (i + 1 < steps.length) {
                            var wait = options.stepDelay === undefined ? 1000 : options.stepDelay;
                            trace('step-wait', 'after=' + i + ' ms=' + wait);
                            var t = setTimeout(function () { send(i + 1); }, wait);
                            stepTimers.push(t);
                        }
                    });
                }
                send(0);
                return;
            }
            plan = PACED_PLAN.slice();
            // After the second register the menu reads the task name; wait for
            // the end marker, which proves the command was handed to system().
            // The done marker (VD) still resolves the run in the data handler.
            plan.push({send: task, label: 'task', wait: {marker: end}});
            plan.push({send: '99\n99\n99\n', label: 'exit', wait: null});
            advance(0);
        });
    });
}

module.exports = {run: run, SENTINEL: SENTINEL, TASK_REFUSED: TASK_REFUSED};
