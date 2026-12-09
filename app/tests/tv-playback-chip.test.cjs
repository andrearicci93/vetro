'use strict';
// The S95F's decoder rows (sdp_dv less sdp_dp_sysi, PR #358) count only on its chip: the Model line of /etc/prd_info.ini starts
// with T-RSM. Elsewhere the Playback entity stays unavailable, and the 10-second root read does not start the compositor tool for
// those lines. The 1-second reader waits for the first root read to tell the chip, then samples or stops.
const assert=require('assert').strict,fs=require('fs'),os=require('os'),path=require('path'),{spawnSync}=require('child_process');
const {Store,decodeVideo,decoderCount,decodeModel,readCommand,READ}=require('../service/tv-state.js');
const RSM='T-RSMFAKUC-0090',PTM='T-PTMDEUC',Q80A='T-NKM2DEUC';
const sdpLines=(dv,si)=>[' 69:      '+dv+'          0          0          0     GIC-0  65 Level      800000.sdp_dv  (   7us/  27us)',
 ' 77:      '+si+'          0          0          0     GIC-0  63 Level      sdp_dp_sysi  (   5us/  52us)',
 ' 78:      51042          0          0          0     GIC-0  64 Level      sdp_dp_syso  (  16us/ 104us)'];
const sdp=sdpLines(19169,10223).join('\n');
const imvq=' 59:          0          0          0      73681     GIC-0  37 Level      imvq-mfc-dec  (  22us/ 100us)';
const head=' No   Win_ID    Hwc_win    zpos  ST   AC_ST  ACTI tsurface  src_size        src_pos       FMT       dst_pos        TRANSF DP_tsurface   Queue    wl_tbm_queue visible';
const vd='  2 0x02fdc888 0x0344afd8    0   VD    VD     A   0x0338ac08 4096x121297 3840x2160+0000+0000 XR24 1920x1080+0000+0000     0  0x0338ac08  0x00000000 0x00000000';
const read=(model,irq)=>(model===null?[]:['MODEL|'+model+';']).concat(irq.split('\n').map(l=>'IRQ|'+l),['HWC|ok','HWC|'+head,'HWC|'+vd]).join('\n');

// The Model line: printed by the first read, '' when the file could not be read, undefined when the read did not ask.
assert.equal(decodeModel('MODEL|T-RSMFAKUC-0090;\nIRQ|x'),RSM);assert.equal(decodeModel('MODEL|T-NKM2DEUC;\r\n'),Q80A);
assert.equal(decodeModel('MODEL|\n'),'');assert.equal(decodeModel('IRQ|x'),undefined);assert.equal(decodeModel(''),undefined);

// The gate: the same lines are a reading on the S95F's chip only.
assert.deepEqual(decoderCount(sdp,RSM),{count:19169,ref:10223,minRate:10});
for(const m of [PTM,Q80A,'',null,undefined])assert.equal(decoderCount(sdp,m),null,'sdp lines on '+JSON.stringify(m)+': no reading');
assert.deepEqual(decoderCount(imvq,PTM),{count:73681,ref:0,minRate:2},'imvq-mfc-dec needs no chip');
assert.deepEqual(decoderCount(imvq),{count:73681,ref:0,minRate:2});
assert.equal(decodeVideo(read(PTM,sdp)),null,'a Frame or Neo QLED chip with those names: unavailable, not a guess');
assert.equal(decodeVideo(read(null,sdp)),null,'no chip known: unavailable');
assert.equal(decodeVideo(read('',sdp)),null,'no Model line in the file: unavailable');
assert.deepEqual(decodeVideo(read(RSM,sdp)).plane,{width:1920,height:1080,x:0,y:0});
assert.equal(decodeVideo(read(null,sdp),RSM).count,19169,'a later read, the chip known from the first');
assert.equal(decodeVideo(read(PTM,sdp),RSM),null,'the Model line of the same read wins');
// Whole IRQ names only: sdp_dvde and sdp_dvb are other drivers' names, not the S95F's 800000.sdp_dv.
const near=[' 70:      500          0          0          0     GIC-0  66 Level      sdp_dvde  (   7us/  27us)',
 ' 71:      600          0          0          0     GIC-0  67 Level      1a000000.sdp_dvb  (   7us/  27us)',sdpLines(1,10223)[1]].join('\n');
assert.equal(decoderCount(near,RSM),null,'sdp_dvde / sdp_dvb are not sdp_dv');
assert.equal(decoderCount(near+'\n'+sdpLines(19169,1)[0],RSM).count,19169,'only the 800000.sdp_dv line is counted');
assert.equal(decoderCount(' 70:  500  0  0  0  GIC-0 66 Level  sdp_dv\n 77:  9  0  0  0  GIC-0 63 Level  sdp_dp_sysi',RSM).count,500,'a name without a unit address');

// The root read: the first one asks the Model line and greps the sdp lines only on T-RSM; later ones grep this chip's lines only.
assert.match(READ,/prd_info\.ini/);assert.match(READ,/MODEL\|/);assert.match(READ,/case "\$M" in T-RSM\*\) G="\$G\|sdp_dv\|sdp_dp_sysi"/);
assert.match(READ,/^B=\/usr\/bin\/buxton2ctl;/,'the vconf part comes first, as before');
for(const m of [PTM,Q80A,'']){const c=readCommand(m);assert.doesNotMatch(c,/sdp_/,m);assert.doesNotMatch(c,/prd_info/,m);assert.match(c,/G='imvq-mfc-dec'/);}
assert.match(readCommand(RSM),/G='imvq-mfc-dec\|sdp_dv\|sdp_dp_sysi'/);assert.doesNotMatch(readCommand(RSM),/prd_info/);
assert.equal(readCommand(RSM).slice(0,READ.indexOf('M=$(')),READ.slice(0,READ.indexOf('M=$(')),'the same vconf and tuner part');

