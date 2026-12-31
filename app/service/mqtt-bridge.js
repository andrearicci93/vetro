'use strict';

// Wire Vetro's telemetry into an MQTT broker (for Home Assistant and other
// smart-home stacks). Pure Node, depends only on ./mqtt.js.
//
// Configuration is read from a JSON file the service polls, so the broker can
// be changed at runtime via the /mqtt endpoint without rebuilding the
// widget. Shape:
//   { "enabled": true, "host": "192.0.2.50", "port": 1883,
//     "username": null, "password": null, "topicPrefix": "vetro" }

var fs = require('fs');
// The client is loaded with the first connection: without a broker configured it is never needed.
function MqttClient(options) { var Client = require('./mqtt.js').MqttClient; return new Client(options); }
// Regular expressions compiled once at module load, not on every call.
var LEGACY_IDENTITY_RE = /^[a-f0-9]{32}$/i;
var LEGACY_IDENTITY_RE_2 = /^vetro-[a-f0-9]{16,32}$/;
var HOST_RE = /^[A-Za-z0-9:._-]+$/;
var TOPIC_RE = /^[-A-Za-z0-9_.]+(?:\/[-A-Za-z0-9_.]+)*$/;
var WHITESPACE_RE = /\s+/;
var TV_SOURCE_RE = /^(TV|HDMI[1-4]|DisplayPort)$/;
var PLAYBACK_STATES = ['playing', 'preview', 'paused', 'idle'];
var PERCENT_RE = /%/g;
// The Power and Playback sensors are enums: Home Assistant warns at every state outside their options. An empty state (the
// retained state being cleared) renders as None, which it takes as unknown without a warning (#424).
var ENUM_TEMPLATE = "{{ value | capitalize if value else 'None' }}";
// Keep zero-byte retained deletes on the broker, but give Home Assistant's JSON parser an empty object (#550).
var TUNER_ATTRS_TEMPLATE = "{{ '{}' if value == '' else value }}";
var MEMINFO_LINE_RE = /^(\S+):\s*(\d+)/;

// /tmp is tmpfs: a config written there dies with the TV reboot. The
// persistent copy lives under the owner's storage and is read first;
// the tmpfs copy is a fallback when the persistent config cannot be read.
var CONFIG_PATH = '/tmp/vetro-mqtt.json';
var CONFIG_PATH_PERSISTENT = '/opt/usr/home/owner/share/vetro-mqtt.json';

function readConfig() {
    var paths = [CONFIG_PATH_PERSISTENT, CONFIG_PATH];
    for (var i = 0; i < paths.length; i++) {
        try {
            return JSON.parse(fs.readFileSync(paths[i], 'utf8'));
        } catch (e) { /* try next */ }
    }
    return null;
}

