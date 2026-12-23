'use strict';
const assert=require('assert').strict, net=require('net'), crypto=require('crypto');
const {Bridge,devices,busKind,helperLog,HELPER_LOGS,HELPER_PREV_LOGS}=require('../service/physical-input.js');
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
// A node that also moves a pointer (EV_REL or EV_ABS) is marked: the helper's copy has keys only, so holding it would stop the pointer.
// Hand-written, shaped like a 2021 TV's list: the IR receiver's Smart Control node and the Bluetooth remote's key node have keys only; its
// uhid node (mouse2, EV=120017: SYN KEY REL MSC LED) moves a pointer too, and so does a touch panel (EV=b: SYN KEY ABS). Relative motion
// without a mouse handler is no pointer: an S95B's IR receiver node (EV=100017, REL=3, Handlers=kbd event1) is a key node, and holding it
// is what that TV needs (report of 2026-12-15, where 0.7.6 left it to the TV, so the remote's keys never reached a rule).
const pointerList='I: Bus=0006 Vendor=0000 Product=0000 Version=0001\nN: Name="Smart Control"\nP: Phys=wt61p807/rc_sc\nH: Handlers=kbd event4 \nB: EV=100013\nB: KEY=800000 1 20183\n\n'+
 'I: Bus=0005 Vendor=04e8 Product=2075 Version=0000\nN: Name="Smart Control 2016"\nP: Phys=\nH: Handlers=kbd event5 \nB: EV=3\nB: KEY=10180 30000\n\n'+
 'I: Bus=0005 Vendor=0000 Product=0000 Version=0011\nN: Name="Smart Control 2016"\nP: Phys=\nH: Handlers=kbd mouse2 event18 \nB: EV=120017\nB: KEY=70000 0 0 0 0 e080ffdf\nB: REL=fe03\nB: MSC=10\nB: LED=1f\n\n'+
 'I: Bus=0003 Vendor=0000 Product=0000 Version=0001\nN: Name="rc device touch"\nP: Phys=\nH: Handlers=kbd event9 \nB: EV=b\nB: KEY=400 0 0 0\nB: ABS=3\n\n'+
 'I: Bus=0006 Vendor=0000 Product=0000 Version=0001\nN: Name="wt61p807 rc device"\nP: Phys=wt61p807/rc\nH: Handlers=kbd event1 \nB: EV=100017\nB: KEY=10001ffe\nB: REL=3\n';
assert.deepEqual(devices(pointerList).map(d=>[d.node,d.selectable,d.pointer]),[['/dev/input/event4',true,false],['/dev/input/event5',true,false],['/dev/input/event18',true,true],['/dev/input/event9',true,true],['/dev/input/event1',true,false]]);
assert.equal(devices(remote)[0].pointer,false,'no EV line: no pointer');
// Each node's helper has its own log: with one helper per remote, a shared file would be moved aside by every other start.
assert.equal(helperLog('/dev/input/event18'),'/tmp/vetro-input-event18.log');
assert.equal(helperLog('/dev/input/../event1'),null);assert.equal(helperLog("/dev/input/event1'; reboot"),null);
assert.equal(HELPER_LOGS,'/tmp/vetro-input-event*[0-9].log');assert.equal(HELPER_PREV_LOGS,'/tmp/vetro-input-event*.prev.log');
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
  const filtered=await bridge.start('Smart Control','filter',['67'],undefined,true);
  assert.ok(commands.some(c=>c.includes("VETRO_HDMI_VOLUME=1 ")), 'pass the bar setting to the filter');
  assert.equal(commands.filter(c=>c.includes('VETRO_HDMI_VOLUME')).length,1, 'observe mode is untouched');
  assert.equal(filtered.policy.connected,true);
  assert.equal(filtered.policy.node,'/dev/input/event4');
  bridge.stop();
  authMode='observe';
  bad=true;await assert.rejects(bridge.start('Smart Control','observe',[]),/authentication/);assert.equal(bridge.status().policy.mode,'off');
  assert.equal(commands.filter(x=>x.includes('nohup')).length,3);
  assert.ok(commands.filter(x=>x.includes('nohup')).every(x=>x.includes('DOTNET_EnableDiagnostics=0')&&x.includes('COMPlus_EnableDiagnostics=0')),'input helper disables .NET diagnostics sockets on .NET 3.1 and 6+');
  assert.ok(commands.filter(x=>x.includes('nohup')).every(x=>x.includes('mv -f /tmp/vetro-input-event4.log /tmp/vetro-input-event4.prev.log 2>/dev/null;')&&
   x.includes('</dev/null >/tmp/vetro-input-event4.log 2>&1 &')&&x.indexOf('/tmp/vetro-input.log')<0),'the helper writes its node\'s own log, the last one kept as .prev.log');
  console.log('PASS physical input: exact devices, own forwarding device skipped, authenticated events, stop, reject invalid MAC');
 }finally{bridge.stop();if(socket)socket.destroy();}
})().catch(e=>{console.error(e);process.exitCode=1});
