import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectDir, temporary } from './helpers.ts';
import { DatabaseSync } from 'node:sqlite';

test('stage15 backup restores an isolated consistent SQLite copy and rejects tampered packages', {skip:process.platform!=='win32'},t=>{
  const root=temporary(t),data=path.join(root,'private'),snapshot=path.join(root,'snapshot'),copy=path.join(root,'restored');
  assert.equal(ps('Initialize-PrivateDirectory.ps1',['-Directory',data]).status,0);
  writeFileSync(path.join(data,'config.local.json'),'{"synthetic":true}');
  writeFileSync(path.join(data,'telegram.dpapi'),'opaque synthetic DPAPI container');
  const db=new DatabaseSync(path.join(data,'state.sqlite'));
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE meta(key TEXT,value TEXT); INSERT INTO meta VALUES('offset','47');");
    const backup=ps('Backup-BridgeState.ps1',['-Action','Backup','-DataDirectory',data,'-SnapshotDirectory',snapshot]);
    assert.equal(backup.status,0,backup.stderr);
    db.exec("UPDATE meta SET value='48';");
    const restore=ps('Backup-BridgeState.ps1',['-Action','RestoreCopy','-DataDirectory',copy,'-SnapshotDirectory',snapshot]);
    assert.equal(restore.status,0,restore.stderr);
    const isolated=new DatabaseSync(path.join(copy,'state.sqlite'),{readOnly:true});
    try { assert.equal(isolated.prepare("SELECT value FROM meta WHERE key='offset'").get()?.value,'47'); }
    finally { isolated.close(); }
    assert.equal(ps('Backup-BridgeState.ps1',['-Action','RestoreCopy','-DataDirectory',copy,'-SnapshotDirectory',snapshot]).status,1);
    writeFileSync(path.join(snapshot,'telegram.dpapi'),'changed');
    assert.equal(ps('Backup-BridgeState.ps1',['-Action','Verify','-SnapshotDirectory',snapshot]).status,1);
  } finally { db.close(); }
});

test('stage15 local emergency latch is durable in an isolated private directory', {skip:process.platform!=='win32'},t=>{
  const root=temporary(t),data=path.join(root,'private');
  assert.equal(ps('Initialize-PrivateDirectory.ps1',['-Directory',data]).status,0);
  const locked=ps('Emergency-DisableBridge.ps1',['-DataDirectory',data]);
  assert.equal(locked.status,0,locked.stderr);
  assert.equal(readFileSync(path.join(data,'emergency-disable'),'utf8'),'disabled');
  assert.equal(existsSync(path.join(data,'state.sqlite')),false);
});

function ps(script: string, args: string[]) {
  return spawnSync(path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-File', path.join(projectDir, 'scripts', script), ...args], { encoding: 'utf8', timeout: 15000, windowsHide: true });
}

test('autostart plan uses current interactive user, limited rights and duplicate protection without registration', {skip:process.platform!=='win32'},()=>{
  const result=ps('Set-BridgeAutostart.ps1',['-Action','Plan']);assert.equal(result.status,0,result.stderr);
  const plan=JSON.parse(result.stdout);assert.equal(plan.runLevel,'Limited');assert.equal(plan.logonType,'Interactive');assert.equal(plan.multipleInstances,'IgnoreNew');assert.equal(plan.passwordStored,false);assert.equal(plan.registered,false);
  assert.ok(plan.arguments.includes('Start-BridgeSupervisor.ps1'));assert.ok(!plan.arguments.includes('ExecutionPolicy'));
});
test('autostart principal guard rejects elevated and password/service logon definitions', {skip:process.platform!=='win32'},()=>{
  for(const [level,logon,expected]of [['Highest','Interactive','blocked'],['Limited','Password','blocked'],['Limited','ServiceAccount','blocked'],['Limited','Interactive','allowed']]){
    const script=`. (Join-Path (Get-Location) 'scripts/Common.ps1');try{Assert-BridgeTaskPrincipal ([pscustomobject]@{RunLevel='${level}';LogonType='${logon}'});Write-Output 'allowed'}catch{Write-Output 'blocked'}`;
    const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{cwd:projectDir,encoding:'utf8',windowsHide:true});assert.equal(r.status,0);assert.equal(r.stdout.trim(),expected);
  }
});
test('supervisor CheckOnly validates config without reading DPAPI or launching a bot', {skip:process.platform!=='win32'},t=>{
  const folder=temporary(t),file=path.join(folder,'config.json');writeFileSync(file,JSON.stringify({version:1,liveEnabled:false,mode:'observe',allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'demo',root:folder}],codexExecutable:'C:\\missing\\codex.exe'}));
  const r=ps('Start-BridgeSupervisor.ps1',['-CheckOnly','-ConfigPath',file,'-DataDirectory',folder]);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/config_valid/);assert.equal(existsSync(path.join(folder,'supervisor.sqlite')),false);
});

