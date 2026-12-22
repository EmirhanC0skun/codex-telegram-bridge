import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RunControl } from '../src/control.ts';
import { startSession } from '../src/runtime.ts';
import { temporary } from './helpers.ts';

test('supervisor generation has independent runtime and stop files',t=>{
  const root=temporary(t),bridge=new RunControl(root),supervisor=new RunControl(root,'supervisor');bridge.publish('running');supervisor.publish('running');
  const br=JSON.parse(readFileSync(path.join(root,'runtime.json'),'utf8')),su=JSON.parse(readFileSync(path.join(root,'supervisor-runtime.json'),'utf8'));
  assert.notEqual(br.runId,su.runId);writeFileSync(path.join(root,'supervisor-stop.request'),JSON.stringify({runId:su.runId}));
  assert.equal(supervisor.stopRequested(),true);assert.equal(bridge.stopRequested(),false);supervisor.markStopped();
  assert.equal(JSON.parse(readFileSync(path.join(root,'runtime.json'),'utf8')).status,'running');
});

test('an old runtime generation cannot overwrite a replacement manifest when shutting down', t => {
  const folder = temporary(t), old = new RunControl(folder);
  old.publish('running');
  const current = JSON.parse(readFileSync(path.join(folder, 'runtime.json'), 'utf8'));
  current.runId = 'a9f2514b-a59c-4f72-a5d9-29f9eb17c765';
  writeFileSync(path.join(folder, 'runtime.json'), JSON.stringify(current));
  old.markStopped();
  assert.equal(JSON.parse(readFileSync(path.join(folder, 'runtime.json'), 'utf8')).runId, current.runId);
  assert.equal(JSON.parse(readFileSync(path.join(folder, 'runtime.json'), 'utf8')).status, 'running');
});

test('stop request is accepted only for the same runtime generation, including startup', t => {
  const folder = temporary(t), control = new RunControl(folder);
  control.publish('starting');
  const current = JSON.parse(readFileSync(path.join(folder, 'runtime.json'), 'utf8'));
  writeFileSync(path.join(folder, 'stop.request'), JSON.stringify({ runId: 'wrong' }));
  assert.equal(control.stopRequested(), false);
  writeFileSync(path.join(folder, 'stop.request'), JSON.stringify({ runId: current.runId }));
  assert.equal(control.stopRequested(), true);
  control.markStopped();
  assert.equal(JSON.parse(readFileSync(path.join(folder, 'runtime.json'), 'utf8')).status, 'stopped');
});

test('startup abort during preflight prevents spawning the Codex session', async () => {
  const controller = new AbortController();
  let spawned = false;
  await assert.rejects(startSession({ async preflight(signal: AbortSignal) { assert.equal(signal, controller.signal); controller.abort(); } }, async () => { spawned = true; }, controller.signal));
  assert.equal(spawned, false);
});
