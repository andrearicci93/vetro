'use strict';
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const report=require('../service/diagnostic-report');
const probeStore=require('../service/probe');
{
 // An early report (the TV screen closed after the first steps) keeps the app and package lists of the last full one.
 const full={probe:{apps:{ok:true},packages:{ok:true}},apps:[{id:'a'}],packages:[{id:'p'}]};
 const early=probeStore.carry(full,{probe:{serviceReach:{ok:true}},apps:[],packages:[],settings:{model:'M'}});
 assert.deepEqual(early.apps,[{id:'a'}]);assert.deepEqual(early.packages,[{id:'p'}]);assert.deepEqual(early.carried,['apps','packages']);
 const verdict=probeStore.carry(early,{probe:{apps:{ok:true,value:0}},apps:[],packages:[]});
 assert.deepEqual(verdict.apps,[],'a step that ran wins, even with an empty list');assert.deepEqual(verdict.packages,[{id:'p'}]);assert.deepEqual(verdict.carried,['packages']);
 const fresh=probeStore.carry(null,{probe:{},apps:[]});assert.equal(fresh.carried,undefined,'nothing earlier: nothing carried');
 const failed=probeStore.carry(full,{probe:{apps:{ok:false,error:'no answer in 8 s'}},apps:[]});assert.deepEqual(failed.apps,[],'a step that ran and failed is not hidden by older data');
 // How far the TV screen got: fixed step names, no widget error text
 const pr=report.projectors.probe({probe:{serviceReach:{ok:true},apps:{ok:false,error:'no answer in 8 s'},packages:{ok:false,error:'skipped: secret <x>'},remoteApi8001:{ok:false,error:'refused'}},
  progress:{partial:true,done:6,of:9,next:'remoteApi8001',elapsedMs:41400},carried:['apps','junk']}).screen;
 assert.deepEqual(pr,{partial:true,done:6,of:9,next:'remoteApi8001',elapsedSeconds:41,slow:['apps','packages'],carried:['apps']});
 assert.equal(report.projectors.probe({probe:{},progress:{next:'<script>'}}).screen.next,null);
 assert.equal(report.projectors.probe({probe:{}}).screen,null,'an older widget sends no progress');
}
(async()=>{
 const secret='PERSONAL_SENTINEL@example.com';
 const poison={username:secret,password:secret,serial:secret,hostname:secret,bootId:secret,token:secret,error:null,unknown:secret};
 const readers={
  platform:()=>({...poison,serviceMetadata:'added',lastEnd:{...poison,how:'error',error:'TypeError',code:null,place:'mqtt-bridge.js:41',ranSeconds:600,downSeconds:60,availableKiB:800000,sameProcess:true},mode:'tv-integration',running:true,agent:{connected:true,uid:0,pid:123,identity:secret},self:{node:'v12.4.0',pid:123},timing:{firstConnect:{ms:65400}},
   attempts:[{phase:'launch',t:Date.now()-120000,connect:'fail:sdbClosed',err:secret},{phase:'agent-connected',output:secret},{phase:'launch',t:Date.now()-60000,connect:'fail:'+secret},{phase:'launch',t:Date.now()-30000,connect:'fail:preflight-failed'},{phase:'launch',t:Date.now(),connect:'ok'},{phase:'launch',t:Date.now()}]}),
  device:()=>({...poison,model:'QE50Q80A',firmware:'T-NKM2DEUC-2301.1',realModel:'192.0.2.10'}),
  inventory:()=>({...poison,apps:[{...poison,name:secret,author:secret,appId:'com.samsung.tv.acr',packageId:'com.samsung.tv.acr-service',version:'1.0',disabled:true,onboot:false,dependencies:[{packageId:'org.tizen.test',version:'1.0',token:secret}]}]}),
  settings:()=>({items:[{id:'pictureMode',value:65538,writable:false,error:secret},{id:'backlight',value:secret},{id:'password',value:secret}]}),
  monitor:()=>({...poison,cpu:{percent:4},memory:{totalBytes:1024},telemetry:{hostname:secret,soctemp_c:42},processes:[{...poison,pid:123,ppid:456,name:'acr-service',appId:'com.samsung.tv.acr',cmdline:secret,cpuPercent:2,rssBytes:42}]}),
  network:()=>({services:[{name:secret,mac:secret,ipv4:{Address:secret,Method:'dhcp'},nameserversConfigured:['192.0.2.53']}]}),
  mqtt:()=>({...poison,state:'connected',connected:true,identity:secret,events:[secret],subscriptions:[secret],sent:5,keyEvents:{mode:'selected',keys:3,list:[secret]},playback:true,programme:false}),
  selfUpdate:()=>({...poison,shell:1,version:'0.7.4',busy:false,pending:{from:secret},canRollBack:true,last:{state:'updated',from:secret,to:secret,at:1},registry:{ok:true,changed:true,version:'0.7.4',at:Date.now()-120000,error:null,path:secret}}),
  dns:()=>({domains:[secret],enabled:true,applied:false}),
  probe:()=>({probe:{supportedKeys:{ok:true,value:['VolumeUp',secret]},systeminfoBattery:{ok:true,value:poison}},settings:poison}),
  catalog:()=>({items:[{id:'picture-mode',vconfKey:'db/menu/picture/mode',provider:'vconf-dataprovider',value:secret,options:[secret]}]}),
  startup:()=>[{name:'test.service',active:'inactive',bootState:'disabled',description:secret}],
  privacy:()=>({...poison,adId:{psid:secret},agreements:[secret],doNotTrack:1}),
  serviceApis:()=>({tizenObject:false,application:false,secret}),
  hbbtv:()=>{throw Error(secret);},
  launcher:()=>({...poison,installed:true,enabled:true,running:true,samsungHome:false,busy:false,fixTizenTube:true,noMotion:false,nameLabels:true,showOnWake:true,sourcesPage:false,controlCenterHint:true,autorunSwitchedOff:true,customHomeDisabled:false,customApi:true,customApiActive:false,mode:'vetro',clock:'12',customApp:'com.example.'+secret,volumePill:true,receiverVolume:true,bluetoothVolume:true,opticalVolume:true,numberPad:false,cards:['tasks',secret],appStore:secret,failures:2,hasError:true,log:secret,idleHomeClears:3,idleHomeReturns:2,idleHomeStopped:true,inputSwitch:{via:'key-then-launcher',ok:true,ms:2330,at:Date.now()-5000,label:secret,sourceIcon:'/opt/'+secret},
   keyLog:['10:00:00.001 command Receiver','10:00:00.001 volume: receiver unavailable: level or mute unsupported','10:00:00.001 command VolDown','10:00:00.002 volume: receiver read not confirmed','10:00:00.002 volume: the level cannot be read','10:00:01.000 command Pad','10:00:01.100 pad: elm_win_add failed','10:00:02.000 pad: sending 12-1 rc=0',
     '10:00:03.000 outputs: speaker selection 1, 1 rows, read in 4 ms','10:00:04.000 outputs: connect AA:BB:CC:DD:EE:FF ok','10:00:05.000 pad: /home/'+secret,'10:00:06.000 fifo: System.IO.IOException: broken','10:00:07.000 command '+secret].join('\n'),
   apps:{count:11,skipped:[{item:secret,reason:secret}]},entries:[{slug:'tizentube',label:secret,appId:'xvvl3S1TT1.TizenTubeStandalone'},{slug:'x',label:secret,appId:secret}],inputs:[{label:secret,key:'source:13'},{label:secret,key:'source:41'},{label:secret,key:secret}]}),
  tuner:()=>({...poison,installed:true,enabled:true,running:false,supported:false,busy:false,samsungTunerFound:true,failures:1,hasError:true,log:secret,error:null,
   prerequisites:{dotnet:false,client:true,tvs:true,viewer:true,extra:secret},clientVersions:['1.1.12','../'+secret,'latest','2.0'],clientFiles:['1.3.15/Tizen.TV.Broadcast.TVService.dll','1.3.15/.ready','../'+secret+'.dll','a b.dll'],clientElsewhere:['/usr/apps/org.tizen.tv-viewer/bin/Tizen.TV.Broadcast.TVService.dll','/home/owner/'+secret+'.dll','/usr/apps/../etc/x.dll']}),
  input:()=>({...poison,doubleRules:2,holdRules:1,lastGesture:{type:'physical',ageSeconds:12,code:secret},enabled:true,auto:true,connected:false,heldNodes:1,heldBus:'virtual',unheldKeyNodes:2,unheldBluetoothNodes:1,unheldPointerNodes:0,savedPresent:false,sameNameCount:3,selectableCount:2,volumeKeys:true,padKey:true,problem:false,device:secret,node:'/dev/input/'+secret,failure:'native input helper did not connect',helperLog:'IOException: EVIOCGRAB /dev/input/event6 failed with errno 16\nArgumentException: '+secret+' @ x',
   screenOffRules:2,screenOff:{result:'ok',ageSeconds:5,path:secret},screenGuardRules:1,screenGuard:{result:'notMet',ageSeconds:7,path:secret},
   recentKeys:[{code:390,key:'KEY_AUX',scan_code_hex:'0x000C00E9',decision:'native',device:secret,node:secret,tv_fullscreen_appid:secret},{code:140,key:secret,scan_code_hex:secret,decision:'blocked'},{code:28,key:'KEY_ENTER',decision:'wake'},{code:9999,key:'KEY_X'},{code:4,key:'KEY_3',scan_code_hex:'0x00070020',decision:'native'},{code:30,key:'KEY_A',decision:'native'}],volumeRoute:{route:'agent',errno:'EACCES',ageSeconds:0,path:secret}}),
  factoryTest:()=>({...poison,key:secret,present:true,value:1,type:'Int32',active:true}),
  performance:()=>({on:true,status:'on',keepOpen:['com.keep.one','com.keep.two'],closed:3,recent:[{id:'com.closed.privateapp',at:1}],legacy:['Reduce motion'],idleMinutes:15,choices:[{id:'com.keep.one',label:'Private label'}]}),
  quickWins:()=>({wins:{firmware:{status:'on',value:0,units:17,masked:17,running:0,guard:true,standalone:false,standaloneOtn:false,dnsBlocked:null,lastSearch:'not a date',path:secret},multiscreen:{status:'off',running:true},ambient:{status:'partial',running:true,chosen:true,extra:secret}}})
 };
 const d=await report.collect(readers,100);
 const text=JSON.stringify(d);
 assert(!text.includes(secret));assert(!text.includes('192.168.'));assert(!text.includes('"pid"'));assert(!text.includes('"bootId"'));assert(!text.includes('"cmdline"'));
 assert.equal(d.sections.platform.data.rootAgent.uid,0);
 assert.deepEqual(d.sections.mqtt.data.keyEvents,{mode:'selected',keys:3},'the key events mode and how many codes, never the codes');assert.equal(d.sections.mqtt.data.playback,true);assert.equal(d.sections.mqtt.data.programme,false);
 const su=d.sections.selfUpdate.data;assert.equal(su.version,'0.7.4');assert.equal(su.pending,true);assert.equal(su.lastState,'updated');assert.deepEqual([su.registry.ok,su.registry.changed,su.registry.version,su.registry.hasError],[true,true,'0.7.4',false]);assert(su.registry.ageMinutes>=1&&su.registry.ageMinutes<=3);
 assert.equal(d.sections.platform.data.persistence,'unknown');
 assert.deepEqual(d.sections.platform.data.lastEnd,{how:'error',error:'TypeError',code:null,place:'mqtt-bridge.js:41',ranSeconds:600,downSeconds:60,availableKiB:800000,sameProcess:true},'how the run before this one ended, and nothing else of it');
 assert.equal(d.sections.platform.data.serviceMetadata,'added','whether the boot-start key reached the registry is in the report');
 assert.equal(d.sections.inventory.data.apps[0].disabled,true);
 assert.equal(d.sections.settings.data.items[0].value,65538);
 assert.equal(d.sections.settings.data.items.length,2);
 assert.equal(d.sections.monitor.data.telemetry.soctemp_c,42);
 assert.equal(d.sections.startup.data.services[0].bootState,'disabled');
 assert.equal(d.sections.serviceApis.data.tizenObject,false);
 assert.equal(d.sections.hbbtv.status,'unavailable');
 assert.deepEqual(d.sections.launcher.data,{entryCount:2,inputCount:3,inputTypes:[13,41],monitorInputLayout:true,appCount:11,rowFrom:null,homeStores:null,skippedCount:1,failures:2,hasError:true,tizenTubeTile:true,installed:true,enabled:true,running:true,samsungHome:false,busy:false,fixTizenTube:true,noMotion:false,nameLabels:true,showOnWake:true,sourcesPage:false,controlCenterHint:true,autorunSwitchedOff:true,customHomeDisabled:false,customApi:true,customApiActive:false,mode:'vetro',clock:'12',customApp:true,volumeBar:true,receiverVolume:true,bluetoothVolume:true,opticalVolume:true,numberPad:false,cardCount:2,tileCount:null,tileNames:null,tilePictures:null,lastTilePressFailed:null,homePictureClears:null,homePictureAgoSeconds:null,idleHomeClears:3,idleHomeReturns:2,idleHomeStopped:true,appStore:null,events:['command Receiver','volume: receiver unavailable: level or mute unsupported','command VolDown','volume: receiver read not confirmed','volume: the level cannot be read','command Pad','pad: elm_win_add failed','pad: sent rc=0','outputs: speaker selection 1, 1 rows, read in 4 ms','fifo: System.IO.IOException: broken'],bootTimeline:null,openings:[],inputSwitch:{via:'key-then-launcher',ok:true,ms:2330,ageSeconds:5},host:null,hostFacts:null},'launcher: states and counts only, and the key lines of its log in fixed shapes (no device addresses, no paths) (the custom app id is reduced to a yes/no)');
 { // Custom tiles and the names and pictures of tiles (#290): counts only.
  const t=report.projectors.launcher({tiles:[{id:'plex',label:'Plex',actions:[{type:'mqtt',topic:'home/plex'}]}],looks:{'app:x.y':{name:'Films',picture:'0123456789ab'},'source:13':{name:'PS5'}},lastTilePress:{id:'plex',at:1,error:'boom'}});
  assert.equal(t.tileCount,1);assert.equal(t.tileNames,2);assert.equal(t.tilePictures,1);assert.equal(t.lastTilePressFailed,true);
  assert.doesNotMatch(JSON.stringify(t),/Plex|Films|PS5|home\/plex|boom|0123456789ab/,'no name, topic, error or picture');
 }
{ // Where the Home row came from, and which Home stores the TV has (Tizen 10 keeps the row in mainhub's database): words and yes/no only.
 const l=report.projectors.launcher({apps:{count:5,rowFrom:'media',homeStores:{csfsCache:false,mediaCache:true,mainhub:true,mainhubCache:true,mainhubDb:true,path:'/opt/x'}}});
 assert.equal(l.rowFrom,'media');
 assert.deepEqual(l.homeStores,{csfsCache:false,mediaCache:true,mainhub:true,mainhubCache:true,mainhubDb:true},'only the five yes/no flags, nothing else');
 assert.equal(report.projectors.launcher({apps:{rowFrom:'/opt/usr/home/secret'}}).rowFrom,null,'an unknown value is dropped');
 assert.equal(report.projectors.launcher({}).homeStores,null);
}
 assert.deepEqual(d.sections.tuner.data,{failures:1,hasError:true,installed:true,enabled:true,running:false,supported:false,busy:false,samsungTunerFound:true,prerequisites:{dotnet:false,launcher:null,client:true,tvs:true,viewer:true},clientVersions:['1.1.12','2.0'],clientFiles:['1.3.15/Tizen.TV.Broadcast.TVService.dll','1.3.15/.ready'],clientElsewhere:['/usr/apps/org.tizen.tv-viewer/bin/Tizen.TV.Broadcast.TVService.dll'],events:[],threads:[]},'tuner: flags, which prerequisite is missing and the client version folders (numbers only); no log, no error text');
 assert.deepEqual(d.sections.input.data,{doubleRules:2,holdRules:1,lastGesture:{type:'single',ageSeconds:12},enabled:true,auto:true,connected:false,savedPresent:false,savedNodePresent:null,volumeKeys:true,padKey:true,problem:false,sameNameCount:3,keyedSameNameCount:null,selectableCount:2,heldNodes:1,heldBus:'virtual',unheldKeyNodes:2,unheldBluetoothNodes:1,unheldPointerNodes:0,failure:'helper-did-not-connect',helperError:'IOException: EVIOCGRAB <node> failed with errno 16',prevHelperError:null,remoconSubtype:null,remoconNode:null,remoconPhys:null,remoconPhysErrno:null,remoconCopy:null,loop:null,history:[],recentKeys:[{code:390,key:'KEY_AUX',scan:'0x000C00E9',held:false,woke:false},{code:140,key:null,scan:null,held:true,woke:false},{code:28,key:'KEY_ENTER',scan:null,held:false,woke:true},{code:null,key:null,scan:null,typed:true,held:false,woke:false},{code:null,key:null,scan:null,typed:true,held:false,woke:false}],screenOffRules:2,screenOff:{result:'ok',ageSeconds:5},screenGuardRules:1,screenGuard:{result:'notMet',ageSeconds:7},volumeRoute:{route:'agent',errno:'EACCES',ageSeconds:0}},'input: yes/no and counts, never the remote name or node');
 { // Which kind of remote the interception holds and how many others report keys: a fixed bus word and counts, never a name.
  const i=report.projectors.input({heldBus:'Smart Control 2016',unheldKeyNodes:'3; rm -rf',unheldBluetoothNodes:150});
  assert.equal(i.heldBus,null,'a remote name never passes as the bus word');
  assert.equal(i.unheldKeyNodes,null);assert.equal(i.unheldBluetoothNodes,null,'counts out of range are dropped');
  assert.deepEqual(['bluetooth','usb','virtual','host','other','mixed'].map(b=>report.projectors.input({heldBus:b}).heldBus),['bluetooth','usb','virtual','host','other','mixed']);
  // Every remote held: how many nodes, and counts of 0 stay 0 (a count from the service is a number, not text).
  const all=report.projectors.input({heldNodes:3,unheldKeyNodes:0,unheldBluetoothNodes:0,unheldPointerNodes:1});
  assert.deepEqual([all.heldNodes,all.unheldKeyNodes,all.unheldBluetoothNodes,all.unheldPointerNodes],[3,0,0,1]);
  assert.equal(report.projectors.input({heldNodes:100}).heldNodes,null);assert.equal(report.projectors.input({}).heldNodes,null,'missing stays missing');
 }
 const ra=d.sections.platform.data.rootAttempts;
 assert.equal(ra.count,5);assert.equal(ra.firstConnectSeconds,65);
 assert.deepEqual(ra.last.map(a=>a.result),['sdbClosed','other','preflight-failed','ok','pending'],'root attempts: fixed codes only');
 // 1722.x / 1740.x: the debug menu refuses the task name. The report says so with its own fixed word, never the menu's text.
 const refusedRoot=report.projectors.platform({mode:'tv-integration',unsupported:true,rooting:{backend:'vddebugmenu',phase:'unsupported',failure:{stage:'launch-command',code:'vddebugTaskRefused',detail:'[VDDEBUG] Invalid Task Name (contains forbidden characters) '+secret}},
  bootstrap:{step:'vddebugmenu',status:'refused',detail:secret}});
 assert.deepEqual(JSON.parse(JSON.stringify(refusedRoot.rooting)),{backend:'vddebugmenu',phase:'unsupported',failure:{stage:'launch-command',code:'vddebugTaskRefused'}},'the refused route is reported as vddebugTaskRefused');
 assert.deepEqual(refusedRoot.bootstrap,{step:'vddebugmenu',status:'refused'});
 assert.ok(!JSON.stringify(refusedRoot).includes('Invalid Task')&&!JSON.stringify(refusedRoot).includes(secret),'no menu text leaves the TV');
 assert(ra.last[0].agoSeconds>=119&&ra.last[0].agoSeconds<=121);
 assert.deepEqual(d.sections.performance.data,{on:true,keepOpen:2,closed:3,legacyParts:1,idleMinutes:15},'Extra performance mode: counts only');
 assert.ok(!JSON.stringify(d.sections.performance).includes('com.') && !JSON.stringify(d.sections.performance).includes('Private label'),'no app ids or labels');
 assert.deepEqual(d.sections.quickWins.data,{firmware:{status:'on',running:null,chosen:null,units:17,masked:17,searchDays:null,guard:true,standalone:false,standaloneOtn:false,dnsBlocked:null},quickboot:{status:null,running:null,chosen:null},multiscreen:{status:'off',running:true,chosen:null},ambient:{status:'partial',running:true,chosen:true},telemetry:{status:null,running:null,chosen:null},airplay:{status:null,running:null,chosen:null},keyguides:{status:null,running:null,chosen:null},tvstoreboot:{status:null,running:null,chosen:null},servicekeeper:{status:null,running:null,chosen:null,starts:null},remotesupport:{status:null,units:null,masked:null,running:null,apps:null,appsOff:null},delivery:{status:null,units:null,masked:null,running:null,apps:null,appsOff:null},wifipresence:{status:null,units:null,masked:null,running:null,apps:null,appsOff:null}});
 assert.deepEqual(report.projectors.quickWins({wins:{delivery:{status:'partial',units:2,masked:1,apps:3,appsOff:3,running:0},wifipresence:{status:'unavailable'}}}).delivery,{status:'partial',units:2,masked:1,running:0,apps:3,appsOff:3});
 assert.equal(report.projectors.quickWins({wins:{wifipresence:{status:'unavailable'}}}).wifipresence.status,'unavailable','a TV without the services says so');
 assert.deepEqual(d.sections.factoryTest.data,{present:true,value:1,type:'Int32',active:true},'#135: the Aging key, read only');
 assert.equal(d.sections.probe.data.supportedKeys.keys[0],'VolumeUp');
 assert.equal(d.sections.network.data.services[0].customDnsConfigured,true);
 const timeout=await report.collect({device:()=>new Promise(()=>{}),inventory:()=>Promise.reject(Error(secret))},10);
 assert.equal(timeout.sections.device.status,'timeout');assert.equal(timeout.sections.inventory.status,'unavailable');
 assert.equal(timeout.sections.mqtt.status,'unavailable');
 // Exercise the browser download handler, including the actual JSON file content.
 const html=require('../service/dashboard')(),script=html.match(/<script>([\s\S]*)<\/script>/)[1];new vm.Script(script);
 const match=script.match(/\$\('downloadDiagnostics'\)\.onclick=([\s\S]*?);\s*function compactNavigation/);assert(match);
 const switches=['diagKeyHash','diagKeyRaw','diagFull'];
 const boxes={diagnosticStatus:{},diagComponents:{checked:false}};
 for(const id of switches)boxes[id]={checked:false};
 const button={disabled:false}, downloads=[];
 let saved,url,response;
 const context={
  fetch:async path=>{url=path;return response;},
  $:id=>boxes[id]||button,
  Blob:class{constructor(parts){saved=parts.join('');}},
  URL:{createObjectURL:()=> 'blob:local',revokeObjectURL:()=>{}},
  document:{createElement:()=>({click(){downloads.push({name:this.download,data:JSON.parse(saved)});},remove(){}}),body:{appendChild(){}}},
  setTimeout:()=>{},Error,JSON,Object
 };
 const fn=vm.runInNewContext('('+match[1]+')',context);
 async function download(payload,selected=[],name='vetro-diagnostics.json'){
  for(const id of selected)boxes[id].checked=true;
  const before=downloads.length;
  response={ok:!!payload,headers:{get:()=>'attachment; filename="'+name+'"'},json:async()=>payload};
  fn.call(button);
  await new Promise(r=>setImmediate(r));
  assert.equal(button.disabled,false);
  for(const id of switches)assert.equal(boxes[id].checked,false,'one export only: '+id);
  return downloads.length-before;
 }
 const status=boxes.diagnosticStatus;
 assert.equal(await download(d),1);
 assert.equal(downloads[0].name,'vetro-diagnostics.json');
 assert.equal(downloads[0].data.schemaVersion,1);
 assert(status.textContent.includes('Nothing was uploaded'));
 const simple={format:'vetro-diagnostics',schemaVersion:1,sections:{platform:{status:'ok'},device:{status:'ok'},components:{status:'unavailable',reason:'not-requested'}}};
 assert.equal(await download(simple,['diagKeyHash']),1);
 assert(url.includes('keyhash=1'));
 assert(status.textContent.includes('2 / 2 sections'),status.textContent);assert(!status.textContent.includes('Missing'));
 assert.equal(await download({...simple,sections:{...simple.sections,hbbtv:{status:'unavailable',reason:'command-failed'}}}),1);
 assert(status.textContent.includes('2 / 3 sections')&&status.textContent.includes('Missing'),status.textContent);
 assert.equal(await download(null,switches),0);
 assert(status.textContent.includes('Download failed'));
 assert.equal(await download(simple,['diagFull']),0,'never save unexpected plaintext for full');
 const encryptedName='vetro-diagnostics.enc.json';
 assert.equal(await download(simple,['diagKeyRaw'],encryptedName),0,'an encrypted filename is insufficient');
 const envelope=require('../service/report-crypto.js').encrypt('synthetic report');
 assert.equal(await download(envelope),0,'an ordinary report must not silently switch to a private download');
 assert.equal(await download({...simple,privacy:{policy:'full-unredacted'}}),0,'reject plaintext marked as full');
 assert.equal(await download({...simple,sections:{firmwareKey:{status:'ok',data:{hex:'private'}}}}),0,'no raw key in ordinary JSON');
 for(const bad of [{v:2,alg:envelope.alg},{...envelope,v:1},{...envelope,alg:'unknown'},{...envelope,data:''},{...envelope,mac:'???'},{...envelope,iv:null},{...envelope,k:42},{...envelope,k:'AAAA'},{...envelope,iv:'AA=='},{...envelope,mac:'AAAA'},{...envelope,data:'AA=='},{...envelope,data:'abc'}]){
   assert.equal(await download(bad,['diagFull'],encryptedName),0,'reject malformed envelope');
 }
 for(const id of ['diagFull','diagKeyRaw']){
   assert.equal(await download({...envelope,extra:'private'},[id],'unexpected.json'),1,status.textContent);
   const item=downloads[downloads.length-1];
   assert.equal(item.name,encryptedName);
   assert.deepStrictEqual(item.data,envelope);
 }
 assert.equal(await download(simple),1);
 assert.equal(url,'/diagnostics/download','a new download defaults to the standard report');
 console.log('PASS diagnostic export: sensitive-field exclusion, technical fields, partial failure, timeout, browser download and encrypted-envelope naming');
})().catch(e=>{console.error(e);process.exit(1);});

