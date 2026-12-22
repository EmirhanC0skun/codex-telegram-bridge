import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { object } from './config.ts';

export class RunControl {
  private directory: string;
  private runId = randomUUID();
  private startedAt = new Date().toISOString();
  private published = false;
  private scope:'bridge'|'supervisor';
  constructor(directory: string,scope:'bridge'|'supervisor'='bridge') { this.directory = directory;this.scope=scope; }
  private manifest():string{return this.scope==='bridge'?'runtime.json':'supervisor-runtime.json';}
  private stopFile():string{return this.scope==='bridge'?'stop.request':'supervisor-stop.request';}
  private read(name: string): Record<string, unknown> {
    const file = path.join(this.directory, name);
    try {
      if (lstatSync(file).isSymbolicLink() || !statSync(file).isFile() || statSync(file).size > 4096) return {};
      return object(JSON.parse(readFileSync(file, 'utf8')));
    } catch { return {}; }
  }
  publish(status: 'starting' | 'running' | 'stopped'): void {
    const manifest = path.join(this.directory, this.manifest());
    if (existsSync(manifest) && lstatSync(manifest).isSymbolicLink()) throw new Error('unsafe_state_path');
    const temporary = path.join(this.directory, `${this.scope}-runtime-${this.runId}.tmp`);
    writeFileSync(temporary, JSON.stringify({ version: 1, runId: this.runId, pid: process.pid, status, startedAt: this.startedAt }), { flag: 'wx' });
    renameSync(temporary, manifest);
    this.published = true;
  }
  markStopped(): void {
    if (this.published && this.read(this.manifest()).runId === this.runId) this.publish('stopped');
  }
  stopRequested(): boolean { return this.read(this.stopFile()).runId === this.runId; }
  requestCurrentStop():void {
    const current=this.read(this.manifest());if(!['starting','running'].includes(String(current.status))||typeof current.runId!=='string'||!/^[a-f0-9-]{36}$/.test(current.runId))return;
    const target=path.join(this.directory,this.stopFile());if(existsSync(target)&&lstatSync(target).isSymbolicLink())throw new Error('unsafe_state_path');
    const temp=path.join(this.directory,`stop-${randomUUID()}.tmp`);writeFileSync(temp,JSON.stringify({runId:current.runId}),{flag:'wx'});renameSync(temp,target);
  }
}
