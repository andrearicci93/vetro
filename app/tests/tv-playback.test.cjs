'use strict';
const assert=require('assert').strict,fs=require('fs'),vm=require('vm'),EventEmitter=require('events');
const {Store,decodeVideo,decodePlayback,decoderCount,READ}=require('../service/tv-state.js');
// /proc/interrupts and `enlightenment_info -hwc_wins` as The Freestyle 2nd Gen (SP-LFF3CLAXXXU, Tizen 8.0) printed them on 2026-11-29
const irq=(a,b)=>[' 59:          0          0          0      '+a+'     GIC-0  37 Level      imvq-mfc-dec  (  22us/ 100us) [ 14224.8759s| +   22917ns]',
 ' 60:          0          0          0     '+b+'     GIC-0 103 Level      imvq-mfc-dec  (  14us/ 104us) [ 12701.3076s| +   14083ns]'].map(l=>'IRQ|'+l);
const head=['HWC:0xda2a88 mode:1 wait_commit:0 deactive:0 transition:0 norender:0 mirror_source:0','='.repeat(40),
 ' No   Win_ID    Hwc_win    zpos  ST   AC_ST  ACTI TRANSI  tsurface  src_size        src_pos       FMT       dst_pos        TRANSF DP_tsurface   Queue    wl_tbm_queue vis_skip restriction','='.repeat(40)];
const ui='  1 0x012c7160 0x00f32bd8    1   CL    CL     A   NOtoNO 0x011beb70 1920x1080 1920x1080+0000+0000 AR24 1920x1080+0000+0000     0  0x00000000  0x00f2da88 0x0127d018    FALSE   none';
const vd=dst=>'  2 0x015374c8 0x01471f30    0   VD    VD     A   NOtoNO 0x015df158 4096x121297 1920x1080+0000+0000 XR24 '+dst+'     0  0x015df158  0x00000000 0x00000000    FALSE   viewport';
const dv='  3 0x00000000 0x00da39e8 -999   DV    DV     A   NOtoNO 0x00f2db00 1920x1080 1920x1080+0000+0000 AR24 1920x1080+0000+0000     0  0x00f2db00  0x00000000 0x00000000    FALSE   none';
const out=(a,b,rows)=>irq(a,b).concat(rows?['HWC|ok'].concat(head,rows).map(l=>l==='HWC|ok'?l:'HWC|'+l):[]).join('\n');
const full=out(73681,291197,[ui,vd('1920x1080+0000+0000'),dv]);
assert.deepEqual(decodeVideo(full),{count:73681+291197,ref:0,minRate:2,plane:{width:1920,height:1080,x:0,y:0},screenWidth:1920});
assert.deepEqual(decodeVideo(out(1,2,[ui,vd('0720x0405+0156+0243'),dv])).plane,{width:720,height:405,x:156,y:243},'YouTube\'s home tile');
assert.equal(decodeVideo(out(1,2,[ui,dv])).plane,null,'no video plane: nothing on screen');
assert.equal(decodeVideo(out(1,2)).plane,undefined,'no compositor tool: the plane is unknown');
assert.equal(decodeVideo('Get: Layer \'memory\' Key \'x\': No such file or directory\n'),null,'no such decoder: no reading');
assert.equal(decodeVideo(''),null);
// Two reads 10 s apart: 560 interrupts = 56/s (Netflix and YouTube playing measured 56), 0 when paused
const at=v=>({count:v.count,ref:v.ref,at:0}),t=10000;
const play=v=>decodePlayback(decodeVideo(v),at(decodeVideo(full)),t);
assert.deepEqual(play(out(73681,291757,[ui,vd('1920x1080+0000+0000'),dv])),{state:'playing',video:{width:1920,height:1080,x:0,y:0},fullscreen:true,rate:56});
assert.equal(play(out(73681,291757,[ui,vd('1920x0872+0000+0104'),dv])).state,'playing','a scope film letterboxed fills the width');
assert.equal(play(out(73681,291757,[ui,vd('0720x0405+0156+0243'),dv])).state,'preview','YouTube\'s home tile');
assert.equal(play(out(73681,291757,[ui,vd('1344x0610+0576+0072'),dv])).state,'preview','Prime Video\'s banner');
assert.equal(play(out(73961,291197,[ui,vd('1920x1080+0000+0000'),dv])).state,'playing','Jellyfin decodes on the other line (28/s)');
assert.equal(play(full).state,'paused','a plane with no decoding');
assert.equal(play(out(73681,291207,[ui,vd('1920x1080+0000+0000'),dv])).state,'paused','1/s is not decoding');
assert.deepEqual(play(out(73681,291197,[ui,dv])),{state:'idle',video:null,fullscreen:false});
assert.equal(decodePlayback(decodeVideo(full),null,t),null,'the first read has no rate');
assert.equal(decodePlayback(decodeVideo(out(1,2,[ui,dv])),null,t).state,'idle','idle needs no rate');
assert.equal(play(out(1,2,[ui,vd('1920x1080+0000+0000'),dv])),null,'a count that went down');
assert.equal(decodePlayback(decodeVideo(full),{count:0,ref:0,at:t},t),null,'no time between the reads');
assert.equal(decodePlayback(decodeVideo(out(1,2)),{count:0,ref:0,at:0},t),null,'no compositor tool');
assert.equal(decodePlayback(null,{count:0,ref:0,at:0},t),null);
assert.match(READ,/imvq-mfc-dec/);assert.match(READ,/E=\/usr\/bin\/enlightenment_info;.*\$E -hwc_wins/);assert.doesNotMatch(READ,/dotnet/);
// the service's own one-second read of /proc/interrupts (no IRQ| prefix), and the change it reports
const F=count=>({count,ref:0,minRate:2});
const raw=(a,b)=>irq(a,b).map(l=>l.slice(4)).join('\n')+'\n 61:          0          0          0          0     GIC-0 150 Level      imvq-venc     (   0us/   0us)';
assert.deepEqual(decoderCount(raw(73681,291197)),{count:73681+291197,ref:0,minRate:2},'both decoder lines, not the encoder');assert.equal(decoderCount('  1:  5  GIC-0  27 Level  arch_timer'),null);assert.equal(decoderCount(''),null);
{let c=0;const s=new Store(async()=>({exit_code:0,stdout:''}),()=>c);
 assert.equal(s.sample(F(1000)),false,'the first sample has nothing to compare');c=1000;assert.equal(s.sample(F(1056)),false,'decoding: the first state is not a change');
 c=2000;assert.equal(s.sample(F(1112)),false,'still decoding');c=3000;assert.equal(s.sample(F(1126)),false,'14 in the second of the pause: still counts as decoding');
 c=4000;assert.equal(s.sample(F(1126)),true,'stopped');assert.equal(s.rate.value,0);c=5000;assert.equal(s.sample(F(1126)),false);
 c=6000;assert.equal(s.sample(F(1182)),true,'started again');c=7000;assert.equal(s.sample(F(5)),false,'a count that went down says nothing');assert.equal(s.rate,null);}
