import { DatabaseSync, backup } from 'node:sqlite';

const [source, destination] = process.argv.slice(2);
try {
  const db = new DatabaseSync(source, {readOnly: true});
  try {
    if (destination) await backup(db, destination);
    else if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw new Error('sqlite_integrity');
  } finally {
    db.close();
  }
} catch {
  process.stderr.write('sqlite_snapshot_failed\n');
  process.exitCode = 1;
}
