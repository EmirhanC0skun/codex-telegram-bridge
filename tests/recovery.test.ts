import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {Bridge} from '../src/bridge.ts';
import {StateStore} from '../src/store.ts';
import {ProjectCatalog} from '../src/catalog.ts';
import {OutputFilter,AuditLog} from '../src/security.ts';
import {temporary,until} from './helpers.ts';
const owner='12345:12345';
class ControlledWorker extends EventEmitter {
  connected=false;generation=0;autoComplete=true;interruptStatus='interrupted';
  turns:{id:string;status:string}[]=[];calls:{method:string;params?:any}[]=[];
  gate:Promise<void>|undefined;open:()=>void=()=>{};
  readonly root:string;
  constructor(root:string){super();this.root=root;}
  setApprovalHandler(){}isConnected(){return this.connected;}
  gateNextStart(){this.gate=new Promise<void>(r=>{this.open=r;});}
  async start(){this.generation++;this.calls.push({method:'start'});const gate=this.gate;this.gate=undefined;if(gate)await gate;this.connected=true;}
  async close(){this.calls.push({method:'close'});this.connected=false;for(const turn of this.turns)if(turn.status==='inProgress')turn.status='interrupted';this.emit('disconnected');}
  complete(status='completed'){const turn=this.turns.at(-1)!;turn.status=status;this.emit('notification',{method:'turn/completed',params:{threadId:'thread-race',turn:{...turn,items:[]}}});}
  crash(status:string){this.turns.at(-1)!.status=status;this.connected=false;this.emit('disconnected');}
  async request(method:string,p:any):Promise<any>{
    this.calls.push({method,params:p});const thread={id:'thread-race',cwd:this.root,status:{type:this.turns.at(-1)?.status==='inProgress'?'active':'idle'}};
    if(method==='thread/list')return{data:[thread],nextCursor:null};
    if(method==='thread/read')return{thread};
    if(method==='thread/unsubscribe')return{status:'unsubscribed'};
    if(method==='thread/resume')return{thread,approvalsReviewer:'user',approvalPolicy:'on-request',sandbox:{type:p.sandbox==='workspace-write'?'workspaceWrite':'readOnly',networkAccess:false,writableRoots:[]}};
    if(method==='thread/turns/list')return{data:[...this.turns].reverse().slice(0,p.limit).map(t=>({...t,items:[]})),nextCursor:null};
    if(method==='model/list')return{data:[{model:'test-model',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}],nextCursor:null};
    if(method==='turn/start'){
      const turn={id:'turn-'+(this.turns.length+1),status:'inProgress'};this.turns.push(turn);
      if(this.autoComplete)setImmediate(()=>{turn.status='completed';this.emit('notification',{method:'turn/completed',params:{threadId:'thread-race',turn:{...turn,items:[]}}});});
      return{turn:{...turn}};
    }
    if(method==='turn/interrupt'){this.complete(this.interruptStatus);return{};}
    throw Error('unexpected_fake_method:'+method);
  }
}
async function setup(t:TestContext){
  const root=temporary(t,async()=>{await bridge.stop();await rpc.close();store.close();}),messages:string[]=[],store=new StateStore(path.join(root,'state.sqlite')),rpc=new ControlledWorker(root);
  const config={version:1 as const,liveEnabled:false,mode:'read-only' as const,executionEnabled:true,enableWorkspaceWrite:true,allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'test',root,maxPermission:'full-access' as const}],codexExecutable:'C:\\fake\\codex.exe'};
  const bridge=new Bridge(config,store,rpc as any,new ProjectCatalog(config.projects),{async send(_chat,text){messages.push(text);return messages.length;}},new OutputFilter([]),new AuditLog(()=>{}));
  let sequence=0;const command=(text:string)=>bridge.handle({update_id:++sequence,message:{from:{id:12345},chat:{id:12345,type:'private'},text}});
  await rpc.start();await bridge.initialize();await command('/threads');await command('/use 1');
  return{root,bridge,store,rpc,messages,command,starts:()=>rpc.calls.filter(c=>c.method==='turn/start')};
}
test('Stage9B planned mode refresh plus concurrent recovery keeps the new workspace turn running exactly once',async t=>{
  const x=await setup(t);await x.command('/ask first');await until(()=>x.store.latest(owner)?.state==='completed');await x.bridge.flush();
  await x.command('/model test-model');await x.command('/reasoning high');await x.command('/permissions workspace-write');
  x.rpc.autoComplete=false;x.rpc.gateNextStart();await x.command('/ask workspace');await until(()=>x.rpc.generation===2&&!x.rpc.connected);
  const recoveries=[x.bridge.recoverConnection(),x.bridge.recoverConnection(),x.bridge.recoverConnection()];await new Promise(r=>setImmediate(r));x.rpc.open();await Promise.all(recoveries);
  assert.equal(x.rpc.generation,2,'recovery must not perform a third worker start');assert.equal(x.store.latest(owner)?.state,'running');assert.equal(x.rpc.turns.at(-1)?.status,'inProgress');assert.equal(x.starts().length,2);
  assert.equal(x.starts().at(-1)!.params.sandboxPolicy.type,'workspaceWrite');assert.equal(x.starts().at(-1)!.params.model,'test-model');assert.equal(x.starts().at(-1)!.params.effort,'high');
  await x.command('/status');await x.bridge.flush();assert.match(x.messages.join('\n'),/Aktif köprü görevi: var/);assert.match(x.messages.at(-1)!,/Mod: workspace-write/);
  x.rpc.complete();await until(()=>x.store.latest(owner)?.state==='completed');await x.command('/history 2');await x.bridge.flush();assert.doesNotMatch(x.messages.at(-1)!,/çalışan görevin/);
});
for(const state of ['completed','failed','interrupted'] as const)test(`persisted ${state} job clears only its matching stale active record and permits history/status/release`,async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask held');await until(()=>x.store.latest(owner)?.state==='running');
  const job=x.store.latest(owner)!;x.rpc.turns.at(-1)!.status=state;assert.equal(x.store.transition(job.id,state),true);
  await x.command('/status');await x.bridge.flush();assert.match(x.messages.join('\n'),/Aktif köprü görevi: yok/);
  await x.command('/where');await x.command('/history 1');await x.command('/release');await x.bridge.flush();assert.doesNotMatch(x.messages.join('\n'),/Geçmiş için çalışan görevin|Görev sürerken veya sonuç belirsizken bırakma/);assert.equal(x.store.selected(owner),'thread-race');
  x.rpc.autoComplete=true;await x.command('/ask after terminal');await until(()=>x.store.latest(owner)?.state==='completed');assert.equal(x.starts().length,2);
});
test('duplicate finish cleanup cannot clear a newer real active turn or resend a terminal notification',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask first');await until(()=>x.store.latest(owner)?.state==='running');
  const old=(x.bridge as any).active;x.rpc.complete('interrupted');await x.bridge.flush();const count=x.messages.length;
  (x.bridge as any).finish(old,'interrupted');(x.bridge as any).finish(old,'completed');await x.bridge.flush();assert.equal(x.messages.length,count);
  await x.command('/ask second');await until(()=>x.store.latest(owner)?.state==='running');const current=(x.bridge as any).active;
  (x.bridge as any).finish(old,'interrupted');assert.equal((x.bridge as any).active,current);assert.equal(x.store.latest(owner)?.state,'running');await x.bridge.recoverConnection();assert.equal(x.rpc.generation,1);assert.equal(x.starts().length,2);
});
test('cancelled native terminal aliases are normalized to interrupted and next task can run',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;x.rpc.interruptStatus='cancelled';await x.command('/ask cancel');await until(()=>x.store.latest(owner)?.state==='running');await x.command('/cancel');
  assert.equal(x.store.latest(owner)?.state,'interrupted');x.rpc.autoComplete=true;await x.command('/ask after cancel');await until(()=>x.store.latest(owner)?.state==='completed');assert.equal(x.starts().length,2);
});
test('unexpected crash reconciles a known terminal turn once under simultaneous recovery calls without replay',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask interrupted');await until(()=>x.store.latest(owner)?.state==='running');x.rpc.crash('interrupted');
  await Promise.all([x.bridge.recoverConnection(),x.bridge.recoverConnection(),x.bridge.recoverConnection()]);assert.equal(x.rpc.generation,2);assert.equal(x.store.latest(owner)?.state,'interrupted');assert.equal(x.starts().length,1);
  await x.command('/status');await x.command('/history 1');await x.bridge.flush();assert.doesNotMatch(x.messages.at(-1)!,/çalışan görevin/);
});
test('unknown native outcome remains uncertain across recovery and a duplicate ask never dispatches',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask once');await until(()=>x.store.latest(owner)?.state==='running');x.rpc.crash('inProgress');
  // Worker disappearance is known, but this fixture cannot prove the turn terminal.
  x.rpc.close=async()=>{x.rpc.connected=false;x.rpc.emit('disconnected');};
  await x.bridge.recoverConnection();assert.equal(x.store.latest(owner)?.state,'uncertain');await x.command('/ask must not run');assert.equal(x.starts().length,1);
});
test('native terminal reconciliation immediately clears the matching memory record without waiting for another command',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask held');await until(()=>x.store.latest(owner)?.state==='running');
  assert.equal(x.store.transition(x.store.latest(owner)!.id,'uncertain'),true);x.rpc.turns.at(-1)!.status='interrupted';
  await (x.bridge as any).reconcileJobs();assert.equal(x.store.latest(owner)?.state,'interrupted');assert.equal((x.bridge as any).active,undefined);
});
test('worker lifecycle guard refuses an idle refresh while a real turn is running',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask held');await until(()=>x.store.latest(owner)?.state==='running');
  await assert.rejects((x.bridge as any).refreshWorker(),/conflict/);assert.equal(x.rpc.generation,1);assert.equal(x.rpc.turns.at(-1)!.status,'inProgress');assert.equal(x.starts().length,1);
});
test('queued recovery revalidates a generation changed while waiting instead of refreshing the replacement worker',async t=>{
  const x=await setup(t);let release!:()=>void;(x.bridge as any).starting=new Promise<void>(r=>{release=r;});x.rpc.connected=false;(x.bridge as any).workerDead=true;
  const recovery=x.bridge.recoverConnection();await new Promise(r=>setImmediate(r));await (x.bridge as any).refreshWorker();release();await recovery;
  assert.equal(x.rpc.generation,2);assert.equal(x.starts().length,0);assert.equal(x.rpc.calls.filter(c=>c.method==='close').length,1);
});
test('terminal Full cleanup and a simultaneous refresh share one replacement worker',async t=>{
  const x=await setup(t);x.rpc.autoComplete=false;await x.command('/ask held');await until(()=>x.store.latest(owner)?.state==='running');
  const active=(x.bridge as any).active;active.mode='full-access';x.rpc.turns.at(-1)!.status='completed';x.store.transition(active.job.id,'completed');
  await (x.bridge as any).refreshWorker();await x.bridge.flush();assert.equal(x.rpc.generation,2);assert.equal(x.rpc.calls.filter(c=>c.method==='close').length,1);
});
