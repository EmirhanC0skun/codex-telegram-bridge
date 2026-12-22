import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';
import path from 'node:path';
import { object } from './config.ts';
import { childEnvironment, type SafeCode } from './security.ts';
import { VERSION } from './version.ts';

export interface Launch { command: string; args: string[]; options: SpawnOptionsWithoutStdio }
export interface RpcPort { request(method: string, params: unknown): Promise<any> }
export interface ApprovalRequest { requestId: string | number; method: string; params: Record<string, unknown>; isPending: () => boolean }
export class RpcError extends Error {
  code: SafeCode;
  definitive: boolean;
  reason?: 'thread_busy';
  constructor(code: SafeCode, definitive = false, reason?: 'thread_busy') { super(code); this.code = code; this.definitive = definitive; if(reason) this.reason=reason; }
}
export function codexLaunch(executable: string, cwd: string, env: NodeJS.ProcessEnv, sandbox: 'mxc' | 'elevated' = 'elevated'): Launch {
  if (!path.win32.isAbsolute(executable) || !/\.exe$/i.test(executable) || executable.startsWith('\\\\')) throw new Error('invalid_executable');
  if (sandbox !== 'elevated' && sandbox !== 'mxc') throw new Error('invalid_sandbox_selection');
  return { command: executable, args: ['app-server', '--stdio', '-c', 'default_permissions=":read-only"', '-c', 'approvals_reviewer="user"', '-c', `windows.sandbox="${sandbox}"`], options: { cwd, env: childEnvironment(env), shell: false, windowsHide: true, detached: false } };
}

