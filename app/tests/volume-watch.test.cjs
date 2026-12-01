'use strict';
const assert=require('assert').strict;
const {VolumeWatch,INTERVAL_MS,AFTER_MS}=require('../service/volume-watch.js');
// A fake clock: setTimeout queues, run() fires the due ones in order and lets each read settle.
function clock(){let t=0,q=[];return {now:()=>t,setTimeout:(f,ms)=>{const x={at:t+ms,f};q.push(x);return x;},clearTimeout:x=>{q=q.filter(y=>y!==x);},
 async run(ms){const end=t+ms;for(;;){q.sort((a,b)=>a.at-b.at);const n=q[0];if(!n||n.at>end)break;q.shift();t=n.at;n.f();await new Promise(r=>setImmediate(r));}t=end;await new Promise(r=>setImmediate(r));},
 pending:()=>q.length};}
(async()=>{
 // An S95F's held Vol+ (2026-11-30): the setting steps every ~150 ms while the key is down.
 {const c=clock();let vol=13,reads=0;const sent=[];
  const w=new VolumeWatch(async()=>{reads++;return {volume:vol,muted:false};},v=>sent.push(v.volume),c);
  assert.equal(w.key({code:5,action:'down'}),false,'not a volume key');assert.equal(reads,0);
  assert.equal(w.key({code:68,action:'down'}),true);await c.run(0);assert.deepEqual(sent,[13],'read at once on the key');
  for(let i=0;i<5;i++){vol++;await c.run(INTERVAL_MS);}
  assert.deepEqual(sent,[13,14,15,16,17,18],'every step while held');
  await c.run(INTERVAL_MS*3);assert.deepEqual(sent,[13,14,15,16,17,18],'no change: nothing sent');
  w.key({code:68,action:'up'});vol=19;await c.run(INTERVAL_MS);assert.deepEqual(sent.slice(-1),[19],'still read just after the release');
  await c.run(AFTER_MS+INTERVAL_MS);const n=reads;await c.run(2000);assert.equal(reads,n,'stops after the release');assert.equal(c.pending(),0);}
 // Mute, and a new burst always sends its first read (the value may have changed elsewhere since the last burst)
 {const c=clock();const sent=[];let muted=false;
  const w=new VolumeWatch(async()=>({volume:7,muted}),v=>sent.push(v.muted),c);
  w.key({code:66,action:'down'});muted=true;await c.run(0);w.key({code:66,action:'up'});await c.run(AFTER_MS+INTERVAL_MS*2);
  assert.deepEqual(sent,[true]);
  w.key({code:66,action:'down'});await c.run(0);assert.deepEqual(sent,[true,true],'first read of a new burst is sent');}
 // A release that never comes stops after HELD_MAX_MS; a failed read does not end the burst
 {const c=clock();let fail=true,reads=0;const sent=[];
  const w=new VolumeWatch(async()=>{reads++;if(fail)throw new Error('busy');return {volume:20,muted:false};},v=>sent.push(v.volume),c);
  w.key({code:67,action:'down'});await c.run(INTERVAL_MS*2);assert.equal(sent.length,0);fail=false;await c.run(INTERVAL_MS);assert.deepEqual(sent,[20]);
  await c.run(25000);const n=reads;await c.run(5000);assert.equal(reads,n,'a lost release stops the reads');}
 // A key during a read does not start a second loop
 {const c=clock();let reads=0,release;
  const w=new VolumeWatch(()=>{reads++;return new Promise(r=>{release=()=>r({volume:1,muted:false});});},()=>{},c);
  w.key({code:68,action:'down'});w.key({code:68,action:'repeat'});w.key({code:68,action:'repeat'});await c.run(0);assert.equal(reads,1);
  release();await c.run(0);await c.run(INTERVAL_MS);assert.equal(reads,2,'one loop');w.stop();}
 console.log('PASS volume watch: read on the key, every 150 ms while held, 0.8 s after, only changes, one loop, a lost release ends');
})().catch(e=>{console.error(e);process.exit(1);});
