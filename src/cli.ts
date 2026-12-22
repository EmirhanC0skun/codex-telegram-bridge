import { accessSync, constants, readFileSync, statfsSync, statSync, lstatSync, existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseConfig, object, type BridgeConfig } from './config.ts';
import { StateStore, InstanceLease } from './store.ts';
import { StdioRpc, codexLaunch } from './rpc.ts';
import { ProjectCatalog } from './catalog.ts';
import { OutputFilter, AuditLog } from './security.ts';
import { TelegramClient } from './telegram.ts';
import { DpapiStore, runPowerShell } from './secrets.ts';
import { Bridge } from './bridge.ts';
import { poll, startSession } from './runtime.ts';
import { RunControl } from './control.ts';

function localDiagnostics(data: string) {
  let supervisor = 'Bilinmiyor';
  let storage = 'Erişim doğrulanamadı. Yerel veri dizini ve izinleri kontrol edin.';
  try {
    const manifest = path.join(data, 'supervisor-runtime.json');
    const stat = lstatSync(manifest);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096) {
      const runtime = object(JSON.parse(readFileSync(manifest, 'utf8')));
      if (runtime.version === 1 && runtime.status === 'running' && runtime.pid === process.ppid) {
        process.kill(process.ppid, 0);
        supervisor = 'Çalışıyor';
      }
    }
  } catch { /* Absence does not identify a running supervisor. */ }
  try {
    accessSync(data, constants.R_OK | constants.W_OK);
    const disk = statfsSync(data);
    const freeMiB = Math.floor(disk.bavail * disk.bsize / 1048576);
    storage = `Dizin erişilebilir, ${freeMiB} MiB boş.`;
    if (freeMiB < 512) storage += ' Boş alan düşük. Yerelde disk kullanımını inceleyin.';
  } catch { /* Do not include private paths or OS errors in Telegram. */ }
  return { supervisor, storage, sourceVersion: 'Bu kurulumdan ölçülemiyor. Yerelde package.json ile karşılaştırın.' };
}

function argumentsFor(args: string[]): { action: string; config: string; data?: string } {
  const actions = args.filter(x => ['--check', '--live', '--help'].includes(x));
  if (actions.length !== 1) throw new Error('usage');
  let config = '', data: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (['--check', '--live', '--help'].includes(a ?? '')) continue;
    if ((a === '--config' || a === '--data-dir') && args[i + 1] && !args[i + 1]!.startsWith('--')) {
      const value = args[++i]!;
      if (a === '--config') { if (config) throw new Error('usage'); config = value; }
      else { if (data) throw new Error('usage'); data = value; }
    } else throw new Error('usage');
  }
  if (!config && actions[0] !== '--help') throw new Error('usage');
  return { action: actions[0]!, config, ...(data ? { data } : {}) };
}

