'use strict';
const {launchCommand}=require('../service/dock-catalog.js').hbbtvLink;
const assert=require('assert').strict,remap=require('../service/remap.js');
const r={id:'mqtt',trigger:{type:'mqtt',value:'vetro/command',payload:'apri'},actions:[{type:'launch',appId:'app.ui'}]};
const rules=remap.validateRules([r]);assert.equal(remap.resolve(rules,'mqtt','vetro/command','apri').length,1);assert.equal(remap.resolve(rules,'mqtt','vetro/command','altro').length,0);
assert.throws(()=>remap.validateRules([Object.assign({},r,{trigger:{type:'mqtt',value:'any/#'}})]));
assert.throws(()=>remap.validateRules([Object.assign({},r,{actions:[{type:'mqtt',topic:'vetro/command',payload:'apri'}]})]),/loop/);
assert.throws(()=>remap.validateRules([r,{id:'other',trigger:{type:'http',value:'test'},actions:[{type:'mqtt',topic:'vetro/command',payload:'apri'}]}]),/loop/);
console.log('PASS MQTT rules: exact topic and payload, wildcard rejection and cross-rule loop prevention');

(async()=>{
 const path=require('path'),platform=require('../service/platform.js'),commands=[];
 platform.execute=c=>{commands.push(c);return Promise.resolve({exit_code:0,stdout:''});};
 const {context}=require('./service-harness.cjs')(path.resolve(__dirname,'..'));
 const sent=[];context.bridge.publish=(topic,payload)=>sent.push({topic,payload});
 context.remapStore.rules=remap.validateRules([{id:'in',trigger:{type:'mqtt',value:'command',payload:'go'},actions:[{type:'launch',appId:'selected.ui'},{type:'mqtt',topic:'state',payload:'opened'}]}]);
 context.bridge.onMessage({topic:'command',payload:Buffer.from('wrong')});await context.actionQueue;assert.equal(commands.length,0);
 context.bridge.onMessage({topic:'command',payload:Buffer.from('go')});await context.actionQueue;
 assert.deepEqual(commands,[launchCommand('selected.ui')]);assert.deepEqual(sent,[{topic:'state',payload:'opened'}]);
 context.bridge.onMessage({topic:'command',payload:Buffer.from('go')});await context.actionQueue;assert.equal(commands.length,1,'burst is throttled');
 context.bridge.publish=()=>{throw Error('MQTT disconnected')};await assert.rejects(context.runActions([{type:'mqtt',topic:'out',payload:'x'}]),/disconnected/);
 // channel/set: a number goes to the tuner or the digits (key-routing.js), anything else is refused and runs nothing
 commands.length=0;context.bridge.onMessage({topic:'vetro/tv/channel/set',payload:Buffer.from('31')});await context.actionQueue;
 assert.equal(commands.length,1);assert.ok(commands[0].includes("echo 'tune 31' >&3")&&commands[0].includes('/usr/bin/input_keyevent 3; /usr/bin/input_keyevent 1'),'channel 31');
 commands.length=0;await new Promise(r=>setTimeout(r,520));
 for(const bad of ['0','31; reboot','abc','12345'])context.bridge.onMessage({topic:'vetro/tv/channel/set',payload:Buffer.from(bad)});await context.actionQueue;assert.equal(commands.length,0,'a payload that is not a channel number runs nothing');
 // backlight/set (#64): a whole number 0-50 reads the TV's Backlight, writes it with the value it replaces, anything else runs nothing
 const tvs=context.tvSettings,calls=[];let current=20;
 tvs.read=()=>Promise.resolve({items:[{id:'backlight',writable:true,value:current}]});tvs.write=p=>{calls.push(p);current=p.value;return Promise.resolve({ok:true});};
 await new Promise(r=>setTimeout(r,520));
 context.bridge.onMessage({topic:'vetro/tv/backlight/set',payload:Buffer.from('35')});await context.actionQueue;
 assert.equal(JSON.stringify(calls),JSON.stringify([{id:'backlight',value:35,expected:20}]),'brightness 35 replaces 20');
 await new Promise(r=>setTimeout(r,520));calls.length=0;
 context.bridge.onMessage({topic:'vetro/tv/backlight/set',payload:Buffer.from('35')});await context.actionQueue;assert.equal(calls.length,0,'the same value writes nothing');
 for(const bad of ['51','-1','abc','3.5','20; reboot',''])context.bridge.onMessage({topic:'vetro/tv/backlight/set',payload:Buffer.from(bad)});await context.actionQueue;assert.equal(calls.length,0,'a payload that is not a brightness writes nothing');
 await new Promise(r=>setTimeout(r,520));
 tvs.read=()=>Promise.resolve({items:[{id:'backlight',writable:false,value:20}]});context.bridge.onMessage({topic:'vetro/tv/backlight/set',payload:Buffer.from('10')});await context.actionQueue;assert.equal(calls.length,0,'a TV without the control writes nothing');
 console.log('PASS automatic MQTT trigger: exact payload, selected native app, MQTT action, burst limit and explicit disconnected failure');
})().catch(e=>{console.error(e);process.exitCode=1});
