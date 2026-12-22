import { createHash, randomBytes } from 'node:crypto';
import { StateStore } from './store.ts';

export type Mode = 'observe' | 'read-only' | 'workspace-write' | 'full-access';
export const modeDescriptions: Record<Mode, string> = {
  observe: 'Observe: metadata ve geçmiş. Prompt yürütme kapalı.',
  'read-only': 'Read Only: :read-only. Proje dışı dosyalar da okunabilir; dosya yazma kısıtlı. Dış HTTPS testi engellendi, localhost erişimi açık. Onay yükseltmeleri reddedilir.',
  'workspace-write': 'Workspace Write: :workspace. Geniş okuma; çalışma kökü ve sistem geçici dizinlerine yazma. Dış HTTPS testi engellendi, localhost açık. Tek işlem onayı sandbox sınırını genişletebilir.',
  'full-access': 'Full Access: :danger-full-access. Dosya ve araç ağı sandbox sınırları kalkar. Dosyalar/kimlik depoları ve DPAPI deposu erişilebilir; aynı kullanıcı bağlamı sırları çözebilir. Dosyalar değiştirilebilir veya silinebilir; komutlar çalışabilir. Windows yönetici yetkisi vermez. Tek görev veya en fazla 120 saniye; sonra Read Only ve aktif tura iptal isteği. Başlatılmış alt süreçler ve gerçekleşmiş etkiler süre dolumuyla kesin geri alınmaz.',
};
export function profileFor(mode: Mode): string | undefined {
  return ({ observe: undefined, 'read-only': ':read-only', 'workspace-write': ':workspace', 'full-access': ':danger-full-access' })[mode];
}
interface Session { mode: Mode; revision: number; expiresAt: number }
export interface Ticket { kind: string; owner: string; threadId: string; turnId: string; expiresAt: number; revision: number; data: unknown }

export class PermissionManager {
  private store: StateStore;
  private defaultMode: 'observe' | 'read-only';
  private workspaceEnabled: boolean;
  private fullEnabled: boolean;
  private now: () => number;
  private fullLeaseMs: number;
  private options: {personal?:boolean;persistAfterRestart?:boolean};
  constructor(store: StateStore, defaultMode: 'observe' | 'read-only', workspaceEnabled: boolean, fullEnabled: boolean, now: () => number = Date.now, fullLeaseMs = 120000, options: {personal?:boolean;persistAfterRestart?:boolean} = {}) {
    this.options=options;
    this.store = store; this.defaultMode = defaultMode; this.workspaceEnabled = workspaceEnabled; this.fullEnabled = fullEnabled; this.now = now;
    if (!Number.isInteger(fullLeaseMs) || fullLeaseMs < 1000 || fullLeaseMs > 120000) throw new Error('invalid_lease_duration');
    this.fullLeaseMs = fullLeaseMs;
  }
  resetSession(reconnect=false): void { this.store.resetControls(this.options.personal === true && (reconnect || this.options.persistAfterRestart === true)); }
  private session(owner: string): Session {
    const raw = this.store.value(`session:${owner}`);
    const current: Session = raw ? JSON.parse(raw) as Session : { mode: this.defaultMode, revision: 0, expiresAt: 0 };
    if (!['observe', 'read-only', 'workspace-write', 'full-access'].includes(current.mode)) throw new Error('invalid_mode_state');
    if (current.mode === 'full-access' && (!this.fullEnabled || (!this.options.personal && current.expiresAt <= this.now()))) {
      return this.save(owner, { mode: 'read-only', revision: current.revision + 1, expiresAt: 0 });
    }
    return current;
  }
  private save(owner: string, value: Session): Session { this.store.put(`session:${owner}`, JSON.stringify(value)); return value; }
  mode(owner: string): Mode { return this.session(owner).mode; }
  expiresAt(owner: string): number { return this.session(owner).expiresAt; }
  change(owner: string, mode: Mode): void {
    if ((mode === 'full-access' && (!this.options.personal || !this.fullEnabled)) || (mode === 'workspace-write' && !this.workspaceEnabled)) throw new Error('mode_disabled');
    this.save(owner, { mode, revision: this.session(owner).revision + 1, expiresAt: 0 });
  }
  issue(kind: string, owner: string, threadId: string, turnId: string, data: unknown): string {
    const token = randomBytes(16).toString('hex');
    const ticket: Ticket = { kind, owner, threadId, turnId, expiresAt: this.now() + 60_000, revision: this.session(owner).revision, data };
    this.store.put(this.ticketKey(token), JSON.stringify(ticket));
    return token;
  }
  private ticketKey(token: string): string { return `ticket:${createHash('sha256').update(token).digest('hex')}`; }
  take(token: string, owner: string, threadId: string, turnId = ''): Ticket | undefined {
    if (!/^[a-f0-9]{32}$/.test(token)) return;
    const key = this.ticketKey(token), raw = this.store.value(key);
    if (!raw) return;
    const ticket = JSON.parse(raw) as Ticket;
    if (ticket.owner !== owner || ticket.threadId !== threadId || ticket.turnId !== turnId || ticket.expiresAt <= this.now() || ticket.revision !== this.session(owner).revision) return;
    return this.store.take(key, raw) ? ticket : undefined;
  }
  requestFull(owner: string, threadId: string): string {
    if (!this.fullEnabled || !threadId) throw new Error('full_access_gate_closed');
    return this.issue('full', owner, threadId, '', null);
  }
  confirmFull(owner: string, threadId: string, token: string): boolean {
    if (!this.fullEnabled || this.take(token, owner, threadId)?.kind !== 'full') return false;
    this.save(owner, { mode: 'full-access', revision: this.session(owner).revision + 1, expiresAt: this.now() + this.fullLeaseMs });
    return true;
  }
  finishFull(owner: string): void { if (!this.options.personal && this.mode(owner) === 'full-access') this.change(owner, 'read-only'); }
}

export function nativePolicy(mode: Mode, turn=false, cwd=''): Record<string,unknown> {
  const approvalPolicy=mode==='full-access'?'never':'on-request';
  const sandbox=mode==='full-access'?'danger-full-access':mode==='workspace-write'?'workspace-write':'read-only';
  const sandboxPolicy=mode==='full-access'?{type:'dangerFullAccess'}:mode==='workspace-write'?{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false}:{type:'readOnly',networkAccess:false};
  return {approvalPolicy,approvalsReviewer:'user',...(turn?{sandboxPolicy}:{sandbox})};
}
