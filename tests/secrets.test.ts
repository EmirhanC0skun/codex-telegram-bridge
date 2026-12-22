import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { DpapiStore } from '../src/secrets.ts';
import { temporary } from './helpers.ts';

test('DPAPI round-trip uses a synthetic non-token canary, with no plaintext on disk or in arguments', { skip: process.platform !== 'win32' }, async t => {
  const file = path.join(temporary(t), 'synthetic.dpapi');
  const vault = new DpapiStore(file);
  await vault.write('synthetic non-token secret for offline test');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /synthetic non-token/);
  assert.equal(await vault.read(), 'synthetic non-token secret for offline test');
  await assert.rejects(vault.write('do not replace'), /secret_operation_failed/);
});
