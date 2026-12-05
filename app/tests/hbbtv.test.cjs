'use strict';
const assert=require('assert').strict,{Control,FLAG,APP,SERVICE}=require('../service/hbbtv.js');
// A small TV: the menu value, the brake file in /tmp, whether hbbtv_app and hbbtv_service run. Scripts are read, not run.
// Like the real one, it starts HbbTV again when the app dies while the service is running (or on 2023+ firmware when
// common-daemon-basic-monitor / libhbbtv-daemon.so relaunches it unless org.tizen.hbbtv is disabled).
function tv(start){
 const s=Object.assign({value:20,flag:false,running:true,service:true,disabled:false,absent:false,appDisabled:false,appAbsent:false,daemon:null,autoRestart:false,daemonRelaunch:false,fail:null,appStarts:0,svcStarts:0,svcPkgcmdRuns:0,appPkgcmdRuns:0},start),scripts=[];
 if(s.daemon===null)s.daemon=s.absent;   // the watchdog plugin of Tizen 9 and 10 comes with the TVs that have no service app
 const execute=async cmd=>{const sh=Buffer.from(cmd.split(' ')[1],'base64').toString();scripts.push(sh);
  if(sh.includes('__FLAG__'))return {exit_code:0,stdout:'value = '+s.value+' (Int32)\n__FLAG__\n'+(s.flag?1:0)+'\n__RUN__\n'+(s.running?1:0)+'\n__SVC__\n'+(s.service?1:0)+'\n__DIS__\n'+(s.disabled?1:0)+'\n__ABS__\n'+(s.absent?1:0)+'\n__APPDIS__\n'+(s.appDisabled?1:0)+'\n__APPABS__\n'+(s.appAbsent?1:0)+'\n__DAEMON__\n'+(s.daemon?1:0)+'\n'};
  if(s.fail&&s.fail(sh))return {exit_code:1,stdout:'',stderr:'boom'};
  const set=/vconftool set -f -t int \S+ (-?\d+)/.exec(sh);if(set)s.value=Number(set[1]);
  if(sh.includes('touch '+FLAG))s.flag=true;if(/rm -f /.test(sh)&&sh.includes(FLAG))s.flag=false;
  let failed=false;
  // order inside the script matters: stop the service first, then the app
  sh.split('\n').forEach(line=>{
   if(line.includes('pkgcmd -D')&&line.includes(SERVICE)&&!s.absent&&!s.noDisable){s.disabled=true;s.service=false;s.svcPkgcmdRuns++;}
   if(line.includes('pkgcmd -A')&&line.includes(SERVICE)&&s.disabled){s.disabled=false;}
   if(line.includes('pkgcmd -D')&&line.includes(' -n '+APP+' ')&&s.daemon&&!s.appAbsent&&!s.noAppDisable){s.appDisabled=true;s.running=false;s.appPkgcmdRuns++;}
   if(line.includes('pkgcmd -A')&&line.includes(' -n '+APP+' ')&&s.daemon&&s.appDisabled){s.appDisabled=false;}
   // QN85A: a service with auto-restart is started again right after a plain stop unless it is disabled
   if(line.startsWith('if app_launcher -S')&&line.includes('org\\.tizen\\.hbbtv-service')&&line.includes('-t org.tizen.hbbtv-service')){s.service=false;if(s.autoRestart&&!s.disabled){s.service=true;s.svcRestarts=(s.svcRestarts||0)+1;}}
   if(line.startsWith('if app_launcher -S')&&line.includes('-t org.tizen.hbbtv ')){s.running=false;if(s.service||(s.daemonRelaunch&&!s.appDisabled))s.running=true;/* the service or daemon starts it again */}
   // A TV without the service/app refuses to start it, and the script runs under set -e: an unguarded start fails it all (#212).
   if(line.startsWith('app_launcher -s '+SERVICE)&&s.absent)failed=true;
   if(line.startsWith('if ! sqlite3')&&line.includes('then app_launcher -s '+SERVICE)&&!s.absent&&!s.service){s.service=true;s.svcStarts++;}
   if((line.startsWith('app_launcher -s '+SERVICE)||(line.startsWith('if ! app_launcher -S')&&line.includes('then app_launcher -s '+SERVICE)))&&!s.service){s.service=true;s.svcStarts++;}
   if(line.startsWith('if ! sqlite3')&&line.includes('then app_launcher -s '+APP+';')&&!s.appAbsent&&!s.appDisabled){s.running=true;s.appStarts++;}
   if((line==='app_launcher -s org.tizen.hbbtv'||(line.startsWith('if ! app_launcher -S')&&line.includes('then app_launcher -s '+APP+';')))&&!s.appDisabled){s.running=true;s.appStarts++;}
  });
  if(failed)return {exit_code:1,stdout:'',stderr:'... Fail to launch application'};
  return {exit_code:0,stdout:''};};
 return {s,scripts,execute};
}
(async()=>{
 let backup=null;const io={readFileSync(){if(!backup)throw Error('absent');return backup},writeFileSync(f,t){backup=t},renameSync(){}};
 // Samsung's menu value Off is not enough: the app and its service still run and nothing blocks the relaunch.
 let t=tv({value:19,flag:false,running:true,service:true}),c=new Control(t.execute,io);
 let r=await c.read();assert.equal(r.valueOff,true);assert.equal(r.off,false,'value 19 with the app running is not off');assert.equal(r.running,true);assert.equal(r.serviceRunning,true);
 await assert.rejects(c.change(false,19),/not saved/);
 await assert.rejects(c.change(true,20),/Value changed/);
 // The service goes first: the script stops it before it touches the app.
 r=await c.change(true,19);assert.equal(r.changed,true);assert.equal(r.off,true);assert.equal(t.s.flag,true);assert.equal(t.s.running,false);assert.equal(t.s.service,false);assert.equal(t.s.appStarts+t.s.svcStarts,0,'off never starts anything');
 const off=t.scripts.find(s=>s.includes('touch '+FLAG));assert.ok(off.indexOf('-t org.tizen.hbbtv-service')>0&&off.indexOf('-t org.tizen.hbbtv-service')<off.indexOf('-t org.tizen.hbbtv '),'service is stopped before the app');
 assert.ok(t.scripts.every(s=>!/app_launcher -s/.test(s)),'no script on the way off starts anything');
 assert.equal((await c.change(true,19)).changed,false,'already off: nothing to do');
 // Turning off from On saves the value, writes 19 and restores it exactly; on starts the service and the app and drops both files.
 t=tv({value:20,flag:false,running:true,service:true});backup=null;c=new Control(t.execute,io);
 assert.equal((await c.read()).canRestore,false);
 r=await c.change(true,20);assert.equal(r.off,true);assert.equal(t.s.value,19,'Samsung menu Off writes 19, not 0');assert.equal(JSON.parse(backup).value,20);assert.equal(t.s.flag,true);
 r=await c.change(false,19);assert.equal(r.value,20,'restores the exact firmware value');assert.equal(r.off,false);assert.equal(t.s.flag,false);assert.equal(t.s.svcStarts,1,'the service is started once');assert.equal(t.s.appStarts,1,'and the app once');assert.equal(t.s.service,true);
 assert.ok(t.scripts.some(s=>s.includes('rm -f '+FLAG+' /tmp/hbbtv_app_running')),'the stale "app running" file is removed, or the service would skip the launch');
 assert.equal((await c.change(false,20)).changed,false,'already on');
 // An app that does not stop: the write is undone and the service comes back, instead of leaving HbbTV half off.
 t=tv({value:20,running:true,service:true});backup=null;const exec=t.execute;
 const stubborn=async cmd=>{const out=await exec(cmd);const sh=Buffer.from(cmd.split(' ')[1],'base64').toString();if(sh.includes('-t org.tizen.hbbtv '))t.s.running=true;return out;};
 c=new Control(stubborn,io);
 await assert.rejects(c.change(true,20),/still running.*previous state restored/);assert.equal(t.s.value,20);assert.equal(t.s.flag,false);assert.equal(t.s.service,true,'the service is back if the attempt failed');
 // After a boot the firmware has started both again and the brake file is gone: enforce puts the choice back.
 t=tv({value:19,flag:false,running:true,service:true});c=new Control(t.execute,io);
 assert.deepEqual(await c.enforce(),{stopped:true});assert.equal(t.s.flag,true);assert.equal(t.s.running,false);assert.equal(t.s.service,false);
 assert.equal((await c.enforce()).stopped,false,'second time: already off');
 t=tv({value:20,flag:false,running:true,service:true});c=new Control(t.execute,io);
 assert.equal((await c.enforce()).stopped,false,'HbbTV is on in the menu: left alone');assert.equal(t.s.running,true);assert.equal(t.s.service,true);assert.equal(t.s.flag,false);
 // A service with auto-restart (QN85A, found by zabique): a plain stop is answered by a new service, so Off only holds because the service app is disabled
 backup=null;t=tv({value:20,flag:false,running:true,service:true,autoRestart:true});c=new Control(t.execute,io);
 r=await c.change(true,20);assert.equal(r.off,true);assert.equal(r.serviceDisabled,true);assert.equal(t.s.service,false);assert.equal(t.s.disabled,true);assert.equal(t.s.svcRestarts||0,0,'disabled before the stop: nothing to restart');
 r=await c.change(false,19);assert.equal(r.off,false);assert.equal(t.s.disabled,false,'On enables the service app again');assert.equal(t.s.service,true);
 // Upgrade path: HbbTV left off by an earlier Vetro (service stopped, not disabled) reads as partly done until enforce disables it
 t=tv({value:19,flag:true,running:false,service:false,disabled:false});c=new Control(t.execute,io);
 r=await c.read();assert.equal(r.valueOff,true);assert.equal(r.off,false,'service not disabled: not fully off yet');
 assert.deepEqual(await c.enforce(),{stopped:true});assert.equal(t.s.disabled,true);assert.equal((await c.read()).off,true);
 assert.equal((await c.enforce()).stopped,false,'then already off');
 // Off that cannot disable the service rolls back and says why
 t=tv({value:20,flag:false,running:true,service:true,autoRestart:true,noDisable:true});backup=null;c=new Control(t.execute,io);
 await assert.rejects(c.change(true,20),/HbbTV is not fully off: .* · previous state restored/);
 assert.equal(t.s.value,20);assert.equal(t.s.flag,false);
 // 2023 and later firmware has no service app at all (24 of 41 rooted TVs in the community reports): Off is the value,
 // the brake file, and disabling+stopping the app itself; nothing is disabled for the absent service, and an unreadable
 // registry is not taken for "absent".
 t=tv({value:20,flag:false,running:true,service:false,absent:true,daemonRelaunch:true});backup=null;c=new Control(t.execute,io);
 r=await c.change(true,20);assert.equal(r.off,true);assert.equal(r.serviceAbsent,true);assert.equal(r.serviceDisabled,true);assert.equal(r.appDisabled,true);assert.equal(t.s.svcPkgcmdRuns,0,'no service app: nothing to disable');assert.equal(t.s.appPkgcmdRuns,1,'app itself is disabled via pkgcmd -D');assert.equal(t.s.running,false,'daemonRelaunch does not respawn a disabled app');
 assert.equal((await c.enforce()).stopped,false,'and enforce sees it already off');
 r=await c.change(false,19);assert.equal(r.off,false);assert.equal(t.s.appDisabled,false,'On enables org.tizen.hbbtv again');assert.equal(t.s.appStarts,1);assert.equal(t.s.svcStarts,0,'no service app: On does not try to start it (#212)');
 assert.equal((await c.change(false,r.value)).changed,false,'already on where there is no service app');
 // Upgrade path on 2023+ TV: left off by earlier Vetro (app stopped, not disabled) reads as partly done until enforce disables it
 t=tv({value:19,flag:true,running:false,service:false,absent:true,appDisabled:false});c=new Control(t.execute,io);
 r=await c.read();assert.equal(r.valueOff,true);assert.equal(r.off,false,'app not disabled: not fully off yet');
 assert.deepEqual(await c.enforce(),{stopped:true});assert.equal(t.s.appDisabled,true);assert.equal((await c.read()).off,true);
 assert.equal((await c.enforce()).stopped,false,'then already off');
 // App disable failure rolls back and says why
 t=tv({value:20,flag:false,running:true,service:false,absent:true,noAppDisable:true});backup=null;c=new Control(t.execute,io);
 await assert.rejects(c.change(true,20),/the app could not be disabled.*previous state restored/);
 assert.equal(t.s.value,20);assert.equal(t.s.flag,false);assert.equal(t.s.running,true);
 // TV without org.tizen.hbbtv at all: Off skips both pkgcmd -D, On skips both app_launcher -s
 t=tv({value:20,flag:false,running:false,service:false,absent:true,appAbsent:true});backup=null;c=new Control(t.execute,io);
 r=await c.change(true,20);assert.equal(r.off,true);assert.equal(r.appAbsent,true);assert.equal(t.s.svcPkgcmdRuns,0);assert.equal(t.s.appPkgcmdRuns,0);
 r=await c.change(false,19);assert.equal(r.off,false);assert.equal(t.s.svcStarts,0);assert.equal(t.s.appStarts,0);
 // Manual menu re-enable while app still disabled: change(false, 20) does not short-circuit
 t=tv({value:20,flag:false,running:false,service:false,absent:true,appDisabled:true});backup=null;c=new Control(t.execute,io);
 r=await c.change(false,20);assert.equal(r.changed,true);assert.equal(t.s.appDisabled,false);assert.equal(t.s.appStarts,1);
 // Tizen 6 and 6.5 (the Q80A): the service app is there and there is no watchdog plugin, so nothing about the app itself changes: it is
 // never disabled or enabled, and Off counts without it, exactly as before 0.7.4.
 t=tv({value:20,flag:false,running:true,service:true,absent:false});backup=null;c=new Control(t.execute,io);
 r=await c.read();assert.equal(r.appManaged,false);
 r=await c.change(true,20);assert.equal(r.off,true);assert.equal(t.s.appPkgcmdRuns,0,'no watchdog plugin: the app is not disabled');assert.equal(t.s.appDisabled,false);
 assert.ok(!t.scripts.some(sh=>/pkgcmd -[DA] -t app -n org\.tizen\.hbbtv --global/.test(sh)&&!sh.includes('libhbbtv-daemon.so')),'every pkgcmd for the app is behind the plugin test');
 r=await c.change(false,19);assert.equal(r.off,false);assert.equal(t.s.appPkgcmdRuns,0);
 assert.equal((await c.change(false,r.value)).changed,false,'already on, not asked again');
 console.log('PASS HbbTV: Off = value, brake file, service stopped first, app stopped; never starts anything; exact restore; boot enforcement');
})().catch(e=>{console.error(e);process.exitCode=1});
