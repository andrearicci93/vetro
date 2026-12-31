'use strict';
// #424: on a TV where a state is unknown (no known video decoder for Playback, an unreadable pm/state for Power), the bridge
// published an empty retained state every 10 s, and Home Assistant warned at each one on its enum sensors ("Ignoring invalid
// option received on topic .../playback, got ''"), about 860 times a day. Now an unknown state is said once (availability offline,
// then the retained state cleared), nothing while it stays unknown, and once again after a reconnect. The enum templates turn the
// cleared state into None, which Home Assistant (2024.10 and later) takes as unknown without a warning.
const assert=require('assert').strict,fs=require('fs'),vm=require('vm'),EventEmitter=require('events');
let sent=[];
class Client extends EventEmitter{connect(){}close(){}publish(t,p,o){sent.push({topic:t,payload:p,retain:!!(o&&o.retain)});}subscribe(){}}
const context=vm.createContext({module:{exports:{}},require:m=>m==='fs'?{readFileSync:()=>'{"host":"broker","clientId":"test-tv"}'}:{MqttClient:Client},setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
vm.runInContext(fs.readFileSync(require.resolve('../service/mqtt-bridge.js'),'utf8'),context);
const bridge=new context.module.exports.MqttBridge(()=>({error:1}));bridge.start();bridge.client.emit('connect');
const P='vetro/test-tv/';
const conf=id=>JSON.parse(sent.find(x=>x.topic==='homeassistant/sensor/test-tv/'+id+'/config').payload);

// What Home Assistant's MQTT sensor does with each message on an enum (homeassistant/components/mqtt/sensor.py, 2024.10 and
// later): the value template runs first; "None" is unknown; anything else outside the options is a logged warning.
function render(template,value){
 if(template==='{{ value | capitalize }}')return value?value[0].toUpperCase()+value.slice(1).toLowerCase():'';
 if(template==="{{ value | capitalize if value else 'None' }}")return value?value[0].toUpperCase()+value.slice(1).toLowerCase():'None';
 throw Error('template not modelled: '+template);
}
function homeAssistant(config,messages){
 let warnings=0,state;
 for(const m of messages){const v=render(config.value_template,m.payload);if(v==='None')state=null;else if(config.options.includes(v))state=v;else warnings++;}
 return {warnings,state};
}
const power=conf('power'),playback=conf('playback');
// #550: a retained clear deletes the broker's copy but also reaches live JSON subscribers.
for(const id of ['channel','programme']){
 const sensor=conf(id);
 assert.equal(sensor.json_attributes_topic,P+id+'-attrs');
 assert.equal(sensor.json_attributes_template,"{{ '{}' if value == '' else value }}",id+' must render an empty payload as an object');
}
for(const c of [power,playback])assert.equal(homeAssistant(c,[{payload:''}]).warnings,0,'a cleared state is unknown, not an invalid option');
assert.equal(homeAssistant(playback,[{payload:'playing'}]).state,'Playing');assert.equal(homeAssistant(power,[{payload:'standby'}]).state,'Standby');
assert.equal(homeAssistant(Object.assign({},playback,{value_template:'{{ value | capitalize }}'}),[{payload:''}]).warnings,1,'the old template warned');

// A Q80A-like TV: volume, mute, input and power known, no decoder for Playback. Ten reads (100 s) after the connect.
const q80a={volume:14,muted:false,source:'HDMI1',power:'on',playback:null,channel:null};
sent=[];for(let i=0;i<10;i++)bridge.publishTvState(q80a);
const on=t=>sent.filter(x=>x.topic===P+t);
assert.deepEqual(on('playback').map(x=>[x.payload,x.retain]),[['',true]],'one clear after the connect (a stale state from the last session), not one per read');
assert.deepEqual(on('playback/availability').map(x=>x.payload),['offline'],'unavailable, said once');
assert(sent.indexOf(on('playback/availability')[0])<sent.indexOf(on('playback')[0]),'unavailable first, then the clear');
assert.equal(homeAssistant(playback,on('playback')).warnings,0,'no warning in Home Assistant');
assert.equal(on('power').length,10,'a known state still goes out with every read');assert.equal(on('power/availability').filter(x=>x.payload==='online').length,10);
assert.equal(on('volume').length,10);
for(const id of ['channel','programme']){
 assert.deepEqual(on(id+'-attrs').map(x=>[x.payload,x.retain]),[['',true]],id+': still delete stale attributes on the broker');
}

// Power: known, unknown (the root read failed), unknown, known again.
sent=[];bridge.publishTvState(null);
for(const k of ['power','volume','muted','source']){
 assert.deepEqual(on(k).map(x=>x.payload),[''],k+': cleared once when it becomes unknown');assert.deepEqual(on(k+'/availability').map(x=>x.payload),['offline'],k);}
assert.equal(on('playback').length+on('playback/availability').length,0,'Playback was already unknown: nothing');
assert.equal(homeAssistant(power,on('power')).warnings,0);
sent=[];bridge.publishTvState(null);bridge.publishTvState({volume:9,muted:null,source:null,power:null});
assert.equal(sent.filter(x=>/\/(power|muted|source|playback)(\/availability)?$/.test(x.topic)).length,0,'still unknown: nothing at all');
assert.deepEqual(on('volume').map(x=>x.payload),['9'],'the volume came back');assert.deepEqual(on('volume/availability').map(x=>x.payload),['online']);
sent=[];bridge.publishTvState(Object.assign({},q80a,{power:'standby',playback:{state:'paused',video:{width:1920,height:1080,x:0,y:0},fullscreen:true}}));
assert.deepEqual(on('power').map(x=>x.payload),['standby']);assert.deepEqual(on('power/availability').map(x=>x.payload),['online']);
assert.deepEqual(on('playback').map(x=>x.payload),['paused']);assert(sent.indexOf(on('playback')[0])<sent.indexOf(on('playback/availability')[0]),'the state before online');
sent=[];bridge.publishTvState(q80a);assert.deepEqual(on('playback').map(x=>x.payload),[''],'known, then unknown: cleared once');
assert.equal(homeAssistant(playback,on('playback')).warnings,0);

// A reconnect: the broker may hold the last session's retained state, so the first unknown read clears again.
bridge.client.emit('connect');sent=[];bridge.publishTvState(q80a);bridge.publishTvState(q80a);
assert.deepEqual(on('playback').map(x=>x.payload),[''],'after a reconnect, one clear again');
console.log('PASS MQTT unknown states: said once (unavailable, then the retained state cleared), not every 10 s; no Home Assistant warning on the enums; cleared again after a reconnect');
