import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { Bridge } from '../src/bridge.ts';
import { StdioRpc } from '../src/rpc.ts';
import { StateStore } from '../src/store.ts';
import { ProjectCatalog } from '../src/catalog.ts';
import { OutputFilter, AuditLog } from '../src/security.ts';
import type { BridgeConfig } from '../src/config.ts';
import { projectDir, temporary, until } from './helpers.ts';

const owner = '12345:12345';
test('terminal turn items supply final answer even without preceding item-completed', async t => {
  const x = await setup(t, 'terminal-items');
  await x.select(); await x.bridge.handle(update(3, '/ask terminal ordering'));
  await until(() => x.store.latest(owner)?.state === 'completed'); await x.bridge.flush();
  assert.equal(x.messages.join('\n').split('Final visible answer.').length - 1, 1);
});
function update(id: number, text: string, user = 12345, chat = 12345, type = 'private'): unknown { return { update_id: id, message: { message_id: id, from: { id: user }, chat: { id: chat, type }, text } }; }
async function setup(t: TestContext, scenario = 'normal', mode: 'read-only' | 'observe' = 'read-only', seed?: (store: StateStore) => void, flags: Partial<BridgeConfig> = {}) {
  const folder = temporary(t, async () => { await bridge.stop(); await rpc.close(); store.close(); });
  const trace = path.join(folder, 'trace.jsonl');
  const rpc = new StdioRpc({ command: process.execPath, args: [path.join(projectDir, 'tests/fixtures/fake-app-server.mjs'), scenario, folder, trace], options: { cwd: folder } }, 1000);
  const store = new StateStore(path.join(folder, 'state.sqlite'));
  seed?.(store);
  const messages: string[] = [], logs: string[] = [],documents:{name:string;mime:string;bytes:Buffer}[]=[],downloads:string[]=[];
  let sendGate: Promise<void> | undefined,documentGate:Promise<void>|undefined;
  const config: BridgeConfig = { version: 1, liveEnabled: false, mode, allowedUserIds: ['12345'], allowedChatIds: ['12345'], projects: [{ id: 'demo', root: folder }], codexExecutable: 'C:\\Tools\\codex.exe', ...flags };
  const menus: { text: string; buttons: { text: string; callback_data: string }[][] }[] = [];
  const bridge = new Bridge(config, store, rpc, new ProjectCatalog(config.projects), { async send(_chat: string, text: string) { messages.push(text); await sendGate; return messages.length; }, async menu(_chat, text, buttons) { menus.push({ text, buttons }); await sendGate; return menus.length; },async document(_chat,bytes,name,mime){documents.push({bytes,name,mime});await documentGate;return documents.length;},async download(fileId){downloads.push(fileId);return Buffer.from('UPLOAD_TEST_OK');} }, new OutputFilter(['KNOWN_SECRET_CANARY']), new AuditLog(line => logs.push(line)));
  await rpc.start();
  await bridge.initialize();
  const requests = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const select = async () => { await bridge.handle(update(1, '/threads')); await bridge.handle(update(2, '/use 1')); };
  return { bridge, rpc, store, config, folder, messages, menus, logs, documents, downloads, requests, select, pauseDocumentDelivery:(gate:Promise<void>)=>{documentGate=gate;},pauseDelivery: (gate: Promise<void>) => { sendGate = gate; } };
}

test('unauthorized, group and forged callback input cannot query threads or receive metadata', async t => {
  const x = await setup(t);
  await x.bridge.handle(update(1, '/threads', 99));
  await x.bridge.handle(update(2, '/threads', 12345, 99));
  await x.bridge.handle(update(3, '/threads', 12345, 12345, 'group'));
  await x.bridge.handle({ update_id: 4, callback_query: { from: { id: 12345 }, data: 'approve' } });
  assert.equal(x.messages.length, 0);
  assert.equal(x.requests().filter(x => x.method === 'thread/list').length, 0);
});

test('selection and history are read-only and history omits reasoning and terminal output', async t => {
  const x = await setup(t);
  await x.select();
  await x.bridge.handle(update(3, '/where'));
  await x.bridge.handle(update(4, '/history 3'));
  assert.equal(x.store.selected(owner), 'thread-a');
  assert.equal(x.requests().filter(x => x.method === 'thread/resume' || x.method === 'turn/start').length, 0);
  assert.match(x.messages.join('\n'), /Earlier visible answer/);
  assert.doesNotMatch(x.messages.join('\n'), /PRIVATE_HISTORY|PRIVATE_COMMAND/);
  assert.match(x.messages.join('\n'),/Başlık: UNTRUSTED_TITLE_CANARY/);
});

