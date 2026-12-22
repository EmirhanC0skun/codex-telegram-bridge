import {setTimeout as delay} from 'node:timers/promises';
import {reconnectDelay} from './runtime.ts';
import type {Waiter} from './telegram.ts';
export interface SupervisedBackend {
  active():boolean;stopRequested():boolean;
  start():Promise<{code:number|null;uptimeMs:number}>;
}
export async function runSupervisor(backend:SupervisedBackend,signal:AbortSignal,wait:Waiter=async(ms,s)=>{await delay(ms,undefined,{signal:s});}):Promise<'stopped'|'blocked'> {
  let crashes=0;
  while(!signal.aborted&&!backend.stopRequested()){
    if(backend.active()){try{await wait(1000,signal);}catch{if(signal.aborted)return'stopped';throw new Error('supervisor_wait_failed');}continue;}
    const result=await backend.start();
    if(signal.aborted||backend.stopRequested())return'stopped';
    if(result.code===4)return'blocked';
    if(result.uptimeMs>=60_000)crashes=0;
    try{await wait(result.code===3?1000:reconnectDelay(crashes++),signal);}catch{if(signal.aborted)return'stopped';throw new Error('supervisor_wait_failed');}
  }
  return'stopped';
}
