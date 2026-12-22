import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const [scenario = 'normal', root = process.cwd(), trace] = process.argv.slice(2);
let batching = false, batch = '';
const send = message => {
  const line = JSON.stringify(message) + '\n';
  if (!batching) { process.stdout.write(line); return; }
  batch += line;
  if ((message.id === 'srv-approval' && scenario !== 'approval-file-resolved-batched') || message.method === 'serverRequest/resolved') { batching = false; process.stdout.write(batch); batch = ''; }
};
const thread = id => ({ id, cwd: id === 'outside' ? root + '-other' : root, status: { type: scenario === 'active' ? 'active' : 'idle' }, source: 'vscode', name: 'UNTRUSTED_TITLE_CANARY' });
const response = (id, result) => send({ id, result });
let activeProfile = ':read-only', loaded = false, hasTurn = false;
function complete(status = 'completed') {
  if (scenario === 'late-final') { send({ method: 'turn/completed', params: { threadId: 'thread-a', turn: { id: 'owned-turn', status: 'completed', items: [] } } }); return; }
  send({ method: 'item/started', params: { threadId: 'thread-a', turnId: 'owned-turn', item: { id: 'cmd', type: 'commandExecution', command: 'PRIVATE_COMMAND_CANARY' } } });
  if(scenario==='stage13')send({method:'item/completed',params:{threadId:'thread-a',turnId:'owned-turn',item:{type:'commandExecution',id:'stage13-cmd',command:'synthetic',aggregatedOutput:'STAGE13_OUTPUT',exitCode:7,status:'completed'}}});
  send({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-a', turnId: 'owned-turn', delta: 'PRIVATE_REASONING_CANARY' } });
  send({ method: 'item/commandExecution/outputDelta', params: { threadId: 'thread-a', turnId: 'owned-turn', delta: 'RAW_TERMINAL_CANARY' } });
  const answer = scenario === 'long-answer' ? 'LONG_VISIBLE_'.repeat(4000) : 'Final visible answer.\npassword=answer-secret';
  if (scenario === 'many-commentary') for (let index = 0; index < 55; index++) send({ method: 'item/completed', params: { threadId: 'thread-a', turnId: 'owned-turn', item: { type: 'agentMessage', id: `comment-${index}`, phase: 'commentary', text: 'COMMENTARY_ONLY' } } });
  if (scenario !== 'terminal-items') send({ method: 'item/completed', params: { threadId: 'thread-a', turnId: 'owned-turn', item: { type: 'agentMessage', id: 'message-a', text: answer } } });
  send({ method: 'turn/completed', params: { threadId: 'thread-a', turn: { id: 'owned-turn', status, items: [{ type: 'agentMessage', id: 'message-a', text: answer }], error: status === 'failed' ? { message: 'PRIVATE_ERROR_CANARY' } : null } } });
}
const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  const m = JSON.parse(line);
  if (trace) appendFileSync(trace, JSON.stringify(m) + '\n');
  if (!m.method) { if (scenario.startsWith('approval')) complete(); return; }
  switch (m.method) {
    case 'initialize': response(m.id, { userAgent: 'fake-only', platformFamily: 'windows' }); break;
    case 'initialized': break;
    case 'fixture/echo': response(m.id, { params: m.params, tokenPresent: Object.keys(process.env).some(x => /TOKEN|PASSWORD|API_KEY/.test(x)), cwd: process.cwd() }); break;
    case 'fixture/malformed': process.stdout.write('{broken json\n'); break;
    case 'fixture/timeout': break;
    case 'command/exec':
      if (scenario === 'stage15-cmd') {
        const sample = 'çÇğĞıİöÖşŞüÜ';
        const bytes = Buffer.from('8780a7a68d9894999f9e819a','hex');
        if (!m.params.streamStdoutStderr) {
          const table = Array.from({length:256},(_,i)=>String.fromCharCode(i));
          for (const [i,byte] of bytes.entries()) table[byte]=sample[i];
          response(m.id,{exitCode:0,stdout:JSON.stringify({codePage:857,table:table.join('')}),stderr:''});
        } else {
          const delta = (processId,stream,data)=>send({method:'command/exec/outputDelta',params:{processId,stream,deltaBase64:data.toString('base64'),capReached:false}});
          delta('foreign','stdout',Buffer.from('FOREIGN_STREAM'));
          delta(m.params.processId,'stdout',bytes);
          const utf8 = Buffer.from('UTF-8: ışık');
          delta(m.params.processId,'stderr',utf8.subarray(0,8));
          delta(m.params.processId,'stderr',utf8.subarray(8));
          response(m.id,{exitCode:0,stdout:'',stderr:''});
        }
      } else response(m.id,{exitCode:7,stdout:scenario==='stage14-long-terminal'?'password=SYNTHETIC_SECRET\n'+'x'.repeat(10000)+'END_STDOUT':'STAGE13_DIRECT',stderr:scenario==='stage14-long-terminal'?'END_STDERR':'SYNTHETIC_STDERR'});
      break;
    case 'thread/list':
      if (scenario === 'many-threads') {
        const start=Number(m.params.cursor ?? 0), end=Math.min(start+100,1205);
        response(m.id,{data:Array.from({length:end-start},(_,index)=>({...thread(`thread-${String(start+index+1).padStart(5,'0')}`),source:['cli','vscode','appServer'][(start+index)%3]})),nextCursor:end<1205?String(end):null});
      } else response(m.id, m.params.cursor ? { data: [thread('thread-b')], nextCursor: null } : { data: [thread('thread-a'), thread('outside')], nextCursor: 'page2' }); break;
    case 'thread/read':
      if (scenario === 'native-fresh' && !hasTurn) send({ id: m.id, error: { code: -32600, message: 'no rollout found' } });
      else response(m.id, { thread: thread(m.params.threadId) });
      break;
    case 'thread/turns/list': {
      if(scenario==='malformed-history-state') {response(m.id,{data:null});break;}
      const status=scenario==='externally-active-history'||(scenario==='active-after-resume'&&loaded)?'inProgress':scenario==='unknown-history-state'?'futureStatus':'completed';
      response(m.id, { data: [{ id: ['recovered', 'late-final','disconnect-recovered'].includes(scenario) ? 'owned-turn' : 'old-turn', status, items: [{ type: 'reasoning', text: 'PRIVATE_HISTORY_REASONING' }, { type: 'commandExecution', aggregatedOutput: 'PRIVATE_HISTORY_TERMINAL' }, { type: 'userMessage', content: [{ type: 'text', text: 'Earlier visible question' }] }, { type: 'agentMessage', id: 'message-a', text: scenario === 'late-final' ? 'Late final answer' : 'Earlier visible answer' }] }], nextCursor: null }); break;
    }
    case 'model/list': response(m.id, { data: [{ id: 'test-model', model: 'test-model', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }], nextCursor: null }); break;
    case 'account/rateLimits/read': response(m.id, { rateLimits: { primary: { usedPercent: 5 } } }); break;
    case 'thread/start': activeProfile = m.params.permissions ?? (m.params.sandbox === 'danger-full-access' || m.params.sandboxPolicy?.type === 'dangerFullAccess' ? ':danger-full-access' : m.params.sandbox === 'workspace-write' || m.params.sandboxPolicy?.type === 'workspaceWrite' ? ':workspace' : ':read-only'); loaded = true; response(m.id, { thread: thread('thread-a'), approvalPolicy: m.params.approvalPolicy ?? 'on-request', approvalsReviewer: 'user', sandbox: { type: activeProfile === ':danger-full-access' ? 'dangerFullAccess' : activeProfile === ':workspace' ? 'workspaceWrite' : 'readOnly' } }); break;
    case 'thread/resume':
      if (scenario === 'locked-active-writer' || scenario === 'locked-other-id') send({ id: m.id, error: { code: -32600, message: `thread ${scenario === 'locked-other-id' ? 'another-thread' : m.params.threadId} already has an active writer` } });
      else if (scenario === 'locked') send({ id: m.id, error: { code: -32600, message: 'Thread writer locked PRIVATE_ERROR_CANARY', data: { reason: 'writerLocked' } } });
      else {
        if ((m.params.permissions || m.params.sandbox) && (!loaded || scenario !== 'native-loaded')) activeProfile = m.params.permissions ?? (m.params.sandbox === 'danger-full-access' || m.params.sandboxPolicy?.type === 'dangerFullAccess' ? ':danger-full-access' : m.params.sandbox === 'workspace-write' || m.params.sandboxPolicy?.type === 'workspaceWrite' ? ':workspace' : ':read-only');
        loaded = true;
        response(m.id, { thread: thread(m.params.threadId), approvalPolicy: m.params.approvalPolicy ?? 'on-request', approvalsReviewer: scenario === 'reviewer-mismatch' ? 'auto_review' : 'user', sandbox: { type: activeProfile === ':workspace' ? 'workspaceWrite' : activeProfile === ':danger-full-access' ? 'dangerFullAccess' : 'readOnly', networkAccess: scenario === 'wider-network', writableRoots: scenario === 'wider-roots' ? [root + '-other'] : [] } });
      }
      break;
    case 'turn/start':
      activeProfile = m.params.permissions ?? (m.params.sandbox === 'danger-full-access' || m.params.sandboxPolicy?.type === 'dangerFullAccess' ? ':danger-full-access' : m.params.sandbox === 'workspace-write' || m.params.sandboxPolicy?.type === 'workspaceWrite' ? ':workspace' : ':read-only'); hasTurn = true;
      if (scenario === 'timeout-no-turn-id') break;
      if (scenario.startsWith('timeout-observed-turn')) { send({ method: 'turn/started', params: { threadId: 'thread-a', turn: { id: 'owned-turn', status: 'inProgress' } } }); break; }
      if (scenario === 'earlycomplete') { complete(); setTimeout(() => response(m.id, { turn: { id: 'owned-turn', status: 'inProgress' } }), 20); break; }
      if (scenario === 'reject-turn') { send({ id: m.id, error: { code: -32600, message: 'Rejected PRIVATE_ERROR_CANARY' } }); break; }
      if (scenario === 'approval-file-batched' || scenario === 'approval-file-resolved-batched') batching = true;
      response(m.id, { turn: { id: 'owned-turn', status: 'inProgress' } });
      if (scenario === 'disconnect'||scenario==='disconnect-recovered') { process.exit(1); break; }
      if (scenario === 'slow') break;
      if (scenario.startsWith('approval')) {
        const method = scenario.startsWith('approval-file') ? 'item/fileChange/requestApproval' : scenario === 'approval-permissions' ? 'item/permissions/requestApproval' : scenario === 'approval-unknown' ? 'mcpServer/elicitation/request' : 'item/commandExecution/requestApproval';
        if (scenario.startsWith('approval-file')) {
          let kind = { type: 'add' };
          if (scenario === 'approval-file-outside-move') kind = { type: 'update', move_path: root + '-other/outside.txt' };
          if (scenario === 'approval-file-metadata-move') kind = { type: 'update', move_path: root + '/.git/config' };
          if (scenario === 'approval-file-unknown-kind') kind = { type: 'new-unknown-kind' };
          send({ method: 'item/started', params: { threadId: 'thread-a', turnId: 'owned-turn', item: { id: 'cmd', type: 'fileChange', changes: [{ path: root + (scenario === 'approval-file-junction' ? '/alias/config' : '/demo.txt'), kind, diff: '+hello' }] } } });
        }
        send({ id: 'srv-approval', method, params: { threadId: 'thread-a', turnId: 'owned-turn', itemId: 'cmd', cwd: root, ...(scenario === 'approval-file-grantroot' ? { grantRoot: root + '-other' } : {}), command: 'DANGEROUS_COMMAND_CANARY', permissions: { network: { enabled: true } } } });
        if (scenario === 'approval-file-stale') setTimeout(() => { send({ method: 'item/started', params: { threadId: 'thread-a', turnId: 'owned-turn', item: { id: 'cmd', type: 'fileChange', changes: [{ path: root + '-other/outside.txt', kind: { type: 'add' }, diff: '+unsafe' }] } } }); send({ method: 'fixture/fileChanged', params: {} }); }, 20);
        if (scenario === 'approval-file-resolved') setTimeout(() => send({ method: 'serverRequest/resolved', params: { threadId: 'thread-a', requestId: 'srv-approval' } }), 50);
        if (scenario === 'approval-file-resolved-batched') send({ method: 'serverRequest/resolved', params: { threadId: 'thread-a', requestId: 'srv-approval' } });
        break;
      }
      setTimeout(() => complete(scenario === 'failed' ? 'failed' : 'completed'), 20);
      break;
    case 'turn/interrupt':
      if(scenario==='timeout-observed-turn-batched-interrupt'){
        batching=true;response(m.id,{});complete('interrupted');batching=false;process.stdout.write(batch);batch='';
      }else{response(m.id, {}); complete('interrupted');}break;
    case 'thread/unsubscribe': response(m.id, { status: 'unsubscribed' }); break;
    default: send({ id: m.id, error: { code: -32601, message: 'Fake unsupported method' } });
  }
});
rl.on('close', () => process.exit(0));
