'use strict';
const assert=require('assert').strict;
const quick=require('../service/quick-settings.js');
const alexa=quick.find('alexa').ids;
function rows(disabled){return alexa.map(id=>({appId:id,disabled:disabled.includes(id)}));}
assert.equal(quick.state(quick.find('alexa'),rows(alexa)).status,'off');
assert.equal(quick.state(quick.find('alexa'),rows([])).status,'on');
const partial=quick.state(quick.find('alexa'),rows([alexa[3]]));assert.equal(partial.status,'partial');assert.deepEqual(partial.enabled,alexa.slice(0,3));
assert.equal(quick.state(quick.find('alexa'),[]).status,'unavailable');
assert.equal(quick.state(quick.find('alexa'),[{appId:alexa[0]}]).status,'unknown');
assert.equal(quick.state(quick.find('alexa'),rows(alexa).slice(1)).status,'off','missing members are skipped');
assert.throws(()=>quick.command(['bad id'],true),/Invalid app ID/);
assert.deepEqual(quick.exitCodes('a.b 0\nc.d 1\n'),{'a.b':0,'c.d':1});
assert.deepEqual(quick.running('\tcom.samsung.tv.alexa-client (812)\n other (9)\n'),['com.samsung.tv.alexa-client','other']);
assert.ok(quick.ALLOWED_IDS.indexOf('org.tizen.multi-assistant-service')<0&&!quick.ALLOWED_IDS.some(id=>/tts-engine/.test(id)),'system assistant hub and Voice Guide TTS are excluded');
function decode(cmd){const m=/^echo (\S+) \| base64 -d \| sh$/.exec(cmd);return m?Buffer.from(m[1],'base64').toString():cmd;}
function harness(opts){
 // Fake TV: the disabled set, the startup flags of every member and the files the clear script leaves behind.
 let disabled=new Set(opts.disabled||[]),calls=[],registryCalls=0,flags={},saved={};
 alexa.forEach(id=>{flags[id]=(opts.flags&&opts.flags[id])||{onboot:false,autorestart:false};});
 const idsOf=s=>/for id in (.*?);\s*do/.exec(s)[1].split(' ');
 return {calls,disabled,flags,saved,deps:{invalidate(){},inventory(){registryCalls++;if(opts.registryError&&registryCalls>1)return Promise.resolve({apps:[],registryError:'x'});return Promise.resolve({apps:alexa.map(id=>({appId:id,disabled:disabled.has(id),onboot:flags[id].onboot,autorestart:flags[id].autorestart}))});},
  execute(cmd){const s=decode(cmd);calls.push(s);
   if(s==='app_launcher -S')return Promise.resolve({exit_code:0,stdout:(opts.running||[]).map((id,i)=>'\t'+id+' ('+(100+i)+')').join('\n')});
   if(/quick-flags/.test(s)){const ids=idsOf(s),clear=/app_onboot=\'false\',app_autorestart=\'false\'/.test(s);
    const out=ids.map(id=>{if(clear){if(opts.flagStuck===id)return id+' 0';if(flags[id].onboot||flags[id].autorestart)saved[id]=Object.assign({},flags[id]);flags[id]={onboot:false,autorestart:false};return id+' 0';}
     if(saved[id]){flags[id]=saved[id];delete saved[id];return id+' 0';}return id+' none';});
    return Promise.resolve({exit_code:0,stdout:out.join('\n')});}
   const m=/for id in (.*); do (pkgcmd (-D|-A)|app_launcher -k)/.exec(s);const ids=m[1].split(' ');
   if(m[2]==='app_launcher -k')return Promise.resolve({exit_code:0,stdout:ids.map(id=>id+' 0').join('\n')});
   ids.forEach(id=>{if(opts.stuck&&opts.stuck===id&&m[3]==='-D')return;m[3]==='-D'?disabled.add(id):disabled.delete(id);});
   return Promise.resolve({exit_code:0,stdout:ids.map(id=>id+' 0').join('\n')});}}};}
