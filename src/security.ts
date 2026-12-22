export function childEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const names = new Set(['path', 'systemroot', 'windir', 'comspec', 'userprofile', 'appdata', 'localappdata', 'temp', 'tmp', 'home', 'codex_home', 'pathext', 'systemdrive']);
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => names.has(key.toLowerCase()) && value !== undefined));
}

export function splitMessage(text: string, limit = 4096): string[] {
  if (!Number.isInteger(limit) || limit < 2 || limit > 4096) throw new Error('invalid_message_limit');
  const result: string[] = [];
  let part = '';
  for (const point of text) {
    if (part.length + point.length > limit) { result.push(part); part = ''; }
    part += point;
  }
  if (part) result.push(part);
  return result;
}

export class OutputFilter {
  private secrets: string[];
  constructor(secrets: string[]) { this.secrets = secrets.filter(Boolean).flatMap(s => [s, encodeURIComponent(s)]).sort((a, b) => b.length - a.length); }
  clean(text: string): string { return this.filtered(text,[]); }
  // Only callers rendering trusted, allowlisted project metadata supply paths.
  // Model answers and approval previews always use clean() without exceptions.
  cleanProjectMetadata(text: string, projectPaths: readonly string[]): string { return this.filtered(text,projectPaths); }
  private filtered(text: string, projectPaths: readonly string[]): string {
    // Normalize before matching so cleanup cannot reconstruct a previously hidden secret.
    let result = text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '');
    for (const secret of this.secrets) result = result.replaceAll(secret, '[REDACTED]');
    return result
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED KEY]')
      .replace(/\b\d{5,16}:[A-Za-z0-9_-]{24,}\b/g, '[REDACTED TOKEN]')
      .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED KEY]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED JWT]')
      .replace(/^.*(?:authorization\s*:|cookie\s*:|(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|bot[_-]?token)\s*["']?\s*[:=]).*$/gim, '[REDACTED SENSITIVE LINE]')
      // Spaces and Turkish letters are valid path characters. Redact the
      // unquoted remainder conservatively rather than leaking a surname/path.
      .split('\n').map(line=>projectPaths.some(root=>line===`Klasör: ${root}`)?line:line.replace(/[A-Z]:[\\/]Users[\\/][^\r\n<>"'`|)\]]+/gi,'[LOCAL PATH]')).join('\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  }
}

export type AuditEvent = 'started' | 'stopped' | 'update_ignored' | 'job_state' | 'approval_declined' | 'transport_error' | 'delivery_error' | 'recovery';
export type SafeCode = 'disconnected' | 'remote_rejected' | 'timeout' | 'protocol' | 'unauthorized' | 'conflict' | 'rate_limit' | 'unavailable' | 'invalid' | 'unknown';
export interface AuditFields { code?: SafeCode; updateId?: number; jobId?: string; state?: string }
export class AuditLog {
  private sink: (line: string) => void;
  private problem?: string;
  lastProblem(): string | undefined { return this.problem; }
  constructor(sink: (line: string) => void = line => process.stdout.write(line + '\n')) { this.sink = sink; }
  event(event: AuditEvent, fields: AuditFields = {}): void {
    const output: Record<string, unknown> = { at: new Date().toISOString(), event };
    const codes: string[] = ['disconnected', 'remote_rejected', 'timeout', 'protocol', 'unauthorized', 'conflict', 'rate_limit', 'unavailable', 'invalid', 'unknown'];
    if (fields.code && codes.includes(fields.code)) output.code = fields.code;
    if (event === 'transport_error' || event === 'delivery_error') {
      this.problem = `${event === 'delivery_error' ? 'Telegram teslim hatası' : 'Bağlantı hatası'} (${output.code ?? 'unknown'})`;
    }
    if (Number.isSafeInteger(fields.updateId)) output.updateId = fields.updateId;
    if (fields.jobId && /^[a-f0-9-]{36}$/.test(fields.jobId)) output.jobId = fields.jobId;
    if (fields.state && ['preparing', 'starting', 'running', 'completed', 'failed', 'interrupted', 'uncertain', 'abandoned'].includes(fields.state)) output.state = fields.state;
    this.sink(JSON.stringify(output));
  }
}
