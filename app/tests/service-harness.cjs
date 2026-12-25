'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
module.exports = function loadService(root, options) {
  options = options || {};
  let router;
  // The service starts its TV work when its server listens (becomeOwner in main.js): the fake server keeps the handlers and
  // "listens" once the whole file has run, as the real one does on a later tick.
  const serverEvents = {};
  // The diagnostic export waits for real: two monitor samples 1.5 s apart, and the other reads 1.7 s in, so they queue behind the second
  // sample (downloadDiagnostics in main.js). A suite that exports a dozen reports waited 19 s for it. Both waits run 100 times faster here,
  // in the same order; every other timer keeps its time. diagnostic-quality.test.cjs tests twoSamples itself.
  const report = require(path.join(root, 'service/diagnostic-report.js'));
  const shortWaits = function (fn, ms) { return setTimeout(fn, ms === 1700 ? 17 : ms); };
  const dependencies = {
    './diagnostic-report.js': Object.assign({}, report, { twoSamples: function (snapshot, gapMs, totalMs) { return report.twoSamples(snapshot, gapMs / 100, totalMs); } }),
    fs: { readFileSync: function () { return ''; } },
    http: { createServer: function (fn) { router = fn; return { listen: function () {}, on: function (ev, cb) { serverEvents[ev] = cb; } }; } },
    './mqtt-bridge.js': Object.assign({},require('../service/mqtt-bridge.js'),{ MqttBridge: function (getTelemetry,onMessage) { this.onMessage=onMessage;this.event=function(){};this.connected=false; this.start = function () {};this.setTopics=function(){};this.channelCommandTopic=function(){return 'vetro/tv/channel/set'};this.backlightCommandTopic=function(){return 'vetro/tv/backlight/set'};this.status=function(){return {connected:false,state:'disabled',events:[]}};this.configure=function(){};this.publish=function(){throw Error('MQTT disconnected')}; } })
  };
  const context = vm.createContext({
    require: function (name) {
      return options.dependencies && Object.prototype.hasOwnProperty.call(options.dependencies, name) ? options.dependencies[name] : Object.prototype.hasOwnProperty.call(dependencies, name) ? dependencies[name]
        : name[0] === '.' ? require(path.join(root, 'service', name)) : require(name);
    }, __dirname: path.join(root, 'service'), module: {exports: {}}, Buffer, process, console, setTimeout: options.setTimeout || shortWaits, clearTimeout: options.clearTimeout || clearTimeout, setInterval: options.setInterval || setInterval, clearInterval
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'service/main.js'), 'utf8'), context);
  if (serverEvents.listening && options.listen !== false) serverEvents.listening();
  return { context: context, router: router, lifecycle: context.module.exports };
};