(async()=>{
 let h=harness({disabled:[alexa[3]],running:[alexa[0]]});
 let r=await quick.apply('alexa',true,h.deps);
 assert.deepEqual(r.changed,alexa.slice(0,3),'only enabled members are changed');assert.equal(r.state.status,'off');assert.deepEqual(r.stopped,[alexa[0]],'running members are stopped');
 assert.equal(h.calls.filter(c=>/pkgcmd/.test(c)).length,1,'one script for the whole group');
 h=harness({disabled:alexa});r=await quick.apply('alexa',false,h.deps);assert.equal(r.state.status,'on');assert.ok(!h.calls.includes('app_launcher -S'),'enabling stops nothing');
 h=harness({disabled:[],stuck:alexa[1]});
 await assert.rejects(quick.apply('alexa',true,h.deps),/Not confirmed for com.samsung.tv.alexa-fullscreen-app · previous state restored/);
 assert.equal(h.disabled.size,0,'rollback re-enables every changed member');
 h=harness({disabled:alexa});r=await quick.apply('alexa',true,h.deps);assert.deepEqual(r.changed,[]);assert.ok(!h.calls.some(c=>/pkgcmd/.test(c)),'no command when already off');
 await assert.rejects(quick.apply('nope',true,h.deps),/Unknown quick setting/);
 await assert.rejects(quick.apply('alexa','yes',h.deps),/Invalid state/);
 h=harness({disabled:[],registryError:true});await assert.rejects(quick.apply('alexa',true,h.deps),/app list could not be read/);

 // Boot and auto-restart: turning a group off clears them, turning it on restores what was there
 {
  const f={[alexa[0]]:{onboot:true,autorestart:true},[alexa[1]]:{onboot:true,autorestart:false}};
  const a=quick.state(quick.find('alexa'),alexa.map(id=>({appId:id,disabled:true,onboot:!!(f[id]&&f[id].onboot),autorestart:!!(f[id]&&f[id].autorestart)})));
  assert.equal(a.status,'partial','every member disabled but two still start at boot or restart: not done');assert.deepEqual(a.flagged,[alexa[0],alexa[1]]);
  assert.equal(quick.state(quick.find('alexa'),alexa.map(id=>({appId:id,disabled:false,onboot:true,autorestart:true}))).status,'on','flags on enabled members are normal');
  assert.deepEqual(quick.state(quick.find('alexa'),rows(alexa)).flagged,[],'rows without flag data are not flagged');
  h=harness({disabled:[alexa[3]],flags:f});r=await quick.apply('alexa',true,h.deps);
  assert.equal(r.state.status,'off');assert.deepEqual(r.flagsCleared.sort(),[alexa[0],alexa[1]].sort(),'only members that had a flag are cleared');
  assert.deepEqual(h.saved,f,'previous values are kept for the restore');assert.ok(alexa.every(id=>!h.flags[id].onboot&&!h.flags[id].autorestart));
  assert.ok(h.calls.some(c=>/pkgcmd -D/.test(c))&&h.calls.some(c=>/quick-flags/.test(c)),'one script for the disabled flag, one for the startup flags');
  r=await quick.apply('alexa',false,h.deps);assert.equal(r.state.status,'on');assert.deepEqual(r.flagsRestored.sort(),[alexa[0],alexa[1]].sort(),'only components that had flags saved count as restored');assert.deepEqual(r.flagsNotRestored,[]);
  assert.deepEqual([h.flags[alexa[0]],h.flags[alexa[1]]],[f[alexa[0]],f[alexa[1]]],'flags are back as they were');assert.deepEqual(h.saved,{});
  // All disabled already, flags left: only the flags script runs and the group becomes done
  h=harness({disabled:alexa,flags:f});r=await quick.apply('alexa',true,h.deps);
  assert.deepEqual(r.changed,[]);assert.equal(r.state.status,'off');assert.ok(!h.calls.some(c=>/pkgcmd/.test(c)),'no disable script when nothing is enabled');
  // Flags that cannot be cleared roll the whole change back
  h=harness({disabled:[],flags:f,flagStuck:alexa[0]});
  await assert.rejects(quick.apply('alexa',true,h.deps),/Startup flags not cleared for .*previous state restored/);
  assert.equal(h.disabled.size,0,'rollback re-enables the members');assert.deepEqual([h.flags[alexa[0]],h.flags[alexa[1]]],[f[alexa[0]],f[alexa[1]]]);
  // The disable step failing never reaches the flags script, so rollback must not write saved values over live flags
  h=harness({disabled:[],flags:f,stuck:alexa[1]});h.saved[alexa[0]]={onboot:false,autorestart:true};
  await assert.rejects(quick.apply('alexa',true,h.deps),/Not confirmed for/);
  assert.ok(!h.calls.some(c=>/quick-flags/.test(c)),'no flag script runs when the disable step failed');assert.deepEqual(h.flags[alexa[0]],f[alexa[0]],'live flags untouched');
  assert.throws(()=>quick.clearFlagsCommand(['a;b']),/Invalid app ID/);assert.throws(()=>quick.restoreFlagsCommand(['$(x)']),/Invalid app ID/);
 }
 // A component enabled elsewhere still needs its saved Quick settings flags restored.
 h=harness({disabled:[]});h.saved[alexa[0]]={onboot:true,autorestart:false};
 r=await quick.apply('alexa',false,h.deps);
 assert.deepEqual(r.changed,[]);assert.deepEqual(r.flagsRestored,[alexa[0]]);
 assert.equal(h.flags[alexa[0]].onboot,true);assert.deepEqual(h.saved,{});
 // Area groups: members are whatever the Task manager files under the area, minus role keep and protected components
 {
  const trk=[{appId:'t.one',packageId:'t.one',area:'tracking',role:'tracking',disabled:false},{appId:'org.tizen.pisa-control-service',packageId:'com.samsung.tv.pisa-service',area:'tracking',role:'tracking',disabled:true},
   {appId:'com.samsung.tv.coba.adagent',packageId:'com.samsung.tv.coba.adagent',area:'tracking',role:'keep',disabled:false},{appId:'com.samsung.tv.coba.adagent.res',packageId:'com.samsung.tv.coba.adagent',area:'tracking',role:'tracking',disabled:false},
   {appId:'vetrotvapp.svc',packageId:'vetrotvapp',area:'tracking',role:'tracking',disabled:false},{appId:'other',packageId:'other',area:'voice',role:'optional',disabled:false}];
  const g=quick.find('tracking-all'),st=quick.state(g,trk);
  assert.deepEqual(st.installed,['t.one','org.tizen.pisa-control-service'],'keep, Smart Hub ad agent, Vetro and other areas are not members');assert.equal(st.status,'partial');
  assert.equal(quick.state(g,[]).status,'unavailable');
  assert.deepEqual(quick.state(quick.find('voice-all'),trk).installed,['other']);
  assert.equal(quick.find('voice-all').microphone,true);assert.ok(quick.ALLOWED_IDS.indexOf('t.one')<0,'area groups add no fixed ids');
  const live=new Set(['t.one']),sent=[];
  const deps={invalidate(){},inventory(){return Promise.resolve({apps:trk.map(r=>({...r,disabled:r.appId==='t.one'?!live.has('t.one')?true:false:r.disabled})).map(r=>r.appId==='t.one'?{...r,disabled:!live.has('t.one')}:r)});},
   execute(cmd){const c=decode(cmd);sent.push(c);if(c==='app_launcher -S')return Promise.resolve({exit_code:0,stdout:'\tt.one (7)\n\tother (8)\n'});
    if(/quick-flags/.test(c)){const fi=/for id in (.*?);\s*do/.exec(c)[1].split(' ');return Promise.resolve({exit_code:0,stdout:fi.map(id=>id+' 0').join('\n')});}
    const m=/for id in (.*); do (pkgcmd (-D|-A)|app_launcher -k)/.exec(c);const ids=m[1].split(' ');if(m[2]==='pkgcmd -D')ids.forEach(id=>{if(id==='t.one')live.delete(id);});return Promise.resolve({exit_code:0,stdout:ids.map(id=>id+' 0').join('\n')});}};
  const r=await quick.apply('tracking-all',true,deps);
  assert.deepEqual(r.changed,['t.one']);assert.deepEqual(r.stopped,['t.one'],'only running members of the group are stopped, not other apps');assert.equal(r.state.status,'off');
 }
 {
  // The separate ACR switch was removed because the all-in switch covers its components: pin that down, with the
  // package id of the firmware (com.samsung.tv.acr-service-app) and with the app id used as package id.
  const catalog=require('../service/app-catalog.js'),ids=require('../service/debloat.js').VERIFIED_GLOBAL_IDS;
  [id=>id==='com.samsung.tv.acr'?'com.samsung.tv.acr-service-app':id,id=>id].forEach(pkgOf=>{
   const rows=ids.map(id=>{const c=catalog.describe({appId:id,packageId:pkgOf(id)});return {appId:id,packageId:pkgOf(id),disabled:false,area:c.area,role:c.role};});
   const s=quick.state(quick.find('tracking-all'),rows);
   assert.deepEqual(s.installed.sort(),ids.slice().sort(),'every verified ACR/analytics component is a member of the all-in tracking switch');
  });
  assert.equal(quick.find('acr'),null,'no second ACR switch');
 }
 console.log('PASS quick settings: group state, one-script apply, verified readback, rollback, stop of running members, exclusions');
})().catch(e=>{console.error(e);process.exitCode=1});
// Samsung Home: one component, no microphone flag, a confirmation, and a section of its own.
{const g=quick.find('samsung-home');
 assert.deepEqual(g.ids,['com.samsung.tv.csfs']);assert.equal(g.section,'home');assert.equal(g.confirm,true);assert.ok(!g.microphone);
 assert.ok(quick.ALLOWED_IDS.includes('com.samsung.tv.csfs'));
 assert.equal(quick.state(g,[{appId:'com.samsung.tv.csfs',disabled:true,onboot:false,autorestart:false}]).status,'off');
 assert.equal(quick.state(g,[{appId:'com.samsung.tv.csfs',disabled:false}]).status,'on');}