function newId(){return 'vetro-'+Math.random().toString(16).slice(2,10)+Math.random().toString(16).slice(2,10)+Math.random().toString(16).slice(2,10);}
function legacyIdentity(){var file='/opt/usr/home/owner/share/vetro-device-id';try{var machine=fs.readFileSync('/etc/machine-id','utf8').trim();if(LEGACY_IDENTITY_RE.test(machine))return {id:'vetro-'+machine.toLowerCase(),persistent:true};}catch(e){}try{var old=fs.readFileSync(file,'utf8').trim();if(LEGACY_IDENTITY_RE_2.test(old))return {id:old,persistent:true};}catch(e){}var id=newId();try{fs.writeFileSync(file,id+'\n',{mode:0o600});return {id:id,persistent:true};}catch(e){return {id:id,persistent:false};}}
function publicConfig(cfg){var out=Object.assign({},cfg||{});out.hasPassword=!!out.password;delete out.password;return out;}
// Remote key presses sent to MQTT: off (default), every key, or only the evdev codes listed (the codes the Remapper's Listen shows).
function validateKeyEvents(k){
 if(k===null||typeof k!=='object'||['off','all','selected'].indexOf(k.mode)<0)throw Error('Invalid key events mode');
 var keys=k.keys==null?[]:k.keys;
 if(!Array.isArray(keys)||keys.length>64||keys.some(function(c){return !Number.isInteger(c)||c<0||c>767;}))throw Error('Invalid key events codes');
 keys=keys.filter(function(c,i,a){return a.indexOf(c)===i;});
 if(k.mode==='selected'&&!keys.length)throw Error('Choose at least one key code to send, or send all keys');
 return {mode:k.mode,keys:keys};
}
function keyEventsOn(cfg){return !!cfg&&cfg.enabled!==false&&!!cfg.host&&!!cfg.keyEvents&&cfg.keyEvents.mode!=='off';}
function validateConfig(p,previous){previous=previous||{};if(p.enabled!=null&&typeof p.enabled!=='boolean')throw Error('enabled must be a boolean');var enabled=p.enabled!==false;
 if(typeof p.host!=='string'||p.host.length>253||(!p.host&&enabled)||p.host&&!HOST_RE.test(p.host))throw Error('Invalid MQTT host');
 if(p.port!=null&&(!Number.isInteger(p.port)||p.port<1||p.port>65535))throw Error('Invalid MQTT port');
 if(p.tls!=null&&typeof p.tls!=='boolean')throw Error('Invalid TLS option');
 var prefix=p.topicPrefix||'vetro';if(typeof prefix!=='string'||!TOPIC_RE.test(prefix)||prefix.length>120)throw Error('Invalid topic prefix');
 ['username','password','deviceName','clientId','ca'].forEach(function(k){if(p[k]!=null&&(typeof p[k]!=='string'||p[k].length>(k==='ca'?32768:k==='password'?1024:120)))throw Error('Invalid field: '+k);});
 var keyEvents=p.keyEvents===undefined?previous.keyEvents||{mode:'off',keys:[]}:validateKeyEvents(p.keyEvents);
 return {enabled:enabled,host:p.host,port:p.port||(p.tls?8883:1883),tls:p.tls===true,ca:p.ca||null,username:p.username||null,password:Object.prototype.hasOwnProperty.call(p,'password')?p.password:previous.password||null,topicPrefix:prefix,deviceName:p.deviceName||'Vetro',clientId:p.clientId||previous.clientId||newId(),keyEvents:keyEvents};
}
var saveSeq = 0;
function saveConfig(cfg){var temp=CONFIG_PATH_PERSISTENT+'.'+(++saveSeq)+'.tmp';try{fs.writeFileSync(temp,JSON.stringify(cfg)+'\n',{mode:0o600});fs.chmodSync(temp,0o600);fs.renameSync(temp,CONFIG_PATH_PERSISTENT);}catch(e){try{if(fs.unlinkSync)fs.unlinkSync(temp);}catch(x){}throw e;}}

function MqttBridge(getTelemetry,onMessage) {
    this.getTelemetry = getTelemetry;this.onMessage=onMessage||function(){};
    this.connected=false;this.state='disabled';this.topics=[];this.subscriptions=[];this.events=[];this.lastError=null;this.connectedAt=null;this.lastMessageAt=null;this.lastPublishAt=null;this.sent=0;this.received=0;this.retryAt=null;
    this.client = null;
    this.config = null;
    this.timer = null;
    this.publishTimer = null;
    this.reconnectTimer = null;
    this.running = false;
    this.discovered = false;this.discoveryTopics=[];this.availabilityTopic=null;this.lastPresence=null;this.lastChannel=null;this.lastPlaybackAttrs=null;this.tvStateSent={};this.legacyIdentity=legacyIdentity();this.identity=null;
}