export class StdioRpc extends EventEmitter implements RpcPort {
  private launch: Launch;
  private timeout: number;
  private child: ChildProcessWithoutNullStreams | undefined;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: RpcError) => void; timer: NodeJS.Timeout; method: string; threadId?: string }>();
  private sequence = 0;
  private buffer = '';
  private dead = true;
  private exited: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private approvalHandler: ((request: ApprovalRequest) => Promise<boolean>) | undefined;
  private serverApprovals = new Map<string | number, { threadId: unknown; cancel: () => void }>();
  setApprovalHandler(handler: (request: ApprovalRequest) => Promise<boolean>): void { this.approvalHandler = handler; }
  constructor(launch: Launch, timeout = 30_000) { super(); this.launch = launch; this.timeout = timeout; }
  isConnected():boolean {return !this.dead&&this.child!==undefined;}
  async start(): Promise<void> {
    if (this.child) throw new RpcError('conflict');
    this.dead = false;
    this.buffer = '';
    const child = spawn(this.launch.command, this.launch.args, { ...this.launch.options, env: childEnvironment(this.launch.options.env ?? process.env), stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true, detached: false });
    this.child = child;
    this.exited = new Promise(resolve => child.once('close', () => { this.fail(new RpcError('disconnected')); resolve(); }));
    child.on('error', () => this.fail(new RpcError('disconnected')));
    child.stdin.on('error', () => this.fail(new RpcError('disconnected')));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.consume(chunk));
    // Drain stderr without logging arbitrary child text, secrets, or terminal output.
    child.stderr.resume();
    try {
      await this.request('initialize', { clientInfo: { name: 'private_codex_telegram_bridge', title: 'Private Telegram Bridge', version: VERSION }, capabilities: { experimentalApi: true } });
      this.write({ method: 'initialized', params: {} });
    } catch (error) { await this.close(); throw error; }
  }
  async request(method: string, params: unknown): Promise<any> {
    if (this.dead || !this.child) throw new RpcError('disconnected');
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new RpcError('timeout')); }, this.timeout);
      const threadId=object(params).threadId;
      this.pending.set(id, { resolve, reject, timer, method, ...(typeof threadId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(threadId)?{threadId}:{}) });
      this.write({ id, method, params });
    });
  }
  private write(message: unknown): void {
    if (this.dead || !this.child) return;
    this.child.stdin.write(JSON.stringify(message) + '\n', error => { if (error) this.fail(new RpcError('disconnected')); });
  }
  private consume(chunk: string): void {
    if (this.dead) return;
    this.buffer += chunk;
    if (this.buffer.length > 2_000_000) { this.protocolFailure(); return; }
    for (;;) {
      const end = this.buffer.indexOf('\n');
      if (end < 0) return;
      const line = this.buffer.slice(0, end).trim(); this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      let message: Record<string, unknown>;
      try { message = object(JSON.parse(line)); } catch { this.protocolFailure(); return; }
      if (typeof message.method === 'string') {
        if ('id' in message) this.rejectServerRequest(message);
        else {
          const params = object(message.params);
          if (message.method === 'serverRequest/resolved' && (typeof params.requestId === 'string' || typeof params.requestId === 'number')) {
            const pending = this.serverApprovals.get(params.requestId);
            if (pending?.threadId === params.threadId) pending?.cancel();
          }
          this.emit('notification', { method: message.method, params });
        }
      } else if (typeof message.id === 'number' && ('result' in message || 'error' in message)) {
        const item = this.pending.get(message.id);
        if (!item) continue;
        this.pending.delete(message.id); clearTimeout(item.timer);
        if ('error' in message) {
          const error=object(message.error),reason=object(error.data).reason;
          // 0.169.0 may omit data.reason. Match only its exact native resume
          // error for this request's validated thread ID; never log raw errors.
          const activeWriter=item.method==='thread/resume'&&item.threadId!==undefined&&error.code===-32600&&error.message===`thread ${item.threadId} already has an active writer`;
          item.reject(new RpcError('remote_rejected',true,activeWriter||['writerLocked','threadBusy','threadAlreadyRunning'].includes(String(reason))?'thread_busy':undefined));
        } else item.resolve(message.result);
      } else { this.protocolFailure(); return; }
    }
  }
  private rejectServerRequest(message: Record<string, unknown>): void {
    const params = object(message.params);
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(String(message.method)) && this.approvalHandler) {
      if (typeof message.id !== 'string' && typeof message.id !== 'number') { this.protocolFailure(); return; }
      if (this.serverApprovals.has(message.id)) { this.protocolFailure(); return; }
      const timer = setTimeout(() => settle(false), 60_000);
      let finished = false;
      const settle = (accepted: boolean): void => {
        if (finished) return;
        finished = true; clearTimeout(timer);
        if (typeof message.id === 'string' || typeof message.id === 'number') this.serverApprovals.delete(message.id);
        this.write({ id: message.id, result: { decision: accepted ? 'accept' : 'decline' } });
        if (!accepted) this.emit('approvalDeclined', { threadId: params.threadId, turnId: params.turnId });
      };
      this.serverApprovals.set(message.id, { threadId: params.threadId, cancel: () => settle(false) });
      void this.approvalHandler({ requestId: message.id, method: String(message.method), params, isPending: () => !finished }).then(settle, () => settle(false));
      return;
    }
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(String(message.method))) this.write({ id: message.id, result: { decision: 'decline' } });
    else if (message.method === 'item/permissions/requestApproval') this.write({ id: message.id, result: { permissions: {}, scope: 'turn' } });
    else this.write({ id: message.id, error: { code: -32601, message: 'Remote approval and interactive input are disabled in this bridge.' } });
    this.emit('approvalDeclined', { threadId: params.threadId, turnId: params.turnId });
  }
  private protocolFailure(): void { this.fail(new RpcError('protocol')); this.child?.kill(); }
  private fail(error: RpcError): void {
    if (this.dead) return;
    this.dead = true;
    for (const pending of this.serverApprovals.values()) pending.cancel();
    this.serverApprovals.clear();
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
    this.emit('disconnected', error.code);
  }
  async close(): Promise<void> {
    if(this.closing)return this.closing;
    const child = this.child;
    if (!child) return;
    // Publish the flight before fail() emits disconnected (which can reenter
    // cleanup). Bound retirement even if the OS cannot terminate our child.
    const work=Promise.resolve().then(async()=>{
      this.fail(new RpcError('disconnected'));child.stdin.end();
      const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null){try{child.kill();}catch{/* deadline reports unconfirmed retirement */}}},1500);
      let deadline:ReturnType<typeof setTimeout>|undefined;
      try{
        await Promise.race([this.exited,new Promise<never>((_resolve,reject)=>{deadline=setTimeout(()=>reject(new RpcError('timeout')),3500);})]);
        if(this.child===child)this.child=undefined;
      }catch(error){
        // Dispose our pipes, not a process tree or a shared capture helper.
        // Keep the child reference so start() cannot silently replace a worker
        // whose exit was not confirmed.
        child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();throw error;
      }finally{clearTimeout(timer);if(deadline)clearTimeout(deadline);}
    });
    this.closing=work;
    try{await work;}finally{if(this.closing===work)this.closing=undefined;}
  }
}
