'use strict';
const assert=require('assert').strict,path=require('path'),EventEmitter=require('events');
// #6: restarting the TV is its own route, needs {"confirm": true}, the root agent and a quiet service; it never goes through /exec.
const fs=require('fs'),os=require('os');process.env.VETRO_AUTH_PATH=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'vetro-reboot-')),'auth.json');fs.writeFileSync(process.env.VETRO_AUTH_PATH+'.mode',JSON.stringify({enabled:true}));
let connected=false,commands=[],reply={exit_code:0,stdout:''};
const platform={start(){},status:()=>({mode:'tv-integration',agent:{connected}}),execute:async c=>{commands.push(c);return reply;}};
const h=require('./service-harness.cjs')(path.resolve(__dirname,'..'),{dependencies:{'./platform.js':platform},setInterval(){return {unref(){}};}});
function call(method,body,remote){return new Promise(resolve=>{const req=new EventEmitter();req.method=method;req.url='/reboot';req.headers={host:'127.0.0.1:8099'};req.socket={remoteAddress:remote||'127.0.0.1'};h.router(req,{writeHead(code){this.code=code;},end(text){resolve({code:this.code,body:JSON.parse(text)});}});if(body!==undefined){req.emit('data',Buffer.from(JSON.stringify(body)));req.emit('end');}});}
(async()=>{
 assert.equal((await call('POST',{confirm:true},'192.0.2.1')).code,401,'a browser that is not paired cannot restart the TV');assert.equal(commands.length,0);
 assert.equal((await call('GET')).code,404,'a GET finds nothing: only POST');
 assert.equal((await call('POST',{})).code,400,'no confirmation');assert.equal((await call('POST',{confirm:'true'})).code,400,'a string is not a confirmation');
 assert.equal((await call('POST',{confirm:true})).code,503,'no root agent');assert.equal(commands.length,0);
 connected=true;
 h.context.debloatBusy=true;assert.equal((await call('POST',{confirm:true})).code,409,'not while an app change is running');h.context.debloatBusy=false;assert.equal(commands.length,0);
 const ok=await call('POST',{confirm:true});assert.equal(ok.code,200);assert.equal(ok.body.restarting,true);
 assert.equal(commands.length,1);assert.match(commands[0],/^setsid sh -c "sleep 2; sync; \$\{VETRO_SYSTEMCTL:-systemctl\} reboot \|\| dbus-send --system [^|"]*deviced\.power\.Reboot string: \|\| reboot" <\/dev\/null >\/dev\/null 2>&1 &$/,'detached, delayed, the firmware\'s own restart, then deviced\'s');
 reply={exit_code:1,stdout:'',stderr:'nope'};assert.equal((await call('POST',{confirm:true})).code,503,'a refused command is reported');
 console.log('PASS Restart the TV API: auth, confirmation, root agent, busy lock and the detached command');
})().catch(e=>{console.error(e);process.exitCode=1;});
