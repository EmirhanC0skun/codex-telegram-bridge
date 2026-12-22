import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { childEnvironment } from './security.ts';

export function powershell(): string {
  if (process.platform !== 'win32' || !process.env.SystemRoot) throw new Error('windows_required');
  return path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export async function runPowerShell(script: string, args: string[], input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-File', script, ...args], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: childEnvironment(process.env) });
    let output = '', finished = false;
    const done = (error?: Error): void => {
      if (finished) return; finished = true; clearTimeout(timer);
      if (error) reject(error); else resolve(output);
    };
    const timer = setTimeout(() => { child.kill(); done(new Error('secret_operation_failed')); }, 15_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (part: string) => { output += part; if (output.length > 32_000) { child.kill(); done(new Error('secret_operation_failed')); } });
    child.stderr.resume();
    child.on('error', () => done(new Error('secret_operation_failed')));
    child.stdin.on('error', () => done(new Error('secret_operation_failed')));
    child.on('close', code => done(code === 0 ? undefined : new Error('secret_operation_failed')));
    child.stdin.end(input);
  });
}

export class DpapiStore {
  private file: string;
  constructor(file: string) { this.file = path.resolve(file); }
  async write(value: string): Promise<void> {
    if (!value || value.length > 4096) throw new Error('secret_operation_failed');
    await runPowerShell(fileURLToPath(new URL('../scripts/Protect-Secret.ps1', import.meta.url)), ['-Operation', 'Protect', '-SecretPath', this.file], value);
  }
  async read(): Promise<string> {
    return runPowerShell(fileURLToPath(new URL('../scripts/Protect-Secret.ps1', import.meta.url)), ['-Operation', 'Unprotect', '-SecretPath', this.file]);
  }
}
