'use strict';
// A TV whose remote nodes all move a pointer. The Frame LS03B on T-PTMDEUC-1720.7 (report of 2026-12-14) lists three remote nodes and
// every one of them reports EV_REL or EV_ABS beside its keys, so 0.7.6 left all three to the TV and held nothing at all: no helper
// started, the TV screen's checks said "Remote not found", and the restore loop read the device list every round with the same answer
// (32 failed tries in one report). A node with a pointer is still left to the TV wherever a node with keys only can be held.
const assert=require('assert').strict, path=require('path');
const load=require('./service-harness.cjs'), root=path.resolve(__dirname,'..');
let devices=[], sysfs={}, starts=[];
let disk=JSON.stringify({rules:[{id:'remote',enabled:true,trigger:{type:'physical',value:'67'},actions:[{type:'launch',appId:'example.app'}]}]});
class Bridge {
    constructor(){this.current={mode:'off',connected:false};this.generation=0;this.lastError=null;}
    inventory(){return Promise.resolve(devices);}
    status(){return {policy:this.current,events:[],error:this.lastError};}
    stop(){this.generation++;this.current={mode:'off',connected:false};}
    retire(){this.stop();this.lastError=null;}
    start(device,mode,tokens){
        const found=devices.filter(function(d){return d.node===device;})[0];
        if(!found){this.lastError='select a unique physical remote device';return Promise.reject(new Error(this.lastError));}
        starts.push({device:device,mode:mode,tokens:tokens});
        this.current={mode:mode,connected:true,device:found.name,node:device,blocked:tokens};
        return Promise.resolve(this.status());
    }
}
function boot(){
    return load(root,{dependencies:{
        fs:{readFileSync:p=>p.endsWith('vetro-remap.json')?disk:p in sysfs?sysfs[p]:'',
            writeFileSync:(p,s)=>{disk=s;},renameSync(){},unlinkSync(){}},
        './physical-input.js':{Bridge},
        './platform.js':{start(){},status:()=>({agent:{connected:true}}),execute:()=>Promise.resolve({exit_code:0,stdout:''})}
    }});
}
const flush=()=>new Promise(r=>setImmediate(r));
function request(service,body){
    return new Promise(resolve=>{
        const req=new (require('events').EventEmitter)();req.method='POST';req.url='/input';
        service.router(req,{writeHead(){},end(s){resolve(JSON.parse(s));}});
        req.emit('data',Buffer.from(JSON.stringify(body||{})));req.emit('end');
    });
}
(async()=>{
    sysfs={'/sys/class/input/event0/device/device/uevent':'NAME=rc-empty\nDRV_NAME=sdp-mcirb\nDEV_NAME=sdp-mcirb\n'};
    // The LS03B: the Bluetooth Smart Control's node and the IR receiver's node both move a pointer; the receiver's other node has an
    // empty key map and never reports a key.
    devices=[
        {name:'Smart Control',node:'/dev/input/event4',unique:true,selectable:true,pointer:true},
        {name:'sdp-mcirb',node:'/dev/input/event0',unique:true,selectable:true},
        {name:'wt61p807 rc device',node:'/dev/input/event2',unique:true,selectable:true,pointer:true}
    ];
    const service=boot();await flush();
    let result=await request(service,{mode:'filter'});
    assert.equal(result.ok,true,'the remote is held when no node has keys without a pointer: '+JSON.stringify(result));
    assert.deepEqual(starts.map(s=>s.device),[devices[0].node,devices[2].node],'one helper per pointer node, the empty key map still left out');
    assert.ok(starts.every(s=>s.mode==='filter'&&s.tokens[0]==='67'));
    assert.equal(service.context.inputSnapshot().policy.connected,true,'the checks say Filtering, not Remote not found');
    assert.equal(service.context.extraInputs.length,1,'one helper per extra remote');

    // A node with keys only appears (the same remote over its IR link): the pointer nodes go back to the TV, as before.
    starts.length=0;
    devices.unshift({name:'MCIRB keymap',node:'/dev/input/event9',unique:true,selectable:true});
    result=await request(service,{mode:'filter'});
    assert.equal(result.ok,true);
    assert.deepEqual(starts.map(s=>s.device),['/dev/input/event9'],'with a key-only node the pointer nodes stay the TV\'s');
    console.log('PASS input pointer-only remotes: every remote held when none has keys without a pointer, key-only nodes still preferred');
})().catch(e=>{console.error(e);process.exitCode=1;});
