'use strict';
var dotnet = require('./dotnet.js');
// Read-only TV audio/source state for MQTT, independent of the foreground widget. Asked every 10 s while a broker is connected.
//
// First choice: four vconf reads with buxton2ctl, about 34 ms on a Q80A (fw 2310.0, measured 2026-11-21), no dotnet process:
// - memory/system/source_type: the input (0 TV, 13-16 HDMI 1-4, 33 DisplayPort on Samsung's monitors). The Frame 2023
//   (LS03B, Tizen 6.5, #422) leaves it at -1 on HDMI 2-4 and in Art Mode; then the same read asks for the text key the TV's
//   own service writes (memory/tvs/sourcetype, "SOURCE_TYPE_HDMI2") and the app on screen, and the text counts only while the
//   Live TV app (tv-viewer, which shows TV and HDMI) is that app: Samsung's Home decides its own current source the same way,
//   and the text keeps the last input in Art Mode and under an app. Both keys are in the stock key list of 6.0, 6.5, 9 and 10
//   (read from the firmware, not tried on a TV);
// - file/private/sound/volume/Master: the master volume as Samsung's audio library keeps it (libtizen-audio, same key on
//   6.0, 6.5 and 9); it read 14 when sound_manager_get_master_volume did;
// - memory/org.tizen.tv-viewer/mute_status: the mute of the TV's own key. The audio API's mute stays false when the TV is
//   muted that way (dock/src/Native/Sound.cs); tv-viewer (6.0) and volume-app (6.5, 9) keep it here;
// - file/private/sound/volume/MasterMuteOn: the audio library's own mute, for a mute set through the API.
// A fifth read gives the power state: memory/pm/state is deviced's own state (1 picture on, 2 dimmed, 3 picture off: the
// Q80A read 1 and 3 around Picture Off, 2026-11-19), the same key the input helper reads. Home Assistant gets On or Standby.
// Fallback, when none of those can be read (no buxton2ctl): native/TvState.dll, a dotnet process each time (about 120 ms on
// the Q80A, more on 2 GB TVs).
// The same command reads the channel on screen from Vetro's tuner, while it runs: the tuner rewrites a small JSON file next
// to its pid file at every channel change (tuner/src/Core/ChannelFile.cs). It is read through the root agent like the rest,
// because the service may not be allowed to open the tuner's files itself on every TV. Only kept while the input is TV.
// Playback, for the apps' own players (Netflix, YouTube, Prime Video, Apple TV, Jellyfin), read the same way: the
// interrupt count of the hardware video decoder (DECODERS below, in /proc/interrupts) and the video plane of the compositor
// (the VD row of `enlightenment_info -hwc_wins`, its destination rectangle on screen). Decoding with the plane across the
// screen is Playing, decoding in a smaller rectangle is a Preview (YouTube's home tiles, Prime Video's banner), a plane
// with no decoding is Paused, no plane is Idle. The rate is the count's difference between two reads, so the first read
// after a start says nothing. Measured on The Freestyle 2nd Gen (SP-LFF3CLAXXXU, Tizen 8.0, kant-su2e), 2026-11-29:
// 28-90 interrupts/s while playing, 0 within a second of a pause; the two reads take about 7 and 48 ms. TVs without one of
// the decoder lines or that tool get no playback reading (the entity is unavailable), not a guess.
// /proc/interrupts is world-readable, so the service also reads the count itself every second (sample(), main.js): a change
// between decoding and not decoding asks for this read at once, and its rate is then the last second's, not the last 10 s.
var path = require('path');
// Regular expressions compiled once at module load, not on every call.
var QUOTE_RE = /'/g;
var LINE_RE = /^\[(?:memory|system)\] (\S+) = (Int32|Boolean|String): ?(\S*)\s*$/;
var INT_RE = /^-?\d+$/;
var KEYS = {source: 'memory/system/source_type', mute: 'memory/org.tizen.tv-viewer/mute_status',
    volume: 'file/private/sound/volume/Master', apiMute: 'file/private/sound/volume/MasterMuteOn', power: 'memory/pm/state',
    sourceText: 'memory/tvs/sourcetype', front: 'memory/appfw/current_fullscreen_appid'};
