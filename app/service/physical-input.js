'use strict';
// Local authenticated evdev bridge. The optional integration supplies the native
// helper; this feature never acquires privileges or uses the LAN remote API.
var net = require('net'), crypto = require('crypto'), path = require('path');
// Regular expressions compiled once at module load, not on every call.
var QUOTE_RE = /'/g;
var BLANK_LINE_RE = /\n\s*\n/;
var DEVICE_NAME_RE = /^N: Name="(.*)"$/m;
var DEVICE_HANDLERS_RE = /^H: Handlers=(.*)$/m;
var EVENT_NODE_RE = /\bevent\d+\b/;
var REMOTE_NAME_RE = /smart control|rc device|mcirb/i;
var NOT_REMOTE_NAME_RE = /keyboard|mouse|panel/i;
// Marks Vetro's own forwarding device; must match ForwardedPhys in rooting/payload/SamsungTvRemoteInputAgent.cs.
var FORWARDED_PHYS = 'vetro-forwarded-remote';
var DEVICE_PHYS_RE = /^P: Phys=(.*)$/m;
// A kernel that refuses the copy's Phys (#417, QN900A) gets the copy marked by a file instead: COPY_MARK + its sysfs name ("inputN"),
// holding the pid of the live helper that made it (MarkCopy / IsMarkedCopy in the helper). The inventory lists the marks whose helper
// still runs after the device list, below COPIES_LINE, so such a copy is not offered as a second remote. The exit status is the
// device list's alone: a stale mark (a helper killed with -9, which only the next helper cleans up) must not fail the inventory
// that has to run before that helper can start, and a failed read of the list must still fail it.
var COPY_MARK = '/tmp/vetro-remote-copy.';
var COPIES_LINE = '#vetro-remote-copies';
var INVENTORY_COMMAND = 'cat /proc/bus/input/devices && { echo; echo \'' + COPIES_LINE + '\'; for f in ' + COPY_MARK + 'input*; do ' +
    '[ -f "$f" ] || continue; p=$(cat "$f" 2>/dev/null); case "$p" in ""|*[!0-9]*) continue;; esac; ' +
    'if grep -q SamsungTvRemoteInputAgent "/proc/$p/cmdline" 2>/dev/null; then echo "${f##*.}"; fi; done; true; }';
