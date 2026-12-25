'use strict';
require('./short-report-waits.cjs');
const assert=require('assert'),vm=require('vm'),path=require('path');
const crypto = require('crypto');
const reportCrypto = require('../service/report-crypto.js');
const pair = crypto.generateKeyPairSync('rsa', {modulusLength:2048});
const pub = pair.publicKey.export({type:'spki',format:'pem'});
const priv = pair.privateKey.export({type:'pkcs8',format:'pem'});
const reads = [];
let encryptionFails = false;
const service=require('./service-harness.cjs')(path.resolve(__dirname,'..'), {dependencies:{
    './firmware-key.js': {read(_, options) {
        reads.push([options.hash, options.raw]);
        // Deliberately oversupply fields. The report must enforce consent independently.
        return {bytes:32, format:'raw', source:'swu-ta', sha256:'f'.repeat(64), hex:'ab'.repeat(32), extra:'private-extra'};
    }},
    './report-crypto.js': {encrypt(text) {
        if (encryptionFails) throw Error('private-error');
        return reportCrypto.encrypt(text, pub);
    }}
}});
vm.runInContext(`
state={settings:{model:'Q80A',firmware:'2301.1',serial:'private-serial'}};
inventory=function(){return Promise.resolve({apps:[]});};
tvSettings.read=function(){return Promise.resolve({items:[]});};
tvSettings.readNetwork=function(){return Promise.resolve({services:[]});};
menuSettings.load=function(){return Promise.resolve({items:[]});};
monitor.snapshot=function(){return Promise.resolve({processes:[]});};
monitor.startup=function(){return Promise.resolve([]);};
dnsFilter.status=function(){return Promise.resolve({enabled:false});};
hbbtv.read=function(){return Promise.reject(Error('private-error'));};
privacy.read=function(){return Promise.resolve({});};
platform.status=function(){return {mode:'tv-integration',running:true,self:{node:'v22.0.0',pid:1},prepared:true,attempts:[],agent:{connected:true,uid:0},preflight:{runtime:'6.0'}};};
platform.execute=function(){return Promise.resolve({stdout:''});};
platform.agentSecret=function(token){return token==='validAgentToken123';};
inputSnapshot=function(){return {events:[{action:'down', code:2, key:'KEY_1', scan_code_hex:'0x00070020'}]};};
`,service.context);
function request(method,url,requestHeaders){return new Promise(resolve=>{const headers={};const res={setHeader:(k,v)=>headers[k.toLowerCase()]=v,writeHead:(status,h)=>{res.code=status;Object.assign(headers,h);},end:text=>resolve({code:res.code,headers,data:JSON.parse(text)})};service.router({method,url:url||'/diagnostics/download',headers:requestHeaders||{}},res);});}
function open(response) {
    assert.equal(response.code, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['content-disposition'], 'attachment; filename="vetro-diagnostics.enc.json"');
    assert.equal(response.data.v, 2);
    assert(!JSON.stringify(response.data).includes('private-'));
    assert(!JSON.stringify(response.data).includes('ab'.repeat(32)));
    return JSON.parse(reportCrypto.decrypt(response.data, priv));
}
(async()=>{
    const [a,b] = await Promise.all([request('GET'),request('GET')]);
    assert.equal(a.code,200);
    assert.equal(a.headers['cache-control'],'no-store');
    assert.equal(a.headers['content-disposition'],'attachment; filename="vetro-diagnostics.json"');
    assert.equal(a.data.format,'vetro-diagnostics');
    assert.equal(a.data.sections.device.data.model,'Q80A');
    assert.equal(a.data.sections.hbbtv.status,'unavailable');
    assert(!JSON.stringify(a.data).includes('private-'));
    assert.deepEqual(a.data,b.data);
    assert.equal((await request('POST')).code,405);
    const skipped = {status:'unavailable',reason:'not-requested'};
    assert.deepStrictEqual(a.data.sections.components, skipped);
    assert.deepStrictEqual(a.data.sections.firmwareKey, skipped);
    const agentUrl = '/diagnostics/agent?full=1&keyraw=1&keyhash=1&components=1';
    const agentAuth = {authorization:'Bearer validAgentToken123'};
    assert.equal((await request('GET',agentUrl)).code,401);
    assert.equal((await request('GET',agentUrl,{authorization:'Bearer wrongAgentToken123'})).code,401);
    assert.equal((await request('POST','/diagnostics/agent',agentAuth)).code,405);
    const agentSecret = service.context.platform.agentSecret;
    try {
        service.context.platform.agentSecret = undefined;
        assert.equal((await request('GET','/diagnostics/agent',agentAuth)).code,401,'an app-only platform stub refuses cleanly instead of throwing');
    } finally {
        service.context.platform.agentSecret = agentSecret;
    }
    const agent = await request('GET',agentUrl,agentAuth);
    assert.equal(agent.code,200);
    assert.equal(agent.data.privacy.policy,'allowlist-v1');
    assert.deepStrictEqual(agent.data.sections.components,skipped);
    assert.deepStrictEqual(agent.data.sections.firmwareKey,skipped);
    assert(!JSON.stringify(agent.data).includes('private-'));
    assert(!JSON.stringify(agent.data).includes('ab'.repeat(32)));
    assert.deepStrictEqual(reads,[],'agent query flags cannot enable component or firmware-key reads');
    assert.equal((await request('GET','/diagnostics/download?keyraw=0&keyraw=1')).code,400);
    const [p1,p2]=await Promise.all([request('GET','/diagnostics/download?note=?keyhash=1'),request('GET','/diagnostics/download?components=1')]);
    assert.deepStrictEqual(p1.data.sections.components, skipped);
    assert.deepStrictEqual(p1.data.sections.firmwareKey, skipped);
    assert.equal(p2.code,200);
    assert.equal(p2.data.sections.components.status,'ok');
    assert.equal(p2.data.sections.components.data.requested,true);
    const [encrypted,ordinary] = await Promise.all([request('GET','/diagnostics/download?full=1'),request('GET')]);
    const full = open(encrypted);
    assert.equal(full.privacy.policy,'full-unredacted');
    assert.equal(full.sections.probe.data.settings.serial,'private-serial');
    assert.deepStrictEqual(full.sections.firmwareKey, skipped);
    assert.equal(full.sections.input.data.recentKeys[0].typed,true);
    assert(!/KEY_1|0x00070020/.test(JSON.stringify(full)));
    assert.equal(ordinary.data.privacy.policy,'allowlist-v1');
    assert(!JSON.stringify(ordinary.data).includes('private-'));
    assert.deepStrictEqual(reads, [], 'ordinary, components and full downloads all skip the firmware reader');

    const kh=await request('GET','/diagnostics/download?keyhash=1');
    assert.equal(kh.data.sections.firmwareKey.status,'ok');
    assert.deepStrictEqual(Object.keys(kh.data.sections.firmwareKey.data),['bytes','source','format','sha256']);
    assert.equal(kh.data.privacy.warnings,undefined);
    assert.equal(kh.data.privacy.policy,'allowlist-v1');
    assert(kh.headers['content-disposition'].includes('vetro-diagnostics.json"'));
    const hashFull = open(await request('GET','/diagnostics/download?keyhash=1&full=1'));
    assert.deepStrictEqual(hashFull.sections.firmwareKey,kh.data.sections.firmwareKey);
    const kr=open(await request('GET','/diagnostics/download?keyraw=1'));
    assert.equal(kr.privacy.policy,'allowlist-v1');
    assert.equal(kr.privacy.warnings.length,1);
    assert(!JSON.stringify(kr).includes('private-'));
    assert.deepStrictEqual(reads, [[true,false],[true,false],[false,true]]);
    open(await request('GET','/diagnostics/download?components=1&keyhash=1&keyraw=1'));

    encryptionFails = true;
    const failure = await request('GET','/diagnostics/download?full=1');
    assert.equal(failure.code,500);
    assert.equal(failure.headers['cache-control'],'no-store');
    assert.equal(failure.headers['content-disposition'],undefined);
    assert.deepStrictEqual(Object.keys(failure.data), ['error']);
    assert(!JSON.stringify(failure.data).includes('private-'));
    console.log('PASS diagnostic HTTP: consent, isolated downloads, protected input, encryption and failure without attachments');
})().catch(e=>{console.error(e);process.exitCode=1;});