var VIEWER = 'org.tizen.tv-viewer', HDMI_TEXT_RE = /^SOURCE_TYPE_HDMI([1-4])$/;
// The shell for one buxton2ctl ($B): the input, and only when it holds no input (a negative number) the two keys of the fallback.
// On a TV whose number is right this costs nothing; otherwise two more reads of about 10 ms each.
function sourceRead(b) {
    return 'S=$(' + b + ' get memory ' + KEYS.source + ' 2>/dev/null); echo "$S"; case "$S" in *"Int32: -"*) ' +
        b + ' get memory ' + KEYS.sourceText + ' 2>/dev/null; ' + b + ' get memory ' + KEYS.front + ' 2>/dev/null;; esac';
}
var TUNER_PID = '/home/owner/vetro-tuner.pid', TUNER_CHANNEL = '/home/owner/vetro-tuner-channel.json';
// The decoder's interrupt line on each chip, a line whose count is taken off it (ref), and the rate (interrupts/s) from which
// the difference counts as decoding. The Freestyle (kant-su2e): imvq-mfc-dec alone, 0 when paused, 28 and more when playing.
// An S95F (QE77S95FATXXU, Tizen 9.0, 25_RSM), 2026-11-30: no line goes quiet on a pause. 800000.sdp_dv runs while the video
// plane is up, also paused (YouTube 25/s paused, 80 playing; Netflix 63 and 120), and sdp_dp_sysi follows the picture's frame
// rate (52 and 92 in those apps, the same paused or playing). sdp_dv minus sdp_dp_sysi was +28 to +37 every second while
// playing, -23 to -26 while paused and 0 with no video, in both apps.
// A row with a model counts only on that chip: the Model line of /etc/prd_info.ini starts with it (the S95F's firmware is
// T-RSM...). The sdp lines' meaning was measured on one chip only, and the same names can exist on other chips with another
// meaning: there the entity stays unavailable rather than showing a wrong Playing or Paused. An exact row matches whole IRQ
// names ("800000.sdp_dv" yes, sdp_dvde or sdp_dvb no). imvq-mfc-dec stays matched by name, as before.
var DECODERS = [{line: 'imvq-mfc-dec', ref: null, minRate: 2},
    {line: 'sdp_dv', ref: 'sdp_dp_sysi', minRate: 10, exact: true, model: 'T-RSM'}];
