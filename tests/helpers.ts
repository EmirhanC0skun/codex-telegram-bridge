import { mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';

export const projectDir = fileURLToPath(new URL('../', import.meta.url));
export function temporary(t: TestContext, cleanup: () => void | Promise<void> = () => {}): string {
  const base = path.join(projectDir, '.test-data');
  mkdirSync(base, { recursive: true });
  const folder = mkdtempSync(path.join(base, 'case-'));
  t.after(async () => {
    await cleanup();
    const relative = path.relative(realpathSync(base), realpathSync(folder));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe test cleanup');
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

export async function until(condition: () => boolean, timeout = 3000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Condition was not reached');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
