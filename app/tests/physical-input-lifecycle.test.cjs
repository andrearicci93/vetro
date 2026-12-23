'use strict';
const assert=require('assert').strict,fs=require('fs'),path=require('path'),vm=require('vm'),crypto=require('crypto');
const {EventEmitter}=require('events');
const source=fs.readFileSync(path.join(__dirname,'../service/physical-input.js'),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const b64=value=>Buffer.from(value).toString('base64');
// What /bin/sh received from a root agent before 0.7.6 (#423; SamsungTvRootAgent.cs Execute now passes the command as its own
// argument): `sh -c` + QuoteArgument(command), which doubled each backslash and escaped each double quote, then .NET's argument
// parser, which turns backslashes into fewer only before a double quote. The launch is kept the same under both agents.
function throughAgent(command){
    const quoted=command.replace(/\\/g,'\\\\').replace(/"/g,'\\"');
    let out='',i=0;
    while(i<quoted.length){
        if(quoted[i]!=='\\'){out+=quoted[i++];continue;}
        let n=0;while(quoted[i]==='\\'){n++;i++;}
        if(quoted[i]==='"'){out+='\\'.repeat(n>>1);if(n&1){out+='"';i++;}}
        else out+='\\'.repeat(n);
    }
    return out;
}

function fixture(options={}){
    const servers=[],commands=[],events=[],timers=[],queued=[];
    class Socket extends EventEmitter{
        constructor(){super();this.destroyed=false;this.writes=[];}
        write(value){this.writes.push(value);}
        destroy(){this.destroyed=true;}
    }
    class Server extends EventEmitter{
        constructor(callback){super();this.callback=callback;this.closed=false;this.port=41000+servers.length;}
        listen(port,host,callback){this.listening=callback;}
        close(){this.closed=true;}
        address(){return this.closed?null:{port:this.port};}
        accept(socket){this.callback(socket);}
    }
    const fakeNet={createServer(callback){const server=new Server(callback);servers.push(server);return server;}};
    const context={module:{exports:{}},Buffer,__dirname:path.join(__dirname,'../service'),
        require(name){return name==='net'?fakeNet:name.indexOf('./')===0?require(path.join(__dirname,'../service',name)):require(name);},
        setTimeout(callback){const timer={callback,cleared:false};timers.push(timer);return timer;},
        clearTimeout(timer){if(timer)timer.cleared=true;}};
    vm.runInNewContext(source,context);
    const bridge=new context.module.exports.Bridge((command,timeout,guard)=>{
        if(command.indexOf('cat /proc/bus/input/devices')===0)return Promise.resolve({exit_code:0,stdout:'N: Name="Smart Control"\nH: Handlers=event4\n'});
        if(options.deferLaunch)return new Promise((resolve,reject)=>{
            queued.push(()=>{
                if(!guard || !guard())return reject(Error('dispatch cancelled'));
                commands.push(command);resolve({exit_code:0});
            });
        });
        commands.push(command);return Promise.resolve({exit_code:0});
    },event=>events.push(event));
    function peer(server){
        const command=commands.find(value=>value.includes("'127.0.0.1' '"+server.port+"'"));
        assert.ok(command,'helper launch uses the owning listener');
        const secret=Buffer.from(/printf %s '([^']+)'/.exec(command)[1],'base64');
        const socket=new Socket();server.accept(socket);
        const nonce=Buffer.from(socket.writes[0].trim().split('\t')[1],'hex');
        const frame=payload=>payload+'\t'+crypto.createHmac('sha256',secret).update(nonce).update(Buffer.from([0])).update(payload).digest('hex')+'\n';
        return {socket,frame,auth(){socket.emit('data',Buffer.from(frame(['AUTH','123','0','0',b64('Smart Control'),b64('/dev/input/event4'),b64('evdev'),b64('TV'),'filter'].join('\t'))));},
            event(sequence){return frame('EVENT\t'+sequence+'\t'+b64(JSON.stringify({type:1,code:63,sequence,device:'Smart Control',node:'/dev/input/event4',action:'down',decision:'blocked'})));}};
    }
    return {bridge,servers,commands,events,timers,queued,Socket,peer};
}

(async()=>{
    // A stop can run before queued listening/connection notifications arrive.
    // Neither notification may resurrect a listener, retain a socket or spawn
    // a helper for the cancelled attempt.
    {
        const f=fixture(),pending=f.bridge.start('Smart Control','filter',['63']);
        const rejected=assert.rejects(pending,/cancelled/);
        await flush();const first=f.servers[0];f.bridge.stop();await rejected;
        first.closed=false; // A pending bind finishes after the earlier close.
        assert.doesNotThrow(()=>first.listening());assert.equal(first.closed,true);assert.equal(f.commands.length,0);
        const late=new f.Socket();first.accept(late);
        assert.equal(late.destroyed,true);assert.equal(late.writes.length,0);
        assert.equal(f.bridge.socket,null);assert.equal(f.bridge.server,null);
        assert.equal(f.bridge.status().policy.mode,'off');
    }
    // The root command queue may be blocked after listen succeeds. Cancelling
    // before dispatch must prevent the native helper from being launched.
    {
        const f=fixture({deferLaunch:true}),pending=f.bridge.start('Smart Control','filter',['63']);
        const rejected=assert.rejects(pending,/cancelled/);
        await flush();f.servers[0].listening();assert.equal(f.queued.length,1);
        f.bridge.stop();await rejected;f.queued[0]();await flush();
        assert.equal(f.commands.length,0);assert.equal(f.bridge.status().policy.mode,'off');
    }
    // Socket data already queued when stop destroyed it must not authenticate
    // the replacement attempt or emit actions into its session.
    {
        const f=fixture(),oldPending=f.bridge.start('Smart Control','filter',['63']);
        const rejected=assert.rejects(oldPending,/cancelled/);
        await flush();const oldServer=f.servers[0];oldServer.listening();const old=f.peer(oldServer);
        f.bridge.stop();await rejected;
        const pending=f.bridge.start('Smart Control','filter',['63']);await flush();
        const server=f.servers[1];server.listening();const current=f.peer(server);
        oldServer.listening();assert.equal(oldServer.closed,true);assert.equal(server.closed,false);
        old.auth();assert.equal(f.bridge.status().policy.connected,false);
        assert.equal(f.bridge.socket,current.socket);assert.equal(current.socket.destroyed,false);
        current.auth();await pending;assert.equal(f.bridge.status().policy.connected,true);
        old.socket.emit('data',Buffer.from(old.event(1)));
        old.socket.emit('close');old.socket.emit('error',Error('late socket error'));
        f.timers[0].callback();
        assert.equal(f.bridge.status().policy.connected,true);assert.equal(f.events.length,0);
        current.socket.emit('data',Buffer.from(current.event(1)));
        assert.equal(f.events.length,1);assert.equal(f.events[0].sequence,1);
        assert.equal(server.closed,false);f.bridge.stop();
        assert.equal(current.socket.destroyed,true);assert.equal(server.closed,true);
    }
    // Event handlers may synchronously stop a bridge. A second frame already
    // in the same data chunk must not dispatch after cancellation.
    {
        const f=fixture(),pending=f.bridge.start('Smart Control','filter',['63']);await flush();
        const server=f.servers[0];server.listening();const current=f.peer(server);current.auth();await pending;
        f.bridge.onEvent=event=>{f.events.push(event);f.bridge.stop();};
        current.socket.emit('data',Buffer.from(current.event(1)+current.event(2)));
        assert.equal(f.events.length,1);assert.equal(f.bridge.status().policy.mode,'off');
    }
    // One helper per remote (main.js fillFilter): a filter start ends a stale filter helper on its own node only, and leaves the
    // helpers of other remotes and listen-only helpers alone. The command goes through the root agent, which before 0.7.6 doubled every
    // backslash (throughAgent): on the Q80A (2026-12-09) a `\ evdev` in the pattern made every helper start a syntax error. So the launch must
    // reach the shell unchanged, and the pattern is tried on real /proc/<pid>/cmdline contents (NUL-separated) read as the loop reads them.
    {
        const f=fixture(),pending=f.bridge.start('Smart Control','filter',['63']);await flush();
        f.servers[0].listening();await flush();
        const command=f.commands.find(c=>c.includes('kill -9'));
        assert.ok(command,'a filter start ends stale helpers');
        assert.equal(throughAgent(command),command,'the root agent passes the helper launch on unchanged (no backslash)');
        const cp=require('child_process'),os=require('os');
        cp.execFileSync('sh',['-n','-c',throughAgent(command)]);
        const pattern=/case "[^"]*" in (.*?)\) kill -9/.exec(throughAgent(command))[1];
        const read=/case "(\$\(cat \$d\/cmdline[^"]*)" in/.exec(throughAgent(command));
        assert.ok(read,'the loop reads each process with cat, which needs no NUL translation');
        const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-stale-'));
        const hit=args=>{
            const file=path.join(dir,'cmdline');fs.writeFileSync(file,Buffer.from(args.join('\0')+'\0'));
            return cp.execFileSync('sh',['-c','d=$1; { case "'+read[1].replace('$d/cmdline','$d')+'" in '+pattern+') echo kill;; *) echo keep;; esac; } 2>/dev/null','sh',file]).toString().trim();
        };
        const dll=['/usr/bin/dotnet','/opt/x/payload/SamsungTvRemoteInputAgent.dll','127.0.0.1','4000','/tmp/t'];
        assert.equal(hit(dll.concat('Smart Control@/dev/input/event4','evdev','TV','filter','63')),'kill','same node');
        assert.equal(hit(dll.concat('wt61p807 rc device@/dev/input/event1','evdev','TV','filter','63')),'keep','another remote');
        assert.equal(hit(dll.concat('Smart Control@/dev/input/event41','evdev','TV','filter','63')),'keep','a node that only starts the same');
        assert.equal(hit(dll.concat('Smart Control 2016@/dev/input/event40','evdev','TV','filter','63')),'keep','a node with a 0 in it');
        assert.equal(hit(dll.concat('Smart Control@/dev/input/event4','evdev','TV','observe','')),'keep','a listen-only helper');
        fs.rmSync(dir,{recursive:true,force:true});
        f.bridge.stop();await pending.catch(()=>{});
    }
    // event1's start must not end event10's helper, and event10's start must end its own: with `tr '\0' ' '` doubled by an agent before 0.7.6, the
    // digit 0 turned into a space and event10's helper looked like event1's.
    {
        const f=fixture(),pending=f.bridge.start('Smart Control','filter',['63']);await flush();
        f.servers[0].listening();await flush();
        const command=throughAgent(f.commands.find(c=>c.includes('kill -9')));
        f.bridge.stop();await pending.catch(()=>{});
        const cp=require('child_process'),os=require('os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'vetro-stale-'));
        const loop=/^\{ for d in \/proc\/\[0-9\]\*; do (.*?); done; \} 2>\/dev\/null; /.exec(command);
        assert.ok(loop,'the stale loop leads the launch');
        // The same loop body over a fake /proc with one helper on event10: `kill -9` is replaced by an echo of the pid.
        fs.mkdirSync(path.join(dir,'4242'));
        fs.writeFileSync(path.join(dir,'4242','cmdline'),Buffer.from(['/usr/bin/dotnet','/opt/x/payload/SamsungTvRemoteInputAgent.dll','127.0.0.1','4000','/tmp/t','Smart Control@/dev/input/event10','evdev','TV','filter','63',''].join('\0')));
        const run=node=>cp.execFileSync('sh',['-c','{ for d in '+dir+'/[0-9]*; do '+loop[1].replace(/@\/dev\/input\/event4evdev/,'@/dev/input/'+node+'evdev').replace(/\$\{d#\/proc\/\}/,'${d##*/}').replace('kill -9','echo')+'; done; } 2>/dev/null']).toString().trim();
        assert.equal(run('event1'),'','starting event1 leaves event10\'s helper');
        assert.equal(run('event10'),'4242','starting event10 ends its own stale helper');
        fs.rmSync(dir,{recursive:true,force:true});
    }
    console.log('PASS physical input lifecycle: cancelled listeners and peers cannot launch, authenticate or dispatch into a replacement session');
})().catch(error=>{console.error(error);process.exitCode=1;});
