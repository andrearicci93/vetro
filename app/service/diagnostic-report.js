'use strict';
// Default reports use a per-section allowlist. Even an encrypted full report
// keeps the input protections and the separate firmware key consent checks.
var settings = require('./tv-settings.js').ITEMS;
var buildInfo = require('./build-info.js');
var execError = require('./exec-error.js');
// Regular expressions compiled once at module load, not on every call.
var SAFE_TOKEN_RE = /^[A-Za-z0-9_./ -]+$/;
var SENSITIVE_TOKEN_RE = /(?:\d{1,3}\.){3}\d{1,3}|(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2}|https?:|\/home\/|\/opt\/usr\/|\/Users\//i;
var MENU_ID_RE = /^[A-Za-z0-9_./+() -]+$/;
var MENU_ID_PUNCT_RE = /[+()]/g;
var HASH_RE = /^[a-f0-9]{64}$/;
var SAFE_TEXT_RE = /^[A-Za-z0-9 .,()_\-\/&+:']{1,100}$/;
var SENSITIVE_TEXT_RE = /(?:\d{1,3}\.){3}\d{1,3}|https?:|\/home\/|\/opt\/|\/Users\//i;
var PRIVILEGE_RE = /^(?:tizen|samsung)\/[A-Za-z0-9_.\/-]{1,80}$/;
var ADDRESS_START_RE = /^(?:\d|[a-f0-9]*:)/i;
var LAUNCHER_RE = /tizentube/i;
function token(v) {
    if (typeof v !== 'string' || v.length > 180 || !SAFE_TOKEN_RE.test(v)) return null;
    if (SENSITIVE_TOKEN_RE.test(v)) return null;
    return v;
}
// Menu ids come from the firmware (for example 'anynet+(hdmicec)'); only the
// address and URL patterns are refused, as in token().
function menuId(v) {
    if (typeof v !== 'string' || v.length > 180 || !MENU_ID_RE.test(v)) return null;
    return token(v.replace(MENU_ID_PUNCT_RE, '')) === null ? null : v;
}
function failure(e) {
    var out = {reason: 'error'};
    if (e && typeof e.code === 'string' && execError.CODES.indexOf(e.code) >= 0) out.reason = e.code;
    if (e && Number.isInteger(e.exitCode) && e.exitCode >= 0 && e.exitCode <= 255) out.exitCode = e.exitCode;
    return out;
}
// Relative and rounded: how stale a widget-posted value is, not when the user was active.
function ageMinutes(receivedAt) {
    var seconds = Math.floor(Date.now() / 1000) - numeric(receivedAt);
    return numeric(receivedAt) === null || seconds < -60 ? null : Math.max(0, Math.round(seconds / 60));
}
function numeric(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
// The numbers of the physical inputs the launcher lists (row keys 'source:<type>'): which of Samsung's port types this display has
// (13-16 HDMI, 33 DisplayPort, 41 USB-C, 0 TV). 41 only appears for the Odyssey OLED G8 layout (#314). Nothing but the number is kept.
// The launcher's own log says how an input was switched (with Samsung's icon file, or by the key because none was found, #333): see events.
function inputTypes(v) {
    var out = [];
    list(v, 16).forEach(function (e) { var m = /^source:(\d{1,5})$/.exec(String(e && e.key)); if (m && out.indexOf(+m[1]) < 0) out.push(+m[1]); });
    return out;
}
function boolean(v) { return typeof v === 'boolean' ? v : null; }
function numbers(o, keys) { var out={}; keys.forEach(function(k){out[k]=numeric((o||{})[k]);});return out; }
// Whole days since Samsung's update stack last searched (quick-wins.js gives the date as YYYY-MM-DD, the TV's clock), never the date
// itself. Null when unknown, in the future (a clock reset) or implausibly old.
function searchDays(date, now) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof date === 'string' ? date : '');
    if (!m) return null;
    var days = Math.floor(((now === undefined ? Date.now() : now) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000);
    return days >= 0 && days <= 9999 ? days : null;
}
// Which Home stores the TV has (see dock-catalog.js), yes/no only: the row's source on Tizen 10 was not known from the first exports.
function homeStores(o) { return o && typeof o === 'object' ? flags(o, ['csfsCache', 'mediaCache', 'mainhub', 'mainhubCache', 'mainhubDb']) : null; }
function flags(o, keys) { var out={}; keys.forEach(function(k){out[k]=boolean((o||{})[k]);});return out; }
function hash(v) { return typeof v === 'string' && HASH_RE.test(v) ? v : null; }
// Samsung's own description of a component: plain words only; anything that looks like an address, URL or path is refused.
function text(v) {
    if (typeof v !== 'string' || !SAFE_TEXT_RE.test(v)) return null;
    return SENSITIVE_TEXT_RE.test(v) ? null : v;
}
function privilege(v) { return typeof v === 'string' && PRIVILEGE_RE.test(v) ? v : null; }
function list(v, limit) { return Array.isArray(v) ? v.slice(0,limit||5000) : []; }
function dependencies(v) { return Array.isArray(v)?list(v).map(function(d){return {packageId:token(d.packageId),type:token(d.type),version:token(d.version)};}):null; }
// How far the Vetro screen on the TV got before it sent this report (#101, #104). Step names come from a fixed list;
// the widget's own error texts are not exported, only which steps ran out of time or were skipped.
var STEPS = ['serviceLaunch','tizenObject','webapisObject','productinfo','supportedKeys','serviceReach','remoteApi8001','systeminfoBattery','apps','packages'];
function screenProgress(d){var g=(d||{}).progress;if(!g||typeof g!=='object')return null;var probe=(d||{}).probe||{};
    return {partial:boolean(g.partial),done:numeric(g.done),of:numeric(g.of),next:STEPS.indexOf(g.next)>=0?g.next:null,elapsedSeconds:typeof g.elapsedMs==='number'&&g.elapsedMs>=0?Math.round(g.elapsedMs/1000):null,
        slow:STEPS.filter(function(k){var p=probe[k];return !!(p&&p.ok===false&&/^(no answer|skipped)/.test(String(p.error||'')));}),
        carried:list(d.carried,2).filter(function(k){return k==='apps'||k==='packages';})};}
function choice(v, allowed) { return allowed.indexOf(v) >= 0 ? v : null; }
// A word dotnet.js word() produces for a fallback path: "x", "no-x", or the errno that refused it.
function probeWord(v){ return v==='x'||v==='no-x'||/^E[A-Z0-9]{1,15}$/.test(String(v||'')) ? v : null; }
// A file under Samsung's TV client folder, relative to it ("1.3.15/Tizen.TV.Broadcast.TVService.dll"): Samsung's own file names only.
var CLIENT_FILE_RE=/^[A-Za-z0-9_.-]{1,40}(?:\/[A-Za-z0-9_.-]{1,80}){0,3}$/;
// A copy of the client elsewhere in the firmware (/usr/apps/<Samsung app>/..., /usr/share/dotnet.tizen/...): Samsung paths only.
var CLIENT_PATH_RE=/^\/(?:usr|opt\/usr)\/[A-Za-z0-9_.\/-]{1,200}\.dll$/;
var INPUT_ERRORS={'Saved physical remote is unavailable':'saved-remote-missing','native input helper did not connect':'helper-did-not-connect',
    'unexpected input helper identity':'helper-identity','input helper launch failed':'helper-launch-failed','input helper disconnected; original keys released':'helper-disconnected',
    'select a unique physical remote device':'remote-not-unique','input inventory unavailable':'inventory-unavailable','no root agent connected':'no-root',
    'invalid input authentication':'helper-auth','invalid input sequence':'helper-sequence','invalid input event':'helper-event','oversized input frame':'helper-frame',
    'input listener closed before launch':'listener-closed','no physical remote devices found':'no-remotes','input request cancelled':'cancelled',
    'Replaced by a newer input request':'superseded','input action queue exceeded':'action-queue','remote-input host sent unexpected data':'host-data'};
// The remote bridge's history (main.js inputHistory): each turn as a fixed word, with how many seconds before the export it happened.
var INPUT_STOPS=['quick','rules','lifecycle','auto-off','vetro-ui','listen-idle','request','keys','other'];
function inputTurn(e){
    if(!e||!Number.isInteger(e.secondsAgo)||e.secondsAgo<0)return null;
    var w=e.why, word=e.kind==='connected'?choice(w,['filter','observe']):e.kind==='lost'||e.kind==='ended'||e.kind==='failed'?inputErrorCode(w)||'other'
        :e.kind==='stop'?choice(w,INPUT_STOPS):e.kind==='agent'?choice(w,['up','down']):e.kind==='request'?choice(w,['filter','observe','off']):e.kind==='restore'?'':null;
    return word===null?null:{secondsAgo:e.secondsAgo,event:e.kind+(word?' '+word:'')};}
// With one helper per remote the errors of several remotes come joined with "; " (main.js fillFilter): the first one names them.
// The first is matched as a whole known message, since one of them has "; " of its own.
function inputErrorCode(v){
    if(typeof v!=='string'||!v)return null;
    if(Object.prototype.hasOwnProperty.call(INPUT_ERRORS,v))return INPUT_ERRORS[v];
    var first=Object.keys(INPUT_ERRORS).filter(function(k){return v.indexOf(k+'; ')===0;})[0];
    if(first)return INPUT_ERRORS[first];
    // The same reason with its first letter capitalized (restoreInput throws "No physical remote devices found", the Remapper's
    // listen throws the same words lowercase): the report names the reason instead of falling back to "other", which says nothing.
    var lower=v.toLowerCase();
    first=Object.keys(INPUT_ERRORS).filter(function(k){return k.toLowerCase()===lower;})[0];
    return first?INPUT_ERRORS[first]:'other';
}
function helperError(text){var lines=String(text||'').split('\n').map(function(l){return l.replace(/\/dev\/input\/[A-Za-z0-9_-]{1,32}/g,'<node>').trim();}).filter(function(l){return HELPER_ERROR_RE.test(l);});
    return lines.length?lines[lines.length-1]:null;}
var HELPER_ERROR_RE=/^[A-Za-z]{1,40}Exception: [A-Za-z0-9_ .,<>:-]{1,100}$/;   // a comma too: "write returned -1, expected 16
// The launcher's own log, only the lines about the remote keys it is handed and the windows it draws for them (the volume bar, the
// osd 123), and the Audio card's speaker-selection number. Fixed shapes only: the time of day is cut, Bluetooth addresses never pass
// (the "outputs: <device>" lines are not in the list), an exception message passes only without slashes or quotes.
var DOCK_EVENT_RES=[/^command (?:Show|Hide|Toggle|VolUp|VolDown|VolMute|Receiver|Pad|Rescan|Reload)$/,/^volume: (?:the level cannot be read|level change refused|pill ready|elm_win_add failed)$/,
    /^pad: (?:ready|elm_win_add failed|sent rc=-?\d{1,6}|tuner Audio menu is open|keygrab failed, falling back to focus activation)$/,/^source \d{1,5}: (?:request with icon rc=-?\d{1,6}|no icon, request not sent|no icon, key XF86Discret[A-Za-z0-9]{1,20} rc=-?\d{1,6})$/,/^(?:volume|pad): asset missing [A-Za-z0-9_]{1,40}$/,/^unmute key rc=-?\d{1,6}$/,
    /^outputs: speaker selection -?\d{1,3}, \d{1,3} rows, read in \d{1,6} ms$/,/^outputs: (?:UseTv TV speakers|UseExternal [A-Za-z ()+-]{1,30}) (?:ok|refused \([A-Za-z0-9 .,:=_-]{0,80}\))$/,/^launch com\.samsung\.tv\.csfs rc=-?\d{1,6}$/,/^launch via HbbTV (?:request \d{1,6} ms|failed)$/,/^(?:volume|volume hold|volume tick|fifo|screen): [A-Za-z0-9 .,()_:=-]{1,160}$/,
    /^home: (?:claim (?:granted|refused|unavailable)|window keys (?:on|refused|unavailable)|claimed press from the window|picture check not started rc=-?\d{1,6})$/,
    // Receiver volume driven by the launcher: what it read and sent, in its fixed shapes (a reason why the level cannot be read is a short phrase of its own).
    /^receiver: (?:Receiver volume on|(?:Vetro|Samsung) drives the receiver|Samsung's volume bar (?:off|back on) (?:ok|refused)|the key could not be sent|level read from hdmicec-service pid \d{1,7} at 0x[0-9a-f]{1,8}, mute at 0x[0-9a-f]{1,8}|the receiver's level cannot be read: [A-Za-z0-9 ().,_-]{1,100}; Vol goes to Samsung|XF86Audio(?:RaiseVolume|LowerVolume|Mute) (?:sent|waits), level \d{1,3}(?: muted)?, drawing \d{1,3}|XF86Audio(?:RaiseVolume|LowerVolume) sent after the report of \d{1,3}|(?:receiver reports|no report from the receiver, still) \d{1,3}(?: muted)? after \d{1,5} ms)$/];
// The launcher's last openings (its OpenProbe lines): what opened and how long it took from the key to the first and the last frame of the
// entrance, the key handler's own time and the longest gap between two frames, in ms. Fixed names, numbers only.
var OPEN_RE=/^(?:\d{2}:\d{2}:\d{2}\.\d{3} )?perf open (home|fifo show|fifo toggle|control center|all apps|row rebuild|lists reload): frames=(\d{1,5}) key to first tick ms=(\d{1,6}\.\d) to first frame ms=(\d{1,6}\.\d) to last frame ms=(\d{1,6}\.\d) handler ms=(\d{1,6}\.\d) interval ms max=(\d{1,6}\.\d)$/;
function dockOpenings(text){return String(text||'').split('\n').map(function(l){var m=OPEN_RE.exec(l.trim());return m?{what:m[1],frames:+m[2],firstFrameMs:+m[4],lastFrameMs:+m[5],handlerMs:+m[6],maxGapMs:+m[7]}:null;}).filter(Boolean).slice(-12);}
// A launch through the HbbTV app (#200) keeps only its outcome and timing: which app it was is the user's business.
function dockEvents(text){return String(text||'').split('\n').map(function(l){return l.replace(/^\d{2}:\d{2}:\d{2}\.\d{3} /,'').trim()
        .replace(/^pad: sending .+ (rc=-?\d{1,6})$/,'pad: sent $1')
        .replace(/^launch [A-Za-z0-9_.-]{1,120} via HbbTV request (\d{1,6}) ms$/,'launch via HbbTV request $1 ms').replace(/^launch via HbbTV failed: .*$/,'launch via HbbTV failed');})
    .filter(function(l){return DOCK_EVENT_RES.some(function(re){return re.test(l);});}).slice(-16);}
// The tuner's own log, only its start and its talk with Samsung's TV client, in fixed shapes: EFL's start, which client copy was loaded
// (a firmware path and a version), the first reads with their timings (the channel name after "->" is cut), the window-system wait, a
// silent TV service, and an exception's type (its message can hold paths). Milliseconds since the start are kept.
var TUNER_EVENT_RES=[/^start pid=\d{1,7}(?: [a-z]{1,12})?$/,/^elm_init (?:start|done)$/,/^tvs: client \/(?:usr|opt\/usr)\/[A-Za-z0-9_.\/-]{1,160}\.dll \d{1,4}(?:\.\d{1,6}){1,3}$/,
    /^tvs: (?:current|list|source) r=-?\d{1,6}[A-Za-z0-9 =\[\]:.,-]{0,80}$/,/^tvs: the window system is not up after \d{1,3} s, reading the TV anyway$/,/^tvs: no answer from the TV service after \d{1,3} s$/,
    /^tvs worker: [A-Za-z][A-Za-z0-9_.]{0,80}Exception$/,
    // Its window and whether it shows: the engine, a failed window or pipe, then the last show / hide / takeover lines (Samsung's app ids
    // and states, no paths: a line with a '/' or a quote is dropped).
    /^window up engine=[a-z_]{1,24}$/,/^(?:elm_win_add failed|pipe failed|shown|hidden)$/,/^not shown: no channel list yet, Samsung's live TV keeps the screen$/,
    /^(?:takeover|resume|live): [A-Za-z0-9 .,()>_=-]{1,160}$/,
    // The TV's input as the tuner reads it (Samsung's source type: 0 the tuner, -1 an app or Samsung TV Plus, 13-16 HDMI).
    /^input: source type (?:first|-?\d{1,3}) -> -?\d{1,3} \((?:TV|not the TV tuner)\)$/,
    // The programme lookup found nothing on that try (a line with a title is never kept: the title is what the user watches).
    /^programme try \d: none$/,
    // The guide's reads: a channel with no programmes, a read that failed, or its exception's type (the message is cut), with the count so far.
    /^schedule: (?:empty reply|the TV service gave no schedule) \(\d{1,7} so far\)$/,/^schedule: [A-Za-z][A-Za-z0-9_.]{0,80}Exception$/,
    // Since 0.7.6. Teletext (#369): the tuner stepping aside, whether it passed TTX on to Samsung's live TV because no page had opened (with
    // the return code), or why not (the teletext mode, the app in front as a kind), CH left to the page, the page closing. Subtitles: the
    // tuner stepping aside and coming back (the lines with a channel or a track are not kept).
    /^teletext: (?:stepping aside for the TV's own teletext|CH left to Samsung \(page up\/down\)|page closed, resuming live TV|no page after the press, XF86TTXMIX passed on to Samsung's app rc=-?\d{1,6}|not passed on \(mode (?:-?\d{1,3}|unknown), front (?:Unknown|Own|Tv|Other)(?:, tuner shown)?\))$/,
    /^subtitles: (?:stepping aside for the TV's own subtitles|off again, resuming live TV|active selection unavailable \([A-Za-z][A-Za-z0-9_.]{0,80}Exception\))$/,
    // The launcher's TV Plus tile through the tuner: waiting, what it tuned (a number, as the live lines), or why nothing was tuned.
    /^tvplus: (?:the launcher's TV Plus tile, waiting for Samsung's app in front|no takeover or no front reading here, live TV as before|the current channel cannot be read|the TV is on \d{1,6} \((?:TV Plus|antenna)\)|no TV Plus channel in the list, live TV as before|the TV is already on TV Plus \d{1,6}, showing the tuner without a tune|tuning \d{1,6} \(the (?:last TV Plus channel on screen|first TV Plus channel of the list)\) and showing the tuner|(?:key (?:\d{1,3}|typed)|hide|resume|live|tune) came first, nothing tuned|(?:no live TV within \d{1,3}(?:\.\d{1,3})? s|the input is -?\d{1,3}, not the TV|another app came in front), nothing tuned)$/,
    // Which window has the keys while the tuner shows (on the Q80A the tuner keeps them, so a key meant for Samsung's app reaches only the tuner).
    /^focus: (?:the tuner has the keys|another window has the keys|cannot be read \([A-Za-z][A-Za-z0-9_.]{0,80}Exception\), keys not gated)$/];
function tunerEvents(text){return String(text||'').split('\n').map(function(l){
        var m=/^\+(\d{1,7})ms (.*)$/.exec(l.trim());if(!m)return null;
        var body=m[2].replace(/\bkey (\d+)\b/g,function(line,code){return TYPED_KEY(+code)?'key typed':line;})
            .replace(/^(tvs: .*?) -> .*$/,'$1').replace(/^(tvs worker: [A-Za-z][A-Za-z0-9_.]{0,80}Exception)[:\s].*$/,'$1').replace(/^(schedule: [A-Za-z][A-Za-z0-9_.]{0,80}Exception)[:\s].*$/,'$1').trim();
        return TUNER_EVENT_RES.some(function(re){return re.test(body);})?{ms:+m[1],line:body}:null;}).filter(Boolean).slice(0,50);}
// The tuner's threads, one "name|state|wait|stack" line each (main.js): the thread's name, its state letter, the kernel function it waits
// in, and for a thread stuck in D the function names of its kernel stack. Kernel and thread names only, nothing of the user's.
function tunerThreads(text){return String(text||'').split('\n').map(function(l){var f=l.split('|');if(f.length<3)return null;
        var name=f[0].trim(),state=f[1].trim(),wait=f[2].trim(),stack=String(f[3]||'').trim().split(/\s+/).filter(function(x){return /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(x);}).slice(0,8);
        if(!/^[A-Za-z0-9 ._:#()-]{1,16}$/.test(name)||!/^[RSDTtZXIKWP]$/.test(state))return null;
        return {name:name,state:state,wait:/^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(wait)?wait:null,stack:stack.length?stack:null};}).filter(Boolean).slice(0,64);}
// The firmware section: each item as the TV said it, cut down to what it may be. Numbers in a range, yes/no, or a word from a fixed list.
// A count of 0 from the service is a number, not a missing value: only null and undefined read as nothing.
function intIn(v,min,max){var n=/^-?\d{1,9}$/.test(v==null?'':String(v))?+v:NaN;return Number.isFinite(n)&&n>=min&&n<=max?n:null;}
function bit(v){return v==='1'||v==='true'||v==='True'?true:v==='0'||v==='false'||v==='False'?false:null;}
function frontKind(v){if(typeof v!=='string'||!v)return null;if(/^com\.samsung\.tv\.(?:csfs|home\.media|home\.sidebar|coba\.)/.test(v))return 'samsung-home';
    if(v==='org.tizen.tv-viewer')return 'tv-viewer';if(/^vetrotvapp(?:\.|$)/.test(v))return 'vetro';return 'other';}
// Samsung's universal remote: whether it runs, its current activity, the SPDIF status that stops it taking Vol (2), and its activity list cut
// down to numbers: how many activities, and the values of the fields that say how each one is driven (no names, brands or code sets).
function mbrNumbers(text,field){var out=[],re=new RegExp('"'+field+'"\\s*:\\s*"?(-?\\d{1,4})','g'),m;while((m=re.exec(text))&&out.length<12)out.push(+m[1]);return out;}
function mbrSection(d){
    var raw='';try{raw=/^[A-Za-z0-9+\/=]{0,40000}$/.test(String(d.mbrActivity||''))?Buffer.from(String(d.mbrActivity||''),'base64').toString('utf8'):'';}catch(e){raw='';}
    return {daemon:bit(d.mbrDaemon),activityIndex:intIn(d.mbrIndex,-99,999),spdifStatus:intIn(d.spdifStatus,-9,99),
        activities:raw?{bytes:Math.min(raw.length,99999),count:(raw.match(/"ActivityName"/g)||[]).length,sendIrTypes:mbrNumbers(raw,'SendIRType'),
            audioSources:mbrNumbers(raw,'AudioSource'),deviceTypes:mbrNumbers(raw,'DeviceType'),activityModes:mbrNumbers(raw,'ActivityMode')}:null};
}
// Quick boot's read-only facts (quick-wins.js bootFactsScript): what kind of script the early hook point is on this TV, its size and sha256
// (a vendor file's, not the user's), the four boot markers, Samsung's boot gate and when the three targets became active (ms since boot).
function sha(v){return /^[0-9a-f]{64}$/.test(String(v||''))?String(v):null;}
function bootFacts(d){
    var t={},m=/^(?:(?:basic|graphical|delayed)=\d{1,9})(?:,(?:basic|graphical|delayed)=\d{1,9}){0,2}$/.test(String(d.qbTargets||''))?String(d.qbTargets).split(','):[];
    m.forEach(function(x){var p=x.split('=');t[p[0]]=+p[1];});
    return {bootingStatus:intIn(d.bootingStatus,-9,99),hookKind:choice(d.qbHookKind,['missing','ours','physmap','dispatcher','tizenforge','known','small','other']),hookBytes:intIn(d.qbHookSize,0,999999),
        hookSha:sha(d.qbHookSha),vendorBackup:bit(d.qbBackup),vendorSha:sha(d.qbBackupSha),
        markers:/^[01]{4}$/.test(String(d.qbMarkers||''))?String(d.qbMarkers).split('').map(function(c){return c==='1';}):null,
        targetsMs:Object.keys(t).length?t:null};
}
// The compositor's blur on this firmware (read-only; the lines come from main.js compositorLines). Only yes/no, an EFL version, a count and the
// sha256 of system libraries (the same on every TV of a firmware, so they tell the builds apart; no path, no name). Whether a client may
// actually use the blur is not read here: that needs a window and is left to a probe the owner starts.
function compositorFacts(d){
    var efl=/(\d{1,2}\.\d{1,3}\.\d{1,3})$/.exec(String(d.eflWl2||'').trim());
    return {eflVersion:efl?efl[1]:null,wl2Sha:sha(d.wl2Sha),enlightenmentSha:sha(d.enlightenmentSha),
        wl2BehindBlur:bit(d.wl2BehindBlur),wl2BackgroundBlur:bit(d.wl2BackgroundBlur),elmWlWindowGet:bit(d.elmWlWindowGet),
        blurClientLib:bit(d.blurClientLib),blurServerLib:bit(d.blurServerLib),blurClientSha:sha(d.blurClientSha),
        blurProtocol:bit(d.blurProtocol),blurRectangle:bit(d.blurRectangle),blurVideoCapture:bit(d.blurVideoCapture),blurClients:intIn(d.blurClients,0,999)};
}
function loaderFacts(v){
    var out={cli:null,launcher:null,shm:null,loader:null,hydra:null};
    String(v||'').split(',').forEach(function(p){var m=/^(cli|launcher|shm|loader|hydra)=(-?\d{1,3})$/.exec(p.trim());if(m)out[m[1]]=intIn(m[2],-99,255);});
    return out;
}
function firmwareSection(d){
    var pm=/^ii (\d{1,7}) (-?\d{1,4})$/.exec(String(d.pictureMode||'')),nc=/(\d{1,2}\.\d{1,2}\.\d{1,3})\/?$/.exec(String(d.netcoreapp||''));
    return {rootApp:bit(d.rootApp),rootColdBoot:intIn(d.rootColdBoot,0,9),homeApp:d.homeApp?(['com.samsung.tv.csfs','org.tizen.tv-viewer'].indexOf(d.homeApp)>=0?d.homeApp:'other'):null,
        autoStart:intIn(d.autoStart,0,9),appBooting:intIn(d.appBooting,0,9),firstscreenState:intIn(d.firstscreenState,-9,99),
        showStatus:d.showStatus?choice(d.showStatus,['full','partial','none'])||'other':null,front:frontKind(d.front),homeShown:intIn(d.homeShown,-9,9),
        pictureMode:pm?+pm[1]:null,pictureModeResult:pm?+pm[2]:null,speakerSelection:intIn(d.speakerSelection,-1,99),extVolume:intIn(d.extVolume,-99999,99999)!==null?intIn(d.extVolume,-99999,99999):bit(d.extVolume),mbr:mbrSection(d),displayState:intIn(d.displayState,0,9),
        autoProtection:intIn(d.autoProtection,-1,999),screensaverOn:intIn(d.screensaverOn,-9,9),screensaverRunning:bit(d.screensaverRunning),
        otnSupport:bit(d.otnSupport),loader:loaderFacts(d.loaderProbe),
        keyGuides:{volume:bit(d.guideVolume),viewer:bit(d.guideViewer),viewerDb:intIn(d.guideViewerDb,0,9)!==null?intIn(d.guideViewerDb,0,9)>0:bit(d.guideViewerDb),
            settingsMenuGuide:bit(d.settingsMenuGuide),oobStatus:intIn(d.oobStatus,-9,99)},
        dotnetRuntime:nc?nc[1]:null,inputKeyevent:bit(d.inputKeyevent),volumeApp:bit(d.volumeApp),functionOsd:bit(d.functionOsd),quicklaunch:bit(d.quicklaunch),
        hbbtvApp:bit(d.hbbtvApp),inputHelpers:intIn(d.inputHelpers,0,99),uptimeMinutes:intIn(d.uptime,0,99999999)!==null?Math.round(+d.uptime/60):null,
        boot:bootFacts(d),compositor:compositorFacts(d),
        systemd:{libShm:bit(d.libShm),libShmKind:choice(d.libShmKind,['file','symlink','none']),busctlRc:intIn(d.busctlRc,-1,255),systemctlRc:intIn(d.systemctlRc,-1,255),dbusSock:bit(d.dbusSock),kdbusSock:bit(d.kdbusSock)},
        serviceApp:{svcProc:intIn(d.svcProc,0,99),agentLockAlive:bit(d.agentLockAlive),rootReport:d.svcReport?/ROOT=YES/.test(String(d.svcReport)):null,serviceReport:d.svcReport?/SERVICE=physmap-svc/.test(String(d.svcReport)):null,daemonReport:d.svcReport?/DAEMON=INSTALLED/.test(String(d.svcReport)):null,agentReport:d.svcReport?/AGENT=/.test(String(d.svcReport)):null} };
}
var KEY_NAME_RE=/^[A-Z][A-Z0-9_]{1,31}$/, SCAN_RE=/^0x[0-9A-F]{8}$/;
// Printable keyboard, keypad and remote numeric keys can be part of a PIN or password.
function TYPED_KEY(c){
    return (c>=2&&c<=13)||(c>=16&&c<=27)||(c>=30&&c<=41)||(c>=43&&c<=53)||
        (c>=71&&c<=83)||(c>=512&&c<=523)||[55,57,86,98,117,121].indexOf(c)>=0;
}
var ROOT_CODES=['platformUnsupported','prepare-failed','token-write-failed','preflight-failed','runtime-unsupported','runtime-probe-failed',
    'capabilities-probe-failed','dotnet-capabilities-missing','launcher-capabilities-missing','tar-probe-failed','tar-unsupported','agent-disconnected','agent-timeout',
    'sdbRefused','sdbTimeout','sdbReset','sdbAuthRequired','sdbError','sdbClosed','sdbStreamFailed','sdbStreamError',
    'vddebugClosed','vddebugTimeout','vddebugStreamError','vddebugDesync','vddebugTaskRefused','error'];
function rooting(d) {
    var r=d.rooting||{}, f=r.failure||{};
    return {backend:choice(r.backend,['sdb-archive','vddebugmenu','physmap']),
        phase:choice(r.phase,['stopped','unsupported','preparing','preflight','sdb-handshake','launch-command','agent-callback','connected','retrying']),
        failure:r.failure?{
            stage:choice(f.stage,['preparation','preflight','sdb-handshake','launch-command','agent-callback','agent-connection']),
            code:choice(f.code,ROOT_CODES)
        }:null};
}
// The last root launches, oldest first: how each ended (ok, a code from the fixed list of rooting(), "pending" while it runs) and how
// long ago, so a report shows why root took long or never came (#99, the 0.6.9 preview reports).
function attempts(d){var launches=list(d.attempts,500).filter(function(a){return a&&a.phase==='launch';});
    return {count:launches.length,firstConnectSeconds:typeof((d.timing||{}).firstConnect||{}).ms==='number'?Math.round(d.timing.firstConnect.ms/1000):null,
        last:launches.slice(-6).map(function(a){var c=String(a.connect||''),code=c.indexOf('fail:')===0?c.slice(5):null;
            return {result:c==='ok'?'ok':!c?'pending':choice(code,ROOT_CODES)||'other',agoSeconds:typeof a.t==='number'?Math.max(0,Math.round((Date.now()-a.t)/1000)):null};})};}
// How the root channel fared since the service started: agents lost (closed by the agent's side, or by Vetro: a command that never
// answered, with that command's timeout, a frame too large or malformed, a failed send), answers that came after their caller had given up, commands refused while the channel was busy.
function channel(d){var c=d.channel||{},secs=function(ms){return typeof ms==='number'&&ms>=0?Math.round(ms/1000):null;};
    return {losses:Number.isInteger((d.timing||{}).losses)?d.timing.losses:null,lateAnswers:Number.isInteger(c.lateAnswers)?c.lateAnswers:null,lateMaxSeconds:secs(c.lateMaxMs),
        busyRefusals:Number.isInteger(c.busyRefusals)?c.busyRefusals:null,
        drops:list(c.drops,6).map(function(x){return {reason:choice(x&&x.reason,['closed','command-timeout','frame-too-large','bad-frame','bad-result','send-failed']),agoSeconds:x&&typeof x.at==='number'?Math.max(0,Math.round((Date.now()-x.at)/1000)):null,timeoutSeconds:secs(x&&x.timeoutMs)};})};}
// The user's choices, as the Settings file saves them (settings-backup.js build()): a yes/no stays, a word from CHOICE_WORDS stays, a list
// becomes how many it has, any other value (a name, a host, an id, a port) becomes only whether it is set. So a switch added to the Settings
// file shows up here by itself, and no free text leaves (app/tests/settings-diagnostics.test.cjs).
var CHOICE_WORDS={'launcher.mode':['off','vetro','custom'],'launcher.volumeEdge':['left','right','top','bottom','hidden'],'launcher.appStore':['tvstore','samsung'],
    'mqtt.keyEvents.mode':['off','selected','all']};
// How many tiles have a name (or a picture) of the user's own (dock.js looks): a count, nothing of what they are.
function looksCount(o,f){return o&&typeof o==='object'?Object.keys(o).filter(function(k){return o[k]&&typeof o[k]==='object'&&!!o[k][f];}).length:null;}
function choices(o,at){var out={};Object.keys(o&&typeof o==='object'?o:{}).slice(0,64).forEach(function(k){var v=o[k],p=at?at+'.'+k:k;
    out[k]=v===null||v===undefined?null:typeof v==='boolean'?v:Array.isArray(v)?Math.min(v.length,9999):typeof v==='object'?choices(v,p):
        CHOICE_WORDS[p]&&CHOICE_WORDS[p].indexOf(v)>=0?v:v!=='';});return out;}
var projectors = {
    choices:function(d){return choices(d,'');},
    platform:function(d){return {mode:token(d.mode),running:boolean(d.running),prepared:boolean(d.prepared),rootAgent:{connected:boolean((d.agent||{}).connected),uid:numeric((d.agent||{}).uid)},rooting:rooting(d),rootAttempts:attempts(d),rootChannel:channel(d),rootRuntime:choice((d.preflight||{}).runtime,['3.1','6.0']),runtime:token((d.self||{}).node),persistence:'unknown',backgroundExecution:'unknown',serviceMetadata:choice(d.serviceMetadata,['unsupported','unregistered','present','added','failed']),
        bootstrap:d.bootstrap?{step:token(d.bootstrap.step),status:token(d.bootstrap.status)}:null,
        rootBackendDetection:d.rootBackendDetection?{source:choice(d.rootBackendDetection.source,['environment','stored-probe','tizen-release','legacy-default','widget-platform-capability','archive-fallback','archive-gate','firmware','stored-probe-firmware','vddebug-fallback']),platformVersion:require('./device-info.js').version(d.rootBackendDetection.platformVersion),declined:choice(d.rootBackendDetection.declined,['already-tried','not-archive','platform-unknown','platform-outside-window'])}:null,
        vdProfile:choice(d.vdProfile,['paced','generic'])};},
    device:function(d){var out={};['model','realModel','modelCode','firmware'].forEach(function(k){out[k]=token((d||{})[k]);});out.source='widget-probe';out.probeAgeMinutes=ageMinutes((d||{}).receivedAt);out.firmwareSource=out.firmware===null?null:(d||{}).firmwareSource==='service-read'?'service-read':'widget-probe';out.modelSource=out.realModel===null&&out.model===null?null:(d||{}).modelSource==='service-api'?'service-api':'widget-probe';out.tizenVersion=require('./device-info.js').version((d||{}).tizenVersion);out.tizenVersionSource=out.tizenVersion===null?'unknown':(d||{}).tizenVersionSource==='widget-capability'?'widget-capability':'service-read';return out;},
    inventory:function(d){return {source:token(d.source),registryAvailable:!d.registryError,dependenciesAvailable:boolean(d.dependenciesAvailable),apps:list(d.apps).map(function(a){return Object.assign({appId:token(a.appId),packageId:token(a.packageId),version:token(a.version),type:token(a.type),component:token(a.component),category:token(a.category),origin:token(a.origin),size:numeric(a.size),dependencies:dependencies(a.dependencies),dependents:dependencies(a.dependents)},flags(a,['disabled','onboot','autorestart','show','system','removable','protected']));})};},
    settings:function(d){return {items:list(d.items).filter(function(x){return settings.some(function(s){return s.id===x.id;});}).map(function(x){return {id:x.id,value:typeof x.value==='boolean'?x.value:numeric(x.value),writable:boolean(x.writable),access:x.access==='verified'?'implemented':token(x.access),probe:token(x.probe),available:!x.error};}),api:d.api&&typeof d.api==='object'?{status:token(d.api.status),methods:numeric(d.api.methods)}:null};},
    catalog:function(d){return {items:list(d.items,1500).map(function(x){return Object.assign({id:menuId(x.id),group:token(x.group),vconfKey:token(x.vconfKey),type:token(x.type),provider:token(x.provider),capability:token(x.capability),readStatus:token(x.readStatus)},flags(x,['readable','writableVerified','danger']));})};},
    monitor:function(d){return {intervalSeconds:numeric(d.intervalSeconds),cpu:{percent:numeric((d.cpu||{}).percent),cores:list((d.cpu||{}).cores,256).map(function(x){return {name:token(x.name),percent:numeric(x.percent)};})},memory:numbers(d.memory,['totalBytes','availableBytes','freeBytes','swapTotalBytes','swapFreeBytes']),zram:numbers(d.zram,['logicalBytes','compressedBytes','physicalBytes']),telemetry:numbers(d.telemetry,['cpu_freq_khz','cpu_cores','soctemp_c']),storage:numbers(d.storage,['totalBytes','availableBytes','usedBytes','usedPercent']),paging:numbers(d.paging,['swapInPagesPerSecond','swapOutPagesPerSecond','majorFaultsPerSecond']),kernelThreadCount:list(d.processes).filter(function(p){return p.kernel===true;}).length,processes:list(d.processes).filter(function(p){return p.kernel!==true;}).map(function(p){return Object.assign({name:token(p.name),appId:token(p.appId),state:token(p.state)},numbers(p,['cpuPercent','rssBytes','virtualBytes','threads','majorFaultsPerSecond','minorFaultsPerSecond']));})};},
    startup:function(d){return {services:list(d).map(function(x){return {name:token(x.name),load:token(x.load),active:token(x.active),sub:token(x.sub),bootState:token(x.bootState)};})};},
    network:function(d){return {available:!d.configurationError,services:list(d.services,64).filter(function(s){return s.state!=='idle';}).map(function(s){return {type:token(s.type),state:token(s.state),autoConnect:boolean(s.autoConnect),ipv4Method:token((s.ipv4||{}).Method),ipv6Method:token((s.ipv6||{}).Method),customDnsConfigured:Array.isArray(s.nameserversConfigured)?s.nameserversConfigured.some(function(v){return ADDRESS_START_RE.test(v);}):null};})};},
    dns:function(d){return {enabled:boolean(d.enabled),applied:boolean(d.applied),domainCount:Array.isArray(d.domains)?d.domains.length:null};},
    // Which optional MQTT features are on and whether their sensors have data: the key events mode and how many codes it lists (never the codes),
    // the Programme (tuner) and Playback (video decoder) sensors.
    mqtt:function(d){var k=d.keyEvents||{};return Object.assign({state:['connected','connecting','disconnected','disabled','error'].indexOf(d.state)>=0?d.state:'unknown',hasError:!!d.lastError},flags(d,['connected','programme','playback']),numbers(d,['sent','received']),
        {keyEvents:{mode:choice(k.mode,['off','selected','all']),keys:Number.isInteger(k.keys)&&k.keys>=0?Math.min(k.keys,64):null}});},
    // Vetro's own updates: whether one is waiting for its confirmation or can be rolled back, and whether the running version was written into the
    // TV's package and web app records (registry-version.js): that it did, whether it changed anything, the version and how long ago. No paths, no error text.
    selfUpdate:function(d){var r=d.registry,l=d.last||{};return {shell:numeric(d.shell),version:typeof d.version==='string'&&/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(d.version)?d.version:null,
        busy:boolean(d.busy),pending:!!d.pending,canRollBack:boolean(d.canRollBack),lastState:choice(l.state,['updated','rolled-back']),
        registry:r&&typeof r==='object'?{ok:boolean(r.ok),changed:boolean(r.changed),version:typeof r.version==='string'&&/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(r.version)?r.version:null,
            ageMinutes:numeric(r.at)===null?null:Math.max(0,Math.round((Date.now()-r.at)/60000)),hasError:!!r.error}:null};},
    privacy:function(d){return {doNotTrack:numeric(d.doNotTrack),acr:numbers(d.acr,['recognitionStatus','reset']),hbbtv:Object.assign(numbers(d.hbbtv,['dataService']),flags(d.hbbtv,['off','appRunning'])),tvPlusConsent:boolean(d.tvPlusConsent),agreementsAvailable:boolean(d.agreementsAvailable)};},
    hbbtv:function(d){return Object.assign({value:numeric(d.value)},flags(d,['off','canRestore']));},
    // Launcher: states and counts only. The error text, the log tail and the app list (names of installed apps) stay out; `events` is the
    // last lines of its log about Vol, Mute, 123, their windows and the Audio card, in the fixed shapes of DOCK_EVENT_RES.
    launcher:function(d){return Object.assign({entryCount:Array.isArray(d.entries)?d.entries.length:null,inputCount:Array.isArray(d.inputs)?d.inputs.length:null,inputTypes:inputTypes(d.inputs),monitorInputLayout:Array.isArray(d.inputs)?inputTypes(d.inputs).indexOf(41)>=0:null,
        appCount:numeric((d.apps||{}).count),rowFrom:choice((d.apps||{}).rowFrom,['csfs','media']),homeStores:homeStores((d.apps||{}).homeStores),skippedCount:Array.isArray((d.apps||{}).skipped)?d.apps.skipped.length:null,failures:numeric(d.failures),hasError:boolean(d.hasError),
        tizenTubeTile:Array.isArray(d.entries)?d.entries.some(function(e){return LAUNCHER_RE.test(String(e.appId));}):null},
        flags(d,['installed','enabled','running','samsungHome','busy','fixTizenTube','noMotion','nameLabels','showOnWake','sourcesPage','controlCenterHint','autorunSwitchedOff','customHomeDisabled','customApi','customApiActive']),
        {mode:['off','vetro','custom'].indexOf(d.mode)>=0?d.mode:null,clock:choice(d.clock,['off','12','24']),customApp:boolean(!!d.customApp),volumeBar:boolean(d.volumePill),receiverVolume:boolean(d.receiverVolume),bluetoothVolume:boolean(d.bluetoothVolume),opticalVolume:boolean(d.opticalVolume),numberPad:boolean(d.numberPad),
         cardCount:Array.isArray(d.cards)?d.cards.length:null,
         // Custom tiles and the names and pictures given to tiles (#290): counts only, never a name, an action or a picture.
         tileCount:Array.isArray(d.tiles)?d.tiles.length:null,tileNames:looksCount(d.looks,'name'),tilePictures:looksCount(d.looks,'picture'),lastTilePressFailed:d.lastTilePress&&typeof d.lastTilePress==='object'?!!d.lastTilePress.error:null,homePictureClears:numeric(d.homePictureClears),homePictureAgoSeconds:numeric(d.homePictureAgoSeconds),
         // Close idle Samsung Home (#41): how often it closed Home, how many closes in a row Samsung undid at once, and whether Vetro gave up.
         idleHomeClears:numeric(d.idleHomeClears),idleHomeReturns:numeric(d.idleHomeReturns),idleHomeStopped:boolean(d.idleHomeStopped),appStore:choice(d.appStore,['samsung','tvstore']),events:dockEvents(d.keyLog),
         bootTimeline:d.bootTimeline&&typeof d.bootTimeline==='object'?numbers(d.bootTimeline,['serviceStart','agentSeen','shownAtPowerOn']):null,
         openings:dockOpenings(d.openLog),
         // The last input switch asked through Vetro (dashboard, Remapper, a custom tile; input-sources.js): by the TV's key, by the launcher's
         // request, or by that request after the key was not confirmed (an app in front, 0.7.6), whether it was confirmed, its time and age.
         inputSwitch:d.inputSwitch&&typeof d.inputSwitch==='object'?{via:choice(d.inputSwitch.via,['key','launcher','key-then-launcher']),ok:boolean(d.inputSwitch.ok),
             ms:intIn(d.inputSwitch.ms,0,999999),ageSeconds:numeric(d.inputSwitch.at)===null?null:Math.min(9999999,Math.max(0,Math.round((Date.now()-d.inputSwitch.at)/1000)))}:null,
         // The .NET host the launcher, the tuner and the input helpers run on (dotnet.js): which route works, the errno when
         // /dev/shm refuses the recovered host, and what the interpreter and each media directory said. Fixed words only.
         host:d.host&&typeof d.host==='object'?{route:choice(d.host.route,['cli','launcher','shm','loader','media','unknown']),
             refused:/^E[A-Z0-9]{2,15}$/.test(String(d.host.refused||''))?d.host.refused:null,
             loaders:Array.isArray(d.host.loaders)?d.host.loaders.map(probeWord):null,
             media:Array.isArray(d.host.media)?d.host.media.map(probeWord):null}:null,
         // The dock's own control execs after a failed start (dock.js hostFacts): a signed dynamic binary on tmpfs, through its
         // interpreter, and on a real filesystem. Numbers and the directory's short name only.
         hostFacts:d.hostFacts&&typeof d.hostFacts==='object'?{dyn:intIn(d.hostFacts.dyn,-99,255),ldroute:intIn(d.hostFacts.ldroute,-99,255),
             media:intIn(d.hostFacts.media,-99,255),mediaDir:choice(d.hostFacts.mediaDir,['vprobe','share','other'])}:null});},
    // Vetro TV Tuner: states and counts only. The error text and the log tail stay out. `prerequisites` says which of the four things
    // the tuner needs exist on this TV (the firmware's dotnet, Samsung's TV client, tvs-daemon, Samsung's live TV app) and `clientVersions`
    // the version folders of that client (numbers only), so a report from another TV shows what is different there.
    tuner:function(d){return Object.assign({failures:numeric(d.failures),hasError:boolean(d.hasError)},flags(d,['installed','enabled','running','supported','busy','samsungTunerFound']),
        {prerequisites:d.prerequisites?flags(d.prerequisites,['dotnet','launcher','client','tvs','viewer']):null,
         clientVersions:list(d.clientVersions,5).filter(function(v){return typeof v==='string'&&/^\d+(?:\.\d+){0,3}$/.test(v);}),
         clientFiles:list(d.clientFiles,12).filter(function(v){return typeof v==='string'&&CLIENT_FILE_RE.test(v)&&v.indexOf('..')<0;}),
         clientElsewhere:list(d.clientElsewhere,6).filter(function(v){return typeof v==='string'&&CLIENT_PATH_RE.test(v)&&v.indexOf('..')<0;}),
         events:tunerEvents(d.tunerLog),threads:tunerThreads(d.tunerThreads)});},
    // What differs between firmware generations (the root app, Samsung's Home and its picture mode, the sound output, the screen and its
    // saver, the remote key guides, the .NET runtime, which of Samsung's apps exist, how many input helpers run). See firmwareSection().
    firmware:firmwareSection,
    // The update lock also says how much of it holds: unit counts, its standalone guard, whether Samsung's standalone update request is
    // there (it should never be while the lock is on), whether the update hosts are blocked and how many days ago Samsung last searched for
    // an update (searchDays; a TV whose lock holds should keep counting up). Numbers and yes/no only.
    // Extra performance mode (performance-mode.js): on or off and how much it did since the service started, as counts only (no app
    // ids): the apps kept open, the apps it closed, and whether a 0.7.1 test build's list of parts to put back is still there.
    performance:function(d){function count(v,max){return Number.isInteger(v)&&v>=0?Math.min(v,max):null;}
        return {on:boolean(d.on),keepOpen:Array.isArray(d.keepOpen)?Math.min(d.keepOpen.length,999):null,closed:count(d.closed,99999),
            legacyParts:Array.isArray(d.legacy)?Math.min(d.legacy.length,9):null,idleMinutes:count(d.idleMinutes,999)};},
    quickWins:function(d){var w=d.wins||{},out={};['firmware','quickboot','multiscreen','ambient','telemetry','airplay','keyguides','tvstoreboot'].forEach(function(k){out[k]=Object.assign({status:['on','off','partial','unknown'].indexOf((w[k]||{}).status)>=0?w[k].status:null},flags(w[k],['running','chosen']));});
        var f=w.firmware||{};function count(v){return Number.isInteger(v)&&v>=0&&v<=99?v:null;}
        Object.assign(out.firmware,{units:count(f.units),masked:count(f.masked),searchDays:searchDays(f.lastSearch)},flags(f,['guard','standalone','standaloneOtn','dnsBlocked']));
        // The switches that only mask services (quick-wins.js MASK_WINS, since 0.7.1): unavailable when the TV has none of their services.
        ['remotesupport','delivery','wifipresence'].forEach(function(k){var m=w[k]||{};out[k]={status:choice(m.status,['on','off','partial','unavailable','unknown']),
            units:count(m.units),masked:count(m.masked),running:count(m.running),apps:count(m.apps),appsOff:count(m.appsOff)};});return out;},
    probe:function(d){var out={source:'widget-probe',probeAgeMinutes:ageMinutes(d.receivedAt)};['tizenObject','webapisObject','supportedKeys','apps','packages','productinfo','systeminfoBattery','remoteApi8001','serviceReach'].forEach(function(k){var p=(d.probe||{})[k];out[k]={available:p?boolean(p.ok):null};if(p&&k==='supportedKeys')out[k].keys=list(p.value,256).map(token).filter(Boolean);if(p&&(k==='tizenObject'||k==='webapisObject'))out[k].present=boolean(p.value);});out.screen=screenProgress(d);return out;},
    // Only when the user asks for it (see component-facts.js): manifest facts for the components the catalog does not know.
    components:function(d){return {requested:true,complete:boolean(d.complete),packageCount:numeric(d.packageCount),totalUnknown:numeric(d.totalUnknown),truncated:boolean(d.truncated),
        packages:list(d.packages,300).map(function(p){return {packageId:token(p.packageId),origin:token(p.origin),manifest:['found','missing'].indexOf(p.manifest)>=0?p.manifest:null,
            manifestSha256:hash(p.manifestSha256),description:text(p.description),privileges:list(p.privileges,40).map(privilege).filter(Boolean),
            components:list(p.components,40).map(function(c){return Object.assign({appId:token(c.appId),kind:['service','ui'].indexOf(c.kind)>=0?c.kind:null,exec:token(c.exec),exeSha256:hash(c.exeSha256)},
                flags(c,['declaredOnBoot','declaredAutoRestart','taskmanage','registeredOnBoot','registeredAutoRestart','differs']));})};})};},
    // #135: read only. Whether db/FactoryApp/Aging exists and its value (1 = the factory colour test starts at every boot).
    factoryTest:function(d){return {present:boolean(d.present),value:numeric(d.value),type:token(d.type),active:boolean(d.active)};},
    // The firmware package key, read on the TV by firmware-key.js through the root agent. The reader already leaves the
    // material out unless the export's toggles asked for it; here the shapes are checked again: a length, a format, a
    // SHA-256 fingerprint of the derived board key, a bounded hex string. The OpenAPI blob's per-device answer is never read.
    firmwareKey:function(d,opts){var o=opts||{},out={bytes:numeric(d.bytes),source:choice(d.source,['swu-ta','decrypted-file']),format:choice(d.format,['formatted-ascii','raw'])};
        // The projector knows the export's toggles too: hash and raw hex pass only when the export asked for them.
        if(o.keyhash===true&&typeof d.sha256==='string'&&HASH_RE.test(d.sha256))out.sha256=d.sha256;
        if(o.keyhash===true&&typeof d.sha256Md5==='string'&&HASH_RE.test(d.sha256Md5))out.sha256Md5=d.sha256Md5;
        if(o.keyraw===true&&typeof d.hex==='string'&&/^[0-9a-f]{32,8192}$/.test(d.hex))out.hex=d.hex;
        if(o.keyraw===true&&typeof d.keyHex==='string'&&/^[0-9a-f]{64}$/.test(d.keyHex))out.keyHex=d.keyHex;
        if(o.keyraw===true&&typeof d.keyHexMd5==='string'&&/^[0-9a-f]{32}$/.test(d.keyHexMd5))out.keyHexMd5=d.keyHexMd5;return out;},
    serviceApis:function(d){return flags(d,['tizenObject','webapisObject','application','package','tvinputdevice','systeminfo']);},
    // The remote interception, in counts and yes/no only (remote names can be personal): whether it is on and holds a remote, whether the
    // saved remote is among the remotes now, how many input nodes share its name (a Bluetooth remote can split its keys over several)
    // and how many remotes there are to choose from. With Vetro UI's two key switches, this says why the volume bar or the pad stay away.
    // recentKeys: the last key presses the interception saw on the remote it holds (code, Linux key name, scan code, held back or passed
    // on, or used to turn the screen back on after Picture Off: woke), so a report taken right after pressing Vol+, Vol-, Mute and 123 shows which codes a remote really sends (the SolarCell's volume
    // is not 66/67/68) and whether they reach the node Vetro holds at all. Codes of remote buttons only, at most 30.
    // failure: the service's last reason for not holding the remote, as a fixed word; helperError: the input helper's last exception, its type
    // and the operation that failed with the errno ("IOException: EVIOCGRAB failed with errno 16"), device paths cut out; prevHelperError: the
    // same for the helper before it (why a helper that held the remote ended).
    // heldNodes: how many input nodes the interception holds (one helper per remote node). heldBus: their kind, as the kernel's bus word
    // (bluetooth, usb; the Q80A's IR receiver nodes are virtual and host), "mixed" for more than one kind. unheldKeyNodes /
    // unheldBluetoothNodes / unheldPointerNodes: the input nodes that report keys and are not held (not remotes: one can have two), how
    // many are Bluetooth and how many are left to the TV because they move a pointer. A node not held still shows Samsung's volume bar
    // and opens Samsung's guide over Vetro's.
    input:function(d){return Object.assign(flags(d,['enabled','auto','connected','savedPresent','savedNodePresent','volumeKeys','padKey','problem']),numbers(d,['sameNameCount','keyedSameNameCount','selectableCount']),
        {heldNodes:intIn(d.heldNodes,0,99),heldBus:choice(d.heldBus,['bluetooth','usb','virtual','host','other','mixed']),unheldKeyNodes:intIn(d.unheldKeyNodes,0,99),
            unheldBluetoothNodes:intIn(d.unheldBluetoothNodes,0,99),unheldPointerNodes:intIn(d.unheldPointerNodes,0,99)},
        {failure:inputErrorCode(d.failure),helperError:helperError(d.helperLog),prevHelperError:helperError(d.prevHelperLog),
            // remoconSubtype: whether the helper made its copy of the remote a Remocon on the TV (set, refused, no tool, no node, failed).
            remoconSubtype:(function(m){return m?m[1].replace(' ','-'):null;})(/^remocon subtype: (set|unsupported|refused|no tool|no node|failed)$/.exec(String(d.remoconSubtype||'').trim())),
            // remoconNode: how the helper found its copy's input node (by the sysfs name uinput gave it, by its Phys, not at all); null from a
            // helper older than preview23 or one that never got that far.
            remoconNode:(function(m){return m?m[1]:null;})(/^remocon node: (sysname|phys|none)$/.exec(String(d.remoconNode||'').trim())),
            // remoconPhys: whether the helper gave its copy the Phys that tells it from the real remote: set, set with the request number of
            // the other pointer size, or unset (then remoconPhysErrno is the kernel's errno; a QE65QN900A refused it with 22, #417).
            // remoconCopy: for a copy without that Phys, whether the helper marked it as Vetro's by a file. null from a helper older than 0.7.6.
            remoconPhys:(function(m){return m?(m[1]==='set other size'?'set-other-size':m[1]):null;})(/^remocon phys: (set|set other size|unset)(?: errno \d{1,4})?$/.exec(String(d.remoconPhys||'').trim())),
            remoconPhysErrno:(function(m){return m?+m[1]:null;})(/^remocon phys: unset errno (\d{1,4})$/.exec(String(d.remoconPhys||'').trim())),
            remoconCopy:(function(m){return m?m[1]:null;})(/^remocon copy: (marked|unmarked)$/.exec(String(d.remoconCopy||'').trim()))},
        // loop: what the 5 s restore loop is waiting on; history: the bridge's last turns (connected, lost, ended before connecting, a restore
        // tried or failed, a stop and who asked, the root agent up or down, a Remapper request), newest last.
        {loop:d.loop&&typeof d.loop==='object'?Object.assign(flags(d.loop,['paused','lifecycle','restoring']),numbers(d.loop,['faultPauseSeconds','retryWaitSeconds','retryFailures','tokenCount']),{mode:choice(d.loop.mode,['off','filter','observe'])}):null,
            history:list(d.history,24).map(inputTurn).filter(Boolean)},
        // Digits and letters (a PIN, a password typed on a keyboard that the interception holds) leave as "typed" only, without code,
        // name or scan code: these reports are posted in public issues.
        {recentKeys:list(d.recentKeys,30).filter(function(e){return e&&Number.isInteger(e.code)&&e.code>=0&&e.code<=767;}).map(function(e){
            if(TYPED_KEY(e.code))return {code:null,key:null,scan:null,typed:true,held:e.decision==='blocked',woke:e.decision==='wake'};
            return {code:e.code,key:typeof e.key==='string'&&KEY_NAME_RE.test(e.key)?e.key:null,scan:typeof e.scan_code_hex==='string'&&SCAN_RE.test(e.scan_code_hex)?e.scan_code_hex:null,
                held:e.decision==='blocked',woke:e.decision==='wake'};}),
            // volumeRoute: which way the last held Vol / 123 key went: the launcher's FIFO opened by the service (dock), written by the root
            // agent after the service was refused (agent), or given back to Samsung (native); errno: the service's own open, as a code.
            // screenOffRules: how many enabled Remapper rules turn the screen off; screenOff: how the last one ended and how long ago.
            screenOffRules:Number.isInteger(d.screenOffRules)&&d.screenOffRules>=0?Math.min(d.screenOffRules,50):null,
            // screenGuardRules: enabled rules with an "only when the screen is on / off" condition; screenGuard: how the last one was decided.
            screenGuardRules:Number.isInteger(d.screenGuardRules)&&d.screenGuardRules>=0?Math.min(d.screenGuardRules,50):null,
            // Double press and Hold (0.7.6): enabled rules of each kind, and the last rules the gesture detector ran (single: the key's own
            // Single press, held back while it waited for a second press) and how long ago. Never the key or the action.
            doubleRules:intIn(d.doubleRules,0,50),holdRules:intIn(d.holdRules,0,50),
            lastGesture:d.lastGesture&&typeof d.lastGesture==='object'?{type:(function(t){return t==='physical'?'single':t;})(choice(d.lastGesture.type,['double','hold','physical'])),
                ageSeconds:Number.isInteger(d.lastGesture.ageSeconds)&&d.lastGesture.ageSeconds>=0?Math.min(d.lastGesture.ageSeconds,9999999):null}:null,
            screenGuard:d.screenGuard&&typeof d.screenGuard==='object'?{result:choice(d.screenGuard.result,['met','notMet','unreadable']),ageSeconds:Number.isInteger(d.screenGuard.ageSeconds)&&d.screenGuard.ageSeconds>=0?Math.min(d.screenGuard.ageSeconds,9999999):null}:null,
            screenOff:d.screenOff&&typeof d.screenOff==='object'?{result:choice(d.screenOff.result,['ok','refused','failed']),ageSeconds:Number.isInteger(d.screenOff.ageSeconds)&&d.screenOff.ageSeconds>=0?Math.min(d.screenOff.ageSeconds,9999999):null}:null,
            volumeRoute:d.volumeRoute&&typeof d.volumeRoute==='object'?{route:choice(d.volumeRoute.route,['dock','agent','native']),
                errno:/^E[A-Z0-9]{1,15}$/.test(d.volumeRoute.errno)?d.volumeRoute.errno:null,ageSeconds:Number.isInteger(d.volumeRoute.ageSeconds)&&d.volumeRoute.ageSeconds>=0?Math.min(d.volumeRoute.ageSeconds,9999999):null}:null});}
};
// The startup listing needs about 13-17 s of systemctl work on a Q80A and more on slower TVs.
// A section gets the base budget times its multiplier. firmware and factoryTest read through the root agent, whose
// commands run one at a time: behind the startup listing (13 s) their own read can start well after the 20 s base
// and the section died as a timeout with no data at all on 1722 TVs. The export's ceiling is startup, which is
// already 4x, so these two change nothing about the worst case.
var SLOW = {startup: 4, components: 3, settings: 2, launcher: 2, input: 2, tuner: 2, quickWins: 2, firmware: 2, factoryTest: 2, firmwareKey: 4};
function collect(readers, timeoutMs, opts) {
    var full = opts && opts.full === true;
    return Promise.all(Object.keys(projectors).map(function(name){
        // Skip the read itself, including its extended deadline. A full export
        // does not change consent. Use a fixed reason even if no reader was supplied.
        if(name==='firmwareKey' && !(opts && (opts.keyhash===true || opts.keyraw===true)))
            return {name:name,status:'unavailable',reason:'not-requested'};
        // Raw launcher and tuner status include extra log tails with key presses.
        var raw = full && name!=='firmwareKey' && name!=='input' && name!=='launcher' && name!=='tuner';
        if(typeof readers[name]!=='function')return {name:name,status:'unavailable',reason:'no-reader'};
        return new Promise(function(resolve){var done=false,timer=setTimeout(function(){finish({name:name,status:'timeout',reason:'report-deadline'});},(timeoutMs||20000)*(SLOW[name]||1));
            function finish(v){if(done)return;done=true;clearTimeout(timer);resolve(v);}
            function fail(e){var f=failure(e);finish({name:name,status:'unavailable',reason:f.reason,exitCode:f.exitCode});}
            Promise.resolve().then(readers[name]).then(function(d){if(!d||d.error)throw Error('unavailable');finish({name:name,status:'ok',data:raw?d:projectors[name](d,opts)});},fail).catch(fail);
        });
    })).then(function(results){var sections={};results.forEach(function(r){sections[r.name]={status:r.status};if(r.reason)sections[r.name].reason=r.reason;if(r.exitCode!==undefined)sections[r.name].exitCode=r.exitCode;if(r.data)sections[r.name].data=r.data;});
    // The raw firmware key leaves the TV only through the export's explicit raw toggle; the report says so itself.
    var warnings=[];
    if(sections.firmwareKey&&sections.firmwareKey.data&&(typeof sections.firmwareKey.data.hex==='string'||typeof sections.firmwareKey.data.keyHex==='string'||typeof sections.firmwareKey.data.keyHexMd5==='string'))warnings.push('sections.firmwareKey.data: the raw firmware package key material (the TA answer and/or the keys derived from it) is in this file because the export was asked for it; diagnostic reports are often posted publicly');
    var privacy=full
        ?{policy:'full-unredacted',note:'This encrypted report may include raw logs, serial numbers and network addresses. Input, launcher and tuner data stay filtered. Firmware key data requires separate consent.'}
        :{policy:'allowlist-v1',excluded:['credentials','network addresses','serial numbers','device identity','hostnames','user names','custom display names','URLs','MQTT topics and payloads','command lines','raw logs and errors','viewing history','action history'],note:'Installed package IDs and current process names are included. This is a technical snapshot, not a record of watched content.'};
    if(warnings.length)privacy.warnings=warnings;
    return {format:'vetro-diagnostics',schemaVersion:1,appVersion:buildInfo.version,sourceRevision:buildInfo.sourceRevision,sourceDirty:boolean(buildInfo.sourceDirty),privacy:privacy,limitations:['One snapshot; not a performance benchmark. CPU rates come from two samples taken a moment apart and may be unavailable.','Catalog entries describe firmware capabilities, not confirmed working controls.','Dependencies are declared registry links only.','Model, firmware and API probes are reported by the Vetro widget and may be out of date; see probeAgeMinutes.','Settings marked implemented have a write path in Vetro; they were not written during this export or tested on this TV.'],sections:sections};});
}
// CPU and fault rates need two samples. The second only runs while the report
// deadline still has room, so a slow TV returns the first, rate-less sample
// instead of timing the whole section out.
function twoSamples(snapshot, gapMs, totalMs) {
    var started = Date.now();
    return snapshot(false).then(function(first){
        var budget = totalMs - (Date.now() - started) - gapMs;
        if (budget < 3000) return first;
        return new Promise(function(resolve){
            var finished = false, timer = null;
            function finish(v){if(finished)return;finished=true;clearTimeout(timer);resolve(v);}
            setTimeout(function(){snapshot(true).then(finish,function(){finish(first);});},gapMs);
            timer = setTimeout(function(){finish(first);}, gapMs + budget);
        });
    });
}
// The diagnostics' root commands print their parts one after another with a line "---" between them. Split on those lines only: a
// pattern that also ate the line break let two empty parts in a row run together, and every later part moved up one (the helper's
// remocon lines came back as null when its log held nothing else, 2026-11-21).
function parts(text){var out=[''];String(text||'').split('\n').forEach(function(l){if(l==='---')out.push('');else out[out.length-1]+=(out[out.length-1]?'\n':'')+l;});return out.map(function(p){return p.replace(/\n+$/,'');});}
module.exports={collect:collect,projectors:projectors,twoSamples:twoSamples,parts:parts,searchDays:searchDays};