MqttBridge.prototype._publishTelemetry = function () {
    if (!this.connected) return;
    var client = this;
    var t = this.getTelemetry();
    var prefix = (this.config.topicPrefix || 'vetro')+'/'+this.identity;
    if (t.error) return;

    function pub(suffix, value) {
        if (value === null || value === undefined || value === '') return;
        client.publish(prefix + '/' + suffix, String(value));
    }

    pub('soctemp-c', t.soctemp_c);
    pub('cpu-cores', t.cpu_cores);
    pub('loadavg-1m', t.loadavg ? t.loadavg.split(WHITESPACE_RE)[0] : null);
    pub('cpu-gov', t.cpu_gov);
    pub('cpu-freq-khz', t.cpu_freq_khz);
    pub('uptime-s', Math.round(t.uptime_s || 0));
    if (t.meminfo) {
        var mem = parseMeminfo(t.meminfo);
        pub('ram-used-kb', mem.MemTotal != null && mem.MemAvailable != null ? mem.MemTotal - mem.MemAvailable : null);
        pub('ram-total-kb', mem.MemTotal);
    }
};

MqttBridge.prototype._discover = function () {
    if (!this.connected || this.discovered) return;
    var client = this;
    var prefix = (this.config.topicPrefix || 'vetro')+'/'+this.identity;
    var deviceName = this.config.deviceName || 'Vetro';

    var device = {
        identifiers: [this.identity],
        name: deviceName,
        manufacturer: 'Samsung',
        model: 'Tizen TV'
    };

    // [entityId, name, device_class, unit, state_topic_suffix]
    var sensors = [
        ['soctemp', 'SoC temperature', 'temperature', '°C', 'soctemp-c'],
        ['cpu-load', 'Load average 1m', null, null, 'loadavg-1m'],
        ['cpu-freq', 'CPU frequency', 'frequency', 'kHz', 'cpu-freq-khz'],
        ['ram-used', 'RAM used', 'data_size', 'kB', 'ram-used-kb'],
        ['uptime', 'Uptime', 'duration', 's', 'uptime-s']
    ];

    sensors.forEach(function (s) {
        var entityId = s[0];
        var conf = {
            name: s[1],
            state_topic: prefix + '/' + s[4],
            unique_id: client.identity+'_'+entityId,
            availability_topic: client.availabilityTopic, payload_available:'online',payload_not_available:'offline',
            device: device
        };
        if (s[2]) conf.device_class = s[2];
        if (s[3]) conf.unit_of_measurement = s[3];
        // Numbers, not events: graphed with statistics, kept out of the logbook (Home Assistant lists a sensor there when it has
        // neither a unit nor a state class, so the load average appeared every 10 s), and filed under the device's diagnostics.
        conf.state_class = 'measurement';
        conf.entity_category = 'diagnostic';
        var topic='homeassistant/sensor/'+client.identity+'/'+entityId+'/config';client.publish(topic, JSON.stringify(conf),{retain:true});client.discoveryTopics.push(topic);
    });

    var fgTopic='homeassistant/sensor/'+client.identity+'/foreground-app/config';
    client.publish(fgTopic, JSON.stringify({
        name: 'Foreground app',
        state_topic: prefix + '/foreground-app',
        json_attributes_topic: prefix + '/foreground-app-attrs',
        unique_id: client.identity+'_foreground-app',
        availability_topic: client.availabilityTopic, payload_available:'online',payload_not_available:'offline',
        device: device
    }), {retain:true});client.discoveryTopics.push(fgTopic);

    // Each native state has its own availability, in addition to the service LWT.
    [['sensor','volume','Volume','volume','%'],
     ['sensor','power','Power state','power',null],
     ['binary_sensor','muted','Muted','muted',null],
     ['sensor','source','Source','source',null]].forEach(function(s){
        var conf={name:s[2],state_topic:prefix+'/'+s[3],unique_id:client.identity+'_'+s[1],device:device,
            availability:[{topic:client.availabilityTopic},{topic:prefix+'/'+s[3]+'/availability'}],
            availability_mode:'all',payload_available:'online',payload_not_available:'offline'};
        if(s[4])conf.unit_of_measurement=s[4];
        // On while the picture is on, Standby when it is off (Picture Off or the TV's own standby); the state topic carries on/standby.
        if(s[1]==='power'){conf.device_class='enum';conf.options=['On','Standby'];conf.value_template=ENUM_TEMPLATE;}
        if(s[0]==='binary_sensor'){conf.payload_on='ON';conf.payload_off='OFF';}
        var topic='homeassistant/'+s[0]+'/'+client.identity+'/'+s[1]+'/config';
        client.publish(prefix+'/'+s[3]+'/availability','offline',{retain:true});
        client.publish(topic,JSON.stringify(conf),{retain:true});client.discoveryTopics.push(topic);
    });
    // What the apps' own player is doing: Playing, Preview (video in a window: a home screen's tiles), Paused or Idle, with the
    // video's rectangle on screen as attributes. Unavailable on TVs where the decoder or the compositor cannot be read.
    var playbackTopic='homeassistant/sensor/'+client.identity+'/playback/config';
    client.publish(prefix+'/playback/availability','offline',{retain:true});
    client.publish(playbackTopic,JSON.stringify({name:'Playback',state_topic:prefix+'/playback',json_attributes_topic:prefix+'/playback-attrs',
        unique_id:client.identity+'_playback',device:device,icon:'mdi:play-pause',device_class:'enum',options:['Playing','Preview','Paused','Idle'],
        value_template:ENUM_TEMPLATE,availability:[{topic:client.availabilityTopic},{topic:prefix+'/playback/availability'}],
        availability_mode:'all',payload_available:'online',payload_not_available:'offline'}),{retain:true});client.discoveryTopics.push(playbackTopic);
    // The channel on screen, from Vetro's tuner while it runs and the input is TV: "<number> <name>", with both as attributes.
    var channelTopic='homeassistant/sensor/'+client.identity+'/channel/config';
    client.publish(prefix+'/channel/availability','offline',{retain:true});
    client.publish(channelTopic,JSON.stringify({name:'Channel',state_topic:prefix+'/channel',json_attributes_topic:prefix+'/channel-attrs',
        json_attributes_template:TUNER_ATTRS_TEMPLATE,
        unique_id:client.identity+'_channel',device:device,icon:'mdi:television-classic',
        availability:[{topic:client.availabilityTopic},{topic:prefix+'/channel/availability'}],availability_mode:'all',
        payload_available:'online',payload_not_available:'offline'}),{retain:true});client.discoveryTopics.push(channelTopic);

    // The programme on air on that channel (from the tuner's schedule): its title, with start, end and the next one as attributes.
    var progTopic='homeassistant/sensor/'+client.identity+'/programme/config';
    client.publish(prefix+'/programme/availability','offline',{retain:true});
    client.publish(progTopic,JSON.stringify({name:'Programme',state_topic:prefix+'/programme',json_attributes_topic:prefix+'/programme-attrs',
        json_attributes_template:TUNER_ATTRS_TEMPLATE,
        unique_id:client.identity+'_programme',device:device,icon:'mdi:television-guide',
        availability:[{topic:client.availabilityTopic},{topic:prefix+'/programme/availability'}],availability_mode:'all',
        payload_available:'online',payload_not_available:'offline'}),{retain:true});client.discoveryTopics.push(progTopic);

    // The control: a number box in Home Assistant (1-9999) that sends the channel to <prefix>/<identity>/channel/set. Not retained, no state
    // of its own (the "Channel" sensor above shows what is on screen), so Home Assistant keeps the last value it sent.
    var tuneTopic='homeassistant/number/'+client.identity+'/channel-set/config';
    client.publish(tuneTopic,JSON.stringify({name:'Tune channel',command_topic:prefix+'/channel/set',unique_id:client.identity+'_channel-set',device:device,
        icon:'mdi:television-guide',min:1,max:9999,step:1,mode:'box',retain:false,optimistic:true,
        availability_topic:client.availabilityTopic,payload_available:'online',payload_not_available:'offline'}),{retain:true});client.discoveryTopics.push(tuneTopic);

    // The panel brightness (#64): a slider in Home Assistant (0-50, the range of the TV's own Backlight setting) that sends the value to
    // <prefix>/<identity>/backlight/set. Optimistic like the channel: the TV's answer is not published back, Home Assistant keeps what it sent.
    var backlightTopic='homeassistant/number/'+client.identity+'/backlight-set/config';
    client.publish(backlightTopic,JSON.stringify({name:'Panel brightness',command_topic:prefix+'/backlight/set',unique_id:client.identity+'_backlight-set',device:device,
        icon:'mdi:brightness-6',min:0,max:50,step:1,mode:'slider',retain:false,optimistic:true,entity_category:'config',
        availability_topic:client.availabilityTopic,payload_available:'online',payload_not_available:'offline'}),{retain:true});client.discoveryTopics.push(backlightTopic);

    this.discovered = true;
};