// The decoder part in a real shell, with the TV's paths moved into a sandbox: on a non-RSM chip with sdp lines it prints the
// Model line and nothing else (the compositor tool is not started); on T-RSM it greps both lines and asks the tool.
{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-chip-'));
 const tool=path.join(dir,'enlightenment_info'),prd=path.join(dir,'prd_info.ini'),irq=path.join(dir,'interrupts'),ran=path.join(dir,'ran');
 fs.writeFileSync(tool,'#!/bin/sh\necho x >> '+ran+'\necho "'+head+'"\n');fs.chmodSync(tool,0o755);
 fs.writeFileSync(irq,'           CPU0       CPU1       CPU2       CPU3\n'+sdp+'\n');
 const decoderPart=c=>c.slice(c.indexOf('esac; ',c.indexOf('TUNER|'))+6).split('/etc/prd_info.ini').join(prd).split('/proc/interrupts').join(irq).split('/usr/bin/enlightenment_info').join(tool);
 const run=c=>{const r=spawnSync('/bin/sh',['-c',decoderPart(c)],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;};
 const lines=o=>o.split('\n').filter(Boolean);
 fs.writeFileSync(prd,'[Version]\nModel=T-PTMDEUC;\nVersion=T-PTMDEUC-1720.7;\n');
 let o=lines(run(READ));assert.deepEqual(o,['MODEL|T-PTMDEUC;'],'PTM: only the Model line');assert(!fs.existsSync(ran),'PTM: the compositor tool is not started');
 fs.writeFileSync(prd,'[Version]\nModel=T-RSMFAKUC-0090;\nVersion=T-RSMFAKUC-0090-1301.0;\n');
 o=run(READ);assert.equal(decodeModel(o),RSM);assert.equal(lines(o).filter(l=>l.startsWith('IRQ|')).length,2,'sdp_dv and sdp_dp_sysi, not sdp_dp_syso');
 assert(o.includes('HWC|ok'));assert.equal(fs.readFileSync(ran,'utf8'),'x\n','RSM: the tool is asked once');
 assert.equal(decoderCount(lines(o).filter(l=>l.startsWith('IRQ|')).map(l=>l.slice(4)).join('\n'),decodeModel(o)).count,19169);
 fs.unlinkSync(prd);o=lines(run(READ));assert.deepEqual(o,['MODEL|'],'no prd_info.ini: an empty Model line, no sdp lines');
 o=lines(run(readCommand(PTM)));assert.deepEqual(o,[],'a later PTM read: nothing');
 fs.writeFileSync(irq,imvq+'\n');o=lines(run(readCommand(PTM)));assert.equal(o[0],'IRQ|'+imvq,'imvq-mfc-dec on any chip');
 fs.rmSync(dir,{recursive:true,force:true});}

// The Store: the chip comes from the first root read; the next reads use that chip's command.
(async()=>{
 for(const [model,expect] of [[RSM,'playing'],[PTM,null]]){
  const cmds=[];let clock=0,n=0;
  const s=new Store(async c=>{cmds.push(c);n+=1;const lines=sdpLines(19169+n*830,10223+n*520).join('\n');return {exit_code:0,stdout:'[memory] memory/system/source_type = Int32: 13\n'+(n===1?'MODEL|'+model+';\n':'')+lines.split('\n').map(l=>'IRQ|'+l).join('\n')+'\nHWC|ok\nHWC|'+head+'\nHWC|'+vd};},()=>clock);
  assert.equal(s.decoder(sdp),undefined,'before the first root read: wait, do not stop the 1-second reader');
  assert.equal(s.decoder('  1:  5  GIC-0  27 Level  arch_timer'),null,'no decoder line at all: stop at once, as before');
  assert.deepEqual(s.decoder(imvq),{count:73681,ref:0,minRate:2},'imvq-mfc-dec: sampled at once, as before');
  assert.equal((await s.read()).playback,null,'the first read has no rate');assert.equal(s.model,model);
  clock=10000;const p=(await s.read()).playback;assert.equal(p?p.state:null,expect,model);
  assert.equal(cmds[0],READ);assert.equal(cmds[1],readCommand(model),'the second read is the chip\'s own');
  if(model===RSM)assert.deepEqual(s.decoder(sdp),{count:19169,ref:10223,minRate:10});else assert.equal(s.decoder(sdp),null,'PTM: the 1-second reader stops');}
 // a TV whose first read could not read the file: the chip is known as none, the sdp rows stay off
 const s=new Store(async()=>({exit_code:0,stdout:'[memory] memory/system/source_type = Int32: 13\nMODEL|\n'+sdp.split('\n').map(l=>'IRQ|'+l).join('\n')}));await s.read();
 assert.equal(s.model,'');assert.equal(s.decoder(sdp),null);
 // the 1-second reader in main.js: waits while the chip is unknown, stops on null
 const main=fs.readFileSync(path.join(__dirname,'../service/main.js'),'utf8');
 assert.match(main,/var d=tvState\.decoder\(text\);\s*if\(d===undefined\)return;\s*if\(d===null\)\{clearInterval\(decoderTimer\)/);
 console.log('PASS playback chip gate: the S95F rows count only on T-RSM, whole IRQ names, no compositor read for them elsewhere, the 1-second reader waits for the chip');
})().catch(e=>{console.error(e);process.exitCode=1;});
