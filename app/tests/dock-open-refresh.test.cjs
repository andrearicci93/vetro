'use strict';
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.resolve(__dirname, '../../dock/src/Program.cs'), 'utf8');

function extractMethod(signature) {
    const start = src.indexOf(signature);
    assert.ok(start >= 0, 'found ' + signature);
    const open = src.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
            depth--;
            if (depth === 0) return src.slice(open, i + 1);
        }
    }
    throw new Error('unterminated method: ' + signature);
}

const openTasks = extractMethod('private static void OpenTasks()');
const onRefresh = extractMethod('private static byte OnTaskOpenRefresh(IntPtr data)');
const stopTimers = extractMethod('private static void StopTaskTimers()');

assert.ok(!openTasks.includes('RefreshTasks('), 'OpenTasks must not start task refresh synchronously on first frame');
assert.ok(!openTasks.includes('_choiceSrcs[i].Request()'), 'OpenTasks must not start choice requests synchronously on first frame');
assert.ok(!openTasks.includes('StartChoicePoll()'), 'OpenTasks must defer StartChoicePoll off first frame');
assert.ok(openTasks.includes('ecore_timer_add(TaskOpenRefreshDelaySeconds, TaskOpenRefreshCb'), 'OpenTasks schedules deferred refresh timer');
assert.ok(openTasks.includes('ecore_timer_del(_taskOpenRefreshTimer)'), 'OpenTasks cancels any prior deferred refresh timer');

assert.ok(onRefresh.includes('if (!_tasksOn) return 0;'), 'OnTaskOpenRefresh aborts if Control center already closed');
assert.ok(onRefresh.includes('RefreshTasks(true);'), 'OnTaskOpenRefresh triggers task refresh');
assert.ok(onRefresh.includes('_choiceSrcs[i].Request()'), 'OnTaskOpenRefresh triggers choice card refresh');
assert.ok(onRefresh.includes('StartChoicePoll();'), 'OnTaskOpenRefresh starts choice polling');
assert.ok(onRefresh.includes('return 0;'), 'OnTaskOpenRefresh is one-shot (ECORE_CALLBACK_CANCEL)');

assert.ok(stopTimers.includes('ecore_timer_del(_taskOpenRefreshTimer)'), 'StopTaskTimers cancels pending deferred refresh');

console.log('PASS dock OpenTasks defers task and choice refreshes via OnTaskOpenRefresh');
