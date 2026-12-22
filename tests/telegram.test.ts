import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramClient, TelegramError } from '../src/telegram.ts';

const token = '12345:FAKE_OFFLINE_CANARY_abcdefghijklmnopqrstuvwxyz';
const envelope = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
test('stage16 upload rejection is definite, lost response is uncertain, and neither is replayed',async()=>{
 for(const rejected of [true,false]){
  let calls=0;
  const client=new TelegramClient(token,async()=>{calls++;if(!rejected)throw Error('lost response');return envelope({ok:false,error_code:400,description:'private rejected body'},400);});
  await assert.rejects(client.document('12345',Buffer.from('safe'),'a.txt','text/plain'),error=>error instanceof TelegramError&&error.delivery===(rejected?'not-sent':'uncertain')&&!error.message.includes('private'));
  assert.equal(calls,1);
 }
});
test('stage16 photo preview uses sendPhoto and records actual protection without assuming an omitted field is false',async()=>{
 let method='';
 const client=new TelegramClient(token,async(url,init)=>{method=url.split('/').at(-1)!;assert.ok(init.body instanceof FormData);assert.equal(init.body.get('protect_content'),'false');return envelope({ok:true,result:{message_id:61}});});
 assert.equal(await client.photo('12345',Buffer.from('synthetic transport bytes'),'preview.png','image/png'),61);
 assert.equal(method,'sendPhoto');assert.deepEqual(client.deliveryInfo(61),{requestedProtected:false});
});
test('stage16 copyable preference is opt-in and records actual protection returned by Telegram',async()=>{
 const payloads:any[]=[];
 const client=new TelegramClient(token,async(_u,init)=>{payloads.push(JSON.parse(String(init.body)));return envelope({ok:true,result:{message_id:51,has_protected_content:false}});},async()=>{}, {protectText:false});
 assert.equal(await client.send('12345','Türkçe'),51);
 assert.equal(payloads[0].protect_content,false);
 assert.equal(client.deliveryInfo(51)?.protected,false);
});

test('Telegram transport uses fixed HTTPS POST, explicit message updates and persisted offset', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const client = new TelegramClient(token, async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return envelope({ ok: true, result: [] });
  });
  assert.deepEqual(await client.updates(401), []);
  assert.equal(calls[0]?.url, `https://api.telegram.org/bot${token}/getUpdates`);
  assert.equal(calls[0]?.init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0]!.init.body as string), { offset: 401, timeout: 25, limit: 100, allowed_updates: ['message', 'callback_query'] });
});

test('existing webhook is detected without deleting webhook or dropping queued updates', async () => {
  const calls: string[] = [];
  const client = new TelegramClient(token, async url => { calls.push(url); return envelope({ ok: true, result: { url: 'https://existing.example/hook' } }); });
  await assert.rejects(client.preflight(), /conflict/);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.endsWith('/getWebhookInfo'));
});

test('429 honors full retry_after instead of shortening it', async () => {
  const waits: number[] = [];
  let attempts = 0;
  const client = new TelegramClient(token, async () => ++attempts === 1 ? envelope({ ok: false, error_code: 429, parameters: { retry_after: 12 } }, 429) : envelope({ ok: true, result: { message_id: 11 } }), async ms => { waits.push(ms); });
  assert.equal(await client.send('12345', 'hello'), 11);
  assert.deepEqual(waits, [12_000]);
  assert.equal(attempts, 2);
});

test('ambiguous send failure is not retried and error never includes raw URL/body', async () => {
  let calls = 0;
  const client = new TelegramClient(token, async () => { calls++; throw new Error(`Failed https://api.telegram.org/bot${token}/sendMessage private body`); });
  await assert.rejects(client.send('12345', 'private prompt'), error => error instanceof Error && error.message === 'disconnected' && !error.stack?.includes(token));
  assert.equal(calls, 1);
});

test('malformed envelopes and overlong messages fail closed before send', async () => {
  let calls = 0;
  const client = new TelegramClient(token, async () => { calls++; return envelope({ ok: true, result: { unexpected: true } }); });
  await assert.rejects(client.updates(0), /protocol/);
  await assert.rejects(client.send('12345', 'x'.repeat(4097)), /invalid/);
  assert.equal(calls, 1);
});

test('explicit document exports use multipart at a fixed URL and permit owner downloads',async()=>{
  let captured:RequestInit|undefined;
  const client=new TelegramClient(token,async(url,init)=>{assert.ok(url.endsWith('/sendDocument'));captured=init;return envelope({ok:true,result:{message_id:23}});});
  assert.equal(await client.document('12345',Buffer.from('safe'),'demo.txt','text/plain'),23);
  assert.ok(captured?.body instanceof FormData);assert.equal(captured.body.get('protect_content'),'false');
  const doc=captured.body.get('document') as File;assert.equal(doc.name,'demo.txt');assert.equal(await doc.text(),'safe');
});
test('file downloads reject server path redirects/traversal and enforce streamed byte caps',async()=>{
  const client=new TelegramClient(token,async(url)=>url.endsWith('/getFile')?envelope({ok:true,result:{file_path:'../outside'}}):new Response('secret'));
  await assert.rejects(client.download('abc',100),/protocol/);
  const large=new TelegramClient(token,async(url)=>url.endsWith('/getFile')?envelope({ok:true,result:{file_path:'documents/file.txt',file_size:1}}):new Response('a'.repeat(101)));
  await assert.rejects(large.download('abc',100),/invalid/);
});
