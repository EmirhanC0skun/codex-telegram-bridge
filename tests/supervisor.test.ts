import test from 'node:test';import assert from 'node:assert/strict';
import {runSupervisor} from '../src/supervisor.ts';
test('supervisor monitors an existing instance then restarts crashes with bounded backoff',async()=>{
  const stop=new AbortController(),waits:number[]=[];let active=0,spawns=0;
  const result=await runSupervisor({active:()=>active++===0,stopRequested:()=>false,async start(){spawns++;if(spawns===3){stop.abort();return {code:0,uptimeMs:1000};}return{code:1,uptimeMs:1000};}},stop.signal,async ms=>{waits.push(ms);});
  assert.equal(result,'stopped');assert.equal(spawns,3);assert.equal(waits[0],1000);assert.ok(waits[2]!>=waits[1]!);assert.ok(waits.every(n=>n<=30250));
});
test('deliberate stop and fatal configuration failure never restart',async()=>{
  let stopped=false,spawns=0;
  const result=await runSupervisor({active:()=>false,stopRequested:()=>stopped,async start(){spawns++;stopped=true;return{code:1,uptimeMs:1};}},new AbortController().signal,async()=>{});
  assert.equal(result,'stopped');assert.equal(spawns,1);
  const fatal=await runSupervisor({active:()=>false,stopRequested:()=>false,async start(){return{code:4,uptimeMs:1};}},new AbortController().signal,async()=>{throw Error('must not retry');});assert.equal(fatal,'blocked');
});