var COPY_NAME_RE = /^input\d{1,6}$/;
var DEVICE_SYSFS_RE = /^S: Sysfs=.*\/(input\d{1,6})\s*$/m;
var DEVICE_EV_RE = /^B: EV=([0-9a-f]+)$/mi;
var DEVICE_KEY_RE = /^B: KEY=(.*)$/m;
var DEVICE_BUS_RE = /^I: Bus=([0-9a-f]{4})\b/mi;
var NON_ZERO_HEX_RE = /[1-9a-f]/i;
var KEY_CODE_RE = /^\d{1,3}$/;
var MAC_HEX_RE = /^[a-f0-9]{64}$/;
function normalizeNativeReport(policy) {
    if (policy === false) return 'none';
    if (policy === true || policy == null) return 'all';
    if (typeof policy === 'string') {
        var trimmed = policy.trim();
        if (trimmed === 'none') return 'none';
        if (trimmed === 'all') return 'all';
        policy = trimmed;
    }
    var raw = Array.isArray(policy) ? policy : typeof policy === 'string' ? policy.split(',') : null;
    if (!raw) throw new Error('invalid native report policy');
    var out = [], seen = {};
    for (var i = 0; i < raw.length; i++) {
        var s = String(raw[i]).trim();
        if (!s) continue;
        if (!KEY_CODE_RE.test(s) || +s > 767) throw new Error('invalid native report policy');
        var code = String(+s);
        if (!seen[code]) { seen[code] = true; out.push(code); }
    }
    out.sort(function (a, b) { return (+a) - (+b); });
    return out.length ? out.join(',') : 'none';
}
function quote(s) { return "'" + String(s).replace(QUOTE_RE, "'\\''") + "'"; }
function blockHasKeys(block) {
    var key = DEVICE_KEY_RE.exec(block);
    if (key) return NON_ZERO_HEX_RE.test(key[1]);
    var ev = DEVICE_EV_RE.exec(block);
    if (ev) return (parseInt(ev[1].slice(-8), 16) & 2) !== 0;
    return true;
}
// A node that also moves a pointer (EV_REL or EV_ABS): the helper's copy of a remote has keys only (UinputForwarder), so holding such
// a node would stop its pointer and scroll. On the Q80A the Smart Control 2016 has one beside its key node (uhid, mouse2, REL=fe03).
var POINTER_EV_BITS = 4 | 8;
function blockHasPointer(block) {
    var ev = DEVICE_EV_RE.exec(block);
    return !!ev && (parseInt(ev[1].slice(-8), 16) & POINTER_EV_BITS) !== 0;
}
function devices(text) {
    var parts = String(text).split(COPIES_LINE), copies = (parts[1] || '').split('\n').map(function (l) { return l.trim(); })
        .filter(function (l) { return COPY_NAME_RE.test(l); });
    return parts[0].split(BLANK_LINE_RE).map(function (block) {
        var n = DEVICE_NAME_RE.exec(block), h = DEVICE_HANDLERS_RE.exec(block);
        var node = h && EVENT_NODE_RE.exec(h[1]);
        var phys = DEVICE_PHYS_RE.exec(block), sysfs = DEVICE_SYSFS_RE.exec(block);
        if ((phys && phys[1] === FORWARDED_PHYS) || (sysfs && copies.indexOf(sysfs[1]) >= 0)) {
            return null;
        }
        // bus: the kernel's bus type of the node (linux/input.h), as 4 hex digits: 0005 Bluetooth, 0003 USB; on the Q80A the IR receiver's
        // nodes are 0006 (virtual) and 0019 (host). Which kind of remote the interception holds, for the diagnostics (busKind).
        var bus = DEVICE_BUS_RE.exec(block);
        return n && node ? {
            name: n[1],
            node: '/dev/input/' + node[0],
            selectable: REMOTE_NAME_RE.test(n[1]) && !NOT_REMOTE_NAME_RE.test(n[1]) && blockHasKeys(block),
            pointer: blockHasPointer(block),
            bus: bus ? bus[1].toLowerCase() : null
        } : null;
    }).filter(Boolean).map(function (d, i, all) {
        d.unique = all.filter(function (x) {return (d.selectable ? x.selectable : true) && x.name === d.name;}).length === 1;
        return d;
    });
}
// hooks (optional): onConnect(status) once a helper is connected and holds the remote (the forwarding node now exists), and
// onStop(lost) whenever the bridge stops for any reason (asked, the helper disconnected, a bad frame), so a key that was held
// down at that moment never keeps acting (the volume repeat waits for a release that will not come). lost is null when the stop
// was asked for, else {reason, connected}: the error that ended it and whether a helper was holding the remote at that moment.
function Bridge(execute, onEvent, hooks) {
    this.execute = execute; this.onEvent = onEvent; this.current = {mode:'off',connected:false};
    this.events = []; this.server = null; this.socket = null; this.generation = 0; this.lastError=null; this.cancel=null;
    this.control = null; this.nativeReport = 'all'; this.nativeGen = 0;
    this.hooks = hooks || {};
}
function callHook(fn, arg){if(typeof fn==='function'){try{fn(arg);}catch(e){}}}
Bridge.prototype.inventory = function () {
    return this.execute(INVENTORY_COMMAND,10000).then(function(r){
        if (r.exit_code || r.timed_out) throw new Error('input inventory unavailable');
        return devices(r.stdout);
    });
};
Bridge.prototype.status = function () {return {policy:this.current,events:this.events.slice(-30),error:this.lastError};};
Bridge.prototype.stop = function (reason) {
    ++this.generation;
    var cancel=this.cancel, socket=this.socket, server=this.server, connected=!!this.current.connected;
    this.cancel=null; this.socket=null; this.server=null; this.control=null;
    this.current = {mode:'off',connected:false};
    if(cancel)cancel();
    if(socket)socket.destroy();
    if(server)server.close();
    callHook(this.hooks.onStop,reason?{reason:reason,connected:connected}:null);
};
// Dynamically updates which unblocked "native" keys a connected filter helper reports over TCP.
// Safe no-op on older helpers that do not advertise the "ctl" capability in AUTH.
Bridge.prototype.setNativeReport = function (policy) {
    var spec = normalizeNativeReport(policy);
    this.nativeReport = spec;
    this.nativeGen++;
    if (!this.control || !this.current.connected || this.current.mode !== 'filter' || this.socket !== this.control.socket || this.control.socket.destroyed) return false;
    if (this.control.sent === spec) return true;
    var seq = this.control.seq + 1;
    var payload = 'NATIVE\t' + seq + '\t' + spec;
    var mac = crypto.createHmac('sha256', this.control.secret).update(this.control.nonce).update(Buffer.from([0])).update(payload).digest('hex');
    try { this.control.socket.write(payload + '\t' + mac + '\n'); this.control.seq = seq; this.control.sent = spec; return true; }
    catch (e) { return false; }
};
// A helper whose remote is gone: stop it and drop its last error, which no longer describes a remote.
Bridge.prototype.retire = function () {this.stop(); this.lastError=null;};
// list (optional): the device list the caller has just read (restoreInput, Vetro UI), so it is not read a second time.
// options (optional): {nativeReport: 'none'|'all'|codeList} for filter mode (suppresses unblocked native TCP events when unneeded).
Bridge.prototype.start = function (device, mode, tokens, list, options) {
    var self=this;
    if (mode==='off') {self.stop(); return Promise.resolve(self.status());}
    if (mode!=='observe' && mode!=='filter') return Promise.reject(new Error('invalid input mode'));
    if (!Array.isArray(tokens) || tokens.some(function(t){return !KEY_CODE_RE.test(t) || +t>767;})) return Promise.reject(new Error('invalid input codes'));
    if (mode==='filter' && !tokens.length) return Promise.reject(new Error('save a physical rule before enabling interception'));
    var nativeSpec;
    try { nativeSpec = mode==='filter' ? normalizeNativeReport(options && options.nativeReport) : 'all'; }
    catch (e) { return Promise.reject(e); }
    var requestGeneration=self.generation, startNativeGen=self.nativeGen;
    return (Array.isArray(list) ? Promise.resolve(list) : self.inventory()).then(function(list){
        if(requestGeneration!==self.generation)throw new Error('input request cancelled');
        var selected=list.find(function(d){return (d.node===device || d.unique && d.name===device) && d.selectable;});
        if (!selected) throw new Error('select a unique physical remote device');
        var launchSpec=mode==='filter'?(self.nativeGen===startNativeGen?nativeSpec:self.nativeReport):'all';
        self.stop(); self.events=[]; self.lastError=null; self.nativeReport=launchSpec; var generation=self.generation, secret=crypto.randomBytes(32), nonce=crypto.randomBytes(32), seq=0, authenticated=false;
        self.current={mode:mode,device:selected.name,node:selected.node,connected:false,blocked:mode==='filter'?tokens:[]};
        return new Promise(function(resolve,reject){
            var settled=false, timer, server, connection=null;
            function active(){return generation===self.generation && self.server===server;}
            function fail(e){if(generation!==self.generation)return; self.lastError=e.message;if(!settled){settled=true;clearTimeout(timer);reject(e);}self.stop(e.message);}
            self.cancel=function(){if(!settled){settled=true;clearTimeout(timer);reject(new Error('input request cancelled'));}};
            timer=setTimeout(function(){fail(new Error('native input helper did not connect'));},12000);
            server=net.createServer(function(socket){
                if(!active()||connection){socket.destroy();return;} connection=socket;self.socket=socket;if(typeof socket.setNoDelay==='function')socket.setNoDelay(true);var buffer='';
                socket.write('SAMSUNG-TV-REMOTE/1\t'+nonce.toString('hex')+'\n');
                socket.on('error',function(e){fail(e);});
                socket.on('close',function(){fail(new Error('input helper disconnected; original keys released'));});
                socket.on('data',function(chunk){
                    if(!active()||self.socket!==socket){socket.destroy();return;}
                    buffer+=chunk.toString('utf8'); if(Buffer.byteLength(buffer)>65536){fail(new Error('oversized input frame'));return;}
                    var split;
                    while((split=buffer.indexOf('\n'))>=0){
                        if(!active()||self.socket!==socket){socket.destroy();return;}
                        var line=buffer.slice(0,split);buffer=buffer.slice(split+1);var last=line.lastIndexOf('\t'), payload=line.slice(0,last), mac=line.slice(last+1);
                        var expected=crypto.createHmac('sha256',secret).update(nonce).update(Buffer.from([0])).update(payload).digest();
                        if(!MAC_HEX_RE.test(mac)||!crypto.timingSafeEqual(expected,Buffer.from(mac,'hex'))){fail(new Error('invalid input authentication'));return;}
                        var fields=payload.split('\t');
                        if(!authenticated){
                            var hasControl=fields.length===10&&fields[9]==='ctl';
                            if((fields.length!==9&&!hasControl)||fields[0]!=='AUTH'||fields[2]!=='0'||fields[3]!=='0'||Buffer.from(fields[4],'base64').toString()!==selected.name||Buffer.from(fields[5],'base64').toString()!==selected.node||fields[8]!==mode){fail(new Error('unexpected input helper identity'));return;}
                            authenticated=true;self.current.connected=true;
                            self.control=hasControl?{socket:socket,secret:secret,nonce:nonce,seq:0,sent:launchSpec}:null;
                            if(self.control&&mode==='filter'&&self.nativeReport!==launchSpec)self.setNativeReport(self.nativeReport);
                            clearTimeout(timer);settled=true;resolve(self.status());
                            callHook(self.hooks.onConnect,self.status());
                        }else{
                            try{
                                if(fields.length!==3||fields[0]!=='EVENT'||+fields[1]!==seq+1)throw new Error('invalid input sequence');
                                var event=JSON.parse(Buffer.from(fields[2],'base64').toString());
                                if(event.type!==1||!Number.isInteger(event.code)||event.code<0||event.code>767||event.node!==selected.node||event.device!==selected.name||event.sequence!==+fields[1])throw new Error('invalid input event');
                                seq=+fields[1];self.events.push(event);if(self.events.length>30)self.events.shift();
                                self.onEvent(event);
                            }catch(e){fail(e);return;}
                        }
                    }
                });
            });
            self.server=server;
            server.on('error',fail);
            server.listen(0,'127.0.0.1',function(){
                if(!active()){server.close(function(){});return;}
                var address=server.address();
                if(!address){fail(new Error('input listener closed before launch'));return;}
                var token='/tmp/vetro-input-'+crypto.randomBytes(12).toString('hex')+'.token';
                var helper=path.join(__dirname,'..','payload','SamsungTvRemoteInputAgent.dll');
                var args=['127.0.0.1',String(address.port),token,selected.name+'@'+selected.node,'evdev','TV',mode,mode==='filter'?tokens.join(','):''];
                // A filter helper still running from an earlier start (another service run, a bridge that was never told to stop) keeps the
                // remote grabbed: every new helper then fails EVIOCGRAB with EBUSY and the interception never connects (S95B on 1720.7,
                // static analysis 2026-11-19). Before a filter start any other filter helper on the same node is ended; helpers holding
                // other remotes (one per remote, main.js fillFilter) and observers (listen) are left alone.
                // The command holds no backslash: root agents before 0.7.6 passed each one on doubled (#423), so `\ evdev` reached the
                // shell as a syntax error and every helper start failed on the Q80A (2026-12-09), and `tr '\0'` became a tr of the
                // backslash and the digit 0. The agent now passes the command unchanged; reading with cat stays, it needs no tr and gives
                // the same result with either agent. The shell drops the NULs between the arguments
                // ($(...) does, bash 3.2 on the Q80A), so the node is followed by "evdev" at once, and event1 never matches event10's
                // helper. The node is /dev/input/eventN, so it needs no quoting; bash 4.4 and later warn about the NULs, hence 2>/dev/null.
                var at='*SamsungTvRemoteInputAgent.dll*@'+selected.node;
                var stale=mode==='filter'?'{ for d in /proc/[0-9]*; do [ "$(head -c 15 $d/cmdline 2>/dev/null)" = /usr/bin/dotnet ] || continue; case "$(cat $d/cmdline 2>/dev/null)" in '+at+'evdev*filter*) kill -9 "${d#/proc/}";; esac; done; } 2>/dev/null; ':'';
                // Each node's helper writes its own log (/tmp/vetro-input-eventN.log): with one helper per remote, a shared file would be
                // moved aside by every other start. The last helper's words on that node are kept one start longer (.prev.log): a helper
                // that ended on its own (the remote went away, an exception) is followed within seconds by a new start, whose log would
                // otherwise replace them. The node is /dev/input/eventN (devices()), so the name needs no quoting.
                var log=helperLog(selected.node);
                if(!log){fail(new Error('invalid input node'));return;}
                var env='DOTNET_EnableDiagnostics=0 COMPlus_EnableDiagnostics=0'+(mode==='filter'?' VETRO_INPUT_NATIVE='+launchSpec:'');
                var command=stale+'umask 077; mv -f '+log+' '+log.replace(LOG_SUFFIX_RE,'.prev.log')+' 2>/dev/null; printf %s '+quote(secret.toString('base64'))+' > '+quote(token)+'; '+env+' nohup /usr/bin/dotnet '+quote(helper)+' '+args.map(quote).join(' ')+' </dev/null >'+log+' 2>&1 &';
                self.execute(command,5000,active).then(function(r){if(r.exit_code||r.timed_out)fail(new Error('input helper launch failed'));}).catch(fail);
            });
        });
    });
};
// The log of the helper on one node; main.js reads them all for the diagnostics (HELPER_LOGS, HELPER_PREV_LOGS: the newest first).
var LOG_SUFFIX_RE = /\.log$/;
var LOG_NODE_RE = /^\/dev\/input\/(event\d{1,6})$/;
function helperLog(node) { var m = LOG_NODE_RE.exec(node); return m ? '/tmp/vetro-input-' + m[1] + '.log' : null; }
var HELPER_LOGS = '/tmp/vetro-input-event*[0-9].log', HELPER_PREV_LOGS = '/tmp/vetro-input-event*.prev.log';
// The bus of an input node as a fixed word (the diagnostics never carry a remote's name, which can be personal).
var BUS_KINDS = {'0003': 'usb', '0005': 'bluetooth', '0006': 'virtual', '0019': 'host'};
function busKind(bus) { return typeof bus === 'string' ? (Object.prototype.hasOwnProperty.call(BUS_KINDS, bus) ? BUS_KINDS[bus] : 'other') : null; }
module.exports={Bridge:Bridge,devices:devices,busKind:busKind,normalizeNativeReport:normalizeNativeReport,INVENTORY_COMMAND:INVENTORY_COMMAND,COPY_MARK:COPY_MARK,helperLog:helperLog,HELPER_LOGS:HELPER_LOGS,HELPER_PREV_LOGS:HELPER_PREV_LOGS};
