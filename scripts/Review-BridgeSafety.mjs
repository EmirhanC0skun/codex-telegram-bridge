// Local operator only. No Telegram command invokes this tool.
import {readFileSync,existsSync,lstatSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {parseConfig} from '../dist/config.js';
import {StateStore,InstanceLease} from '../dist/store.js';
import {ProjectCatalog} from '../dist/catalog.js';
import {StdioRpc,codexLaunch} from '../dist/rpc.js';
import {runPowerShell} from '../dist/secrets.js';
import {OutputFilter} from '../dist/security.js';
import {clearExecutionQuarantine} from '../dist/maintenance.js';
let lease,store,rpc;
try{
  const args=process.argv.slice(2),check=args.length===1&&args[0]==='--check';
  if(!check&&(args.length!==3||args[0]!=='--clear'||args[1]!=='--confirm-job'||!/^[a-f0-9-]{36}$/.test(args[2])))throw Error('usage');
  const data=path.join(process.env.LOCALAPPDATA,'CodexTelegramBridge/private');
  await runPowerShell(fileURLToPath(new URL('./Assert-PrivateDirectory.ps1',import.meta.url)),['-Directory',data]);
  const file=path.join(data,'state.sqlite');if(!existsSync(file)||lstatSync(file).isSymbolicLink())throw Error('unsafe_state');
  if(check){const db=new DatabaseSync(file,{readOnly:true});try{const row=db.prepare("SELECT value FROM meta WHERE key='safety:execution-quarantine'").get(),q=row?JSON.parse(row.value):undefined;console.log(JSON.stringify({quarantined:!!q,...(q?{jobId:q.jobId,reason:'uncertain-full-access'}:{})}));}finally{db.close();}}
  else{
    lease=new InstanceLease(path.join(data,'instance.sqlite'));store=new StateStore(file);
    const q=JSON.parse(store.value('safety:execution-quarantine')??'null'),job=q&&store.job(q.jobId);
    if(!job||job.id!==args[2]||!job.turnId)throw Error('no_proven_turn');
    const configPath=path.join(data,'config.local.json');if(lstatSync(configPath).isSymbolicLink())throw Error('unsafe_config');
    const config=parseConfig(JSON.parse(readFileSync(configPath,'utf8').replace(/^\uFEFF/,'')));
    rpc=new StdioRpc(codexLaunch(config.codexExecutable,config.projects[0].root,process.env));await rpc.start();await new ProjectCatalog(config.projects).read(rpc,job.threadId);
    const response=await rpc.request('thread/turns/list',{threadId:job.threadId,limit:100,sortDirection:'desc',itemsView:'summary'}),turn=response.data?.find(t=>t.id===job.turnId);
    if(!turn)throw Error('no_proven_turn');
    clearExecutionQuarantine(store,job.id,{threadId:job.threadId,turnId:turn.id,status:turn.status});
    if(turn.status==='completed'){
      const messages=(turn.items??[]).filter(i=>i.type==='agentMessage'&&i.phase!=='commentary'&&typeof i.text==='string'),finals=messages.filter(i=>i.phase==='final_answer'),answer=(finals.length?finals:messages).map(i=>i.text).join('\n\n');
      if(answer)store.put(`answer:${job.id}`,new OutputFilter([]).clean(`Görev tamamlandı.\n\n${answer}`));
    }
    console.log('native_terminal_turn_verified_quarantine_cleared_no_prompt_replayed');
  }
}catch{console.error('safety_review_refused; stop_bridge_and_verify_known_terminal_turn_before_clear');process.exitCode=1;}
finally{await rpc?.close();store?.close();lease?.close();}
