// Explicit Stage 3 metadata-only probe. Never resume or start a turn.
import { StdioRpc, codexLaunch } from '../src/rpc.ts';
import { writeFileSync, mkdirSync } from 'node:fs';
const executable = process.argv[2];
if (!executable) throw new Error('Native executable required');
const rpc = new StdioRpc(codexLaunch(executable, process.cwd(), process.env), 15000);
const result: Record<string, unknown> = {};
try {
  await rpc.start(); result.initialize = true;
  const listed = await rpc.request('thread/list', { limit: 5, sourceKinds: ['cli','vscode','appServer'], modelProviders: [], archived: false, useStateDbOnly: true });
  result.list = { count: listed.data?.length, hasCursor: Boolean(listed.nextCursor), sources: [...new Set(listed.data?.map((t: any) => typeof t.source === 'string' ? t.source : 'structured'))] };
  const thread = listed.data?.[0];
  if (thread) {
    const read = await rpc.request('thread/read', { threadId: thread.id, includeTurns: false });
    result.read = { matched: read.thread?.id === thread.id, status: read.thread?.status?.type };
    try {
      const turns = await rpc.request('thread/turns/list', { threadId: thread.id, limit: 1, itemsView: 'notLoaded', sortDirection: 'desc' });
      result.turns = { supported: true, count: turns.data?.length };
    } catch { result.turns = { supported: false }; }
  }
} catch { result.error = 'metadata_probe_failed'; process.exitCode = 1; }
finally { await rpc.close(); }
mkdirSync('.artifacts', { recursive: true });
writeFileSync('.artifacts/stage3-probe.json', JSON.stringify(result, null, 2));
process.stdout.write(JSON.stringify(result) + '\n');
