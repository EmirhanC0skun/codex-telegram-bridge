import { InstanceLease } from '../../src/store.ts';
const lease = new InstanceLease(process.argv[2]);
process.stdout.write('held\n');
setInterval(() => {}, 1000);
process.on('SIGTERM', () => { lease.close(); process.exit(0); });
