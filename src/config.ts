import path from 'node:path';

export interface BridgeConfig {
  protectText?:boolean;
  version: 1;
  liveEnabled: boolean;
  mode: 'observe' | 'read-only';
  allowedUserIds: string[];
  allowedChatIds: string[];
  projects: { id: string; root: string; maxPermission?: 'read-only' | 'workspace-write' | 'full-access' }[];
  codexExecutable: string;
  enableWorkspaceWrite?: boolean;
  executionEnabled?: boolean;
  enableFullAccess?: boolean;
  fullAccessSeconds?: number;
  personalFullAccess?:boolean;
  persistPermissionsOnRestart?:boolean;
  desktopAutomation?:boolean;
  trustedRoots?: BridgeConfig['projects'];
  fileTransfers?: {enabled:boolean;uploadProjectIds:string[];maxBytes?:number};
}

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 10) throw new Error('config_invalid');
  if (!value.every(x => typeof x === 'string' && /^[1-9]\d{0,15}$/.test(x) && Number.isSafeInteger(Number(x)))) throw new Error('config_invalid');
  if (new Set(value).size !== value.length) throw new Error('config_invalid');
  return [...value] as string[];
}

export function parseConfig(input: unknown): BridgeConfig {
  const data = object(input);
  const allowed = new Set(['$schema', 'protectText', 'version', 'liveEnabled', 'mode', 'allowedUserIds', 'allowedChatIds', 'projects', 'codexExecutable', 'executionEnabled', 'enableWorkspaceWrite', 'enableFullAccess', 'fullAccessSeconds','fileTransfers','personalFullAccess','persistPermissionsOnRestart','trustedRoots','desktopAutomation']);
  if ('protectText' in data && typeof data.protectText !== 'boolean') throw new Error('config_invalid');
  if ('$schema' in data && data.$schema !== './config.schema.json') throw new Error('config_invalid');
  if (Object.keys(data).some(k => !allowed.has(k)) || data.version !== 1 || typeof data.liveEnabled !== 'boolean' || !['observe', 'read-only'].includes(String(data.mode))) throw new Error('config_invalid');
  for (const key of ['executionEnabled', 'enableWorkspaceWrite', 'enableFullAccess','personalFullAccess','persistPermissionsOnRestart','desktopAutomation']) if (key in data && typeof data[key] !== 'boolean') throw new Error('config_invalid');
  if ('fullAccessSeconds' in data && (typeof data.fullAccessSeconds !== 'number' || !Number.isInteger(data.fullAccessSeconds) || data.fullAccessSeconds < 1 || data.fullAccessSeconds > 120)) throw new Error('config_invalid');
  const allowedUserIds = ids(data.allowedUserIds);
  const allowedChatIds = ids(data.allowedChatIds);
  if (!Array.isArray(data.projects) || !data.projects.length || data.projects.length > 20) throw new Error('config_invalid');
  const projects = data.projects.map(value => {
    const p = object(value);
    if (Object.keys(p).some(k => !['id', 'root', 'maxPermission'].includes(k)) || typeof p.id !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(p.id) || typeof p.root !== 'string') throw new Error('config_invalid');
    if ('maxPermission' in p && (typeof p.maxPermission!=='string'||!['read-only','workspace-write','full-access'].includes(p.maxPermission))) throw new Error('config_invalid');
    if (!path.win32.isAbsolute(p.root) || p.root.startsWith('\\\\') || /[\x00-\x1f]/.test(p.root)) throw new Error('config_invalid');
    const root = path.win32.normalize(p.root);
    if (root === path.win32.parse(root).root || root.toLowerCase().split(/[\\/]/).includes('.codex')) throw new Error('config_invalid');
    return { id: p.id, root, ...(p.maxPermission!==undefined ? {maxPermission:p.maxPermission as 'read-only'|'workspace-write'|'full-access'} : {}) };
  });
  if (new Set(projects.map(p => p.id)).size !== projects.length) throw new Error('config_invalid');
  let trustedRoots: BridgeConfig['projects'] | undefined;
  if (data.trustedRoots !== undefined) {
    if (!Array.isArray(data.trustedRoots) || data.trustedRoots.length > 20) throw new Error('config_invalid');
    trustedRoots = data.trustedRoots.length ? parseConfig({...data, trustedRoots: undefined, projects: data.trustedRoots, fileTransfers: undefined}).projects : [];
    if (trustedRoots.some(p => projects.some(q => p.id === q.id))) throw new Error('config_invalid');
  }
  let fileTransfers:BridgeConfig['fileTransfers'];
  if(data.fileTransfers!==undefined){
    const f=object(data.fileTransfers);
    if(Object.keys(f).some(k=>!['enabled','uploadProjectIds','maxBytes'].includes(k))||typeof f.enabled!=='boolean'||!Array.isArray(f.uploadProjectIds)||f.uploadProjectIds.length>20||new Set(f.uploadProjectIds).size!==f.uploadProjectIds.length||f.uploadProjectIds.some(id=>typeof id!=='string'||![...projects,...(trustedRoots??[])].some(p=>p.id===id))||(f.maxBytes!==undefined&&(typeof f.maxBytes!=='number'||!Number.isInteger(f.maxBytes)||f.maxBytes<1024||f.maxBytes>4*1024*1024)))throw new Error('config_invalid');
    fileTransfers={enabled:f.enabled,uploadProjectIds:[...f.uploadProjectIds] as string[],...(typeof f.maxBytes==='number'?{maxBytes:f.maxBytes}:{})};
  }
  if (typeof data.codexExecutable !== 'string' || !path.win32.isAbsolute(data.codexExecutable) || !/\.exe$/i.test(data.codexExecutable) || /[\x00-\x1f]/.test(data.codexExecutable) || data.codexExecutable.startsWith('\\\\')) throw new Error('config_invalid');
  return { version: 1, liveEnabled: data.liveEnabled, mode: data.mode as BridgeConfig['mode'], allowedUserIds, allowedChatIds, projects, codexExecutable: data.codexExecutable, ...(trustedRoots ? {trustedRoots} : {}), ...Object.fromEntries(['protectText','personalFullAccess','persistPermissionsOnRestart','desktopAutomation'].filter(k=>data[k]!==undefined).map(k=>[k,data[k]])), ...(data.executionEnabled !== undefined ? { executionEnabled: data.executionEnabled as boolean } : {}), ...(data.enableWorkspaceWrite !== undefined ? { enableWorkspaceWrite: data.enableWorkspaceWrite as boolean } : {}), ...(data.enableFullAccess !== undefined ? { enableFullAccess: data.enableFullAccess as boolean } : {}), ...(data.fullAccessSeconds !== undefined ? { fullAccessSeconds: data.fullAccessSeconds as number } : {}),...(fileTransfers?{fileTransfers}:{}) };
}

export function authorize(config: BridgeConfig, input: unknown): boolean {
  const message = object(input), from = object(message.from), chat = object(message.chat);
  return chat.type === 'private' && typeof from.id === 'number' && Number.isSafeInteger(from.id) && from.id > 0 && typeof chat.id === 'number' && Number.isSafeInteger(chat.id) && chat.id > 0 && config.allowedUserIds.includes(String(from.id)) && config.allowedChatIds.includes(String(chat.id));
}