async function live(config: BridgeConfig, dataPath: string | undefined, configPath: string): Promise<void> {
  if (!config.liveEnabled) throw new Error('live_disabled');
  if (process.platform !== 'win32' || process.versions.node.split('.')[0] !== '24' || !process.env.LOCALAPPDATA) throw new Error('windows_node24_required');
  const root = path.join(process.env.LOCALAPPDATA, 'CodexTelegramBridge');
  const data = path.resolve(dataPath ?? path.join(root, 'private'));
  // The default installation's admission tool must inspect this same lease and
  // state DB. Canonicalize aliases before enforcing the config/data contract.
  const defaultData = path.join(root, 'private'), defaultConfig = path.join(defaultData, 'config.local.json');
  if (existsSync(defaultConfig) && realpathSync.native(configPath).toLowerCase() === realpathSync.native(defaultConfig).toLowerCase()
    && realpathSync.native(data).toLowerCase() !== realpathSync.native(defaultData).toLowerCase()) throw new Error('config_data_mismatch');
  const emergencyFile=path.join(data,'emergency-disable');
  if(existsSync(emergencyFile)) {config.executionEnabled=false;config.enableFullAccess=false;config.persistPermissionsOnRestart=false;}
  const checkScript = fileURLToPath(new URL('../scripts/Assert-PrivateDirectory.ps1', import.meta.url));
  await runPowerShell(checkScript, ['-Directory', data]);
  if (lstatSync(config.codexExecutable).isSymbolicLink() || !statSync(config.codexExecutable).isFile()) throw new Error('invalid_executable');
  const catalog = new ProjectCatalog([...config.projects,...(config.trustedRoots??[])]);
  const dataLease = new InstanceLease(path.join(data, 'instance.sqlite'));
  let botLease: InstanceLease | undefined, store: StateStore | undefined, rpc: StdioRpc | undefined, bridge: Bridge | undefined;
  const controller = new AbortController(), control = new RunControl(data), audit = new AuditLog();
  let watcher: NodeJS.Timeout | undefined;
  const abort = (): void => controller.abort();
  process.once('SIGINT', abort); process.once('SIGTERM', abort);
  try {
    if(existsSync(path.join(data,'emergency-disable')))config.executionEnabled=false;
    control.publish('starting');
    watcher = setInterval(() => { if (control.stopRequested() || existsSync(emergencyFile)) controller.abort(); }, 250);
    const token = await new DpapiStore(path.join(data, 'telegram.dpapi')).read();
    controller.signal.throwIfAborted();
    // A shared per-Windows-user namespace works across custom app/data locations.
    const locks = path.join(process.env.LOCALAPPDATA, 'CodexTelegramBridgeLocks');
    await runPowerShell(fileURLToPath(new URL('../scripts/Initialize-PrivateDirectory.ps1', import.meta.url)), ['-Directory', locks]);
    controller.signal.throwIfAborted();
    const tokenKey = createHash('sha256').update(token).digest('hex');
    botLease = new InstanceLease(path.join(locks, `bot-${tokenKey}.sqlite`));
    const telegram = new TelegramClient(token,undefined,undefined,{protectText:config.protectText??true});
    await startSession(telegram, async () => {
      store = new StateStore(path.join(data, 'state.sqlite'));
      rpc = new StdioRpc(codexLaunch(config.codexExecutable, config.projects[0]!.root, process.env));
      bridge = new Bridge(config, store, rpc, catalog, telegram, new OutputFilter([token]), audit, () => localDiagnostics(data));
      await rpc.start(); controller.signal.throwIfAborted();
      await bridge.initialize();
    }, controller.signal);
    control.publish('running'); audit.event('started');
    await poll(telegram, bridge!, store!, controller.signal, audit);
  } finally {
    controller.abort(); if (watcher) clearInterval(watcher);
    try { await bridge?.stop(); } finally {
      try { await rpc?.close(); } finally {
        try { store?.close(); control.markStopped(); } finally {
          botLease?.close(); dataLease.close();
          audit.event('stopped'); process.off('SIGINT', abort); process.off('SIGTERM', abort);
        }
      }
    }
  }
}

async function main(): Promise<void> {
  const args = argumentsFor(process.argv.slice(2));
  if (args.action === '--help') { process.stdout.write('Usage: node dist/cli.js --check|--live --config <file> [--data-dir <private-directory>]\nLive mode requires a separate operator-approved configuration and DPAPI secret.\n'); return; }
  let config: BridgeConfig;
  try { config = parseConfig(JSON.parse(readFileSync(args.config, 'utf8').replace(/^\uFEFF/, ''))); } catch { throw new Error('config_invalid'); }
  if (args.action === '--check') { process.stdout.write(JSON.stringify({ status: 'config_valid', mode: config.mode, liveEnabled: config.liveEnabled }) + '\n'); return; }
  await live(config, args.data, args.config);
}
main().catch(error => {
  const known = ['usage', 'config_invalid', 'config_data_mismatch', 'live_disabled', 'windows_node24_required', 'invalid_executable', 'instance_busy', 'secret_operation_failed', 'conflict', 'unauthorized', 'protocol', 'disconnected', 'timeout', 'remote_rejected', 'unsafe_project'];
  const code = error instanceof Error && known.includes(error.message) ? error.message : 'startup_failed';
  process.stderr.write(`Bridge error: ${code}\n`);
  process.exitCode=code==='instance_busy'?3:['usage','config_invalid','config_data_mismatch','live_disabled','windows_node24_required','invalid_executable','secret_operation_failed','conflict','unauthorized','protocol','unsafe_project'].includes(code)?4:1;
});
