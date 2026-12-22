// Local-only admission. No Telegram command calls this script.
import { readFileSync, writeFileSync, renameSync, existsSync, unlinkSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { parseConfig } from '../dist/config.js';
import { planProjectAddition, defaultProtectedRoots } from '../dist/project-admin.js';
import { InstanceLease } from '../dist/store.js';
import { runPowerShell } from '../dist/secrets.js';

let lease, temporary;
try {
  const args=process.argv.slice(2), values=new Map(); let apply=false;
  for(let i=0;i<args.length;i++) {
    const key=args[i];
    if(key==='--apply'&&!apply) {apply=true;continue;}
    if(!['--config','--id','--root','--confirm-project'].includes(key)||values.has(key)||!args[i+1]||args[i+1].startsWith('--')) throw new Error();
    values.set(key,args[++i]);
  }
  // This admin supports the default installation contract only. A custom config
  // location does not identify the runtime's --data-dir and cannot prove idle.
  const defaultConfig=path.resolve(process.env.LOCALAPPDATA,'CodexTelegramBridge/private/config.local.json');
  const configPath=path.resolve(values.get('--config')??defaultConfig);
  if(configPath.toLowerCase()!==defaultConfig.toLowerCase())throw new Error();
  const directory=path.dirname(configPath);
  await runPowerShell(fileURLToPath(new URL('./Assert-PrivateDirectory.ps1',import.meta.url)),['-Directory',directory]);
  if(lstatSync(configPath).isSymbolicLink()) throw new Error();
  if(apply) lease=new InstanceLease(path.join(directory,'instance.sqlite'));
  const original=readFileSync(configPath,'utf8');
  const config=parseConfig(JSON.parse(original.replace(/^\uFEFF/,'')));
  const id=values.get('--id'), root=values.get('--root');
  if(!id||!root) throw new Error();
  const planned=planProjectAddition(config,id,root,[...defaultProtectedRoots(),directory]);
  if(!apply) {console.log(JSON.stringify({action:'plan-only',project:planned.projects.at(-1),warning:'Confirm the project is not confidential. Applying disables all model execution until sandbox validation.'}));}
  else {
    if(values.get('--confirm-project')!==id) throw new Error();
    const state=path.join(directory,'state.sqlite');
    if(existsSync(state)) {const db=new DatabaseSync(state,{readOnly:true});try {if(db.prepare("SELECT count(*) n FROM jobs WHERE state IN ('preparing','starting','running','uncertain')").get().n) throw new Error();}finally {db.close();}}
    const suffix=randomUUID();
    if(readFileSync(configPath,'utf8')!==original)throw new Error();
    writeFileSync(path.join(directory,`projects-before-${suffix}.json`),original,{flag:'wx'});
    temporary=path.join(directory,`projects-${suffix}.tmp`);
    writeFileSync(temporary,JSON.stringify(planned,null,2),{flag:'wx'});
    renameSync(temporary,configPath);temporary=undefined;
    console.log('project_added_execution_disabled_until_local_sandbox_validation');
  }
} catch {console.error('project_admission_refused_no_secret_output');process.exitCode=1;}
finally {if(temporary&&existsSync(temporary))unlinkSync(temporary);lease?.close();}