// The root commands' parts split on "---" lines, empty parts kept in place (the helper's remocon lines came back null when the
// first two parts were empty).
{
    const report = require('../service/diagnostic-report.js');
    const p = report.parts('---\n---\nremocon subtype: unsupported\n---\nremocon node: sysname\n');
    assert.deepStrictEqual(p.slice(0, 4), ['', '', 'remocon subtype: unsupported', 'remocon node: sysname']);
    assert.deepStrictEqual(report.parts('a\nb\n---\nc'), ['a\nb', 'c']);
    assert.deepStrictEqual(report.parts(''), ['']);
    assert.deepStrictEqual(report.parts(null), ['']);
    const tuner = report.projectors.tuner({installed: true, tunerLog: '+10ms live: the TV is on 4965 (TV Plus)\n+11ms live: the TV is on a TV Plus channel, tuning 1 and showing the tuner\n+12ms input: source type -1 -> 0 (TV)\n+13ms live: Samsung\'s x\n'});
    const lines = (tuner.events || []).map(e => e.line);
    assert.ok(lines.includes('live: the TV is on 4965 (TV Plus)') && lines.includes('input: source type -1 -> 0 (TV)'), 'live and source lines kept');
    assert.ok(!lines.some(l => l.indexOf("'") >= 0), 'a line with a quote is dropped');
    // 0.7.6: teletext, subtitles, the TV Plus tile and the window with the keys, as the Q80A logged them (2026-12-13). A teletext or
    // subtitle line with an exception message, a channel or a track, and a TV Plus reason that is not one of the fixed ones, are dropped.
    const sentinel = 'PERSONAL_SENTINEL';
    const ttx = report.projectors.tuner({installed: true, tunerLog: [
        "+184802ms teletext: stepping aside for the TV's own teletext", "+185471ms teletext: no page after the press, XF86TTXMIX passed on to Samsung's app rc=0",
        "+185472ms teletext: not passed on (mode 1, front Tv)", "+185473ms teletext: not passed on (mode unknown, front Other, tuner shown)",
        "+190000ms teletext: CH left to Samsung (page up/down)", "+218400ms teletext: page closed, resuming live TV", "+218969ms focus: the tuner has the keys",
        "+218505ms focus: another window has the keys", "+1000ms subtitles: stepping aside for the TV's own subtitles", "+1001ms subtitles: off again, resuming live TV",
        "+1002ms subtitles 5: ita dvb; " + sentinel, "+1003ms teletext: Could not open /opt/usr/" + sentinel, "+1004ms subtitles: active selection unavailable (EntryPointNotFoundException)",
        "+2000ms tvplus: the launcher's TV Plus tile, waiting for Samsung's app in front", "+2001ms tvplus: tuning 4001 (the first TV Plus channel of the list) and showing the tuner",
        "+2002ms tvplus: the TV is on 1 (antenna)", "+2003ms tvplus: key 103 came first, nothing tuned", "+2004ms tvplus: hide came first, nothing tuned",
        "+2005ms tvplus: no live TV within 8 s, nothing tuned", "+2006ms tvplus: the input is 13, not the TV, nothing tuned", "+2007ms tvplus: " + sentinel + ", nothing tuned"].join('\n') + '\n'});
    assert.deepStrictEqual((ttx.events || []).map(e => e.line), ["teletext: stepping aside for the TV's own teletext",
        "teletext: no page after the press, XF86TTXMIX passed on to Samsung's app rc=0", 'teletext: not passed on (mode 1, front Tv)',
        'teletext: not passed on (mode unknown, front Other, tuner shown)', 'teletext: CH left to Samsung (page up/down)', 'teletext: page closed, resuming live TV',
        'focus: the tuner has the keys', 'focus: another window has the keys', "subtitles: stepping aside for the TV's own subtitles", 'subtitles: off again, resuming live TV',
        'subtitles: active selection unavailable (EntryPointNotFoundException)',
        "tvplus: the launcher's TV Plus tile, waiting for Samsung's app in front", 'tvplus: tuning 4001 (the first TV Plus channel of the list) and showing the tuner',
        'tvplus: the TV is on 1 (antenna)', 'tvplus: key 103 came first, nothing tuned', 'tvplus: hide came first, nothing tuned',
        'tvplus: no live TV within 8 s, nothing tuned', 'tvplus: the input is 13, not the TV, nothing tuned']);
    // The input switch and the gestures with values outside their words: dropped, never passed through.
    const odd = report.projectors.launcher({inputSwitch: {via: sentinel, ok: 'yes', ms: -1, at: 'x'}});
    assert.deepStrictEqual(odd.inputSwitch, {via: null, ok: null, ms: null, ageSeconds: null});
    const oddInput = report.projectors.input({lastGesture: {type: 'constructor', ageSeconds: 3}, doubleRules: 99});
    assert.deepStrictEqual(oddInput.lastGesture, {type: null, ageSeconds: 3}); assert.equal(oddInput.doubleRules, null);
    // The guide's reads: the TV Plus count on the list line, empty and failed reads with their count, an exception by its type only.
    const guide = report.projectors.tuner({installed: true, tunerLog: '+10ms tvs: list r=1 n=205 ms=105 tvplus=205\n+20ms schedule: empty reply (1 so far)\n'
        + '+21ms schedule: the TV service gave no schedule (100 so far)\n+22ms schedule: TargetInvocationException: /opt/usr/x failed (1 so far)\n+23ms schedule: Rai 1 "Tg1"\n'});
    assert.deepStrictEqual((guide.events || []).map(e => e.line), ['tvs: list r=1 n=205 ms=105 tvplus=205', 'schedule: empty reply (1 so far)',
        'schedule: the TV service gave no schedule (100 so far)', 'schedule: TargetInvocationException']);
    // Days since Samsung's last update search: a number from a YYYY-MM-DD date, never the date; nothing for a bad or future date.
    const now = Date.UTC(2026, 10, 24, 12);
    assert.equal(report.searchDays('2026-08-28', now), 88);
    assert.equal(report.searchDays('2026-11-24', now), 0);
    assert.equal(report.searchDays('2026-11-25', now), null, 'a date in the future (clock reset) is not counted');
    assert.equal(report.searchDays('20260828T094119', now), null);
    assert.equal(report.searchDays(null, now), null);
    assert.equal(report.projectors.quickWins({wins: {firmware: {status: 'on', lastSearch: '2000-01-01'}}}).firmware.searchDays >= 9000, true);
}