// Apps that come with the TV: one switch each in a section of their own, plain groups (no microphone, no confirmation,
// no services), with ids nobody protects; an app that is not on the TV reads "unavailable" (the page then hides it).
{const apps=quick.GROUPS.filter(g=>g.section==='apps');
 assert.deepEqual(apps.map(g=>g.id),['app-netflix','app-primevideo','app-youtube','app-appletv','app-browser','app-gallery','app-disney','app-spotify','app-xbox','app-geforce','app-luna','app-health']);
 // A package's background service goes with its app; a TV that has the app without one of the services still reads on/off from what it has.
 const spotify=quick.find('app-spotify');
 assert.ok(spotify.ids.includes('rJeHak5zRg.SpotifyService'));
 assert.equal(quick.state(spotify,[{appId:'rJeHak5zRg.Spotify',disabled:true,onboot:false,autorestart:false},{appId:'rJeHak5zRg.SpotifyService',disabled:true,onboot:false,autorestart:false}]).status,'off','no ContinueWatchingService on this TV');
 const debloat=require('../service/debloat.js');
 apps.forEach(g=>{assert.ok(g.ids.length&&!g.microphone&&!g.confirm&&!g.services&&g.description==='',g.id);
  g.ids.forEach(id=>{assert.ok(quick.ALLOWED_IDS.includes(id),id);assert.ok(!debloat.isProtected(id),id+' is not protected');});});
 const netflix=quick.find('app-netflix');
 assert.equal(quick.state(netflix,[{appId:'org.tizen.netflix-app',disabled:false}]).status,'on');
 assert.equal(quick.state(netflix,[{appId:'org.tizen.netflix-app',disabled:true,onboot:false,autorestart:false}]).status,'off');
 assert.equal(quick.state(netflix,[{appId:'some.other.app',disabled:false}]).status,'unavailable','not on this TV');
 assert.equal(quick.state(quick.find('app-primevideo'),[{appId:'org.tizen.primevideo',disabled:true,onboot:false,autorestart:false},{appId:'org.tizen.primevideo-dummy',disabled:false}]).status,'partial');}