// A Jellyfin transcode starting (2026-11-29): 1 s of decoding, then 4-5 s of nothing, repeated. In the first 30 s after the
// video plane appeared that is not a pause; 6 s of quiet is; after 30 s, 1 s of quiet is.
{let c=0,n=0;const s=new Store(async()=>({exit_code:0,stdout:''}),()=>c);s.planeSince=0;
 const tick=d=>{c+=1000;n+=d;return s.sample(F(n));};
 tick(0);assert.equal(tick(28),false,'first decoding second: the first state');
 for(const gap of [4,5,4]){for(let i=0;i<gap;i++)assert.equal(tick(0),false,'a gap of '+gap+' s in the first 30 s');assert.equal(tick(28),false,'the next burst');}
 assert.equal(s.decoding,true);
 for(let i=0;i<5;i++)assert.equal(tick(0),false,'still within 6 s');assert.equal(tick(0),true,'6 s of quiet: stopped');
 assert.equal(tick(28),true,'decoding again');c=40000;assert.equal(s.sample(F(n+=28*15)),false,"still decoding at 40 s");
 assert.equal(tick(0),true,'past the first 30 s: 1 s of quiet is a pause');}
// An S95F (QE77S95FATXXU, Tizen 9.0) on 2026-11-30: no decoder line goes quiet on a pause. sdp_dv less sdp_dp_sysi (the
// picture's frame rate) is the decoding: per second, YouTube 83/52 playing and 26/52 paused, Netflix 124/92 and 66/91.
const sdp=(dv,si)=>[' 69:      '+dv+'          0          0          0     GIC-0  65 Level      800000.sdp_dv  (   7us/  27us) [   876.4360s| +    5478ns]',
 ' 77:      '+si+'          0          0          0     GIC-0  63 Level      sdp_dp_sysi  (   5us/  52us) [   876.4360s| +    5787ns]',
 ' 78:      51042          0          0          0     GIC-0  64 Level      sdp_dp_syso  (  16us/ 104us) [   876.4360s| +   23997ns]'];
