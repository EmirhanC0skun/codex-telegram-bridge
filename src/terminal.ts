const configureUtf8 = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding';

/** Encode stdout/stderr at the source, before App Server decodes its pipes. */
export function terminalCommand(shell: 'powershell' | 'cmd', script: string): string[] {
  if (shell === 'cmd') return ['cmd.exe', '/d', '/s', '/c', script];
  const quoted = script.replaceAll("'", "''");
  return ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    `${configureUtf8}; & ([ScriptBlock]::Create('${quoted}'))`];
}
import { randomUUID } from 'node:crypto';
import { object } from './config.ts';
import type { StdioRpc } from './rpc.ts';


export type ByteDecoder = (bytes: Buffer) => string;
const terminalSandbox = {type:'dangerFullAccess'} as const;

/** Query the Windows console encoding without running any user text. */
export async function cmdDecoder(rpc: StdioRpc, cwd: string): Promise<ByteDecoder> {
  const source = `$e = [Console]::OutputEncoding; ${configureUtf8}; $table = ''; if ($e.IsSingleByte) { $table = -join (0..255 | ForEach-Object { $e.GetString([byte[]]@($_)) }) }; @{ codePage = $e.CodePage; table = $table } | ConvertTo-Json -Compress`;
  const command = ['powershell.exe','-NoProfile','-NonInteractive','-Command',source];
  const r = object(await rpc.request('command/exec',{command,cwd,sandboxPolicy:terminalSandbox,timeoutMs:5000,outputBytesCap:4096}));
  if (r.exitCode !== 0 || typeof r.stdout !== 'string') throw new Error('cmd_encoding_unavailable');
  const info = object(JSON.parse(r.stdout));
  const table = typeof info.table === 'string' ? [...info.table] : [];
  const labels: Record<number,string> = {932:'shift_jis',936:'gbk',949:'euc-kr',950:'big5',65001:'utf-8'};
  const label = labels[Number(info.codePage)];
  if (table.length !== 256 && !label) throw new Error('cmd_encoding_unavailable');
  return bytes => {
    // Preserve native executables that already write UTF-8. A stream that mixes
    // encodings is ambiguous and needs an explicit encoding at the producer.
    try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch {
      if (table.length === 256) return Array.from(bytes,byte=>table[byte]!).join('');
      return new TextDecoder(label).decode(bytes);
    }
  };
}

/** App Server sends base64 pipe bytes before the final command response. */
export async function executeCmd(rpc: StdioRpc, cwd: string, script: string, outputBytesCap: number, decode: ByteDecoder) {
  const processId = randomUUID();
  const chunks = {stdout:[] as Buffer[],stderr:[] as Buffer[]};
  const sizes = {stdout:0,stderr:0};
  let capped = false;
  let malformed = false;
  const onOutput = ({method,params}:{method:string;params:Record<string,unknown>}) => {
    if (method !== 'command/exec/outputDelta' || params.processId !== processId) return;
    const stream = params.stream;
    const delta = params.deltaBase64;
    if ((stream !== 'stdout' && stream !== 'stderr') || typeof delta !== 'string' || delta.length > Math.ceil(outputBytesCap/3)*4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(delta)) {
      malformed = true;
      return;
    }
    const bytes = Buffer.from(delta,'base64');
    if (bytes.toString('base64') !== delta || sizes[stream] + bytes.length > outputBytesCap) {
      malformed = true;
      return;
    }
    chunks[stream].push(bytes);
    sizes[stream] += bytes.length;
    capped ||= params.capReached === true;
  };
  rpc.on('notification',onOutput);
  try {
    const result = object(await rpc.request('command/exec',{
      command:terminalCommand('cmd',script),cwd,sandboxPolicy:terminalSandbox,
      timeoutMs:20000,outputBytesCap,processId,streamStdoutStderr:true,
    }));
    if (malformed || result.stdout !== '' || result.stderr !== '' || typeof result.exitCode !== 'number') throw new Error('protocol');
    return {exitCode:result.exitCode,stdout:decode(Buffer.concat(chunks.stdout)),stderr:decode(Buffer.concat(chunks.stderr)),capped};
  } finally {
    rpc.off('notification',onOutput);
  }
}
