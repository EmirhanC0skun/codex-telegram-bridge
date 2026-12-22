import { StateStore, InstanceLease } from './store.ts';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runPowerShell } from './secrets.ts';

export function acknowledgeUncertain(store: StateStore, jobId: string, confirmed: boolean): void {
  if (!confirmed) throw new Error('local_review_required');
  if (store.job(jobId)?.state !== 'uncertain') throw new Error('job_not_uncertain');
  store.transition(jobId, 'abandoned');
}
export function clearExecutionQuarantine(store:StateStore,jobId:string,proof:{threadId:string;turnId:string;status:string}):void {
  const raw=store.value('safety:execution-quarantine'),marker=raw?JSON.parse(raw):undefined,job=store.job(jobId);
  if(!raw||marker?.jobId!==jobId||!job||!job.turnId||job.threadId!==proof.threadId||job.turnId!==proof.turnId||!['completed','failed','interrupted'].includes(proof.status))throw new Error('quarantine_terminal_proof_required');
  if(['starting','running'].includes(job.state))store.transition(job.id,'uncertain');
  if(store.job(job.id)?.state==='uncertain')store.transition(job.id,proof.status as 'completed'|'failed'|'interrupted');
  if(store.job(job.id)?.state!==proof.status||store.blockingJobs().length||!store.take('safety:execution-quarantine',raw))throw new Error('quarantine_review_incomplete');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let directory = '', jobId = '', list = false, confirmed = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && args[i + 1]) directory = args[++i]!;
    else if (args[i] === '--job' && args[i + 1]) jobId = args[++i]!;
    else if (args[i] === '--list') list = true;
    else if (args[i] === '--confirm-local-review') confirmed = true;
    else throw new Error('usage');
  }
  if (!directory || (!list && !jobId) || (list && jobId)) throw new Error('usage');
  await runPowerShell(fileURLToPath(new URL('../scripts/Assert-PrivateDirectory.ps1', import.meta.url)), ['-Directory', path.resolve(directory)]);
  const lease = new InstanceLease(path.join(directory, 'instance.sqlite'));
  let store: StateStore | undefined;
  try {
    const file = path.join(directory, 'state.sqlite');
    if (!existsSync(file)) throw new Error('state_missing');
    store = new StateStore(file); store.recover();
    if (list) process.stdout.write(JSON.stringify(store.blockingJobs().map(j => ({ jobId: j.id, state: j.state, threadId: j.threadId, turnId: j.turnId }))) + '\n');
    else { acknowledgeUncertain(store, jobId, confirmed); process.stdout.write('job_abandoned_no_task_was_replayed\n'); }
  } finally { store?.close(); lease.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  const known = ['local_review_required', 'job_not_uncertain', 'instance_busy', 'state_missing', 'usage'];
  process.stderr.write(`Maintenance error: ${error instanceof Error && known.includes(error.message) ? error.message : 'maintenance_failed'}\n`);
  process.exitCode = 1;
});
