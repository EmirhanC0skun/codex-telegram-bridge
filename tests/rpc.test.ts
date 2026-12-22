import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { StdioRpc, codexLaunch } from '../src/rpc.ts';
import { projectDir, temporary } from './helpers.ts';

test('native launch defaults explicitly to built-in read-only and elevated without a custom split-read profile', () => {
  const launch = codexLaunch('C:\\Tools\\codex.exe', 'C:\\Test', {});
  assert.ok(launch.args.includes('default_permissions=":read-only"'));
  assert.ok(launch.args.includes('windows.sandbox="elevated"'));
  assert.ok(!launch.args.some(arg => arg.includes('telegram_bridge_readonly')));
});

test('explicit MXC probe selects strict process-only MXC without preference fallback', () => {
  const launch = codexLaunch('C:\\Tools\\codex.exe', 'C:\\Test', {}, 'mxc');
  assert.ok(launch.args.includes('windows.sandbox="mxc"'));
  assert.ok(!launch.args.some(a => a.includes('prefer_mxc')));
  assert.ok(launch.args.includes('default_permissions=":read-only"'));
});

test('Windows Codex launch is absolute executable plus stdio and hidden, without shell', () => {
  const launch = codexLaunch('C:\\Tools With Spaces\\codex.exe', 'C:\\Projects\\Demo', { TELEGRAM_BOT_TOKEN: 'canary' });
  assert.equal(launch.command, 'C:\\Tools With Spaces\\codex.exe');
  assert.deepEqual(launch.args.slice(0, 2), ['app-server', '--stdio']);
  assert.ok(launch.args.includes('default_permissions=":read-only"'));
  assert.equal(launch.options.shell, false);
  assert.equal(launch.options.windowsHide, true);
  assert.equal(launch.options.env?.TELEGRAM_BOT_TOKEN, undefined);
  assert.throws(() => codexLaunch('codex.cmd', 'C:\\Projects\\Demo', {}));
});

test('actual fake subprocess initializes, round-trips Unicode and does not inherit tokens', async t => {
  const folder = temporary(t);
  const rpc = new StdioRpc({ command: process.execPath, args: [path.join(projectDir, 'tests/fixtures/fake-app-server.mjs'), 'normal', folder], options: { cwd: folder, env: { ...process.env, TELEGRAM_BOT_TOKEN: 'fake-canary' }, windowsHide: true, shell: false } });
  await rpc.start();
  const result = await rpc.request('fixture/echo', { text: 'Türkçe 😀', windowsPath: 'C:\\İşler\\a b' });
  assert.deepEqual(result.params, { text: 'Türkçe 😀', windowsPath: 'C:\\İşler\\a b' });
  assert.equal(result.tokenPresent, false);
  await rpc.close();
  await assert.rejects(rpc.request('fixture/echo', {}), /disconnected/);
});

test('malformed stdout fails pending requests with a safe error and closes own child', async t => {
  const folder = temporary(t);
  const rpc = new StdioRpc({ command: process.execPath, args: [path.join(projectDir, 'tests/fixtures/fake-app-server.mjs'), 'normal', folder], options: { cwd: folder } });
  await rpc.start();
  await assert.rejects(rpc.request('fixture/malformed', {}), /protocol/);
  await rpc.close();
});

test('RPC timeout is explicit and never retries a request', async t => {
  const folder = temporary(t);
  const rpc = new StdioRpc({ command: process.execPath, args: [path.join(projectDir, 'tests/fixtures/fake-app-server.mjs'), 'normal', folder], options: { cwd: folder } }, 200);
  await rpc.start();
  await assert.rejects(rpc.request('fixture/timeout', {}), /timeout/);
  await rpc.close();
});