// Firmware consent and key-event privacy use synthetic readers only.
(async () => {
    const crypto = require('crypto');
    const hex416 = 'ab'.repeat(416);
    const sha = crypto.createHash('sha256').update(Buffer.from(hex416, 'hex')).digest('hex');
    const keyHex = '11'.repeat(32), keyHexMd5 = '22'.repeat(16);
    const shaMd5 = crypto.createHash('sha256').update(Buffer.from(keyHexMd5, 'hex')).digest('hex');
    const full = {bytes: 416, source: 'swu-ta', format: 'formatted-ascii', sha256: sha, sha256Md5: shaMd5, hex: hex416, keyHex: keyHex, keyHexMd5: keyHexMd5};
    assert.deepStrictEqual(report.projectors.firmwareKey(full, {keyhash: true, keyraw: true}), full);
    assert.deepStrictEqual(report.projectors.firmwareKey(full), {bytes: 416, source: 'swu-ta', format: 'formatted-ascii'}, 'without the toggles only the length and format are kept, even if the reader leaked material');
    assert.deepStrictEqual(report.projectors.firmwareKey(full, {keyhash: true}), {bytes: 416, source: 'swu-ta', format: 'formatted-ascii', sha256: sha, sha256Md5: shaMd5}, 'keyhash carries the fingerprints only, never the keys');
    assert.deepStrictEqual(report.projectors.firmwareKey({bytes: 416, sha256: sha}, {keyhash: true}), {bytes: 416, source: null, format: null, sha256: sha});
    assert.deepStrictEqual(report.projectors.firmwareKey({bytes: 'x', format: 'bogus', sha256: 'ZZ', sha256Md5: 'ZZ', hex: '0g', keyHex: 'zz', keyHexMd5: '0g'}, {keyhash: true, keyraw: true}), {bytes: null, source: null, format: null}, 'bad shapes never pass');
    let reads = 0;
    const readers = {
        firmwareKey: () => { reads++; return {...full, unrelated: 'extra-private'}; },
        input: () => ({recentKeys: [2, 11, 12, 16, 30, 44, 71, 82, 512, 521].map(code => ({
            code, key: 'KEY_1', scan_code_hex: '0x00070020', extra: 'extra-private', decision: 'blocked'
        }))}),
        launcher: () => ({log: 'extra-private', keyLog: 'pad: sending 8765 rc=0\npad: reopened before "8765" was sent; dropped\npad: ready'}),
        tuner: () => ({log: 'extra-private', tunerLog: '+45ms tvplus: key 512 came first, nothing tuned\n+46ms takeover: key 30 with app'})
    };
    for (const opts of [undefined, {full: true}, {keyraw: 'false', keyhash: 1}]) {
        const d = await report.collect(readers, 50, opts);
        assert.deepStrictEqual(d.sections.firmwareKey, {status: 'unavailable', reason: 'not-requested'});
        assert.equal(d.privacy.warnings, undefined);
        assert.equal(d.sections.input.data.recentKeys.length, 10);
        for (const event of d.sections.input.data.recentKeys)
            assert.deepStrictEqual(event, {code:null, key:null, scan:null, typed:true, held:true, woke:false});
        assert.deepStrictEqual(d.sections.launcher.data.events, ['pad: sent rc=0', 'pad: ready']);
        assert.deepStrictEqual(d.sections.tuner.data.events.map(e => e.line), ['tvplus: key typed came first, nothing tuned','takeover: key typed with app']);
        assert(!/KEY_1|0x00070020|8765|extra-private/.test(JSON.stringify(d)));
    }
    assert.equal(reads, 0, 'no key read without a separate opt-in');
    const onlyHash = await report.collect(readers, 50, {full:true, keyhash:true});
    assert.deepStrictEqual(onlyHash.sections.firmwareKey.data, report.projectors.firmwareKey(full, {keyhash:true}));
    assert.equal(onlyHash.privacy.warnings, undefined);
    assert.equal(reads, 1);
    const hashed = await report.collect({firmwareKey: () => ({bytes: 416, sha256: sha})}, 50, {keyhash: true});
    assert.deepStrictEqual(hashed.sections.firmwareKey.data, {bytes: 416, source: null, format: null, sha256: sha});
    assert.equal(hashed.privacy.warnings, undefined, 'the hash alone adds no warning');
    const raw = await report.collect({firmwareKey: () => ({bytes: 416, source: 'swu-ta', sha256: sha, hex: hex416})}, 50, {keyraw: true});
    assert.equal(raw.sections.firmwareKey.data.hex, hex416);
    assert.equal(raw.privacy.warnings.length, 1);
    assert.ok(raw.privacy.warnings[0].indexOf('firmwareKey') >= 0);
    const derivedOnly = await report.collect({firmwareKey: () => ({bytes: 416, format: 'formatted-ascii', keyHex: keyHex, keyHexMd5: keyHexMd5})}, 50, {keyraw: true});
    assert.equal(derivedOnly.sections.firmwareKey.data.keyHex, keyHex);
    assert.equal(derivedOnly.sections.firmwareKey.data.keyHexMd5, keyHexMd5);
    assert.equal(derivedOnly.privacy.warnings.length, 1, 'the derived keys alone also add the privacy warning');
    const refused = await report.collect({firmwareKey: () => { throw require('../service/exec-error.js').coded('ta-refused', 'x'); }}, 50, {keyhash: true});
    assert.deepStrictEqual([refused.sections.firmwareKey.status, refused.sections.firmwareKey.reason], ['unavailable', 'ta-refused']);
    // full=1: raw reader data, policy full-unredacted; default stays allowlisted
    const poison = 'RAW@SENTINEL';
    const f = await report.collect({device: () => ({model: poison, secret: poison})}, 50, {full: true});
    assert.equal(f.privacy.policy, 'full-unredacted');
    assert.equal(f.sections.device.data.model, poison, 'full mode keeps the raw data');
    const r = await report.collect({device: () => ({model: poison, secret: poison})}, 50);
    assert.equal(r.privacy.policy, 'allowlist-v1');
    assert.equal(r.sections.device.data.model, null, 'default export stays allowlisted');
    console.log('PASS firmwareKey section: format, gated fingerprints/raw/derived keys, privacy warning, ta-refused, full mode');
})().catch(e => { console.error(e); process.exit(1); });
