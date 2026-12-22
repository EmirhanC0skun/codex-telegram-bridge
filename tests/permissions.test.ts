import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { StateStore } from '../src/store.ts';
import { PermissionManager, profileFor } from '../src/permissions.ts';
import { temporary } from './helpers.ts';

test('modes map to actual native profiles and observe has no execution profile', () => {
  assert.equal(profileFor('observe'), undefined);
  assert.equal(profileFor('read-only'), ':read-only');
  assert.equal(profileFor('workspace-write'), ':workspace');
  assert.equal(profileFor('full-access'), ':danger-full-access');
});

test('Full Access gate, actor, thread, expiry and single-use are enforced durably', t => {
  const folder = temporary(t, () => store.close());
  const store = new StateStore(path.join(folder, 'state.sqlite'));
  let now = 1000;
  const disabled = new PermissionManager(store, 'read-only', false, false, () => now);
  assert.throws(() => disabled.requestFull('a', 'thread-a'));
  assert.throws(() => disabled.change('a', 'workspace-write'));
  const modes = new PermissionManager(store, 'read-only', true, true, () => now);
  assert.throws(() => modes.change('a', 'full-access'));
  const token = modes.requestFull('a', 'thread-a');
  assert.equal(modes.confirmFull('b', 'thread-a', token), false);
  assert.equal(modes.confirmFull('a', 'thread-b', token), false);
  assert.equal(modes.confirmFull('a', 'thread-a', token), true);
  assert.equal(modes.mode('a'), 'full-access');
  assert.equal(modes.confirmFull('a', 'thread-a', token), false);
  now += 120001;
  assert.equal(modes.mode('a'), 'read-only');
  const expired = modes.requestFull('a', 'thread-a');
  now += 60001;
  assert.equal(modes.confirmFull('a', 'thread-a', expired), false);
});

test('mode change invalidates old confirmations and restart resets elevated session modes', t => {
  const folder = temporary(t, () => store.close());
  const store = new StateStore(path.join(folder, 'state.sqlite'));
  const modes = new PermissionManager(store, 'read-only', true, true);
  const token = modes.requestFull('owner', 't');
  modes.change('owner', 'workspace-write');
  assert.equal(modes.confirmFull('owner', 't', token), false);
  modes.resetSession();
  assert.equal(modes.mode('owner'), 'read-only');
  assert.equal(modes.confirmFull('owner', 't', token), false);
});

test('approval ticket is bound to owner, thread, turn and mode revision', t => {
  const folder = temporary(t, () => store.close());
  const store = new StateStore(path.join(folder, 'state.sqlite'));
  const modes = new PermissionManager(store, 'read-only', true, true);
  modes.change('o', 'workspace-write');
  const token = modes.issue('approval', 'o', 't', 'turn', { itemId: 'i' });
  assert.equal(modes.take(token, 'o', 't', 'other'), undefined);
  assert.equal(modes.take(token, 'attacker', 't', 'turn'), undefined);
  assert.equal(modes.take(token, 'o', 't', 'turn')?.kind, 'approval');
  assert.equal(modes.take(token, 'o', 't', 'turn'), undefined);
});