MqttBridge.prototype.publishTvState = function(d) {
    if(!this.connected||!this.client||!this.identity)return;
    d=d||{};
    var prefix=(this.config.topicPrefix||'vetro')+'/'+this.identity;
    var values={volume:Number.isInteger(d.volume)&&d.volume>=0&&d.volume<=100?d.volume:null,
        power:d.power==='on'||d.power==='standby'?d.power:null,
        muted:typeof d.muted==='boolean'?(d.muted?'ON':'OFF'):null,
        source:typeof d.source==='string'&&TV_SOURCE_RE.test(d.source)?d.source:null};
    var self=this,sent=this.tvStateSent;
    // A value the TV gave goes out with every read, then its entity is available. An unknown one is said once: the entity goes
    // unavailable and its retained state is cleared (an empty retained message deletes it on the broker, so nothing old stays
    // there), then nothing while it stays unknown. Sent every 10 s, the empty state made Home Assistant warn at each message on
    // the Power and Playback enums, about 860 times a day on a TV without a known video decoder (#424). The first unknown read
    // after a (re)connect clears again: the retained state can be the last session's.
    function state(key,value){
        if(value!==null){
            self.publish(prefix+'/'+key,String(value),{retain:true});
            self.publish(prefix+'/'+key+'/availability','online',{retain:true});
            sent[key]=String(value);return;
        }
        if(sent[key]===null)return;
        self.publish(prefix+'/'+key+'/availability','offline',{retain:true});
        self.publish(prefix+'/'+key,'',{retain:true});
        sent[key]=null;
    }
    Object.keys(values).forEach(function(key){state(key,values[key]);});
    // Playback: the state every read like the others; the attributes only when the rectangle changes, not the rate of each read.
    var p=d.playback,pb=p&&PLAYBACK_STATES.indexOf(p.state)>=0?p:null;
    state('playback',pb?pb.state:null);
    var v=pb&&pb.video,attrs=JSON.stringify(v?{width:v.width,height:v.height,x:v.x,y:v.y,fullscreen:pb.fullscreen===true}:{width:null,height:null,x:null,y:null,fullscreen:false});
    if(attrs!==this.lastPlaybackAttrs){self.publish(prefix+'/playback-attrs',attrs,{retain:true});this.lastPlaybackAttrs=attrs;}
    // Published only when it changes (a zap), and cleared when the tuner stops or the input is not TV.
    var c=d.channel,ch=values.source==='TV'&&c&&Number.isInteger(c.number)&&c.number>=0&&typeof c.name==='string'?c:null;
    // The programme counts only until it ends (the tuner rewrites the file then, but a late write must not leave an old one on the topic).
    var pr=ch&&ch.programme&&ch.programme.end*1000>Date.now()?ch.programme:null;
    this.playbackSeen=!!pb;this.programmeSeen=!!pr;
    var key=ch?ch.number+'|'+ch.name+'|'+(ch.tvPlus===true)+'|'+(pr?pr.title+'|'+pr.start+'|'+pr.end+'|'+(pr.nextTitle||'')+'|'+(pr.nextStart||0):''):'none';
    if(key===this.lastChannel)return;
    function iso(sec){return new Date(sec*1000).toISOString().replace('.000Z','Z');}
    if(ch){
        var attrs={number:ch.number,name:ch.name,tv_plus:ch.tvPlus===true},pa={};
        if(pr){
            attrs.programme=pr.title;attrs.programme_start=iso(pr.start);attrs.programme_end=iso(pr.end);
            pa.start=iso(pr.start);pa.end=iso(pr.end);
            if(pr.nextTitle){attrs.next_programme=pr.nextTitle;attrs.next_programme_start=iso(pr.nextStart);pa.next_title=pr.nextTitle;pa.next_start=iso(pr.nextStart);}
        }
        self.publish(prefix+'/channel',(ch.number+' '+ch.name).trim(),{retain:true});
        self.publish(prefix+'/channel-attrs',JSON.stringify(attrs),{retain:true});
        self.publish(prefix+'/programme',pr?pr.title:'',{retain:true});
        self.publish(prefix+'/programme-attrs',pr?JSON.stringify(pa):'',{retain:true});
    }else{
        self.publish(prefix+'/channel','',{retain:true});self.publish(prefix+'/channel-attrs','',{retain:true});
        self.publish(prefix+'/programme','',{retain:true});self.publish(prefix+'/programme-attrs','',{retain:true});
    }
    self.publish(prefix+'/channel/availability',ch?'online':'offline',{retain:true});
    self.publish(prefix+'/programme/availability',pr?'online':'offline',{retain:true});
    this.lastChannel=key;
};

