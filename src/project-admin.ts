import { parseConfig, type BridgeConfig } from './config.ts';
import { ProjectCatalog } from './catalog.ts';
import { homedir } from 'node:os';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

const covers = (parent: string, child: string): boolean => {
  const relative=path.relative(parent,child);
  return relative==='' || (relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative));
};
const canonicalProtected = (root: string): string => {
  let existing=path.resolve(root); const suffix:string[]=[];
  while(!existsSync(existing)) {
    const parent=path.dirname(existing);
    if(parent===existing) throw new Error('protected_root_unresolvable');
    suffix.unshift(path.basename(existing)); existing=parent;
  }
  return path.join(realpathSync.native(existing),...suffix);
};
export function defaultProtectedRoots(): string[] { return [
  path.join(homedir(),'.codex'),path.join(homedir(),'.ssh'),path.join(homedir(),'.aws'),
  ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA,'CodexTelegramBridge'),path.join(process.env.LOCALAPPDATA,'CodexTelegramBridgeLocks')] : []),
  ...(process.env.SystemRoot ? [process.env.SystemRoot] : []),
  ...(process.env.CODEX_HOME ? [process.env.CODEX_HOME] : []),
]; }
export function planProjectAddition(config: BridgeConfig, id: string, root: string, protectedRoots: string[] = defaultProtectedRoots()): BridgeConfig {
  if (!path.isAbsolute(root) || lstatSync(root).isSymbolicLink()) throw new Error('unsafe_project');
  const canonical=realpathSync.native(root);
  if (protectedRoots.some(protectedRoot=>{const protectedCanonical=canonicalProtected(protectedRoot);return covers(protectedCanonical,canonical)||covers(canonical,protectedCanonical);})) throw new Error('protected_project');
  if (config.projects.some(project=>{const existing=realpathSync.native(project.root);return covers(existing,canonical)||covers(canonical,existing);})) throw new Error('overlapping_project');
  const planned=parseConfig({...config,projects:[...config.projects,{id,root:canonical,maxPermission:'read-only'}],mode:'observe',executionEnabled:false,enableFullAccess:false});
  new ProjectCatalog(planned.projects);
  return planned;
}