// Every row, whatever the chip: only to tell "no decoder line at all" from "lines whose chip is not known yet".
var ANY_CHIP = {};
function decoderRows(model) {
    return DECODERS.filter(function (d) { return !d.model || model === ANY_CHIP || typeof model === 'string' && model.indexOf(d.model) === 0; });
}
function decoderGrep(rows) { return rows.map(function (d) { return d.ref ? d.line + '|' + d.ref : d.line; }).join('|'); }
// The decoder part of the root read. The chip is not known on the first read: the shell reads the Model line, prints it, and
// greps the lines of the rows that count there; once it is known, the read for that chip greps only those lines.
function decoderShell(model) {
    var head = model === undefined ? 'M=$(sed -n "s/^Model=//p" /etc/prd_info.ini 2>/dev/null | head -n 1); echo "MODEL|$M"; G=\'' +
        decoderGrep(decoderRows(null)) + "'; " + DECODERS.filter(function (d) { return d.model; }).map(function (d) {
            return 'case "$M" in ' + d.model + '*) G="$G|' + decoderGrep([d]) + '" ;; esac; ';
        }).join('') : "G='" + decoderGrep(decoderRows(model)) + "'; ";
    return head + 'if grep -qE "$G" /proc/interrupts 2>/dev/null; then grep -E "$G" /proc/interrupts | sed "s/^/IRQ|/"; ' +
        'E=/usr/bin/enlightenment_info; if [ -x $E ]; then echo "HWC|ok"; $E -hwc_wins 2>/dev/null | sed "s/^/HWC|/"; fi; fi; true';
}
var MODEL_RE = /^MODEL\|([^;\r\n]*)/m;
var RAW_IRQ_RE = /^\s*\d+:((?:\s+\d+)+)\s/, RECT_RE = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/;
// A plane at least this share of the screen's width counts as full screen (a scope film letterboxed is 1920x872, Prime Video's
// banner 1344, Netflix's home preview 1790 on the S95F).
var FULL_WIDTH = 0.95;
// How long the decoder must stay quiet before it counts as stopped (Paused). A stream that is starting (or a Jellyfin transcode
// that is catching up) feeds it in bursts: about 1 s of decoding, then 4-5 s of nothing (Jellyfin, 2026-11-29). So for the
// first 30 s after the video plane appears a pause needs 6 s of quiet; after that 1 s, so a real pause shows within 1-2 s.
var PAUSE_AFTER_MS = 1000, PAUSE_AFTER_START_MS = 6000, START_MS = 30000;
var READ = 'B=/usr/bin/buxton2ctl; if [ -x $B ]; then ' +
    sourceRead('$B') + '; $B get memory ' + KEYS.mute + ' 2>/dev/null; ' +
    '$B get system ' + KEYS.volume + ' 2>/dev/null; $B get system ' + KEYS.apiMute + ' 2>/dev/null; ' +
    '$B get memory ' + KEYS.power + ' 2>/dev/null; fi; ' +
    'P=$(cat ' + TUNER_PID + ' 2>/dev/null); case "$P" in ""|*[!0-9]*) ;; *) if [ -d /proc/$P ]; then echo "TUNER|$P"; ' +
    'echo "CHANNEL|$(head -c 2048 ' + TUNER_CHANNEL + ' 2>/dev/null | tr -d "\\n")"; fi ;; esac; ' +
    decoderShell(undefined);
// READ is the first read, while the chip is not known; the later ones are the same with the decoder part for the chip it told.
function readCommand(model) { var first = decoderShell(undefined); return READ.slice(0, READ.length - first.length) + decoderShell(model); }
// One read, for a rule's condition (the Remapper's "only when the screen is on / off"): asked when the rule fires, not polled.
var POWER_READ = '[ -x /usr/bin/buxton2ctl ] && /usr/bin/buxton2ctl get memory ' + KEYS.power + ' 2>/dev/null; true';
var TUNER_RE = /^TUNER\|(\d+)$/m, CHANNEL_RE = /^CHANNEL\|(\{.*\})$/m;

// The input from the text key, as a source type number (TV 0, HDMI 1-4 13-16), or null: only these five names, and only while
// tv-viewer is the app on screen (#422). Anything else (another input, an empty key, Art Mode, an app) gives no answer, never a guess.
function sourceFromText(text, front) {
    if (front !== VIEWER || typeof text !== 'string') return null;
    if (text === 'SOURCE_TYPE_TV') return 0;
    var m = HDMI_TEXT_RE.exec(text);
    return m ? 12 + +m[1] : null;
}
function sourceName(type) {
    return type === 0 ? 'TV' : type >= 13 && type <= 16 ? 'HDMI' + (type - 12) : type === 33 ? 'DisplayPort' : type === 41 ? 'USB-C' : null;
}
// TvState.dll's JSON line.
function decode(text) {
    var d = JSON.parse(String(text).trim());
    var type = Number.isInteger(d.sourceType) ? d.sourceType : null;
    return {volume: Number.isInteger(d.volume) && d.volume >= 0 && d.volume <= 100 ? d.volume : null,
        muted: typeof d.muted === 'boolean' ? d.muted : null, source: sourceName(type), sourceType: type};
}
// buxton2ctl's lines ("[memory] memory/system/source_type = Int32: 0"). Null when nothing could be read.
function decodeVconf(text) {
    var v = {};
    String(text || '').split('\n').forEach(function (l) {
        var m = LINE_RE.exec(l.trim());
        if (!m) return;
        v[m[1]] = m[2] === 'String' ? m[3] : m[2] === 'Boolean' ? (m[3] === 'True' ? true : m[3] === 'False' ? false : null) : (INT_RE.test(m[3]) ? +m[3] : null);
    });
    var type = Number.isInteger(v[KEYS.source]) ? v[KEYS.source] : null, fromText = null;
    if (type === null || type < 0) fromText = sourceFromText(v[KEYS.sourceText], v[KEYS.front]);
    if (fromText !== null) type = fromText;
    var volume = Number.isInteger(v[KEYS.volume]) && v[KEYS.volume] >= 0 && v[KEYS.volume] <= 100 ? v[KEYS.volume] : null;
    var mute = typeof v[KEYS.mute] === 'boolean' ? v[KEYS.mute] : null, apiMute = v[KEYS.apiMute] === 1 ? true : v[KEYS.apiMute] === 0 ? false : null;
    var muted = mute === true || apiMute === true ? true : mute === false || apiMute === false ? false : null;
    if (type === null && volume === null && muted === null) return null;
    var out = {volume: volume, muted: muted, source: sourceName(type), sourceType: type};
    if (fromText !== null) out.sourceFromText = true;
    return out;
}

