import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { StateStore, InstanceLease } from '../src/store.ts';
import { temporary, projectDir } from './helpers.ts';

test('duplicate update claim and offset survive database reopen', t => {
  const file = path.join(temporary(t, () => store.close()), 'state.sqlite');
  let store = new StateStore(file);
  assert.equal(store.claim(300), true);
  store.finishUpdate(300);
  store.close();
  store = new StateStore(file);
  assert.equal(store.claim(300), false);
  assert.equal(store.offset(), 301);
  assert.equal(store.claim(299), false);
  assert.equal(store.claim(301), true);
});

test('crash recovery quarantines dispatched jobs and never creates a second job for an update', t => {
  const file = path.join(temporary(t, () => store.close()), 'state.sqlite');
  let store = new StateStore(file);
  const job = store.createJob(5, '12345:12345', 'thread-a', '12345');
  store.transition(job.id, 'starting');
  store.close();
  store = new StateStore(file);
  store.recover();
  assert.equal(store.job(job.id)?.state, 'uncertain');
  assert.equal(store.blockingJobs().length, 1);
  assert.throws(() => store.createJob(5, '12345:12345', 'thread-a', '12345'));
});

test('selected thread is isolated by user/chat and survives restart', t => {
  const file = path.join(temporary(t, () => store.close()), 'state.sqlite');
  let store = new StateStore(file);
  store.select('12345:12345', 'thread-a');
  store.close();
  store = new StateStore(file);
  assert.equal(store.selected('12345:12345'), 'thread-a');
  assert.equal(store.selected('55:12345'), undefined);
});

test('terminal job cannot regress after an out-of-order running notification', t => {
  const store = new StateStore(path.join(temporary(t, () => store.close()), 'state.sqlite'));
  const job = store.createJob(7, '12345:12345', 'thread-a', '12345');
  store.transition(job.id, 'starting');
  store.transition(job.id, 'running', 'turn-a');
  store.transition(job.id, 'completed');
  assert.equal(store.transition(job.id, 'running', 'turn-a'), false);
  assert.equal(store.job(job.id)?.state, 'completed');
  assert.equal(store.blockingJobs().length, 0);
});

test('OS-backed single instance lease rejects another holder and releases on close', t => {
  const file = path.join(temporary(t), 'lease.sqlite');
  const first = new InstanceLease(file);
  assert.throws(() => new InstanceLease(file), /instance_busy/);
  first.close();
  const second = new InstanceLease(file);
  second.close();
});

test('single instance lease releases after a fixture process crashes without lock-file deletion', async t => {
  const file = path.join(temporary(t), 'lease.sqlite');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(projectDir, 'tests/fixtures/lease-holder.mjs'), file], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stderr.resume();
  try {
    await once(child.stdout, 'data');
    assert.throws(() => new InstanceLease(file), /instance_busy/);
  } finally {
    const ended = once(child, 'close'); child.kill('SIGKILL'); await ended;
  }
  const next = new InstanceLease(file); next.close();
});
