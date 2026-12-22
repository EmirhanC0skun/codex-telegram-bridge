import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { temporary } from './helpers.ts';
import { planProjectAddition } from '../src/project-admin.ts';
import type { BridgeConfig } from '../src/config.ts';
import { readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { projectDir } from './helpers.ts';
import { InstanceLease } from '../src/store.ts';

test('project addition is a local plan and disables execution until separate sandbox validation', t => {
  const root=temporary(t), candidate=temporary(t);
  const config: BridgeConfig={version:1,liveEnabled:true,mode:'read-only',allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'old',root}],codexExecutable:'C:\\Tools\\codex.exe',enableFullAccess:true};
  const planned=planProjectAddition(config,'new',candidate);
  assert.equal(config.projects.length,1);
  assert.equal(planned.projects.length,2);
  assert.equal(planned.projects.at(-1)?.maxPermission,'read-only');
  assert.equal(planned.executionEnabled,false); assert.equal(planned.mode,'observe'); assert.equal(planned.enableFullAccess,false);
  assert.throws(()=>planProjectAddition(config,'new',root),/overlapping_project/);
  assert.throws(()=>planProjectAddition(config,'old',candidate));
  assert.throws(()=>planProjectAddition(config,'protected',candidate,[candidate]),/protected_project/);
  assert.throws(()=>planProjectAddition(config,'parent',path.dirname(root)),/overlapping_project/);
});

test('local admission CLI previews, requires confirmation and refuses a running instance', {skip:process.platform!=='win32'}, t=>{
  const appData=temporary(t), directory=path.join(appData,'CodexTelegramBridge/private'), oldRoot=temporary(t), candidate=temporary(t), another=temporary(t);
  const provision=spawnSync('powershell.exe',['-NoProfile','-File',path.join(projectDir,'scripts/Initialize-PrivateDirectory.ps1'),'-Directory',directory],{encoding:'utf8',windowsHide:true});
  assert.equal(provision.status,0,provision.stderr);
  const configPath=path.join(directory,'config.local.json');
  const config:BridgeConfig={version:1,liveEnabled:false,mode:'read-only',allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'old',root:oldRoot}],codexExecutable:'C:\\Tools\\codex.exe',enableFullAccess:true};
  writeFileSync(configPath,JSON.stringify(config));
  const cli=(id:string,root:string,...extra:string[])=>spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',path.join(projectDir,'scripts/Add-BridgeProject.mjs'),'--config',configPath,'--id',id,'--root',root,...extra],{encoding:'utf8',windowsHide:true,timeout:10000,env:{...process.env,LOCALAPPDATA:appData}});
  const preview=cli('new',candidate);assert.equal(preview.status,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).action,'plan-only');
  assert.deepEqual(JSON.parse(readFileSync(configPath,'utf8')),config);
  assert.equal(cli('new',candidate,'--apply','--confirm-project','wrong').status,1);
  assert.equal(cli('new',candidate,'--apply','--confirm-project','new').status,0);
  const planned=JSON.parse(readFileSync(configPath,'utf8'));assert.equal(planned.executionEnabled,false);assert.equal(planned.projects.length,2);
  const lease=new InstanceLease(path.join(directory,'instance.sqlite'));
  try{assert.equal(cli('another',another,'--apply','--confirm-project','another').status,1);}finally{lease.close();}
  assert.deepEqual(JSON.parse(readFileSync(configPath,'utf8')),planned);
  const wrongContract=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',path.join(projectDir,'scripts/Add-BridgeProject.mjs'),'--config',configPath,'--id','another','--root',another],{encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:temporary(t)}});
  assert.equal(wrongContract.status,1);
});

test('project admission protects canonical junction targets and missing children of aliases', {skip:process.platform!=='win32'}, t=>{
  const root=temporary(t), candidate=temporary(t), links=temporary(t), alias=path.join(links,'alias');
  symlinkSync(candidate,alias,'junction');
  const config:BridgeConfig={version:1,liveEnabled:false,mode:'observe',allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'old',root}],codexExecutable:'C:\\Tools\\codex.exe'};
  assert.throws(()=>planProjectAddition(config,'sensitive',candidate,[alias]),/protected_project/);
  assert.throws(()=>planProjectAddition(config,'sensitive',candidate,[path.join(alias,'not-created-yet')]),/protected_project/);
});
