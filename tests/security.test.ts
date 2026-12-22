import test from 'node:test';
import assert from 'node:assert/strict';
test('stage16 general path masking includes spaced Turkish profile and filename while preserving the next line',()=>{
 const clean=new OutputFilter([]).clean('stdout: C:\\Users\\Sentetik Kullanıcı\\Desktop\\örnek çıktı.txt\nç Ç ğ Ğ ı İ ö Ö ş Ş ü Ü');
 assert.match(clean,/\[LOCAL PATH\]/);assert.doesNotMatch(clean,/Kullanıcı|Desktop|örnek çıktı/);assert.ok(clean.endsWith('ç Ç ğ Ğ ı İ ö Ö ş Ş ü Ü'));
});
import { parseConfig, authorize } from '../src/config.ts';
import { childEnvironment, splitMessage, OutputFilter, AuditLog } from '../src/security.ts';

const input = () => ({ version: 1, liveEnabled: false, mode: 'read-only', allowedUserIds: ['12345'], allowedChatIds: ['12345'], projects: [{ id: 'demo', root: 'C:\\Projects\\Demo' }], codexExecutable: 'C:\\Tools\\codex.exe' });

test('file transfer configuration is bounded and only names existing project IDs',()=>{
  assert.equal(parseConfig({...input(),fileTransfers:{enabled:true,uploadProjectIds:['demo'],maxBytes:4096}}).fileTransfers?.maxBytes,4096);
  for(const fileTransfers of [{enabled:true,uploadProjectIds:['foreign']},{enabled:true,uploadProjectIds:['demo'],maxBytes:99_000_000},{enabled:'true',uploadProjectIds:['demo']},{enabled:true,uploadProjectIds:['demo','demo']},{enabled:true,uploadProjectIds:['demo'],unknown:true}])assert.throws(()=>parseConfig({...input(),fileTransfers}));
});

test('per-project permission limits accept only supported explicit capabilities',()=>{
  for(const maxPermission of ['read-only','workspace-write','full-access']){
    const config=parseConfig({...input(),projects:[{...input().projects[0],maxPermission}]});
    assert.equal(config.projects[0]?.maxPermission,maxPermission);
  }
  assert.throws(()=>parseConfig({...input(),projects:[{...input().projects[0],maxPermission:'anything'}]}));
  assert.throws(()=>parseConfig({...input(),projects:[{...input().projects[0],maxPermission:['full-access']}]}));
});

test('approved project paths are visible only on exact structured metadata lines',()=>{
  const filter=new OutputFilter([]),root='C:\\Users\\Demo User\\Projects\\Allowed';
  const text=`Proje: demo\nKlasör: ${root}`;
  assert.equal(filter.cleanProjectMetadata(text,[root]),text);
  assert.doesNotMatch(filter.clean(text),/C:\\Users/);
  assert.doesNotMatch(filter.cleanProjectMetadata(`Klasör: ${root}\\private.txt`,[root]),/C:\\Users/);
  assert.doesNotMatch(filter.cleanProjectMetadata('Klasör: C:\\Users\\Other\\Documents', [root]),/C:\\Users/);
});

test('structured path visibility never restores a secret filtered from a path',()=>{
  const secret='KNOWN_PATH_SECRET',root=`C:\\Users\\Demo\\${secret}`;
  const filter=new OutputFilter([secret]);
  assert.doesNotMatch(filter.cleanProjectMetadata(`Klasör: ${root}`,[root]),/KNOWN_PATH_SECRET/);
});

test('configuration rejects missing, empty, malformed and numeric allowlists', () => {
  for (const bad of [[], [''], ['alice'], ['-12'], ['0'], ['1.2'], [12345], ['9007199254740992']]) {
    assert.throws(() => parseConfig({ ...input(), allowedUserIds: bad }));
    assert.throws(() => parseConfig({ ...input(), allowedChatIds: bad }));
  }
  assert.throws(() => parseConfig({ ...input(), allowedUserIds: undefined }));
});