// Publishes the foreground app only when it changes. {name, appId, pid} or null.
MqttBridge.prototype.publishPresence = function (fg) {
    if (!this.connected || !this.client || !this.identity) return;
    var key = fg ? fg.appId + ':' + fg.pid : 'none';
    if (key === this.lastPresence) return;
    var prefix = (this.config.topicPrefix || 'vetro')+'/'+this.identity;
    this.publish(prefix + '/foreground-app', fg ? String(fg.name || fg.appId) : 'none', {retain:true});
    this.publish(prefix + '/foreground-app-attrs', JSON.stringify(fg ? {app_id: fg.appId, pid: fg.pid} : {app_id: null, pid: null}), {retain:true});
    this.lastPresence = key;
};

MqttBridge.prototype.start = function () {
    var self = this;
    if (this.running) return;
    this.running = true;

    this.config = readConfig();

    // poll for config changes every 30s
    this.timer = setInterval(function () {
        var cfg = readConfig();
        if (cfg && (!self.config || JSON.stringify(cfg) !== JSON.stringify(self.config))) {
            self.config = cfg;
            self._connect();
        } else if (!cfg && self.config) {
            self.config = null;
            self.stopClient();
        }
    }, 30000);
    if (this.timer && this.timer.unref) this.timer.unref();

    // publish telemetry every 10s
    this.publishTimer = setInterval(function () {
        if (self.client) { self._publishTelemetry(); self._discover(); }
    }, 10000);
    if (this.publishTimer && this.publishTimer.unref) this.publishTimer.unref();

    if (this.config && this.config.enabled !== false) this._connect();
};