test('real supervisor child stops on a fatal live-disabled config without token or network', {skip:process.platform!=='win32'},t=>{
  const root=temporary(t),data=path.join(root,'private');assert.equal(ps('Initialize-PrivateDirectory.ps1',['-Directory',data]).status,0);
  const file=path.join(data,'config.local.json');writeFileSync(file,JSON.stringify({version:1,liveEnabled:false,mode:'observe',allowedUserIds:['12345'],allowedChatIds:['12345'],projects:[{id:'demo',root}],codexExecutable:'C:\\missing\\codex.exe'}));
  const result=ps('Start-BridgeSupervisor.ps1',['-DataDirectory',data,'-ConfigPath',file]);assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(readFileSync(path.join(data,'supervisor-health.json'),'utf8')).state,'blocked');
  assert.equal(JSON.parse(readFileSync(path.join(data,'supervisor-runtime.json'),'utf8')).status,'stopped');
  assert.equal(existsSync(path.join(data,'telegram.dpapi')),false);assert.equal(existsSync(path.join(data,'state.sqlite')),false);
});

test('stop marks both bridge and supervisor generations without killing a PID', {skip:process.platform!=='win32'},t=>{
  const root=temporary(t),folder=path.join(root,'private');assert.equal(ps('Initialize-PrivateDirectory.ps1',['-Directory',folder]).status,0);
  const bridge='2d02fd96-341c-4781-b45f-6325e38c195f',supervisor='3d02fd96-341c-4781-b45f-6325e38c195f';
  writeFileSync(path.join(folder,'runtime.json'),JSON.stringify({version:1,runId:bridge,pid:process.pid,status:'running'}));
  writeFileSync(path.join(folder,'supervisor-runtime.json'),JSON.stringify({version:1,runId:supervisor,pid:process.pid,status:'running'}));
  const r=ps('Stop-Bridge.ps1',['-DataDirectory',folder,'-NoWait']);assert.equal(r.status,0,r.stderr);
  assert.equal(JSON.parse(readFileSync(path.join(folder,'supervisor-stop.request'),'utf8').replace(/^\uFEFF/,'')).runId,supervisor);assert.equal(process.kill(process.pid,0),true);
});
test('status detects a stale runtime PID rather than claiming a different Node process is the bridge', {skip:process.platform!=='win32'},t=>{
  const root=temporary(t),folder=path.join(root,'private');assert.equal(ps('Initialize-PrivateDirectory.ps1',['-Directory',folder]).status,0);
  writeFileSync(path.join(folder,'runtime.json'),JSON.stringify({version:1,runId:'2d02fd96-341c-4781-b45f-6325e38c195f',pid:process.pid,status:'running'}));
  const r=ps('Get-BridgeStatus.ps1',['-DataDirectory',folder]);assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).status,'stale');
});