test('configuration cannot enable shell wrappers, broader sandboxes or token fields', () => {
  assert.throws(() => parseConfig({ ...input(), codexExecutable: 'C:\\Tools\\codex.cmd' }));
  assert.throws(() => parseConfig({ ...input(), sandbox: 'danger-full-access' }));
  assert.throws(() => parseConfig({ ...input(), token: 'canary' }));
  assert.throws(() => parseConfig({ ...input(), projects: [{ id: 'all', root: 'C:\\' }] }));
  assert.throws(() => parseConfig({ ...input(), mode: 'unrestricted' }));
});

test('authorization requires private chat and both numeric user and chat identities', () => {
  const config = parseConfig(input());
  assert.equal(authorize(config, { from: { id: 12345 }, chat: { id: 12345, type: 'private' } }), true);
  for (const message of [
    { from: { id: 55 }, chat: { id: 12345, type: 'private' } },
    { from: { id: 12345 }, chat: { id: 55, type: 'private' } },
    { from: { id: 12345 }, chat: { id: 12345, type: 'group' } },
    { chat: { id: 12345, type: 'private' } },
    { from: { id: '12345' }, chat: { id: 12345, type: 'private' } },
  ]) assert.equal(authorize(config, message), false);
});

test('editor schema declaration is accepted only for the shipped schema', () => {
  assert.equal(parseConfig({ ...input(), $schema: './config.schema.json' }).mode, 'read-only');
  assert.throws(() => parseConfig({ ...input(), $schema: 'https://untrusted.example/schema' }));
});

test('child environment preserves Windows runtime and excludes all unsolicited secrets', () => {
  const env = childEnvironment({ PATH: 'C:\\Tools', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\Demo', TEMP: 'C:\\Temp', TELEGRAM_BOT_TOKEN: 'bot-canary', OPENAI_API_KEY: 'api-canary', CODEX_WEBUI_PASSWORD: 'web-canary', CLOUDFLARE_TOKEN: 'cf-canary', NODE_OPTIONS: '--import=evil.js', CODEX_HOME: 'C:\\Users\\Demo\\.codex' });
  assert.deepEqual(env, { PATH: 'C:\\Tools', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\Demo', TEMP: 'C:\\Temp', CODEX_HOME: 'C:\\Users\\Demo\\.codex' });
});

test('message splitting respects UTF-16 Telegram budget and never tears a surrogate pair', () => {
  const text = 'x'.repeat(4095) + '😀' + 'e\u0301'.repeat(5000);
  const parts = splitMessage(text);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(x => x.length > 0 && x.length <= 4096 && !/[\uD800-\uDBFF]$/.test(x) && !/^[\uDC00-\uDFFF]/.test(x)));
  assert.deepEqual(splitMessage(''), []);
});

test('outbound filtering removes known and patterned secrets including URL paths and PEM blocks', () => {
  const filter = new OutputFilter(['123456:CANARY_BOT_SECRET_abcdefghijklmnopqrstuvwxyz']);
  const result = filter.clean('https://api.telegram.org/bot123456:CANARY_BOT_SECRET_abcdefghijklmnopqrstuvwxyz/getUpdates\npassword=hunter-canary\nAuthorization: Bearer jwt-canary\n-----BEGIN PRIVATE KEY-----\nkey-canary\n-----END PRIVATE KEY-----\nNormal answer.');
  assert.doesNotMatch(result, /CANARY|hunter|jwt-canary|key-canary/);
  assert.match(result, /Normal answer/);
});

test('audit logger uses structured metadata only and ignores arbitrary strings and exceptions', () => {
  const lines: string[] = [];
  const log = new AuditLog(line => lines.push(line));
  log.event('transport_error', { code: 'disconnected', updateId: 12, error: new Error('canary-secret'), text: 'private-prompt', detail: 'bot-token' } as never);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0]!, /canary|private-prompt|bot-token|stack/);
  assert.equal(JSON.parse(lines[0]!).code, 'disconnected');
});

test('control character normalization cannot reconstruct a known secret after filtering', () => {
  const token = '12345:OFFLINE_SECRET_abcdefghijklmnopqrstuvwxyz';
  const filter = new OutputFilter([token]);
  for (const insertion of ['\u0000', '\u001b[31m', '\u200b']) {
    const result = filter.clean(token.slice(0, 17) + insertion + token.slice(17));
    assert.doesNotMatch(result, /OFFLINE_SECRET/);
    assert.ok(!result.includes(token));
  }
});