// Where a client (Home Assistant, a script) sends "go to channel N": <prefix>/<identity>/channel/set, the payload is the number.
MqttBridge.prototype.channelCommandTopic = function () {
    return this.config && this.identity ? (this.config.topicPrefix || 'vetro') + '/' + this.identity + '/channel/set' : null;
};

// Where a client sends the panel brightness: <prefix>/<identity>/backlight/set, the payload is a whole number from 0 to 50.
MqttBridge.prototype.backlightCommandTopic = function () {
    return this.config && this.identity ? (this.config.topicPrefix || 'vetro') + '/' + this.identity + '/backlight/set' : null;
};

MqttBridge.prototype._connect = function () {
    var self = this;
    this.stopClient();

    var cfg = this.config;
    if (!this.running || !cfg || cfg.enabled === false || !cfg.host) return;

    this.identity=encodeURIComponent(cfg.clientId||this.legacyIdentity.id).replace(PERCENT_RE,'_');
    this.availabilityTopic=(cfg.topicPrefix||'vetro')+'/'+this.identity+'/availability';
    var client = new MqttClient({
        host: cfg.host,
        port: cfg.port || 1883,
        clientId: cfg.clientId || this.legacyIdentity.id,
        will:{topic:this.availabilityTopic,payload:'offline',retain:true},
        username: cfg.username || null,
        password: cfg.password || null,
        tls:cfg.tls===true,ca:cfg.ca||undefined
    });

    this.state='connecting';this.lastError=null;this.retryAt=null;this.event('connect','Connecting to broker');
    client.on('connect', function () {
        if (!self.running || self.client !== client) return;
        self.connected=true;self.state='connected';self.connectedAt=Date.now();self.lastError=null;self.event('connected','MQTT connection confirmed');
        self.subscriptions=self.topics.map(function(t){client.subscribe(t);return {topic:t,status:'pending'};});
        // The channel command is always listened to (one extra subscription), whatever the rules are.
        var cmd=self.channelCommandTopic();if(cmd&&self.topics.indexOf(cmd)<0){client.subscribe(cmd);self.subscriptions.push({topic:cmd,status:'pending'});}
        var light=self.backlightCommandTopic();if(light&&self.topics.indexOf(light)<0){client.subscribe(light);self.subscriptions.push({topic:light,status:'pending'});}
        self.discovered = false;self.lastPresence = null;self.lastChannel = null;self.lastPlaybackAttrs = null;self.tvStateSent = {};self.publish(self.availabilityTopic,'online',{retain:true});
        self._publishTelemetry();
        self._discover();
    });

    client.on('error',function(e){if(self.client!==client)return;self.lastError=String(e.message||e).slice(0,300);self.event('error',self.lastError);});
    client.on('subscribed',function(r){if(self.client!==client)return;self.subscriptions.forEach(function(s){if(s.topic===r.topic)s.status=r.accepted?'active':'refused'});self.event(r.accepted?'subscribed':'error',r.accepted?'Subscribed to topic: '+r.topic:'Subscription refused: '+r.topic);});
    client.on('message',function(m){if(self.client!==client)return;self.received++;self.lastMessageAt=Date.now();self.event('message',m.topic+' · '+m.payload.length+' bytes'+(m.retained?' · retained, ignored':''));if(m.retained||m.duplicate||m.payload.length>4096)return;self.onMessage(m);});
    client.on('close', function () {
        if (self.client !== client) return;
        self.client = null;self.connected=false;self.subscriptions=[];self.state='reconnecting';self.retryAt=Date.now()+10000;self.event('close','Connection closed');
        if (!self.running || !self.config || self.config.enabled === false || self.reconnectTimer) return;
        self.reconnectTimer = setTimeout(function () {
            self.reconnectTimer = null;
            if (self.running) self._connect();
        }, 10000);
        if (self.reconnectTimer && self.reconnectTimer.unref) self.reconnectTimer.unref();
    });

    this.client = client;
    client.connect();
};