test('Windows install only copies reviewed bridge files into a new protected directory and refuses overwrite', { skip: process.platform !== 'win32' }, t => {
  const folder = temporary(t), destination = path.join(folder, 'install with spaces');
  const result = ps('Install-Bridge.ps1', ['-Destination', destination]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(path.join(destination, 'app/dist/cli.js')));
  assert.ok(existsSync(path.join(destination, 'app/config.schema.json')));
  assert.ok(existsSync(path.join(destination, 'app/tools/tray-selector/Codex_Bridge_Secici.ahk')));
  assert.ok(existsSync(path.join(destination, 'app/TELEGRAM_CODEX_PERMISSION_MODES.md')));
  assert.ok(existsSync(path.join(destination, 'app/TELEGRAM_CODEX_FULL_FEATURE_ROADMAP.md')));
  assert.equal(existsSync(path.join(destination, 'private/telegram.dpapi')), false);
  assert.equal(existsSync(path.join(destination, 'app/node_modules')), false);
  const localConfig = path.join(destination, 'private/config.local.json');
  const config = JSON.parse(readFileSync(localConfig, 'utf8'));
  config.allowedUserIds = ['12345']; config.allowedChatIds = ['12345'];
  writeFileSync(localConfig, JSON.stringify(config));
  const packagedCheck = spawnSync(path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-File', path.join(destination, 'app/scripts/Start-Bridge.ps1'), '-ConfigPath', localConfig, '-CheckOnly'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.equal(packagedCheck.status, 0, packagedCheck.stderr);
  assert.match(packagedCheck.stdout, /config_valid/);
  assert.equal(ps('Assert-PrivateDirectory.ps1', ['-Directory', path.join(destination, 'private')]).status, 0);
  assert.equal(ps('Install-Bridge.ps1', ['-Destination', destination]).status, 1);
});

test('shared lock directory provisioning is idempotent and private without depending on install location', { skip: process.platform !== 'win32' }, t => {
  const folder = temporary(t), shared = path.join(folder, 'shared-locks');
  assert.equal(ps('Initialize-PrivateDirectory.ps1', ['-Directory', shared]).status, 0);
  assert.equal(ps('Initialize-PrivateDirectory.ps1', ['-Directory', shared]).status, 0);
  assert.equal(ps('Assert-PrivateDirectory.ps1', ['-Directory', shared]).status, 0);
});

test('Windows stop writes a generation-scoped request and never kills a supplied PID', { skip: process.platform !== 'win32' }, t => {
  const base = temporary(t), install = path.join(base, 'install');
  assert.equal(ps('Install-Bridge.ps1', ['-Destination', install]).status, 0);
  const folder = path.join(install, 'private'), runId = '2d02fd96-341c-4781-b45f-6325e38c195f';
  writeFileSync(path.join(folder, 'runtime.json'), JSON.stringify({ version: 1, runId, pid: process.pid, status: 'running' }));
  const result = ps('Stop-Bridge.ps1', ['-DataDirectory', folder, '-NoWait']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'stop.request'), 'utf8').replace(/^\uFEFF/, '')), { runId });
  assert.equal(process.kill(process.pid, 0), true);
});

test('Windows PowerShell 5 stop atomically replaces the previous generation request', { skip: process.platform !== 'win32' }, t => {
  const base = temporary(t), folder = path.join(base, 'private');
  assert.equal(ps('Initialize-PrivateDirectory.ps1', ['-Directory', folder]).status, 0);
  const first = '2d02fd96-341c-4781-b45f-6325e38c195f', second = '3d02fd96-341c-4781-b45f-6325e38c195f';
  for (const runId of [first, second]) {
    writeFileSync(path.join(folder, 'runtime.json'), JSON.stringify({ version: 1, runId, pid: process.pid, status: 'running' }));
    const result = ps('Stop-Bridge.ps1', ['-DataDirectory', folder, '-NoWait']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(path.join(folder, 'stop.request'), 'utf8')).runId, runId);
  }
  assert.equal(process.kill(process.pid, 0), true);
});

test('secret setup refuses without explicit future-live opt-in and does not prompt', { skip: process.platform !== 'win32' }, t => {
  const folder = temporary(t);
  const result = ps('Initialize-BridgeSecret.ps1', ['-DataDirectory', folder]);
  assert.equal(result.status, 1);
  assert.equal(existsSync(path.join(folder, 'telegram.dpapi')), false);
});

test('PowerShell launcher runs config validation only without starting Codex or reading a token', { skip: process.platform !== 'win32' }, t => {
  const folder = temporary(t), config = path.join(folder, 'config.json');
  writeFileSync(config, JSON.stringify({ version: 1, liveEnabled: false, mode: 'observe', allowedUserIds: ['12345'], allowedChatIds: ['12345'], projects: [{ id: 'demo', root: folder }], codexExecutable: 'C:\\missing\\codex.exe' }));
  const result = ps('Start-Bridge.ps1', ['-ConfigPath', config, '-DataDirectory', folder, '-CheckOnly']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /config_valid/);
  assert.equal(existsSync(path.join(folder, 'state.sqlite')), false);
});