// its compositor table has no TRANSI column (enlightenment_info -hwc_wins on the S95F, 2026-11-30, YouTube playing)
const shead=['HWC:0x2204248 mode:1 wait_commit:1 deactive:0 norender:0 mirror_source:0','='.repeat(40),
 ' No   Win_ID    Hwc_win    zpos  ST   AC_ST  ACTI tsurface  src_size        src_pos       FMT       dst_pos        TRANSF DP_tsurface   Queue    wl_tbm_queue visible','='.repeat(40)];
const sui='  1 0x03426f38 0x0323d0b0    3   DV    DV     A   0x0336fc48 1920x1080 1920x1080+0000+0000 AR24 1920x1080+0000+0000     0  0x034a0bf0  0x0308b908 0x0314b988';
const svd=dst=>'  2 0x02fdc888 0x0344afd8    0   VD    VD     A   0x0338ac08 4096x121297 3840x2160+0000+0000 XR24 '+dst+'     0  0x0338ac08  0x00000000 0x00000000';
const RSM='T-RSMFAKUC-0090';
const sout=(dv,si,rows)=>['MODEL|'+RSM+';'].concat(sdp(dv,si).map(l=>'IRQ|'+l)).concat(rows?['HWC|ok'].concat(shead,rows).map(l=>l==='HWC|ok'?l:'HWC|'+l):[]).join('\n');
{const ui=sui,vd=svd;const base=decodeVideo(sout(19169,10223,[ui,vd('1920x1080+0000+0000'),dv]));assert.deepEqual([base.count,base.ref,base.minRate],[19169,10223,10]);
 const p=(d1,d2,rows)=>decodePlayback(decodeVideo(sout(19169+d1*10,10223+d2*10,rows)),{count:19169,ref:10223,at:0},t);
 const fs=[ui,vd('1920x1080+0000+0000'),dv];
 assert.equal(p(83,52,fs).state,'playing','YouTube playing');assert.equal(p(26,52,fs).state,'paused','YouTube paused: sdp_dv still 26/s');
 assert.equal(p(124,92,fs).state,'playing','Netflix playing');assert.equal(p(66,91,fs).state,'paused','Netflix paused: sdp_dv still 66/s');
 assert.equal(p(85,52,[ui,vd('0720x0405+0156+0243'),dv]).state,'preview','YouTube\'s home tile');
 assert.equal(p(120,92,[ui,vd('1790x0982+0068+0098'),dv]).state,'preview','Netflix\'s home preview is 93% of the width');
 assert.equal(p(0,0,[ui,dv]).state,'idle');
 assert.equal(decodePlayback(decodeVideo(sout(19169,10000,fs)),{count:19169,ref:10223,at:0},t),null,'the ref count went down');
 assert.deepEqual(decoderCount(sdp(19169,10223).join('\n'),RSM),{count:19169,ref:10223,minRate:10});
 assert.equal(decoderCount(sdp(19169,10223)[0],RSM),null,'sdp_dv without its ref line: no reading');
 assert.match(READ,/sdp_dv\|sdp_dp_sysi/);
 let c=0,a=19169,b=10223;const s=new Store(async()=>({exit_code:0,stdout:''}),()=>c);
 const tick=(x,y)=>{c+=1000;a+=x;b+=y;return s.sample({count:a,ref:b,minRate:10});};
 tick(83,52);assert.equal(tick(83,52),false,'decoding: the first state');assert.equal(tick(61,53),true,'the second of the pause, +8: under 10, stopped');
 assert.equal(tick(26,52),false,'paused (-26)');assert.equal(tick(27,52),false,'still paused');
 assert.equal(tick(47,52),false,'the second of the resume: -5');assert.equal(tick(81,52),true,'resumed (+29)');}