MqttBridge.prototype.stopClient = function () {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    var client = this.client;
    if(client&&this.connected){try{this.discoveryTopics.forEach(function(t){client.publish(t,'',{retain:true});});if(this.availabilityTopic)client.publish(this.availabilityTopic,'offline',{retain:true});}catch(e){this.lastError=String(e.message||e);}}
    this.discoveryTopics=[];
    this.client = null;this.connected=false;this.state='disabled';this.retryAt=null;this.subscriptions=[];
    this.discovered = false;
    if (client) { try { client.close(); } catch (e) {} }
};

MqttBridge.prototype.stop = function () {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.publishTimer) clearInterval(this.publishTimer);
    this.timer = null;
    this.publishTimer = null;
    this.stopClient();
};

MqttBridge.prototype.event=function(type,message){this.events.push({ts:Date.now(),type:type,message:message});if(this.events.length>50)this.events.shift();};
MqttBridge.prototype.status=function(){return {identity:this.identity,identityPersistent:!!(this.config&&this.config.clientId)||this.legacyIdentity.persistent,availabilityTopic:this.availabilityTopic,state:this.state,connected:this.connected,lastError:this.lastError,connectedAt:this.connectedAt,retryAt:this.retryAt,lastMessageAt:this.lastMessageAt,lastPublishAt:this.lastPublishAt,sent:this.sent,received:this.received,subscriptions:this.subscriptions.slice(),events:this.events.slice(),
  keyEvents:{mode:this.config&&this.config.keyEvents?this.config.keyEvents.mode:'off',keys:this.config&&this.config.keyEvents&&Array.isArray(this.config.keyEvents.keys)?this.config.keyEvents.keys.length:0},playback:!!this.playbackSeen,programme:!!this.programmeSeen};};