{const g=quick.find('tvplus');
 assert.equal(g.section,'memory');assert.ok(!g.microphone&&!g.confirm);
 assert.deepEqual(g.ids,['com.samsung.tv.tvplus','com.samsung.tv.tvPlusDeeplinker','w2VwCK465D.OTApp','org.tizen.bms-service']);
 assert.deepEqual(g.services,['bms']);
 // #299: live TV is a client of the channel service, so it is a former member, switched on and started again
 assert.deepEqual(g.formerIds,['com.samsung.tv.slive-daemon']);assert.deepEqual(g.formerServices,['slive-provider-daemon']);
 assert.ok(quick.allFormersOff([{appId:'com.samsung.tv.slive-daemon',disabled:true}]).includes('com.samsung.tv.slive-daemon'),'Restore switches it on again where an earlier Vetro left it off');
 const back=decode(quick.formerServicesCommand(g.formerServices));
 assert.ok(back.includes('if [ -e /opt/usr/share/systemd/system/$u ]; then rm -f /opt/usr/share/systemd/system/$u; ')&&/systemctl start --no-block \$u/.test(back),'only a unit Vetro kept from starting is started');
 assert.match(back,/grep -vx -e slive-provider-daemon \/home\/owner\/share\/vetro\/quick-markers/,'and it leaves the ledger');
 assert.throws(()=>quick.formerServicesCommand(['x; reboot']),/Invalid service/);
 g.ids.forEach(id=>assert.ok(quick.ALLOWED_IDS.includes(id),id));
 const off=decode(quick.servicesCommand(g.services,true)),on=decode(quick.servicesCommand(g.services,false));
 assert.ok(off.includes('\ntouch /opt/usr/share/systemd/system/bms\n')&&/systemctl stop --no-block/.test(off));
 assert.match(off,/echo "\$m" >> \/home\/owner\/share\/vetro\/quick-markers/,'the files Vetro puts down are noted for Restore');
 assert.ok(on.startsWith('rm -f /opt/usr/share/systemd/system/bms')&&/systemctl start --no-block/.test(on));
 assert.throws(()=>quick.servicesCommand(['x; reboot'],true),/Invalid service/);}