// deviced's power state (memory/pm/state): 1 normal and 2 dimmed = on, 3 screen off, 4 standby and 5 sleep = standby. Null when
// it could not be read or holds anything else, so Home Assistant shows the entity as unavailable instead of guessing.
function decodePower(text) {
    var m = /^\[memory\] memory\/pm\/state = Int32: (-?\d+)\s*$/m.exec(String(text || ''));
    var v = m ? +m[1] : null;
    return v === 1 || v === 2 ? 'on' : v === 3 || v === 4 || v === 5 ? 'standby' : null;
}

// The tuner's channel, from the TUNER|<pid> and CHANNEL|<json> lines: null unless the file is that running tuner's.
function decodeChannel(text) {
    var t = TUNER_RE.exec(String(text || '')), c = CHANNEL_RE.exec(String(text || ''));
    if (!t || !c) return null;
    var d;
    try { d = JSON.parse(c[1]); } catch (e) { return null; }
    if (!d || d.pid !== +t[1] || !Number.isInteger(d.number) || d.number < 0 || d.number > 99999) return null;
    if (typeof d.name !== 'string' || d.name.length > 200) return null;
    var out = {number: d.number, name: d.name, tvPlus: d.tvPlus === true};
    var p = d.programme;
    // The programme on air, when the tuner knew it (Unix seconds); anything odd is dropped, not guessed.
    if (p && typeof p === 'object' && typeof p.title === 'string' && p.title && p.title.length <= 200 &&
        Number.isInteger(p.start) && Number.isInteger(p.end) && p.start > 0 && p.end > p.start && p.end < 4102444800) {
        out.programme = {title: p.title, start: p.start, end: p.end};
        if (typeof p.nextTitle === 'string' && p.nextTitle && p.nextTitle.length <= 200 && Number.isInteger(p.nextStart) && p.nextStart >= p.end - 1 && p.nextStart < 4102444800) {
            out.programme.nextTitle = p.nextTitle;
            out.programme.nextStart = p.nextStart;
        }
    }
    return out;
}

// The decoder's interrupt counts (decoderCount) and the video plane from the IRQ| and HWC| lines. Null when the TV has no
// known decoder line for its chip (`model`, or the MODEL| line of the same read); plane is null when the compositor shows no
// video, undefined when the tool could not be asked.
function decodeVideo(text, model) {
    var m = decodeModel(text);
    if (m !== undefined) model = m;
    var irq = [], hwc = false, plane = null, screenWidth = 0, st = 4, dst = 12;
    String(text || '').split('\n').forEach(function (l) {
        if (l.indexOf('IRQ|') === 0) { irq.push(l.slice(4)); return; }
        if (l.indexOf('HWC|') !== 0) return;
        if (l === 'HWC|ok') { hwc = true; return; }
        // " No Win_ID Hwc_win zpos ST AC_ST ACTI TRANSI tsurface src_size src_pos FMT dst_pos ...": ST VD is the video plane. The
        // columns are taken from that header: the S95F's table has no TRANSI column (dst_pos is the 12th, not the 13th).
        var t = l.slice(4).trim().split(/\s+/);
        if (t[0] === 'No' && t.indexOf('dst_pos') > 0) { st = t.indexOf('ST'); dst = t.indexOf('dst_pos'); return; }
        var r = t.length > dst && /^\d+$/.test(t[0]) && /^0x/.test(t[1]) ? RECT_RE.exec(t[dst]) : null;
        if (!r) return;
        var rect = {width: +r[1], height: +r[2], x: +r[3], y: +r[4]};
        if (rect.x + rect.width > screenWidth) screenWidth = rect.x + rect.width;
        if (t[st] === 'VD' && !plane) plane = rect;
    });
    var d = decoderCount(irq.join('\n'), model);
    if (!d) return null;
    return {count: d.count, ref: d.ref, minRate: d.minRate, plane: hwc ? plane : undefined, screenWidth: screenWidth};
}