MqttBridge.prototype.configure=function(cfg){this.config=cfg;this._connect();};
MqttBridge.prototype.setTopics=function(topics){var next=[],seen={};(topics||[]).forEach(function(t){if(t&&!seen[t]){seen[t]=true;next.push(t);}});next.sort();if(JSON.stringify(next)===JSON.stringify(this.topics))return;var prev=this.topics||[];this.topics=next;if(this.connected&&this.client){var client=this.client,self=this;prev.forEach(function(t){if(!seen[t]&&typeof client.unsubscribe==='function')client.unsubscribe(t);});var cmdTopic=this.channelCommandTopic(),lightTopic=this.backlightCommandTopic();this.subscriptions=this.subscriptions.filter(function(s){return !!seen[s.topic]||s.topic===cmdTopic||s.topic===lightTopic;});next.forEach(function(t){if(prev.indexOf(t)<0){self.subscriptions.push({topic:t,status:'pending'});client.subscribe(t);}});return;}if(this.running&&this.config)this._connect();};
// One remote key press (physical-input.js event) to <prefix>/<identity>/key, when the settings allow that key. Down only: holding a
// key sends one message, not its repeats. QoS 0, not retained: a press is an event, not a state. Silent while disconnected.
MqttBridge.prototype.publishKey=function(event){
 var k=this.config&&this.config.keyEvents;
 if(!this.connected||!this.client||!this.identity||!keyEventsOn(this.config)||!event||event.action!=='down')return false;
 if(k.mode==='selected'&&k.keys.indexOf(event.code)<0)return false;
 this.publish((this.config.topicPrefix||'vetro')+'/'+this.identity+'/key',JSON.stringify({key:event.key||null,code:event.code,decision:event.decision||null,source:event.tv_source||null}));
 return true;
};
MqttBridge.prototype.publish=function(topic,payload,opts){if(!this.connected||!this.client)throw Error('MQTT disconnected');this.client.publish(topic,payload,opts);this.sent++;this.lastPublishAt=Date.now();};

function parseMeminfo(s) {
    var out = {};
    String(s).split(';').forEach(function (line) {
        var m = line.match(MEMINFO_LINE_RE);
        if (m) out[m[1]] = parseInt(m[2], 10);
    });
    return out;
}

module.exports = { MqttBridge, readConfig, keyEventsOn:keyEventsOn, validateKeyEvents:validateKeyEvents, CONFIG_PATH, CONFIG_PATH_PERSISTENT, publicConfig:publicConfig,validateConfig:validateConfig,saveConfig:saveConfig };