test('duplicate ask runs exactly once and sends filtered final answer and terminal state', async t => {
  const x = await setup(t);
  await x.select();
  await Promise.all([x.bridge.handle(update(3, '/ask harmless prompt')), x.bridge.handle(update(3, '/ask harmless prompt'))]);
  await until(() => x.store.latest(owner)?.state === 'completed');
  await x.bridge.flush();
  const starts = x.requests().filter(x => x.method === 'turn/start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].params.approvalPolicy, 'on-request');
  assert.equal(starts[0].params.approvalsReviewer, 'user');
  assert.equal(starts[0].params.sandboxPolicy.type, 'readOnly');
  assert.equal(starts[0].params.permissions, undefined);
  assert.match(x.messages.join('\n'), /Final visible answer/);
  assert.doesNotMatch(x.messages.join('\n'), /answer-secret|PRIVATE_REASONING|RAW_TERMINAL|PRIVATE_COMMAND/);
  assert.doesNotMatch(x.logs.join('\n'), /harmless prompt|answer-secret|PRIVATE_/);
});

for (const scenario of ['locked', 'active']) test(`${scenario} external thread is not forced or given a turn`, async t => {
  const x = await setup(t, scenario);
  await x.select();
  await x.bridge.handle(update(3, '/ask should not run'));
  await until(() => x.store.latest(owner)?.state === 'failed');
  assert.equal(x.requests().filter(x => x.method === 'turn/start').length, 0);
  assert.equal(x.requests().filter(x => /force|delete|archive/.test(x.method ?? '')).length, 0);
});

test('observe mode never resumes or starts a turn', async t => {
  const x = await setup(t, 'normal', 'observe');
  await x.select();
  await x.bridge.handle(update(3, '/ask no'));
  assert.equal(x.store.latest(owner), undefined);
  assert.equal(x.requests().filter(x => x.method === 'thread/resume' || x.method === 'turn/start').length, 0);
});

test('cancel only interrupts owned thread and turn, and leaves terminal interrupted state', async t => {
  const x = await setup(t, 'slow');
  await x.bridge.handle(update(1, '/cancel'));
  assert.equal(x.requests().filter(x => x.method === 'turn/interrupt').length, 0);
  await x.bridge.handle(update(2, '/threads'));
  await x.bridge.handle(update(3, '/use 1'));
  await x.bridge.handle(update(4, '/ask wait'));
  await until(() => x.store.latest(owner)?.state === 'running');
  await x.bridge.handle(update(5, '/cancel'));
  await until(() => x.store.latest(owner)?.state === 'interrupted');
  assert.deepEqual(x.requests().find(x => x.method === 'turn/interrupt').params, { threadId: 'thread-a', turnId: 'owned-turn' });
});

for (const scenario of ['failed', 'reject-turn']) test(`${scenario} reports failure rather than completion`, async t => {
  const x = await setup(t, scenario);
  await x.select(); await x.bridge.handle(update(3, '/ask fail safely'));
  await until(() => x.store.latest(owner)?.state === 'failed'); await x.bridge.flush();
  assert.doesNotMatch(x.messages.join('\n'), /PRIVATE_ERROR_CANARY/);
  assert.ok(x.messages.some(s => /başarısız|reddedildi/i.test(s)));
});

test('early completion before start response cannot regress the job to running', async t => {
  const x = await setup(t, 'earlycomplete');
  await x.select(); await x.bridge.handle(update(3, '/ask race'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().filter(x => x.method === 'turn/start').length, 1);
});

test('lost app-server connection quarantines the job and blocks another ask without replay', async t => {
  const x = await setup(t, 'disconnect');
  await x.select(); await x.bridge.handle(update(3, '/ask uncertain'));
  await until(() => x.store.latest(owner)?.state === 'uncertain');
  await x.bridge.handle(update(4, '/ask do not retry'));
  assert.equal(x.requests().filter(x => x.method === 'turn/start').length, 1);
  assert.equal(x.store.blockingJobs().length, 1);
});

test('server command approval is declined without exposing command or accepting callbacks', async t => {
  const x = await setup(t, 'approval');
  await x.select(); await x.bridge.handle(update(3, '/ask approval'));
  await until(() => x.store.latest(owner)?.state === 'completed'); await x.bridge.flush();
  assert.deepEqual(x.requests().find(x => x.id === 'srv-approval').result, { decision: 'decline' });
  assert.doesNotMatch(x.messages.join('\n'), /DANGEROUS_COMMAND_CANARY/);
});

test('cancel reaches own running turn even while Telegram acknowledgement is blocked', async t => {
  const x = await setup(t, 'slow');
  await x.select();
  let release!: () => void;
  x.pauseDelivery(new Promise<void>(resolve => { release = resolve; }));
  const ask = x.bridge.handle(update(3, '/ask wait'));
  await until(() => x.store.latest(owner)?.state === 'running');
  const cancel = x.bridge.handle(update(4, '/cancel'));
  try { await until(() => x.store.latest(owner)?.state === 'interrupted', 500); }
  finally { release(); await Promise.all([ask, cancel]); }
});

for (const [scenario, expected] of [
  ['approval-file', { result: { decision: 'decline' } }],
  ['approval-permissions', { result: { permissions: {}, scope: 'turn' } }],
  ['approval-unknown', { error: { code: -32601, message: 'Remote approval and interactive input are disabled in this bridge.' } }],
] as const) test(`${scenario} is denied with the appropriate protocol response`, async t => {
  const x = await setup(t, scenario);
  await x.select(); await x.bridge.handle(update(3, '/ask safe denial'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  const reply = x.requests().find(x => x.id === 'srv-approval');
  assert.deepEqual(reply, { id: 'srv-approval', ...expected });
});

test('restart reconciles a known completed turn through read-only history and never replays input', async t => {
  const x = await setup(t, 'recovered', 'read-only', store => {
    const job = store.createJob(10, owner, 'thread-a', '12345');
    store.transition(job.id, 'starting'); store.transition(job.id, 'running', 'owned-turn');
  });
  assert.equal(x.store.latest(owner)?.state, 'completed');
  assert.equal(x.requests().filter(x => x.method === 'turn/start' || x.method === 'thread/resume').length, 0);
});

function callback(id: number, data: string, user = 12345, type = 'private', chat = 12345): unknown {
  return { update_id: id, callback_query: { id: `cb-${id}`, from: { id: user }, message: { message_id: 42, chat: { id: chat, type } }, data } };
}

test('permission buttons change the actual profile; unauthorized callbacks cannot change it', async t => {
  const x = await setup(t, 'normal', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(update(3, '/permissions'));
  assert.ok(x.menus.some(menu => menu.buttons.flat().some(button => button.callback_data === 'mode:workspace-write')));
  await x.bridge.handle(callback(4, 'mode:workspace-write', 99));
  await x.bridge.handle(callback(5, 'mode:workspace-write'));
  await x.bridge.handle(update(6, '/ask workspace'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  const start = x.requests().find(request => request.method === 'turn/start');
  assert.equal(start.params.sandboxPolicy.type, 'workspaceWrite');
  assert.equal(start.params.approvalsReviewer, 'user');
});

test('full access requires a separate one-use confirmation and reverts after one fake turn', async t => {
  const x = await setup(t, 'normal', 'read-only', undefined, { enableFullAccess: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('full:'));
  assert.ok(button); assert.equal(x.requests().filter(request => request.method === 'turn/start').length, 0);
  await x.bridge.handle(callback(4, button.callback_data, 99));
  await x.bridge.handle(callback(5, button.callback_data));
  await x.bridge.handle(update(6, '/ask full fake only'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().find(request => request.method === 'turn/start').params.sandboxPolicy.type, 'dangerFullAccess');
  await x.bridge.handle(update(7, '/status')); await x.bridge.flush();
  assert.match(x.messages.at(-1) ?? '', /read-only/);
  await x.bridge.handle(callback(8, button.callback_data));
  await x.bridge.handle(update(9, '/ask safe again'));
  await until(() => x.requests().filter(request => request.method === 'turn/start').length === 2);
  assert.equal(x.requests().filter(request => request.method === 'turn/start')[1].params.sandboxPolicy.type, 'readOnly');
});

test('active turn blocks mode changes and Full Access is locally gated by default', async t => {
  const x = await setup(t, 'slow');
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  assert.equal(x.menus.flatMap(menu => menu.buttons.flat()).filter(button => button.callback_data.startsWith('full:')).length, 0);
  await x.bridge.handle(update(4, '/ask wait')); await until(() => x.store.latest(owner)?.state === 'running');
  await x.bridge.handle(callback(5, 'mode:observe'));
  await x.bridge.handle(update(6, '/status')); await x.bridge.flush();
  assert.match(x.messages.at(-1) ?? '', /read-only/);
});

test('model and reasoning choices use live catalog and reach turn parameters', async t => {
  const x = await setup(t);
  await x.select(); await x.bridge.handle(update(3, '/model test-model'));
  await x.bridge.handle(update(4, '/reasoning high'));
  await x.bridge.handle(update(5, '/ask configured'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  const start = x.requests().find(request => request.method === 'turn/start');
  assert.equal(start.params.model, 'test-model'); assert.equal(start.params.effort, 'high');
  await x.bridge.handle(update(6, '/answer')); await x.bridge.flush();
  assert.match(x.messages.at(-1) ?? '', /Final visible answer/);
  assert.equal(x.requests().filter(request => request.method === 'turn/start').length, 1);
});

test('new thread uses allowlisted project and read-only profile', async t => {
  const x = await setup(t);
  await x.bridge.handle(update(1, '/new demo'));
  assert.equal(x.store.selected(owner), 'thread-a');
  const started = x.requests().find(request => request.method === 'thread/start');
  assert.equal(started.params.sandbox, 'read-only');
  assert.equal(started.params.approvalsReviewer, 'user');
});

test('workspace approval is actor-bound and replies accept only after its one-use button', async t => {
  const x = await setup(t, 'approval', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write'));
  await x.bridge.handle(update(4, '/ask request explicit approval'));
  await until(() => x.menus.some(menu => menu.buttons.flat().some(button => button.callback_data.startsWith('approve:'))));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('approve:'))!;
  await x.bridge.handle(callback(5, button.callback_data, 99));
  assert.equal(x.requests().some(request => request.id === 'srv-approval'), false);
  await x.bridge.handle(callback(6, button.callback_data));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.deepEqual(x.requests().find(request => request.id === 'srv-approval').result, { decision: 'accept' });
  await x.bridge.handle(callback(7, button.callback_data));
  assert.equal(x.requests().filter(request => request.id === 'srv-approval').length, 1);
});

test('inherited automatic reviewer is rejected before a model turn starts', async t => {
  const x = await setup(t, 'reviewer-mismatch');
  await x.select(); await x.bridge.handle(update(3, '/ask blocked'));
  await until(() => x.store.latest(owner)?.state === 'failed');
  assert.equal(x.requests().filter(request => request.method === 'turn/start').length, 0);
});

test('selecting another thread resets a Full Access lease to read-only', async t => {
  const x = await setup(t, 'normal', 'read-only', undefined, { enableFullAccess: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('full:'))!;
  await x.bridge.handle(callback(4, button.callback_data));
  await x.bridge.handle(update(5, '/threads')); await x.bridge.handle(update(6, '/use 2'));
  await x.bridge.handle(update(7, '/status')); await x.bridge.flush();
  assert.match(x.messages.at(-1) ?? '', /read-only/);
});

test('long final answer is complete and persisted for explicit retrieval without replay', async t => {
  const x = await setup(t, 'long-answer');
  await x.select(); await x.bridge.handle(update(3, '/ask long'));
  await until(() => x.store.latest(owner)?.state === 'completed'); await x.bridge.flush();
  const answer = x.store.value(`answer:${x.store.latest(owner)!.id}`)!;
  assert.equal(answer.split('LONG_VISIBLE_').length - 1, 4000);
  assert.ok(x.messages.every(message => message.length <= 4096));
  assert.match(x.store.value(`receipt:${x.store.latest(owner)!.id}`) ?? '', /messageIds/);
});

test('completion reconciles the visible final message from summary history without raw tools', async t => {
  const x = await setup(t, 'late-final');
  await x.select(); await x.bridge.handle(update(3, '/ask reordered'));
  await until(() => x.store.latest(owner)?.state === 'completed'); await x.bridge.flush();
  assert.match(x.messages.join('\n'), /Late final answer/);
  assert.ok(x.requests().some(request => request.method === 'thread/turns/list' && request.params.itemsView === 'summary'));
});

test('Full Access expiry interrupts only its own fake running turn and returns to read-only', async t => {
  const x = await setup(t, 'slow', 'read-only', undefined, { enableFullAccess: true, fullAccessSeconds: 1 });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('full:'))!;
  await x.bridge.handle(callback(4, button.callback_data));
  await x.bridge.handle(update(5, '/ask wait for expiry'));
  await until(() => x.store.latest(owner)?.state === 'running');
  await until(() => x.store.latest(owner)?.state === 'interrupted');
  assert.deepEqual(x.requests().find(request => request.method === 'turn/interrupt').params, { threadId: 'thread-a', turnId: 'owned-turn' });
  await x.bridge.handle(update(6, '/status')); await x.bridge.flush();
  assert.match(x.messages.at(-1) ?? '', /read-only/);
});

test('another authorized owner cannot clear the first owner Full Access deadline', async t => {
  const x = await setup(t, 'slow', 'read-only', undefined, { enableFullAccess: true, fullAccessSeconds: 1, allowedUserIds: ['12345', '54321'], allowedChatIds: ['12345', '54321'] });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  let button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('full:'))!;
  await x.bridge.handle(callback(4, button.callback_data));
  await x.bridge.handle(update(5, '/threads', 54321, 54321)); await x.bridge.handle(update(6, '/use 1', 54321, 54321));
  await x.bridge.handle(callback(7, 'mode:full-access', 54321, 'private', 54321));
  button = x.menus.flatMap(menu => menu.buttons.flat()).filter(button => button.callback_data.startsWith('full:')).at(-1)!;
  await x.bridge.handle(callback(8, button.callback_data, 54321, 'private', 54321));
  await x.bridge.handle(update(9, '/ask first owner'));
  await until(() => x.store.latest(owner)?.state === 'interrupted');
});

test('permission menu delivery cannot block cancellation of an active job', async t => {
  const x = await setup(t, 'slow');
  await x.select(); await x.bridge.handle(update(3, '/ask wait'));
  await until(() => x.store.latest(owner)?.state === 'running');
  let release!: () => void; x.pauseDelivery(new Promise<void>(resolve => { release = resolve; }));
  const menu = x.bridge.handle(update(4, '/permissions')), cancel = x.bridge.handle(update(5, '/cancel'));
  try { await until(() => x.store.latest(owner)?.state === 'interrupted', 500); }
  finally { release(); await Promise.all([menu, cancel]); }
});

test('changing model explicitly applies its default reasoning effort to an existing thread', async t => {
  const x = await setup(t);
  await x.select(); await x.bridge.handle(update(3, '/model test-model'));
  await x.bridge.handle(update(4, '/ask default effort'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().find(request => request.method === 'turn/start').params.effort, 'low');
});

for (const scenario of ['timeout-no-turn-id', 'timeout-observed-turn','timeout-observed-turn-batched-interrupt']) test(`ambiguous Full Access ${scenario} closes only its own worker and prevents replay`, async t => {
  const x = await setup(t, scenario, 'read-only', undefined, { enableFullAccess: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('full:'))!;
  await x.bridge.handle(callback(4, button.callback_data)); await x.bridge.handle(update(5, '/ask ambiguous'));
  await until(() => ['uncertain', 'interrupted'].includes(x.store.latest(owner)?.state ?? ''));
  await until(() => x.requests().some(request => request.method === 'turn/start'));
  await x.bridge.flush();
  assert.equal(x.config.executionEnabled,false,'an ambiguous Full dispatch must remain quarantined even when interrupt acknowledges first');
  await assert.rejects(x.rpc.request('fixture/echo', {}), /disconnected/);
  assert.equal(x.requests().filter(request => request.method === 'turn/start').length, 1);
  if (scenario.startsWith('timeout-observed-turn')) assert.deepEqual(x.requests().find(request => request.method === 'turn/interrupt').params, { threadId: 'thread-a', turnId: 'owned-turn' });
});

for (const scenario of ['approval-file', 'approval-file-batched']) test(`workspace file approval requires reviewable project diff and supports explicit diff retrieval (${scenario})`, async t => {
  const x = await setup(t, scenario, 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write'));
  await x.bridge.handle(update(4, '/ask file change'));
  await until(() => x.menus.some(menu => menu.buttons.flat().some(button => button.callback_data.startsWith('approve:'))));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('approve:'))!;
  await x.bridge.handle(callback(5, button.callback_data));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.deepEqual(x.requests().find(request => request.id === 'srv-approval').result, { decision: 'accept' });
  await x.bridge.handle(update(6, '/diff')); await x.bridge.flush();
  assert.match(x.messages.at(-1) ?? '', /demo.txt/); assert.match(x.messages.at(-1) ?? '', /hello/);
});

test('file approval cannot silently grant a new root for the session', async t => {
  const x = await setup(t, 'approval-file-grantroot', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write'));
  await x.bridge.handle(update(4, '/ask deny grant root'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.deepEqual(x.requests().find(request => request.id === 'srv-approval').result, { decision: 'decline' });
});

test('normal private text is a prompt in selected read-only chat and observe still blocks it', async t => {
  const x = await setup(t);
  await x.select(); await x.bridge.handle(update(3, 'Reply with a greeting'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().find(request => request.method === 'turn/start').params.input[0].text, 'Reply with a greeting');
  const observe = await setup(t, 'normal', 'observe');
  await observe.select(); await observe.bridge.handle(update(3, 'Do not execute'));
  assert.equal(observe.requests().some(request => request.method === 'turn/start'), false);
});

test('test button requires authorized callback and read-only mode', async t => {
  const x = await setup(t);
  await x.select(); await x.bridge.handle(callback(3, 'test:read-only', 99));
  assert.equal(x.requests().some(request => request.method === 'turn/start'), false);
  await x.bridge.handle(callback(4, 'test:read-only'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.match(x.requests().find(request => request.method === 'turn/start').params.input[0].text, /TELEGRAM_CODEX_LOOP_OK/);
});

for (const scenario of ['wider-network', 'wider-roots']) test(`effective policy ${scenario} is rejected before dispatch`, async t => {
  const x = await setup(t, scenario, 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); if (scenario === 'wider-roots') await x.bridge.handle(callback(3, 'mode:workspace-write'));
  await x.bridge.handle(update(4, '/ask deny widened policy'));
  await until(() => x.store.latest(owner)?.state === 'failed');
  assert.equal(x.requests().some(request => request.method === 'turn/start'), false);
});

for (const scenario of ['approval-file-outside-move', 'approval-file-metadata-move', 'approval-file-unknown-kind']) test(`${scenario} is declined`, async t => {
  const x = await setup(t, scenario, 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write'));
  await x.bridge.handle(update(4, '/ask reject unsafe patch'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.deepEqual(x.requests().find(request => request.id === 'srv-approval').result, { decision: 'decline' });
});

test('junction into project metadata cannot become an approvable file preview', async t => {
  const x = await setup(t, 'approval-file-junction', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select();
  const folder = x.folder;
  mkdirSync(path.join(folder, '.git')); symlinkSync(path.join(folder, '.git'), path.join(folder, 'alias'), 'junction');
  await x.bridge.handle(callback(3, 'mode:workspace-write')); await x.bridge.handle(update(4, '/ask reject junction'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.deepEqual(x.requests().find(request => request.id === 'srv-approval').result, { decision: 'decline' });
});

test('final answer survives many commentary messages', async t => {
  const x = await setup(t, 'many-commentary');
  await x.select(); await x.bridge.handle(update(3, '/ask many status messages'));
  await until(() => x.store.latest(owner)?.state === 'completed'); await x.bridge.flush();
  assert.match(x.messages.join('\n'), /Final visible answer/);
  assert.doesNotMatch(x.store.value(`answer:${x.store.latest(owner)!.id}`) ?? '', /COMMENTARY_ONLY/);
});

test('restart completion recovery restores visible answer without re-executing prompt', async t => {
  const x = await setup(t, 'recovered', 'read-only', store => {
    const job = store.createJob(10, owner, 'thread-a', '12345'); store.transition(job.id, 'starting'); store.transition(job.id, 'running', 'owned-turn');
  });
  await x.bridge.handle(update(11, '/answer')); await x.bridge.flush();
  assert.match(x.messages.join('\n'), /Earlier visible answer/);
  assert.equal(x.requests().some(request => request.method === 'turn/start'), false);
});

test('a changed file item invalidates the already displayed approval preview', async t => {
  const x = await setup(t, 'approval-file-stale', 'read-only', undefined, { enableWorkspaceWrite: true });
  let changed = false; x.rpc.on('notification', event => { if (event.method === 'fixture/fileChanged') changed = true; });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write')); await x.bridge.handle(update(4, '/ask stale preview'));
  await until(() => changed && x.menus.some(menu => menu.buttons.flat().some(button => button.callback_data.startsWith('approve:'))));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('approve:'))!;
  await x.bridge.handle(callback(5, button.callback_data));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.deepEqual(x.requests().find(request => request.id === 'srv-approval').result, { decision: 'decline' });
});

test('new unsaved native thread receives its first prompt without rollout resume', async t => {
  const x = await setup(t, 'native-fresh');
  await x.bridge.handle(update(1, '/new demo')); await x.bridge.handle(update(2, 'first prompt'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().filter(request => request.method === 'thread/resume').length, 0);
});

test('native loaded-thread mode changes refresh only the owned idle worker', async t => {
  const x = await setup(t, 'native-loaded', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(update(3, '/ask readonly'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  await x.bridge.handle(callback(4, 'mode:workspace-write')); await x.bridge.handle(update(5, '/ask workspace'));
  await until(() => x.store.latest(owner)?.updateId === 5 && x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().filter(request => request.method === 'initialize').length, 2);
  assert.equal(x.requests().filter(request => request.method === 'turn/start').at(-1).params.sandboxPolicy.type, 'workspaceWrite');
});

test('idle Full Access expiry stays bounded when the wall clock moves backwards', async t => {
  const originalNow = Date.now; let rollback = 0;
  t.mock.method(Date, 'now', () => originalNow() - rollback);
  const x = await setup(t, 'normal', 'read-only', undefined, { enableFullAccess: true, fullAccessSeconds: 1 });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('full:'))!;
  await x.bridge.handle(callback(4, button.callback_data)); rollback = 3600000;
  await until(() => JSON.parse(x.store.value(`session:${owner}`) ?? '{}').mode === 'read-only');
});

test('released native loaded thread refreshes the owned worker before a mode change', async t => {
  const x = await setup(t, 'native-loaded', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(update(3, '/ask readonly'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  await x.bridge.handle(update(4, '/release'));
  await x.bridge.handle(callback(5, 'mode:workspace-write'));
  await x.bridge.handle(update(6, '/ask workspace after release'));
  await until(() => x.store.latest(owner)?.updateId === 6 && ['completed', 'failed'].includes(x.store.latest(owner)!.state));
  assert.equal(x.store.latest(owner)?.state, 'completed');
  assert.equal(x.requests().filter(request => request.method === 'initialize').length, 2);
});

test('release closes the owned idle worker and next prompt resubscribes in the same mode', async t => {
  const x = await setup(t, 'native-loaded');
  await x.select(); await x.bridge.handle(update(3, '/ask first'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  await x.bridge.handle(update(4, '/release')); await x.bridge.handle(update(5, '/ask second'));
  await until(() => x.store.latest(owner)?.updateId === 5 && x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().filter(request => request.method === 'thread/resume').length, 2);
  assert.equal(x.requests().filter(request => request.method === 'initialize').length, 2);
});

test('navigation menus select an allowlisted thread and model without accepting forged callbacks', async t => {
  const x = await setup(t);
  await x.bridge.handle(update(1, '/threads')); await x.bridge.flush();
  const threadButton = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.text.includes('thread-a'));
  assert.ok(threadButton);
  await x.bridge.handle(callback(2, threadButton.callback_data, 99));
  assert.equal(x.store.selected(owner), undefined);
  await x.bridge.handle(callback(3, threadButton.callback_data));
  assert.equal(x.store.selected(owner), 'thread-a');
  await x.bridge.handle(update(4, '/model')); await x.bridge.flush();
  const modelButton = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.text === 'test-model');
  assert.ok(modelButton);
  await x.bridge.handle(callback(5, modelButton.callback_data));
  assert.equal(JSON.parse(x.store.value(`model:${owner}`)!).model, 'test-model');
});

test('project menu creates a read-only thread and stale navigation cannot select another list entry', async t => {
  const x = await setup(t);
  await x.bridge.handle(update(1, '/new')); await x.bridge.flush();
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.text === 'Yeni: demo');
  assert.ok(button);
  await x.bridge.handle(callback(2, button.callback_data));
  assert.equal(x.store.selected(owner), 'thread-a');
  assert.equal(x.requests().find(request => request.method === 'thread/start').params.sandbox, 'read-only');
  await x.bridge.handle(callback(3, button.callback_data));
  assert.equal(x.requests().filter(request => request.method === 'thread/start').length, 1);
});

test('job policy evidence binds mode to its owned turn without storing the prompt', async t => {
  const x = await setup(t);
  await x.select(); await x.bridge.handle(update(3, '/ask DO_NOT_RETAIN_THIS_PROMPT'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  const job = x.store.latest(owner)!;
  const proof = JSON.parse(x.store.value(`policy:${job.id}`) ?? '{}');
  assert.equal(proof.threadId, job.threadId); assert.equal(proof.turnId, job.turnId);
  assert.equal(proof.requestedProfile, ':read-only');
  assert.equal(proof.resumeSandboxType, 'readOnly');
  assert.doesNotMatch(JSON.stringify(proof), /DO_NOT_RETAIN_THIS_PROMPT/);
  const activity = x.store.value('activity:3'); assert.ok(activity);
  assert.doesNotMatch(activity, /DO_NOT_RETAIN_THIS_PROMPT/);
});

test('server-resolved approval invalidates its request-bound button', async t => {
  const x = await setup(t, 'approval-file-resolved', 'read-only', undefined, { enableWorkspaceWrite: true });
  let resolved = false; x.rpc.on('notification', event => { if (event.method === 'serverRequest/resolved') resolved = true; });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write')); await x.bridge.handle(update(4, '/ask resolved request'));
  await until(() => resolved); await x.bridge.flush();
  const button = x.menus.flatMap(menu => menu.buttons.flat()).find(button => button.callback_data.startsWith('approve:'))!;
  assert.ok(button);
  await x.bridge.handle(callback(5, button.callback_data));
  await until(() => x.store.latest(owner)?.state === 'completed');
  assert.equal(x.requests().find(request => request.id === 'srv-approval').result.decision, 'decline');
  const job = x.store.latest(owner)!;
  const proof = JSON.parse(x.store.value(`approval:${job.id}:srv-approval`) ?? '{}');
  assert.equal(proof.requestId, 'srv-approval'); assert.equal(proof.decision, 'decline');
});

test('Full Access risk menu identifies selected thread and the DPAPI exposure', async t => {
  const x = await setup(t, 'normal', 'read-only', undefined, { enableFullAccess: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access')); await x.bridge.flush();
  const warning = x.menus.find(menu => menu.buttons.flat().some(button => button.callback_data.startsWith('full:')))!;
  assert.match(warning.text, /thread-a/); assert.match(warning.text, /DPAPI/);
  assert.equal(x.requests().filter(request => request.method === 'turn/start').length, 0);
});

test('local execution safety gate cannot be overridden by permissions callbacks or prompts', async t => {
  const x = await setup(t, 'normal', 'observe', undefined, { executionEnabled: false, enableWorkspaceWrite: true, enableFullAccess: true });
  await x.select();
  for (const [index, mode] of ['read-only', 'workspace-write', 'full-access'].entries()) await x.bridge.handle(callback(3 + index, `mode:${mode}`));
  await x.bridge.handle(update(7, '/ask must never dispatch')); await x.bridge.flush();
  assert.equal(x.requests().filter(request => request.method === 'turn/start').length, 0);
  assert.equal(x.menus.flatMap(menu => menu.buttons.flat()).some(button => button.callback_data.startsWith('full:')), false);
  assert.equal(JSON.parse(x.store.value(`session:${owner}`) ?? '{}').mode, 'observe');
});

test('resolution in the same RPC frame prevents registering an obsolete approval menu', async t => {
  const x = await setup(t, 'approval-file-resolved-batched', 'read-only', undefined, { enableWorkspaceWrite: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:workspace-write')); await x.bridge.handle(update(4, '/ask obsolete approval'));
  await until(() => x.store.latest(owner)?.state === 'completed'); await x.bridge.flush();
  assert.equal(x.menus.flatMap(menu => menu.buttons.flat()).some(button => button.callback_data.startsWith('approve:')), false);
  assert.equal(x.requests().find(request => request.id === 'srv-approval').result.decision, 'decline');
});

test('new and use cannot orphan a selected fresh thread before its first turn', async t => {
  const x = await setup(t);
  await x.bridge.handle(update(1, '/new demo')); await x.bridge.handle(update(2, '/new demo'));
  assert.equal(x.requests().filter(request => request.method === 'thread/start').length, 1);
  await x.bridge.handle(update(3, '/threads')); await x.bridge.handle(update(4, '/use 2'));
  assert.equal(x.store.selected(owner), 'thread-a');
  await x.bridge.handle(update(5, '/ask persist first'));
  await until(() => x.store.latest(owner)?.state === 'completed');
  await x.bridge.handle(update(6, '/release'));
  assert.equal(x.requests().filter(request => request.method === 'initialize').length, 2);
});

test('observe with a closed execution gate can release an unsaved fresh thread without a model turn', async t => {
  const x = await setup(t, 'native-fresh', 'observe', undefined, { executionEnabled: false });
  await x.bridge.handle(update(1, '/new demo')); await x.bridge.handle(update(2, '/release'));
  assert.equal(x.store.selected(owner), undefined);
  assert.equal(x.requests().filter(request => request.method === 'initialize').length, 2);
  assert.equal(x.requests().filter(request => request.method === 'turn/start' || request.method === 'thread/archive').length, 0);
  await x.bridge.handle(update(3, '/new demo'));
  assert.equal(x.requests().filter(request => request.method === 'thread/start').length, 2);
});

test('fresh native thread can offer Full Access confirmation before its first rollout', async t => {
  const x = await setup(t, 'native-fresh', 'read-only', undefined, { enableFullAccess: true });
  await x.bridge.handle(update(1, '/new demo')); await x.bridge.handle(callback(2, 'mode:full-access')); await x.bridge.flush();
  assert.ok(x.menus.flatMap(menu => menu.buttons.flat()).some(button => button.callback_data.startsWith('full:')));
});

test('completed Full Access closes the privileged owned worker before the next command', async t => {
  const x = await setup(t, 'normal', 'read-only', undefined, { enableFullAccess: true });
  await x.select(); await x.bridge.handle(callback(3, 'mode:full-access'));
  const button=x.menus.flatMap(menu=>menu.buttons.flat()).find(button=>button.callback_data.startsWith('full:'))!;
  await x.bridge.handle(callback(4, button.callback_data)); await x.bridge.handle(update(5, '/ask full fake'));
  await until(()=>x.store.latest(owner)?.state==='completed'); await x.bridge.flush();
  assert.equal(x.requests().filter(request=>request.method==='initialize').length, 2);
});

test('thread pages reach past the first hundred and explicit selection reaches index 1205', async t => {
  const x=await setup(t,'many-threads');
  await x.bridge.handle(update(1,'/threads')); await x.bridge.flush();
  for(let page=0;page<6;page++) {
    const next=x.menus.at(-1)?.buttons.flat().find(button=>button.text==='Sonraki');
    assert.ok(next,`missing page after ${page+1}`);
    await x.bridge.handle(callback(2+page,next.callback_data));await x.bridge.flush();
  }
  assert.ok(x.menus.at(-1)?.buttons.flat().some(button=>button.text.includes('thread-00121')));
  await x.bridge.handle(update(9,'/use 1205'));
  assert.equal(x.store.selected(owner),'thread-01205');
  assert.equal(x.requests().filter(request=>request.method==='turn/start').length,0);
  assert.ok(x.messages.every(message=>message.length<=4096));
});

test('a pinned selection project mismatch cannot dispatch a prompt', async t=>{
  const x=await setup(t);await x.select();
  x.store.put(`selection-project:${owner}`,'other-project');
  await x.bridge.handle(update(3,'/ask must not run in another project'));
  await until(()=>['failed','completed'].includes(x.store.latest(owner)?.state??''));
  assert.equal(x.store.latest(owner)?.state,'failed');
  assert.equal(x.requests().filter(request=>request.method==='turn/start').length,0);
});

test('an externally active latest turn blocks resume even when thread metadata reports idle',async t=>{
  const x=await setup(t,'externally-active-history');await x.select();
  await x.bridge.handle(update(3,'/ask do not take over'));
  await until(()=>['failed','completed'].includes(x.store.latest(owner)?.state??''));await x.bridge.flush();
  assert.equal(x.store.latest(owner)?.state,'failed');
  assert.equal(x.requests().filter(request=>request.method==='thread/resume'||request.method==='turn/start').length,0);
  assert.match(x.messages.join('\n'),/Sohbet aktif/);
});

for(const scenario of ['active-after-resume','unknown-history-state','malformed-history-state']) test(`${scenario} is rejected without a turn start`,async t=>{
  const x=await setup(t,scenario);await x.select();
  await x.bridge.handle(update(3,'/ask must not start'));
  await until(()=>x.store.latest(owner)?.state==='failed');
  assert.equal(x.requests().filter(request=>request.method==='turn/start').length,0);
  assert.equal(x.requests().filter(request=>request.method==='thread/resume').length,scenario==='active-after-resume'?1:0);
});

test('history does not disclose messages after the pinned project changes',async t=>{
  const x=await setup(t);await x.select();x.store.put(`selection-project:${owner}`,'another-project');
  await x.bridge.handle(update(3,'/history 2'));await x.bridge.flush();
  assert.equal(x.requests().filter(request=>request.method==='thread/turns/list').length,0);
  assert.doesNotMatch(x.messages.join('\n'),/Earlier visible answer/);
});

test('history identifies the exact selected thread and visible turn IDs',async t=>{
  const x=await setup(t);await x.select();await x.bridge.handle(update(3,'/history 2'));await x.bridge.flush();
  assert.match(x.messages.at(-1)??'',/Sohbet: thread-a/);assert.match(x.messages.at(-1)??'',/Tur: old-turn/);
});

test('threads projects and where reveal only the approved project folder metadata',async t=>{
  const x=await setup(t);await x.select();await x.bridge.handle(update(3,'/where'));await x.bridge.flush();
  assert.ok(x.messages.at(-1)?.includes(`Klasör: ${x.folder}`));
  await x.bridge.handle(update(4,'/projects'));await x.bridge.flush();
  assert.ok(x.messages.some(message=>message.includes(`Klasör: ${x.folder}`)));
  assert.equal(x.requests().filter(request=>request.method==='turn/start').length,0);
});

test('where refuses folder metadata after the selected project pin changes',async t=>{
  const x=await setup(t);await x.select();
  x.messages.length=0;
  x.store.put(`selection-project:${owner}`,'foreign-project');
  await x.bridge.handle(update(3,'/where'));await x.bridge.flush();
  assert.ok(!x.messages.some(message=>message.includes(`Klasör: ${x.folder}`)));
  assert.equal(x.requests().filter(request=>request.method==='turn/start').length,0);
});

function metadata(x: Awaited<ReturnType<typeof setup>>,records: Record<string,any>[]) {
  const request=x.rpc.request.bind(x.rpc);
  x.rpc.request=async(method,params:any)=>method==='thread/list'?{data:records,nextCursor:null}:method==='thread/read'?{thread:records.find(t=>t.id===params.threadId)}:request(method,params);
}
test('title menus distinguish duplicate names by exact ID and show project time and status',async t=>{
  const x=await setup(t),name='İSTANBUL IŞIK <b>* test';
  metadata(x,['thread-a','thread-b'].map(id=>({id,cwd:x.folder,name,preview:'fallback',updatedAt:1794568228,status:{type:'idle'}})));
  await x.bridge.handle(update(1,'/threads'));await x.bridge.flush();
  const menu=x.menus.at(-1)!;
  assert.match(menu.text,/İSTANBUL IŞIK <b>\* test/);assert.match(menu.text,/demo/);assert.match(menu.text,/2026-11-13/);assert.match(menu.text,/boşta/);
  const choices=menu.buttons.flat().filter(b=>b.text.includes('İSTANBUL'));
  assert.equal(choices.length,2);assert.notEqual(choices[0]!.text,choices[1]!.text);
  await x.bridge.handle(callback(2,choices[1]!.callback_data));
  assert.equal(x.store.selected(owner),'thread-b');assert.ok(!x.logs.join('').includes(name));
});
test('search matches Turkish titles only inside allowed projects and paginates exact IDs',async t=>{
  const x=await setup(t),records=Array.from({length:45},(_,i)=>({id:`search-${i+1}`,cwd:x.folder,name:'İSTANBUL IŞIK planı',updatedAt:1700000000,status:{type:'idle'}}));
  metadata(x,[...records,{id:'foreign',cwd:x.folder+'-outside',name:'İSTANBUL IŞIK planı',updatedAt:1700000001,status:{type:'idle'}}]);
  await x.bridge.handle(update(1,'/search istanbul'));await x.bridge.flush();
  assert.match(x.menus.at(-1)!.text,/45/);assert.doesNotMatch(x.menus.at(-1)!.text,/foreign/);
  const next=x.menus.at(-1)!.buttons.flat().find(b=>b.text==='Sonraki')!;assert.ok(next);
  await x.bridge.handle(callback(2,next.callback_data));await x.bridge.flush();
  const choice=x.menus.at(-1)!.buttons.flat().find(b=>b.text.startsWith('21.'))!;assert.ok(choice);
  await x.bridge.handle(callback(3,choice.callback_data));assert.equal(x.store.selected(owner),'search-21');
  await x.bridge.handle(update(4,'/search ışık'));await x.bridge.flush();assert.match(x.menus.at(-1)!.text,/45/);
  assert.equal(x.requests().filter(r=>r.method==='turn/start').length,0);
});
test('list refresh and where reload title changes without changing the selected thread',async t=>{
  const x=await setup(t),record={id:'thread-a',cwd:x.folder,name:'Eski başlık',updatedAt:1700000000,status:{type:'idle'}};
  metadata(x,[record]);await x.bridge.handle(update(1,'/search eski'));await x.bridge.handle(update(2,'/use 1'));await x.bridge.flush();
  await x.bridge.handle(update(3,'/search eski'));await x.bridge.flush();
  record.name='Yeni başlık';
  const refresh=x.menus.at(-1)!.buttons.flat().find(b=>b.text==='Yenile')!;assert.ok(refresh);
  await x.bridge.handle(callback(4,refresh.callback_data));await x.bridge.flush();
  assert.match(x.messages.at(-1)??'',/bulunamadı/);assert.equal(x.store.selected(owner),'thread-a');
  await x.bridge.handle(update(5,'/search yeni'));await x.bridge.flush();assert.match(x.menus.at(-1)!.text,/Yeni başlık/);
  await x.bridge.handle(update(6,'/where'));await x.bridge.flush();assert.match(x.messages.at(-1)??'',/Yeni başlık/);
});
test('long and secret-bearing titles remain filtered bounded and out of logs',async t=>{
  const x=await setup(t),secret='KNOWN_SECRET_CANARY';
  metadata(x,[{id:'thread-a',cwd:x.folder,name:'🧪'.repeat(3000)+' '+secret,updatedAt:1700000000,status:{type:'idle'}}]);
  await x.bridge.handle(update(1,'/threads'));await x.bridge.flush();
  assert.ok(x.menus.every(m=>m.text.length<=4096&&m.buttons.flat().every(b=>b.text.length<=64&&b.text.isWellFormed())));
  assert.ok(x.messages.every(m=>m.length<=4096&&m.isWellFormed()));
  assert.ok(!JSON.stringify([x.messages,x.menus,x.logs]).includes(secret));
  await x.bridge.handle(update(2,'/search '+secret));await x.bridge.flush();
  assert.match(x.messages.at(-1)??'',/bulunamadı/);
});
test('search validates input and denies unauthorized callers before metadata access',async t=>{
  const x=await setup(t);
  await x.bridge.handle(update(1,'/search'));await x.bridge.flush();assert.match(x.messages.at(-1)??'',/search <kelime>/);
  await x.bridge.handle(update(2,'/search '+ 'a'.repeat(201)));await x.bridge.flush();assert.match(x.messages.at(-1)??'',/200/);
  await x.bridge.handle(update(3,'/search test',99));await x.bridge.handle(update(4,'/search test',12345,12345,'group'));
  assert.equal(x.requests().filter(r=>r.method==='thread/list').length,0);
});

test('search audit records the command without retaining the private search query',async t=>{
  const x=await setup(t);await x.bridge.handle(update(1,'/search PRIVATE_SEARCH_QUERY'));await x.bridge.flush();
  const audit=x.store.value('activity:1')??'';
  assert.equal(JSON.parse(audit).command,'/search');assert.ok(!audit.includes('PRIVATE_SEARCH_QUERY'));
});

test('native active writer rejection without structured data produces a safe busy message',async t=>{
  const x=await setup(t,'locked-active-writer');await x.select();
  await x.bridge.handle(update(3,'/ask must not take ownership'));await until(()=>x.store.latest(owner)?.state==='failed');await x.bridge.flush();
  const job=x.store.latest(owner)!;
  assert.equal(x.store.value(`failure:${job.id}`),'thread_busy');
  assert.match(x.messages.join('\n'),/Sohbet aktif veya başka istemcide kilitli/);
  assert.equal(x.requests().filter(r=>r.method==='turn/start').length,0);
  assert.ok(!x.logs.join('').includes('already has an active writer'));
});
test('writer rejection text for a different thread is not classified as a matching busy error',async t=>{
  const x=await setup(t,'locked-other-id');await x.select();
  await x.bridge.handle(update(3,'/ask must not run'));await until(()=>x.store.latest(owner)?.state==='failed');
  assert.equal(x.store.value(`failure:${x.store.latest(owner)!.id}`),undefined);
  assert.equal(x.requests().filter(r=>r.method==='turn/start').length,0);
});

test('read-only project rejects workspace and full modes while read-only prompts remain usable',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,enableFullAccess:true});
  x.config.projects[0]!.maxPermission='read-only';await x.select();
  await x.bridge.handle(update(3,'/permissions workspace-write'));await x.bridge.handle(update(4,'/permissions full-access'));await x.bridge.flush();
  assert.match(x.messages.join('\n'),/Proje izin sınırı: read-only/);
  assert.ok(!x.menus.some(m=>m.buttons.flat().some(b=>b.callback_data.startsWith('full:'))));
  await x.bridge.handle(update(5,'/ask safe read-only'));await until(()=>x.store.latest(owner)?.state==='completed');
  assert.equal(x.requests().find(r=>r.method==='turn/start').params.sandboxPolicy.type,'readOnly');
});
test('stale stored workspace mode cannot bypass a project read-only boundary',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true});await x.select();
  x.config.projects[0]!.maxPermission='read-only';x.store.put(`session:${owner}`,JSON.stringify({mode:'workspace-write',revision:0,expiresAt:0}));
  await x.bridge.handle(update(3,'/ask must not write'));await until(()=>['failed','completed'].includes(x.store.latest(owner)?.state??''));
  assert.equal(x.store.latest(owner)?.state,'failed');assert.equal(x.requests().filter(r=>r.method==='thread/resume'||r.method==='turn/start').length,0);
});
test('project restriction is rechecked at Full Access confirmation time',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableFullAccess:true});await x.select();
  await x.bridge.handle(update(3,'/permissions full-access'));await x.bridge.flush();
  const token=x.menus.at(-1)!.buttons.flat().find(b=>b.callback_data.startsWith('full:'))!;assert.ok(token);
  x.config.projects[0]!.maxPermission='read-only';
  await x.bridge.handle(callback(4,token.callback_data));await x.bridge.handle(update(5,'/status'));await x.bridge.flush();
  assert.match(x.messages.at(-1)??'',/Mod: read-only/);
});

test('pending workspace approval is declined when its project ceiling is reduced',async t=>{
  const x=await setup(t,'approval','read-only',undefined,{enableWorkspaceWrite:true});await x.select();
  await x.bridge.handle(update(3,'/permissions workspace-write'));await x.bridge.handle(update(4,'/ask preview'));
  await until(()=>x.menus.some(m=>m.buttons.flat().some(b=>b.callback_data.startsWith('approve:'))));
  const button=x.menus.flatMap(m=>m.buttons.flat()).find(b=>b.callback_data.startsWith('approve:'))!;
  x.config.projects[0]!.maxPermission='read-only';await x.bridge.handle(callback(5,button.callback_data));
  await until(()=>x.store.latest(owner)?.state==='completed');
  assert.deepEqual(x.requests().find(r=>r.id==='srv-approval').result,{decision:'decline'});
});
test('workspace project ceiling permits workspace but does not issue a Full Access ticket',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,enableFullAccess:true});
  x.config.projects[0]!.maxPermission='workspace-write';await x.select();
  await x.bridge.handle(update(3,'/permissions workspace-write'));await x.bridge.handle(update(4,'/status'));await x.bridge.flush();
  assert.match(x.messages.at(-1)??'',/Mod: workspace-write/);
  await x.bridge.handle(update(5,'/permissions full-access'));await x.bridge.flush();
  assert.ok(!x.menus.some(m=>m.buttons.flat().some(b=>b.callback_data.startsWith('full:'))));
});

test('worker crash reconnects and reconciles its exact completed turn without replay',async t=>{
  const x=await setup(t,'disconnect-recovered');await x.select();await x.bridge.handle(update(3,'/ask once'));
  await until(()=>x.store.latest(owner)?.state==='uncertain');await x.bridge.recoverConnection();await x.bridge.flush();
  assert.equal(x.store.latest(owner)?.state,'completed');assert.equal(x.requests().filter(r=>r.method==='turn/start').length,1);
  await x.bridge.handle(update(4,'/answer'));await x.bridge.flush();assert.match(x.messages.at(-1)??'',/Earlier visible answer/);
});
test('unknown turn after worker crash stays quarantined while metadata reconnects',async t=>{
  const x=await setup(t,'disconnect');await x.select();await x.bridge.handle(update(3,'/ask once'));
  await until(()=>x.store.latest(owner)?.state==='uncertain');await x.bridge.recoverConnection();
  assert.equal(x.store.latest(owner)?.state,'uncertain');await x.bridge.handle(update(4,'/threads'));
  assert.equal(x.requests().filter(r=>r.method==='turn/start').length,1);assert.equal(x.requests().filter(r=>r.method==='initialize').length,2);
});

function upload(id:number,user=12345,type='private') {return{update_id:id,message:{message_id:id,from:{id:user},chat:{id:12345,type},document:{file_id:'file_abc',file_name:'demo.ts',mime_type:'text/plain',file_size:14},caption:'/ask NEVER_AUTO_RUN'}};}
test('Windows TypeScript document is stored once in selected thread without a model turn',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,fileTransfers:{enabled:true,uploadProjectIds:['demo']}});await x.select();
  await x.bridge.handle(update(3,'/permissions workspace-write'));
  const message=upload(4);message.message.document.mime_type='video/vnd.dlna.mpeg-tts';
  await x.bridge.handle(message);await x.bridge.handle(message);await x.bridge.flush();
  const entries=x.store.entries('upload:');assert.equal(entries.length,1);
  const saved=JSON.parse(entries[0]!.value);assert.equal(saved.owner,owner);assert.equal(saved.threadId,'thread-a');assert.equal(saved.projectId,'demo');
  assert.equal(readFileSync(path.join(x.folder,saved.relativePath),'utf8'),'UPLOAD_TEST_OK');
  assert.equal(x.downloads.length,1);assert.equal(x.requests().filter(r=>r.method==='turn/start').length,0);
});
test('Windows TypeScript MIME does not bypass user, private chat, mode or project gates',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,fileTransfers:{enabled:true,uploadProjectIds:['demo']}});await x.select();
  for(const message of [upload(3,99),upload(4,12345,'group'),upload(5)]){
    message.message.document.mime_type='video/vnd.dlna.mpeg-tts';await x.bridge.handle(message);
  }
  await x.bridge.handle(update(6,'/permissions observe'));
  const observed=upload(7);observed.message.document.mime_type='video/vnd.dlna.mpeg-tts';await x.bridge.handle(observed);
  await x.bridge.handle(update(8,'/permissions read-only'));await x.bridge.handle(update(9,'/permissions workspace-write'));
  x.config.projects[0]!.maxPermission='read-only';
  const capped=upload(10);capped.message.document.mime_type='video/vnd.dlna.mpeg-tts';await x.bridge.handle(capped);await x.bridge.flush();
  assert.equal(x.downloads.length,0);assert.equal(x.store.entries('upload:').length,0);assert.equal(x.requests().filter(r=>r.method==='turn/start').length,0);
});
test('authorized test-project upload requires write mode, persists once and never auto-prompts',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,fileTransfers:{enabled:true,uploadProjectIds:['demo']}});await x.select();
  await x.bridge.handle(upload(3));assert.equal(x.downloads.length,0);
  await x.bridge.handle(update(4,'/permissions workspace-write'));await x.bridge.handle(upload(5));await x.bridge.handle(upload(5));await x.bridge.flush();
  assert.equal(x.downloads.length,1);assert.match(x.messages.at(-1)??'',/Dosya kaydedildi/);
  assert.equal(x.requests().filter(r=>r.method==='turn/start').length,0);
  await x.bridge.handle(update(6,'/files'));await x.bridge.flush();assert.match(x.messages.at(-1)??'',/demo.ts/);
});
test('unauthorized and group attachments never download or write project files',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{fileTransfers:{enabled:true,uploadProjectIds:['demo']}});
  await x.bridge.handle(upload(1,99));await x.bridge.handle(upload(2,12345,'group'));
  assert.equal(x.downloads.length,0);assert.equal(x.messages.length,0);
});
test('a read-only project cap blocks uploads even with a stale workspace session',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,fileTransfers:{enabled:true,uploadProjectIds:['demo']}});await x.select();
  x.config.projects[0]!.maxPermission='read-only';x.store.put(`session:${owner}`,JSON.stringify({mode:'workspace-write',revision:0,expiresAt:0}));await x.bridge.handle(upload(3));
  assert.equal(x.downloads.length,0);
});
test('answer file exports the exact filtered saved answer without another model call',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{fileTransfers:{enabled:true,uploadProjectIds:[]}});await x.select();
  await x.bridge.handle(update(3,'/ask short'));await until(()=>x.store.latest(owner)?.state==='completed');await x.bridge.flush();
  await x.bridge.handle(update(4,'/answer file'));await x.bridge.flush();assert.equal(x.documents.length,1);
  assert.ok(x.documents[0]!.bytes.toString().includes('Final visible answer'));assert.ok(!x.documents[0]!.bytes.toString().includes('answer-secret'));
  assert.equal(x.requests().filter(r=>r.method==='turn/start').length,1);
});
test('document delivery queue is bounded and an ambiguous send is not retried',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{fileTransfers:{enabled:true,uploadProjectIds:[]}});await x.select();await x.bridge.handle(update(3,'/ask answer'));await until(()=>x.store.latest(owner)?.state==='completed');await x.bridge.flush();
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});x.pauseDocumentDelivery(gate);
  try{await x.bridge.handle(update(4,'/answer file'));await x.bridge.handle(update(5,'/answer file'));await x.bridge.handle(update(6,'/answer file'));}finally{release();}
  await x.bridge.flush();assert.equal(x.documents.length,2);
});
test('uncertain file delivery is exposed in status without automatic resend',async t=>{
  const x=await setup(t,'normal','read-only',undefined,{fileTransfers:{enabled:true,uploadProjectIds:[]}});await x.select();await x.bridge.handle(update(3,'/ask answer'));await until(()=>x.store.latest(owner)?.state==='completed');await x.bridge.flush();
  let reject!:(e:Error)=>void;const gate=new Promise<void>((_,r)=>{reject=r;});x.pauseDocumentDelivery(gate);
  await x.bridge.handle(update(4,'/answer file'));await until(()=>x.documents.length===1);reject(new Error('secret transport detail'));await x.bridge.flush();
  await x.bridge.handle(update(5,'/status'));await x.bridge.flush();assert.equal(x.documents.length,1);assert.match(x.messages.join('\n'),/Dosya teslimi: belirsiz/);
});
test('Full Access transport loss reconnects with execution gate still closed',async t=>{
  const x=await setup(t,'disconnect-recovered','read-only',undefined,{enableFullAccess:true});await x.select();
  await x.bridge.handle(update(3,'/permissions full-access'));await x.bridge.flush();const button=x.menus.at(-1)!.buttons.flat()[0]!;
  await x.bridge.handle(callback(4,button.callback_data));await x.bridge.handle(update(5,'/ask once'));await until(()=>x.store.latest(owner)?.state==='uncertain');
  await x.bridge.recoverConnection();await x.bridge.handle(update(6,'/status'));await x.bridge.flush();
  assert.equal(x.config.executionEnabled,false);assert.match(x.messages.at(-1)??'',/Mod: observe/);assert.equal(x.requests().filter(r=>r.method==='turn/start').length,1);
  assert.ok(x.store.value('safety:execution-quarantine'));
});
test('Full crash quarantine is restored from persisted policy before terminal reconciliation',async t=>{
  const x=await setup(t,'recovered','read-only',store=>{const job=store.createJob(10,owner,'thread-a','12345');store.transition(job.id,'starting');store.transition(job.id,'running','owned-turn');store.put(`policy:${job.id}`,JSON.stringify({mode:'full-access',threadId:'thread-a',turnId:'owned-turn'}));}, {enableFullAccess:true,executionEnabled:true});
  assert.equal(x.store.latest(owner)?.state,'completed');assert.equal(x.config.executionEnabled,false);assert.ok(x.store.value('safety:execution-quarantine'));
  await x.bridge.handle(update(11,'/status'));await x.bridge.flush();assert.match(x.messages.at(-1)??'',/Mod: observe/);
});
test('Full dispatch without a returned turn ID is also quarantined across restart',async t=>{
  const x=await setup(t,'normal','read-only',store=>{const job=store.createJob(10,owner,'thread-a','12345');store.transition(job.id,'starting');store.put(`authority:${job.id}`,JSON.stringify({mode:'full-access',threadId:'thread-a'}));},{enableFullAccess:true,executionEnabled:true});
  assert.equal(x.store.latest(owner)?.state,'uncertain');assert.equal(x.config.executionEnabled,false);assert.ok(x.store.value('safety:execution-quarantine'));
});
for(const scenario of ['metadata-active','turn-active'])test(`an upload rejects a ${scenario} thread after downloading`,async t=>{
  const x=await setup(t,'normal','read-only',undefined,{enableWorkspaceWrite:true,fileTransfers:{enabled:true,uploadProjectIds:['demo']}});await x.select();await x.bridge.handle(update(3,'/permissions workspace-write'));
  const request=x.rpc.request.bind(x.rpc);let reads=0,turnReads=0;
  x.rpc.request=async(method,params)=>{const r=await request(method,params);if(method==='thread/read'&&++reads>=2&&scenario==='metadata-active')r.thread.status.type='active';if(method==='thread/turns/list'&&++turnReads>=2&&scenario==='turn-active')r.data[0].status='inProgress';return r;};
  await x.bridge.handle(upload(4));await x.bridge.flush();assert.equal(x.downloads.length,1);assert.equal(x.store.entries('upload:').length,0);
});