function sumCounts(m) { return m[1].trim().split(/\s+/).reduce(function (a, n) { return a + (+n); }, 0); }
// The decoder's count (all CPUs, all its lines) and its ref line's count from /proc/interrupts as it is (no IRQ| prefix), with
// the rate from which their difference is decoding: {count, ref, minRate}. The first decoder in DECODERS the TV has, among
// the rows that count on its chip (`model`: the Model line; without one, only the rows that need no chip); null without one
// (or without its ref line).
function decoderCount(text, model) {
    var lines = String(text || '').split('\n'), rows = decoderRows(model);
    function named(l, name) {
        return l.trim().split(/\s+/).some(function (t) { return t === name || t.slice(-name.length - 1) === '.' + name; });
    }
    function total(name, exact) {
        var count = null;
        lines.forEach(function (l) {
            var m = l.indexOf(name) >= 0 && (!exact || named(l, name)) ? RAW_IRQ_RE.exec(l) : null;
            if (m) count = (count || 0) + sumCounts(m);
        });
        return count;
    }
    for (var i = 0; i < rows.length; i++) {
        var d = rows[i], count = total(d.line, d.exact), ref = d.ref ? total(d.ref, d.exact) : 0;
        if (count !== null && ref !== null) return {count: count, ref: ref, minRate: d.minRate};
    }
    return null;
}
// The Model line the first read printed (MODEL|T-NKM2DEUC;), '' when the file could not be read, undefined when not asked.
function decodeModel(text) {
    var m = MODEL_RE.exec(String(text || ''));
    return m ? m[1].trim() : undefined;
}
// Decoder interrupts a second between two reads ({count, ref, at}), less the ref line's. Null when it cannot be told: no time
// between them, or a count that went down (a restart of the TV's drivers).
function decoderRate(d, at, prev) {
    if (!prev || !(at > prev.at) || d.count < prev.count || d.ref < prev.ref) return null;
    return ((d.count - prev.count) - (d.ref - prev.ref)) * 1000 / (at - prev.at);
}

// playing, preview, paused or idle from this read and the one before ({count, at}). Null when it cannot be told: no decoder
// line or no compositor tool, no earlier read, or a count that went down (a restart of the TV's drivers). `rate`, when given,
// is the last second's from sample() and is used instead of the difference with the previous read.
function decodePlayback(video, previous, now, rate) {
    if (!video || video.plane === undefined) return null;
    if (!video.plane) return {state: 'idle', video: null, fullscreen: false};
    if (typeof rate !== 'number') {
        rate = decoderRate(video, now, previous);
        if (rate === null) return null;
    }
    var full = video.screenWidth > 0 && video.plane.width >= video.screenWidth * FULL_WIDTH;
    return {state: rate < video.minRate ? 'paused' : full ? 'playing' : 'preview', video: video.plane, fullscreen: full, rate: Math.round(rate)};
}

