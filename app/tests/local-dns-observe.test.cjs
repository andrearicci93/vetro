'use strict';
// Good test: caught a crash when the DNS filter gave no answer (November-December 2026).
const assert=require('assert').strict,{Filter}=require('../service/local-dns.js');
const cp=require('child_process'),fs=require('fs'),os=require('os'),path=require('path');
(async()=>{
 let script;let f=new Filter(async cmd=>{script=Buffer.from(cmd.split(' ')[1],'base64').toString();return {exit_code:0,stdout:'IP x: 1+ A? ads.example.com.\nIP x: 2+ AAAA? ads.example.com.\n',stderr:'2 packets captured'};});
 assert.deepEqual((await f.observe()).domains,['ads.example.com']);assert.ok(!script.includes('timeout 6'));assert.ok(script.includes('kill -INT'));assert.ok(!script.includes('|| true'));
 f=new Filter(async()=>({exit_code:127,stderr:'tcpdump unavailable'}));await assert.rejects(f.observe(),/tcpdump unavailable/);
 // #250 (swiezaczek): a missing result is a failure with a message, not a TypeError; a result without a numeric 0 is not a success.
 f=new Filter(async()=>null);await assert.rejects(f.observe(),/Local filter unavailable/);
 f=new Filter(async()=>({stdout:'IP x: 1+ A? ads.example.com.\n'}));await assert.rejects(f.observe(),/A\? ads/);
 // #250: the capture really runs in a shell. A tcpdump that the script's own interrupt ends (exit 130) still gave its capture;
 // it is not a failure. The 6 s wait is shortened for the test.
 {
  const box=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-dns-observe-'));
  fs.writeFileSync(path.join(box,'tcpdump'),'#!/bin/sh\nexec '+JSON.stringify(process.execPath)+' -e "console.log(\'IP x: 1+ A? tracker.example.com.\');setTimeout(function(){},30000)"\n',{mode:0o755});
  const run=new Filter(async cmd=>{
   const s=Buffer.from(cmd.split(' ')[1],'base64').toString().replace('sleep 6','sleep 1');
   const r=cp.spawnSync('sh',['-c',s],{env:Object.assign({},process.env,{PATH:box+':'+process.env.PATH}),encoding:'utf8',timeout:10000});
   return {exit_code:r.status,timed_out:!!r.error,stdout:r.stdout,stderr:r.stderr};
  });
  assert.deepEqual((await run.observe()).domains,['tracker.example.com'],'a capture ended by the interrupt is read');
 }
 console.log('PASS DNS observe: bounded capture without timeout tool, explicit capture failure, interrupted capture read (exit 130)');
})().catch(e=>{console.error(e);process.exitCode=1});
