'use strict';
const assert=require('assert').strict, net=require('net'), crypto=require('crypto');
const {Bridge,devices,busKind}=require('../service/physical-input.js');
const remote='N: Name="Smart Control"\nH: Handlers=event4\n';
assert.equal(devices(remote)[0].selectable,true);
assert.equal(devices(remote+'\n'+remote)[0].unique,false);
assert.equal(devices('N: Name="panel key device"\nH: Handlers=event3\n')[0].selectable,false);
// On the TV the real remote reports an empty Phys; Vetro's forwarding device carries the same name and its marker.
const forwarded='N: Name="Smart Control"\nP: Phys=vetro-forwarded-remote\nH: Handlers=event30\n';
const realRemote='N: Name="Smart Control"\nP: Phys=\nH: Handlers=event4\n';
const inventory=forwarded+'\n'+realRemote;
const withForwarded=devices(inventory);
assert.equal(withForwarded.length,1);
assert.equal(withForwarded[0].node,'/dev/input/event4');
assert.equal(withForwarded[0].unique,true);
// Real BLE Smart Control remotes expose keyless companion HID nodes under the same name; only the keyed one is selectable.
const bleKeyed='N: Name="Smart Control 2016"\nH: Handlers=kbd event7\nB: EV=3\nB: KEY=380000 0 10001ffe\n';
const bleRelOnly='N: Name="Smart Control 2016"\nH: Handlers=event14\nB: EV=5\nB: REL=200\n';
const bleRepOnly='N: Name="Smart Control 2016"\nH: Handlers=event15\nB: EV=100001\n';
const bleZeroKeys='N: Name="Smart Control 2016"\nH: Handlers=event16\nB: EV=3\nB: KEY=0 0 0\n';
const bleParsed=devices(bleKeyed+'\n'+bleRelOnly+'\n'+bleRepOnly+'\n'+bleZeroKeys);
assert.equal(bleParsed.length,4);
assert.equal(bleParsed[0].selectable,true);
assert.equal(bleParsed[0].unique,true);
assert.equal(bleParsed[1].selectable,false);
assert.equal(bleParsed[2].selectable,false);
assert.equal(bleParsed[3].selectable,false);
// The bus of each node, for the diagnostics: which kind of remote the interception holds (the Q80A's list, 2026-11-07: the IR receiver's
// nodes are virtual 0006 and host 0019, the Smart Remote's Bluetooth nodes 0005). The name of a remote never leaves as such.
const q80a='I: Bus=0006 Vendor=0000 Product=0000 Version=0001\nN: Name="wt61p807 rc device"\nP: Phys=wt61p807/rc\nH: Handlers=kbd event2 \nB: EV=100013\nB: KEY=10001ffe\n\n'+
 'I: Bus=0005 Vendor=04e8 Product=2075 Version=0000\nN: Name="Smart Control 2016"\nP: Phys=\nH: Handlers=kbd event5 \nB: EV=3\nB: KEY=10001ffe\n\n'+
 'I: Bus=0019 Vendor=0000 Product=0000 Version=0001\nN: Name="sdp-mcirb"\nP: Phys=sdp-mcirb/input0\nH: Handlers=kbd event0 \nB: EV=100013\nB: KEY=1000000 0 0 0 0\n';
assert.deepEqual(devices(q80a).map(d=>[d.node,d.bus,busKind(d.bus)]),[['/dev/input/event2','0006','virtual'],['/dev/input/event5','0005','bluetooth'],['/dev/input/event0','0019','host']]);
assert.equal(devices(remote)[0].bus,null,'no I: line, no bus');
assert.equal(busKind(null),null);assert.equal(busKind('0003'),'usb');assert.equal(busKind('0010'),'other');
(async function(){
 let socket, bridge, commands=[], got=[], bad=false;
 let authMode='observe';
 function execute(cmd){commands.push(cmd);if(cmd.indexOf('cat /proc/bus/input/devices')===0)return Promise.resolve({exit_code:0,stdout:inventory});
  const secret=Buffer.from(/printf %s '([^']+)'/.exec(cmd)[1],'base64');
  const port=Number(/'127.0.0.1' '(\d+)'/.exec(cmd)[1]);
  socket=net.connect(port,'127.0.0.1');socket.on('error',()=>{});
  socket.once('data',chunk=>{const nonce=Buffer.from(chunk.toString().trim().split('\t')[1],'hex');
   function send(payload){const mac=crypto.createHmac('sha256',secret).update(nonce).update(Buffer.from([0])).update(payload).digest('hex');socket.write(payload+'\t'+(bad?'0'.repeat(64):mac)+'\n');}
   const b=s=>Buffer.from(s).toString('base64');send(['AUTH','123','0','0',b('Smart Control'),b('/dev/input/event4'),b('evdev'),b('TV'),authMode].join('\t'));
   if(!bad)setTimeout(()=>{send('EVENT\t1\t'+b(JSON.stringify({type:1,code:67,sequence:1,device:'Smart Control',node:'/dev/input/event4',action:'down',decision:'native'})))},20);
  });return Promise.resolve({exit_code:0});
 }
 bridge=new Bridge(execute,e=>got.push(e));
 try{
  const r=await bridge.start('Smart Control','observe',[]);assert.equal(r.policy.connected,true);
  await new Promise(r=>setTimeout(r,60));assert.equal(got[0].code,67);
  bridge.stop();assert.equal(bridge.status().policy.mode,'off');
  await assert.rejects(bridge.start('Smart Control','filter',[]),/physical rule/);
  authMode='filter';
  const filtered=await bridge.start('Smart Control','filter',['67']);
  assert.equal(filtered.policy.connected,true);
  assert.equal(filtered.policy.node,'/dev/input/event4');
  bridge.stop();
  authMode='observe';
  bad=true;await assert.rejects(bridge.start('Smart Control','observe',[]),/authentication/);assert.equal(bridge.status().policy.mode,'off');
  assert.equal(commands.filter(x=>x.includes('nohup')).length,3);
  assert.ok(commands.filter(x=>x.includes('nohup')).every(x=>x.includes('DOTNET_EnableDiagnostics=0')&&x.includes('COMPlus_EnableDiagnostics=0')),'input helper disables .NET diagnostics sockets on .NET 3.1 and 6+');
  console.log('PASS physical input: exact devices, own forwarding device skipped, authenticated events, stop, reject invalid MAC');
 }finally{bridge.stop();if(socket)socket.destroy();}
})().catch(e=>{console.error(e);process.exitCode=1});
