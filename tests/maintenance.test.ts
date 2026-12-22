import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { acknowledgeUncertain, clearExecutionQuarantine } from '../src/maintenance.ts';
import { StateStore } from '../src/store.ts';
import { temporary } from './helpers.ts';

test('uncertain outcome can be acknowledged only by explicit local review, without replay', t => {
  const store = new StateStore(path.join(temporary(t, () => store.close()), 'state.sqlite'));
  const job = store.createJob(1, '12345:12345', 'thread-a', '12345');
  store.transition(job.id, 'starting'); store.recover();
  assert.throws(() => acknowledgeUncertain(store, job.id, false), /local_review_required/);
  assert.equal(store.job(job.id)?.state, 'uncertain');
  acknowledgeUncertain(store, job.id, true);
  assert.equal(store.job(job.id)?.state, 'abandoned');
  assert.equal(store.blockingJobs().length, 0);
  assert.throws(() => acknowledgeUncertain(store, job.id, true), /job_not_uncertain/);
});

test('Full quarantine clears only after a matching terminal native turn is proven',t=>{
  const store=new StateStore(path.join(temporary(t,()=>store.close()),'state.sqlite')),job=store.createJob(1,'12345:12345','thread-a','12345');
  store.transition(job.id,'starting');store.transition(job.id,'running','turn-a');store.transition(job.id,'uncertain');store.put('safety:execution-quarantine',JSON.stringify({jobId:job.id}));
  assert.throws(()=>clearExecutionQuarantine(store,job.id,{threadId:'thread-a',turnId:'other',status:'completed'}));
  assert.throws(()=>clearExecutionQuarantine(store,job.id,{threadId:'thread-a',turnId:'turn-a',status:'inProgress'}));
  clearExecutionQuarantine(store,job.id,{threadId:'thread-a',turnId:'turn-a',status:'completed'});
  assert.equal(store.job(job.id)?.state,'completed');assert.equal(store.value('safety:execution-quarantine'),undefined);
});
