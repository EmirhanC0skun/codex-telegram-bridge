import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { projectDir, temporary } from './helpers.ts';

test('CLI config check is offline and default live gate refuses before secret or Codex access', t => {
  const folder = temporary(t), file = path.join(folder, 'config.json');
  writeFileSync(file, JSON.stringify({ version: 1, liveEnabled: false, mode: 'observe', allowedUserIds: ['12345'], allowedChatIds: ['12345'], projects: [{ id: 'demo', root: folder }], codexExecutable: 'C:\\does-not-exist\\codex.exe' }));
  const run = (arg: string) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(projectDir, 'src/cli.ts'), arg, '--config', file], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  const check = run('--check');
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /config_valid/);
  const live = run('--live');
  assert.equal(live.status, 4);
  assert.match(live.stderr, /live_disabled/);
  assert.doesNotMatch(live.stderr, /ENOENT|auth\.json|does-not-exist|stack/);
});

test('default config cannot evade its runtime lease through another data directory or a path alias', {skip:process.platform!=='win32'},t=>{
  const appData=temporary(t), data=path.join(appData,'CodexTelegramBridge/private'), other=temporary(t), aliases=temporary(t);
  mkdirSync(data,{recursive:true});
  const file=path.join(data,'config.local.json');
  writeFileSync(file,JSON.stringify({version:1,liveEnabled:true,mode:'observe',allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'demo',root:other}],codexExecutable:'C:\\does-not-exist\\codex.exe'}));
  const alias=path.join(aliases,'app-data');symlinkSync(appData,alias,'junction');
  for(const config of [file,path.join(alias,'CodexTelegramBridge/private/config.local.json')]) {
    const result=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',path.join(projectDir,'src/cli.ts'),'--live','--config',config,'--data-dir',other],{encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:appData}});
    assert.equal(result.status,4);assert.match(result.stderr,/config_data_mismatch/);
  }
});
