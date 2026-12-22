import path from 'node:path';
import { homedir } from 'node:os';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { object } from './config.ts';
import type { RpcPort } from './rpc.ts';

export interface ListedThread { id: string; projectId: string; status: string; source?: 'cli' | 'vscode' | 'appServer'; name?: string; preview?: string; updatedAt?: number }
export interface ThreadInfo extends ListedThread { cwd: string }
export class ProjectCatalog {
  private projects: { id: string; root: string }[];
  constructor(projects: { id: string; root: string }[], protectedRoots: string[] = [path.join(homedir(), '.codex'), ...(process.env.CODEX_HOME ? [process.env.CODEX_HOME] : [])]) {
    this.projects = projects.map(p => {
      if (lstatSync(p.root).isSymbolicLink() || !statSync(p.root).isDirectory()) throw new Error('unsafe_project');
      const root = realpathSync.native(p.root);
      if (root.toLowerCase().split(/[\\/]/).includes('.codex') || root === path.parse(root).root) throw new Error('unsafe_project');
      if (protectedRoots.some(protectedRoot => {
        const relative = path.relative(root, path.resolve(protectedRoot));
        return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
      })) throw new Error('unsafe_project');
      return { id: p.id, root };
    }).sort((a,b)=>b.root.length-a.root.length);
  }
  project(cwd: unknown): { id: string; root: string } | undefined {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return;
    try {
      const canonical = realpathSync.native(cwd);
      if (!statSync(canonical).isDirectory()) return;
      return this.projects.find(p => {
        const relative = path.relative(p.root, canonical);
        return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
      });
    } catch { return; }
  }
  async list(rpc: RpcPort): Promise<ListedThread[]> {
    const result: ListedThread[] = [], cursors = new Set<string>(), ids = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 100; page++) {
      const response = object(await rpc.request('thread/list', { cursor, limit: 100, sourceKinds: ['cli', 'vscode', 'appServer'], modelProviders: [], archived: false, useStateDbOnly: true }));
      if (!Array.isArray(response.data) || response.data.length > 100) throw new Error('protocol');
      for (const entry of response.data) {
        const info = this.info(entry);
        if (info && !ids.has(info.id)) { ids.add(info.id); const { cwd, ...listed } = info; result.push(listed); }
      }
      if (response.nextCursor === null) return result.sort((a,b)=>(b.updatedAt??0)-(a.updatedAt??0));
      if (typeof response.nextCursor !== 'string' || !response.nextCursor || cursors.has(response.nextCursor)) throw new Error('protocol');
      cursor = response.nextCursor; cursors.add(cursor);
    }
    throw new Error('catalog_limit');
  }
  info(value: unknown): ThreadInfo | undefined {
    const thread = object(value), p = this.project(thread.cwd);
    if (!p || typeof thread.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(thread.id)) return;
    const status = object(thread.status).type;
    const source = ['cli','vscode','appServer'].includes(String(thread.source)) ? thread.source as ListedThread['source'] : undefined;
    return { id: thread.id, cwd: String(thread.cwd), projectId: p.id, status: ['idle', 'notLoaded', 'active', 'systemError'].includes(String(status)) ? String(status) : 'unknown', ...(source ? { source } : {}),
      ...(typeof thread.name === 'string' ? { name: thread.name } : {}), ...(typeof thread.preview === 'string' ? { preview: thread.preview } : {}),
      ...(typeof thread.updatedAt === 'number' && Number.isSafeInteger(thread.updatedAt) && thread.updatedAt >= 0 && Number.isFinite(new Date(thread.updatedAt*1000).getTime()) ? { updatedAt: thread.updatedAt } : {}) };
  }
  async read(rpc: RpcPort, threadId: string): Promise<ThreadInfo> {
    const result = object(await rpc.request('thread/read', { threadId, includeTurns: false }));
    const info = this.info(result.thread);
    if (!info || info.id !== threadId) throw new Error('thread_not_allowed');
    return info;
  }
}
