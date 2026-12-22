import path from 'node:path';
import {readFileSync,writeFileSync,renameSync,existsSync,lstatSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {parseConfig} from './config.ts';
import {InstanceLease} from './store.ts';
import {RunControl} from './control.ts';
import {runPowerShell} from './secrets.ts';
import {childEnvironment} from './security.ts';
import {runSupervisor} from './supervisor.ts';

async function main():Promise<void>{
  if(process.platform!=='win32'||process.versions.node.split('.')[0]!=='24'||!process.env.LOCALAPPDATA)throw new Error('unsupported_runtime');
  const args=process.argv.slice(2);if(args.length!==4||args[0]!=='--config'||args[2]!=='--data-dir')throw new Error('usage');
  const configPath=path.resolve(args[1]!),data=path.resolve(args[3]!);parseConfig(JSON.parse(readFileSync(configPath,'utf8').replace(/^\uFEFF/,'')));
  await runPowerShell(fileURLToPath(new URL('../scripts/Assert-PrivateDirectory.ps1',import.meta.url)),['-Directory',data]);
  const lease=new InstanceLease(path.join(data,'supervisor.sqlite')),control=new RunControl(data,'supervisor'),bridgeControl=new RunControl(data),stop=new AbortController();
  const abort=()=>{bridgeControl.requestCurrentStop();stop.abort();};process.once('SIGINT',abort);process.once('SIGTERM',abort);
  const health=(state:string,code?:number|null)=>{
    const file=path.join(data,'supervisor-health.json');if(existsSync(file)&&lstatSync(file).isSymbolicLink())throw new Error('unsafe_state_path');
    const temp=path.join(data,`health-${randomUUID()}.tmp`);writeFileSync(temp,JSON.stringify({at:new Date().toISOString(),state,...(code!==undefined?{exitCode:code}:{})}),{flag:'wx'});renameSync(temp,file);
  };
  const watcher=setInterval(()=>{if(control.stopRequested())bridgeControl.requestCurrentStop();},250);
  try{
    control.publish('running');health('monitoring');
    const result=await runSupervisor({
      active(){try{const probe=new InstanceLease(path.join(data,'instance.sqlite'));probe.close();return false;}catch(e){if(e instanceof Error&&e.message==='instance_busy')return true;throw e;}},
      stopRequested:()=>control.stopRequested(),
      async start(){
        const started=Date.now();health('starting');
        const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning',fileURLToPath(new URL('./cli.js',import.meta.url)),'--live','--config',configPath,'--data-dir',data],{cwd:path.dirname(fileURLToPath(import.meta.url)),env:childEnvironment(process.env),shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
        child.stdout.resume();child.stderr.resume();
        const code=await new Promise<number|null>(resolve=>{child.once('error',()=>resolve(1));child.once('close',resolve);});
        health(code===4?'blocked':'child-exited',code);return{code,uptimeMs:Date.now()-started};
      }
    },stop.signal);
    health(result);
  }finally{clearInterval(watcher);control.markStopped();lease.close();process.off('SIGINT',abort);process.off('SIGTERM',abort);}
}
main().catch(error=>{const duplicate=error instanceof Error&&error.message==='instance_busy';process.stderr.write(duplicate?'supervisor_already_running\n':'supervisor_failed\n');process.exitCode=duplicate?0:1;});