function Store(execute, now) {
    this.execute = execute; this.now = now || Date.now; this.pending = null; this.lastDecoder = null; this.rate = null; this.decoding = null;
    this.quietSince = null; this.planeSince = null; this.model = undefined; this.command = READ;
}
// The service's own one-second read of /proc/interrupts (main.js): {count, ref, minRate} for this TV's decoder, null when the
// TV has none (the timer stops), undefined while lines are there whose chip the first root read has not told yet.
Store.prototype.decoder = function (text) {
    var d = decoderCount(text, this.model);
    if (d || this.model !== undefined) return d;
    return decoderCount(text, ANY_CHIP) ? undefined : null;
};
// One count read by the service (decoderCount: {count, ref, minRate}). True when the decoder started or stopped since the last sample, so the caller
// reads the full state at once. The rate is kept for 2.5 s for that read. Stopped means quiet for PAUSE_AFTER_MS (longer while
// the stream is starting, see above); a burst in between keeps it decoding.
Store.prototype.sample = function (d) {
    var at = this.now(), prev = this.lastDecoder, rate = decoderRate(d, at, prev), minRate = d.minRate;
    this.lastDecoder = {count: d.count, ref: d.ref, at: at};
    if (rate === null) { this.rate = null; return false; }
    var decoding = rate >= minRate;
    if (decoding) this.quietSince = null;
    else {
        if (this.quietSince === null) this.quietSince = prev.at;
        var hold = this.planeSince !== null && at - this.planeSince < START_MS ? PAUSE_AFTER_START_MS : PAUSE_AFTER_MS;
        if (this.decoding && at - this.quietSince < hold) decoding = true;
    }
    this.rate = {value: decoding ? Math.max(rate, minRate) : rate, at: at};
    var changed = this.decoding !== null && decoding !== this.decoding;
    this.decoding = decoding;
    return changed;
};
Store.prototype.read = function () {
    if (this.pending) return this.pending;
    var self = this;
    var file = path.join(__dirname, '..', 'native', 'TvState.dll');
    function viaDll() {
        return dotnet.confirmCli(self.execute).then(function () {
            var native = 'DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0 ' + dotnet.command() + ' ' + "'" + file.replace(QUOTE_RE, "'\\''") + "'";
            return self.execute(native, 8000);
        }).then(function (r) {
            if (r.exit_code || r.timed_out) throw Error('TV audio/source state unavailable');
            return decode(r.stdout);
        });
    }
    // When the vconf part gives nothing (no buxton2ctl, or keys that do not exist there), the DLL reads the audio and the input.
    this.pending = this.execute(this.command, 8000).then(function (r) {
        if (r.timed_out || r.exit_code) throw Error('TV audio/source state unavailable');
        var model = decodeModel(r.stdout);
        // The chip does not change while the TV runs: later reads skip the Model line and grep only its decoder's lines.
        if (model !== undefined && self.model === undefined) { self.model = model; self.command = readCommand(model); }
        var channel = decodeChannel(r.stdout), d = decodeVconf(r.stdout), video = decodeVideo(r.stdout, self.model), at = self.now();
        var fresh = self.rate && at - self.rate.at <= 2500 ? self.rate.value : undefined;
        var playback = decodePlayback(video, self.lastDecoder, at, fresh);
        if (!video || !video.plane) self.planeSince = null; else if (self.planeSince === null) self.planeSince = at;
        if (fresh === undefined) self.lastDecoder = video ? {count: video.count, ref: video.ref, at: at} : null;
        return (d ? Promise.resolve(d) : viaDll()).then(function (s) {
            // Not from the text key: there TV can also be a Samsung TV Plus channel in tv-viewer, where the tuner's file is an old one.
            s.channel = s.source === 'TV' && !s.sourceFromText ? channel : null;
            s.power = decodePower(r.stdout);
            s.playback = playback;
            return s;
        });
    }).finally(function () { self.pending = null; });
    return this.pending;
};
module.exports = {Store: Store, decode: decode, decodeVconf: decodeVconf, decodeChannel: decodeChannel, decodePower: decodePower,
    decodeVideo: decodeVideo, decodePlayback: decodePlayback, decoderCount: decoderCount, decodeModel: decodeModel, readCommand: readCommand, POWER_READ: POWER_READ, sourceName: sourceName,
    sourceFromText: sourceFromText, sourceRead: sourceRead, KEYS: KEYS, READ: READ};
