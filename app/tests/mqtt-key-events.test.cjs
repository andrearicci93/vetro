'use strict';
// MQTT key events: settings validation (off by default, a key filter) and what publishKey sends.
const assert=require('assert').strict,fs=require('fs'),vm=require('vm'),EventEmitter=require('events');
class Client extends EventEmitter{constructor(){super();this.sent=[];}connect(){}close(){}subscribe(){}unsubscribe(){}publish(topic,payload,opts){this.sent.push({topic,payload,opts});}}
const ctx=vm.createContext({module:{exports:{}},require:n=>n==='fs'?{readFileSync:()=>{throw Error('absent')},writeFileSync:()=>{},chmodSync:()=>{},renameSync:()=>{}}:{MqttClient:Client},setInterval:()=>1,clearInterval:()=>{},setTimeout:()=>2,clearTimeout:()=>{}});
vm.runInContext(fs.readFileSync(require.resolve('../service/mqtt-bridge.js'),'utf8'),ctx);
const {validateConfig,keyEventsOn,MqttBridge}=ctx.module.exports;

const base=validateConfig({host:'broker',clientId:'tv1'});
assert.equal(base.keyEvents.mode,'off','off unless asked for');assert.equal(keyEventsOn(base),false);
assert.throws(()=>validateConfig({host:'broker',keyEvents:{mode:'some'}}),/mode/);
assert.throws(()=>validateConfig({host:'broker',keyEvents:{mode:'selected',keys:[]}}),/at least one/);
assert.throws(()=>validateConfig({host:'broker',keyEvents:{mode:'selected',keys:[768]}}),/codes/);
assert.throws(()=>validateConfig({host:'broker',keyEvents:{mode:'all',keys:'103'}}),/codes/);
const sel=validateConfig({host:'broker',clientId:'tv1',keyEvents:{mode:'selected',keys:[103,103,28]}});
assert.deepEqual(Array.from(sel.keyEvents.keys),[103,28]);
assert.deepEqual(validateConfig({host:'broker'},sel).keyEvents,sel.keyEvents,'a save without the field (settings file) keeps it');
assert.equal(keyEventsOn(Object.assign({},sel,{enabled:false})),false,'MQTT off means no key events');

function connected(cfg){const b=new MqttBridge(()=>({}));b.start();b.configure(cfg);b.client.emit('connect');b.client.sent.length=0;return b;}
const down=(code,key)=>({action:'down',code,key,decision:'native',tv_source:'TV'});
let b=connected(sel);
assert.equal(b.publishKey(down(103,'KEY_UP')),true);
assert.equal(b.publishKey(down(108,'KEY_DOWN')),false,'a key not in the list is not sent');
assert.equal(b.publishKey(Object.assign(down(103),{action:'up'})),false,'releases are not sent');
assert.equal(b.publishKey(Object.assign(down(103),{action:'repeat'})),false,'repeats are not sent');
assert.equal(b.client.sent.length,1);
const m=b.client.sent[0];assert.equal(m.topic,'vetro/tv1/key');assert.ok(!m.opts||!m.opts.retain);
assert.deepEqual(JSON.parse(m.payload),{key:'KEY_UP',code:103,decision:'native',source:'TV'});
b=connected(validateConfig({host:'broker',clientId:'tv1',keyEvents:{mode:'all'}}));
assert.equal(b.publishKey(down(108,'KEY_DOWN')),true,'all sends any key');
b=connected(base);assert.equal(b.publishKey(down(103)),false,'off sends nothing');
b.stop();assert.equal(new MqttBridge(()=>({})).publishKey(down(103)),false,'disconnected: silent, no throw');
console.log('PASS MQTT key events: off by default, key filter, down only, not retained, silent when disconnected');