const vconf='[memory] memory/system/source_type = Int32: 13\n[memory] memory/pm/state = Int32: 1\n';
let reads=[vconf+full,vconf+out(73681,291757,[ui,vd('1920x1080+0000+0000'),dv]),vconf+out(73681,291757,[ui,dv])],clock=0;
const store=new Store(async()=>({exit_code:0,stdout:reads.shift()}),()=>clock);
(async()=>{
 assert.equal((await store.read()).playback,null,'the first read after a start');
 clock=10000;const a=await store.read();assert.equal(a.playback.state,'playing');assert.equal(a.source,'HDMI1');
 clock=20000;assert.equal((await store.read()).playback.state,'idle');
 // with a fresh sample(), the read takes its rate: paused at once, though the count rose since the last read
 const fast=new Store(async()=>({exit_code:0,stdout:vconf+out(73681,291757,[ui,vd('1920x1080+0000+0000'),dv])}),()=>clock);
 clock=30000;fast.sample(F(364878));clock=31000;fast.sample(F(364878));clock=31200;
 const fp=(await fast.read()).playback;assert.equal(fp.state,'paused');assert.equal(fp.rate,0);
 clock=40000;const st=(await fast.read()).playback;assert.equal(st.state,'playing','a stale sample: the rate is again the difference with the last count (560 in 9 s)');assert.equal(st.rate,62);
 let sent=[];
 class Client extends EventEmitter{connect(){}close(){}publish(t,p,o){sent.push({topic:t,payload:p,retain:o&&o.retain});}subscribe(){}}
 const context=vm.createContext({module:{exports:{}},require:m=>m==='fs'?{readFileSync:()=>'{"host":"broker","clientId":"test-tv"}'}:{MqttClient:Client},setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
 vm.runInContext(fs.readFileSync(require.resolve('../service/mqtt-bridge.js'),'utf8'),context);
 const bridge=new context.module.exports.MqttBridge(()=>({error:1}));bridge.start();bridge.client.emit('connect');
 const conf=JSON.parse(sent.find(x=>x.topic.endsWith('/playback/config')).payload);
 assert.equal(conf.device_class,'enum');assert.deepEqual(conf.options,['Playing','Preview','Paused','Idle']);assert.equal(conf.value_template,"{{ value | capitalize if value else 'None' }}");
 assert.match(conf.json_attributes_topic,/\/playback-attrs$/);assert.equal(conf.availability.length,2);assert.equal(conf.availability_mode,'all');
 assert(sent.some(x=>x.topic.endsWith('/playback/availability')&&x.payload==='offline'),'Playback starts unavailable');
 sent=[];bridge.publishTvState(a);
 assert(sent.some(x=>x.topic.endsWith('/playback')&&x.payload==='playing'&&x.retain));
 assert(sent.some(x=>x.topic.endsWith('/playback/availability')&&x.payload==='online'));
 assert.deepEqual(JSON.parse(sent.find(x=>x.topic.endsWith('/playback-attrs')).payload),{width:1920,height:1080,x:0,y:0,fullscreen:true});
 sent=[];bridge.publishTvState(Object.assign({},a,{playback:Object.assign({},a.playback,{rate:61})}));
 assert(sent.some(x=>x.topic.endsWith('/playback')),'the state goes out with every read');
 assert(!sent.some(x=>x.topic.endsWith('/playback-attrs')),'the same rectangle is not published again (no rate in the attributes)');
 sent=[];bridge.publishTvState(Object.assign({},a,{playback:{state:'idle',video:null,fullscreen:false}}));
 assert(sent.some(x=>x.topic.endsWith('/playback')&&x.payload==='idle'));
 assert.deepEqual(JSON.parse(sent.find(x=>x.topic.endsWith('/playback-attrs')).payload),{width:null,height:null,x:null,y:null,fullscreen:false});
 for(const p of [null,{state:'buffering'},undefined]){bridge.publishTvState(a);sent=[];bridge.publishTvState(Object.assign({},a,{playback:p}));
  assert(sent.some(x=>x.topic.endsWith('/playback/availability')&&x.payload==='offline'),'no reading: unavailable');
  assert(sent.some(x=>x.topic.endsWith('/playback')&&x.payload===''&&x.retain),'and no stale retained state');
  sent=[];bridge.publishTvState(Object.assign({},a,{playback:p}));assert(!sent.some(x=>/\/playback(\/availability)?$/.test(x.topic)),'still unknown: nothing again (#424)');}
 console.log('PASS playback: decoder interrupts and the video plane read without dotnet, playing / preview / paused / idle, unavailable when unknown, attributes only on change');
})().catch(e=>{console.error(e);process.exitCode=1;});
