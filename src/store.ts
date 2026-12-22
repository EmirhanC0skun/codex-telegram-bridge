import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';

export type JobState = 'preparing' | 'starting' | 'running' | 'completed' | 'failed' | 'interrupted' | 'uncertain' | 'abandoned';
export interface Job { id: string; updateId: number; owner: string; threadId: string; chatId: string; state: JobState; turnId: string | null; updatedAt: number }
const terminal = new Set<JobState>(['completed', 'failed', 'interrupted', 'abandoned']);

function rejectLink(file: string): void {
  try { if (lstatSync(file).isSymbolicLink()) throw new Error('unsafe_state_path'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export class StateStore {
  private db: DatabaseSync;
  constructor(file: string) {
    rejectLink(file);
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS selections (owner TEXT PRIMARY KEY, threadId TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, updateId INTEGER UNIQUE NOT NULL, owner TEXT NOT NULL, threadId TEXT NOT NULL, chatId TEXT NOT NULL, state TEXT NOT NULL, turnId TEXT, updatedAt INTEGER NOT NULL);`);
    const version = this.db.prepare("SELECT value FROM meta WHERE key='version'").get();
    if (version && version.value !== '1') { this.db.close(); throw new Error('unsupported_state_version'); }
    this.db.prepare("INSERT OR IGNORE INTO meta VALUES ('version','1')").run();
  }
  claim(id: number): boolean {
    if (!Number.isSafeInteger(id) || id < 0) throw new Error('invalid_update');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (id < this.offset()) { this.db.exec('ROLLBACK'); return false; }
      const changed = this.db.prepare("INSERT OR IGNORE INTO updates VALUES (?, 'claimed')").run(id).changes;
      if (!changed) { this.db.exec('ROLLBACK'); return false; }
      this.db.prepare("INSERT INTO meta VALUES ('offset',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(id + 1));
      this.db.exec('COMMIT');
      return true;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  finishUpdate(id: number): void { this.db.prepare("UPDATE updates SET status='done' WHERE id=?").run(id); }
  offset(): number { return Number(this.db.prepare("SELECT value FROM meta WHERE key='offset'").get()?.value ?? 0); }
  close(): void { this.db.close(); }
  createJob(updateId: number, owner: string, threadId: string, chatId: string): Job {
    const job: Job = { id: randomUUID(), updateId, owner, threadId, chatId, state: 'preparing', turnId: null, updatedAt: Date.now() };
    this.db.prepare('INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?)').run(job.id, updateId, owner, threadId, chatId, job.state, null, job.updatedAt);
    return job;
  }
  transition(id: string, state: JobState, turnId?: string): boolean {
    const job = this.job(id);
    if (!job || terminal.has(job.state)) return false;
    const permitted: Record<string, JobState[]> = {
      preparing: ['starting', 'failed', 'interrupted'], starting: ['running', 'failed', 'uncertain'],
      running: ['completed', 'failed', 'interrupted', 'uncertain'], uncertain: ['completed', 'failed', 'interrupted', 'abandoned'],
    };
    if (!permitted[job.state]?.includes(state)) return false;
    this.db.prepare('UPDATE jobs SET state=?,turnId=COALESCE(?,turnId),updatedAt=? WHERE id=?').run(state, turnId ?? null, Date.now(), id);
    return true;
  }
  recover(): void {
    this.db.exec("BEGIN IMMEDIATE; UPDATE jobs SET state='uncertain' WHERE state IN ('starting','running'); UPDATE jobs SET state='failed' WHERE state='preparing'; UPDATE updates SET status='quarantined' WHERE status='claimed'; COMMIT;");
  }
  job(id: string): Job | undefined { return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as unknown as Job | undefined; }
  blockingJobs(): Job[] { return this.db.prepare("SELECT * FROM jobs WHERE state IN ('preparing','starting','running','uncertain') ORDER BY updatedAt").all() as unknown as Job[]; }
  quickCheck(): boolean { return this.db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok'; }
  latest(owner: string): Job | undefined { return this.db.prepare('SELECT * FROM jobs WHERE owner=? ORDER BY updatedAt DESC, rowid DESC LIMIT 1').get(owner) as unknown as Job | undefined; }
  select(owner: string, threadId: string): void { this.db.prepare('INSERT INTO selections VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET threadId=excluded.threadId').run(owner, threadId); }
  selected(owner: string): string | undefined { return this.db.prepare('SELECT threadId FROM selections WHERE owner=?').get(owner)?.threadId as string | undefined; }
  clearSelection(owner: string): void { this.db.prepare('DELETE FROM selections WHERE owner=?').run(owner); }
  value(key: string): string | undefined { return this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value as string | undefined; }
  entries(prefix:string):{key:string;value:string}[] {return this.db.prepare('SELECT key,value FROM meta WHERE substr(key,1,?)=? ORDER BY key LIMIT 100').all(prefix.length,prefix) as {key:string;value:string}[];}
  put(key: string, value: string): void { this.db.prepare('INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); }
  take(key: string, expected: string): boolean { return this.db.prepare('DELETE FROM meta WHERE key=? AND value=?').run(key, expected).changes === 1; }
  resetControls(preserveSessions=false): void { this.db.exec(preserveSessions ? "DELETE FROM meta WHERE key LIKE 'ticket:%'" : "DELETE FROM meta WHERE key LIKE 'session:%' OR key LIKE 'ticket:%'"); }
}

// Held SQLite EXCLUSIVE transaction is an OS-backed lease, released even on crash.
// The lock file is intentionally never unlinked (no stale-lock deletion race).
export class InstanceLease {
  private db: DatabaseSync;
  constructor(file: string) {
    rejectLink(file);
    this.db = new DatabaseSync(file);
    try { this.db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
    catch { this.db.close(); throw new Error('instance_busy'); }
  }
  close(): void { this.db.exec('ROLLBACK'); this.db.close(); }
}
