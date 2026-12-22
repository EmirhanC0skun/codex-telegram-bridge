import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {StdioRpc,RpcError} from '../src/rpc.ts';
import {projectDir} from './helpers.ts';
test('stage14c unsuccessful owned-child termination cannot leave close pending indefinitely',async t=>{
 const rpc=new StdioRpc({command:process.execPath,args:[path.join(projectDir,'tests/fixtures/held-stdio-server.mjs')],options:{cwd:projectDir}});
 await rpc.start();const child=(rpc as any).child,kill=child.kill.bind(child);child.kill=()=>false;
 t.after(async()=>{child.kill=kill;kill();await rpc.close();});
 // Simulate only the OS refusal boundary, not the close implementation.
 const outcome=await Promise.race([rpc.close().then(()=>false,(e:unknown)=>e instanceof RpcError&&e.code==='timeout'),new Promise(resolve=>setTimeout(()=>resolve('still-waiting'),5000))]);
 assert.equal(outcome,true);assert.equal(rpc.isConnected(),false);
});
