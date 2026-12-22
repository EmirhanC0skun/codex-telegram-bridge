import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { poll, startSession } from '../src/runtime.ts';
import { TelegramError } from '../src/telegram.ts';
import { StateStore } from '../src/store.ts';
import { AuditLog } from '../src/security.ts';
import { temporary } from './helpers.ts';

test('poll retries read failures with backoff, orders updates, and resumes at stored offset', async t => {
  const store = new StateStore(path.join(temporary(t, () => store.close()), 'state.sqlite'));
  const controller = new AbortController(), offsets: number[] = [], seen: number[] = [], waits: number[] = [];
  let call = 0;
  const client = { async updates(offset: number) {
    offsets.push(offset); call++;
    if (call === 1) throw new TelegramError('disconnected');
    if (call === 2) return [{ update_id: 101 }, { update_id: 100 }];
    controller.abort(); return [];
  } };
  await poll(client, { async handle(input: any) { if (store.claim(input.update_id)) { seen.push(input.update_id); store.finishUpdate(input.update_id); } } }, store, controller.signal, new AuditLog(() => {}), async ms => { waits.push(ms); });
  assert.deepEqual(seen, [100, 101]);
  assert.deepEqual(offsets, [0, 0, 102]);
  assert.equal(waits.length, 1);
  assert.ok(waits[0]! >= 1000);
});

test('poll refuses token conflicts without retry loops', async t => {
  const store = new StateStore(path.join(temporary(t, () => store.close()), 'state.sqlite'));
  let calls = 0;
  await assert.rejects(poll({ async updates() { calls++; throw new TelegramError('conflict', true); } }, { async handle() {} }, store, new AbortController().signal, new AuditLog(() => {}), async () => {}), /conflict/);
  assert.equal(calls, 1);
});

test('startup retries transient preflight with bounded backoff but starts once',async()=>{
  let attempts=0,starts=0;const waits:number[]=[];
  await startSession({async preflight(){if(++attempts<3)throw new TelegramError('disconnected');}},async()=>{starts++;},new AbortController().signal,async ms=>{waits.push(ms);});
  assert.equal(starts,1);assert.equal(attempts,3);assert.equal(waits.length,2);assert.ok(waits[1]!>=waits[0]!);
});
test('poll reconnects its worker and reports recovery without replaying updates',async t=>{
  const store=new StateStore(path.join(temporary(t,()=>store.close()),'state.sqlite')),stop=new AbortController();
  let reads=0,recovered=0,notices=0;const seen:number[]=[];
  await poll({async updates(){reads++;if(reads===1)throw new TelegramError('disconnected');if(reads===2)return [{update_id:2}];stop.abort();return [];}},{async handle(u:any){if(store.claim(u.update_id)){seen.push(u.update_id);store.finishUpdate(u.update_id);}},async recoverConnection(){recovered++;},async connectionRestored(){notices++;}},store,stop.signal,new AuditLog(()=>{}),async()=>{});
  assert.equal(notices,1);assert.ok(recovered>=3);assert.deepEqual(seen,[2]);assert.equal(store.offset(),3);
});