// Vision AI: the apps that answer the AI key (held Home, the AI button), shown only where they are; Samsung Home's Vision AI row,
// live translation and the AI picture and sound settings stay out of it.
{const g=quick.find('vision-ai');
 assert.equal(g.section,'memory');assert.equal(g.onlyInstalled,true);
 assert.ok(g.ids.includes('com.samsung.tv.AICompanionUI')&&g.ids.includes('com.samsung.tv.ai-discovery-ui'));
 ['com.samsung.tv.visionairow','com.samsung.tv.ai-interpreter-service','org.tizen.aitech_daemon_service','com.samsung.tv.coba.setting.aitech'].forEach(id=>assert.ok(!g.ids.includes(id),id));
 assert.equal(quick.state(g,[{appId:'org.tizen.tv-viewer',disabled:false}]).status,'unavailable','a TV without the apps');
 assert.equal(quick.state(g,g.ids.slice(0,3).map(id=>({appId:id,disabled:true,onboot:false,autorestart:false}))).status,'off');}
// Tizen 9 voice additions (wakeupless, aov-service, passthru-service, utterance-recommender-*), AI Sound, Smart View/DLNA, and MDE
{const voice=quick.find('voice'),voiceAll=quick.find('voice-all'),catalog=require('../service/app-catalog.js'),debloat=require('../service/debloat.js'),dashHtml=require('../service/dashboard.js')();
 ['com.samsung.tv.wakeupless','com.samsung.tv.aov-service','com.samsung.tv.passthru-service','com.samsung.tv.utterance-recommender-app','com.samsung.tv.utterance-recommender-core'].forEach(id=>{
  assert.ok(voice.ids.includes(id),id+' in voice.ids');
  assert.ok(quick.ALLOWED_IDS.includes(id),id+' in ALLOWED_IDS');
 });
 assert.ok(voice.markerUnits.includes('com.samsung.tv.wakeupless.service'));
 assert.ok(voiceAll.markerUnits.includes('com.samsung.tv.wakeupless.service'));
 assert.ok(voice.markerUnits.includes('com.samsung.tv.passthru-service.service'));
 assert.ok(voiceAll.markerUnits.includes('com.samsung.tv.passthru-service.service'));
 const voiceRows=[
  {appId:'com.samsung.tv.wakeupless',packageId:'com.samsung.tv.wakeupless',disabled:false},
  {appId:'com.samsung.tv.aov-service',packageId:'com.samsung.tv.aov-service',disabled:false},
  {appId:'com.samsung.tv.passthru-service',packageId:'com.samsung.tv.passthru-service',disabled:false},
  {appId:'com.samsung.tv.utterance-recommender-app',packageId:'com.samsung.tv.utterance-recommender-service',disabled:false},
  {appId:'com.samsung.tv.utterance-recommender-core',packageId:'com.samsung.tv.utterance-recommender-service',disabled:false}
 ].map(r=>Object.assign(r,catalog.describe(r)));
 assert.deepEqual(quick.state(voiceAll,voiceRows).installed.sort(),voiceRows.map(r=>r.appId).sort(),'voice-all includes wakeupless, aov-service, passthru-service and utterance-recommender-*');

 const ai=quick.find('ai-sound');
 assert.ok(ai,'ai-sound group exists');
 assert.equal(ai.section,'memory');assert.equal(ai.onlyInstalled,true);assert.ok(!ai.confirm&&!ai.microphone);
 assert.deepEqual(ai.ids,['com.samsung.tv.aisound-app','com.samsung.tv.aisound-app-engine']);
 ai.ids.forEach(id=>{assert.ok(quick.ALLOWED_IDS.includes(id),id);assert.ok(!debloat.isProtected(id),id);});
 assert.equal(quick.state(ai,[{appId:'org.tizen.tv-viewer',disabled:false}]).status,'unavailable');
 assert.equal(quick.state(ai,ai.ids.map(id=>({appId:id,disabled:false}))).status,'on');
 assert.equal(quick.state(ai,[{appId:ai.ids[0],disabled:true,onboot:false,autorestart:false},{appId:ai.ids[1],disabled:false}]).status,'partial');
 assert.equal(quick.state(ai,[{appId:ai.ids[0],disabled:true,onboot:true,autorestart:false},{appId:ai.ids[1],disabled:true,onboot:false,autorestart:false}]).status,'partial');
 assert.equal(quick.state(ai,ai.ids.map(id=>({appId:id,disabled:true,onboot:false,autorestart:false}))).status,'off');
 assert.match(dashHtml,/"id":"ai-sound"/,'dashboard embeds ai-sound automatically');

 const sv=quick.find('smart-view');
 assert.ok(sv,'smart-view group exists');
 assert.equal(sv.section,'memory');assert.equal(sv.onlyInstalled,true);assert.ok(!sv.confirm&&!sv.microphone);
 assert.deepEqual(sv.ids,['org.tizen.ScreenMirroring-app-tv','dmr_service_app']);
 sv.ids.forEach(id=>{assert.ok(quick.ALLOWED_IDS.includes(id),id);assert.ok(!debloat.isProtected(id),id);});
 ['screen_sharing','allshare-svc'].forEach(id=>assert.ok(!sv.ids.includes(id)&&!quick.ALLOWED_IDS.includes(id),id+' native Restart=always daemon excluded'));
 assert.equal(quick.state(sv,[{appId:'org.tizen.tv-viewer',disabled:false}]).status,'unavailable');
 assert.equal(quick.state(sv,sv.ids.map(id=>({appId:id,disabled:false}))).status,'on');
 assert.equal(quick.state(sv,[{appId:sv.ids[0],disabled:true,onboot:false,autorestart:false},{appId:sv.ids[1],disabled:false}]).status,'partial');
 assert.equal(quick.state(sv,sv.ids.map(id=>({appId:id,disabled:true,onboot:false,autorestart:false}))).status,'off');
 assert.match(dashHtml,/"id":"smart-view"/,'dashboard embeds smart-view automatically');

 const mde=quick.find('multi-device');
 assert.ok(mde,'multi-device group exists');
 assert.equal(mde.section,'memory');assert.equal(mde.onlyInstalled,true);assert.equal(mde.confirm,true);assert.ok(mde.confirmText&&!mde.microphone);
 assert.deepEqual(mde.ids,['com.samsung.tv.mde-framework']);
 mde.ids.forEach(id=>{assert.ok(quick.ALLOWED_IDS.includes(id),id);assert.ok(!debloat.isProtected(id),id);});
 assert.ok(!mde.ids.includes('org.tizen.easysetup-daemon')&&!quick.ALLOWED_IDS.includes('org.tizen.easysetup-daemon'),'easysetup-daemon excluded (Restart=on-failure without marker)');
 assert.equal(quick.state(mde,[{appId:'org.tizen.tv-viewer',disabled:false}]).status,'unavailable');
 assert.equal(quick.state(mde,[{appId:'com.samsung.tv.mde-framework',disabled:false}]).status,'on');
 assert.equal(quick.state(mde,[{appId:'com.samsung.tv.mde-framework',disabled:true,onboot:true,autorestart:false}]).status,'partial');
 assert.equal(quick.state(mde,[{appId:'com.samsung.tv.mde-framework',disabled:true,onboot:false,autorestart:false}]).status,'off');
 assert.match(dashHtml,/"id":"multi-device"/,'dashboard embeds multi-device automatically');}
