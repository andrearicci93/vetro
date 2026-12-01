'use strict';
// Fast volume over MQTT: the volume and mute read again as soon as the remote's Vol+, Vol- or Mute goes down, then every
// INTERVAL_MS while the key is held and for AFTER_MS after the last key, and published when they change. The TV's full state is
// read every 10 s (main.js), so without this a press reached Home Assistant up to 10 s late and a held key showed one jump.
// Measured on an S95F (QE77S95FATXXU, Tizen 9.0), 2026-11-30: the volume setting changed 20-160 ms after a key went down (mostly
// 30-70 ms), and a held Vol+ stepped it about every 150 ms until release (13 to 36 in 2.3 s).
// The keys come from the remote interception when it holds the remote, else from a helper that only listens (main.js).

var CODES = {'66': true, '67': true, '68': true};   // Mute, Vol-, Vol+ on Samsung's remotes (volume-keys.js)
var INTERVAL_MS = 150, AFTER_MS = 800;
// A held key whose release never came (the helper stopped in between) stops the reads after this long. Vol+ from 0 to 100
// takes about 15 s.
var HELD_MAX_MS = 20000;

// read() resolves {volume, muted} (either may be null) or null; publish(value) sends it. opts: now, setTimeout, clearTimeout (tests).
function VolumeWatch(read, publish, opts) {
    opts = opts || {};
    this.read = read; this.publish = publish;
    this.now = opts.now || Date.now; this.setTimeout = opts.setTimeout || setTimeout; this.clearTimeout = opts.clearTimeout || clearTimeout;
    this.held = false; this.heldSince = 0; this.lastKeyAt = 0; this.timer = null; this.busy = false; this.last = null;
}
// One remote event ({code, action: down, repeat or up}). True when it was a volume key.
VolumeWatch.prototype.key = function (event) {
    if (!event || !CODES[String(event.code)]) return false;
    var at = this.now();
    if (event.action !== 'up' && !this.held) this.heldSince = at;
    this.held = event.action !== 'up'; this.lastKeyAt = at;
    if (!this.timer && !this.busy) {
        // A new burst: the value Home Assistant holds may have changed since (the 10 s read, another remote), so the first read
        // is always sent.
        this.last = null;
        this.tick();
    }
    return true;
};
VolumeWatch.prototype.tick = function () {
    var self = this;
    self.timer = null; self.busy = true;
    return Promise.resolve().then(function () { return self.read(); }).then(function (v) {
        if (!v) return;
        var key = v.volume + '|' + v.muted;
        if (key !== self.last) { self.last = key; self.publish(v); }
    }).catch(function () { /* the next read or the 10 s read sends it */ }).then(function () {
        self.busy = false;
        var at = self.now();
        if (self.held && at - self.heldSince > HELD_MAX_MS) self.held = false;
        if (self.held || at - self.lastKeyAt < AFTER_MS) self.timer = self.setTimeout(function () { self.tick(); }, INTERVAL_MS);
    });
};
VolumeWatch.prototype.stop = function () {
    if (this.timer) this.clearTimeout(this.timer);
    this.timer = null; this.held = false;
};

module.exports = {VolumeWatch: VolumeWatch, CODES: CODES, INTERVAL_MS: INTERVAL_MS, AFTER_MS: AFTER_MS, HELD_MAX_MS: HELD_MAX_MS};
