import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {writeFileSync} from 'node:fs';
import {temporary} from './helpers.ts';
import {OutputFilter} from '../src/security.ts';
import {requestedOutput,requestedDelivery,prepareOutput,verifyOutput} from '../src/outputs.ts';

test('stage16 output intent requires explicit delivery or creation, not a casual filename',()=>{
 assert.equal(requestedOutput('rapor.png hakkında konuşalım'),undefined);
 assert.equal(requestedOutput('Son promptu tabloya çevir png olarak at bana'),'png');
 assert.equal(requestedOutput('TXT dosyası oluştur ve bana gönder'),'txt');
});
test('stage16 original PNG, preview, local-only and negative delivery remain separate intents',()=>{
 assert.deepEqual(requestedDelivery('png olarak at bana'),{kind:'png',delivery:'document'});
 assert.deepEqual(requestedDelivery('PNG önizleme gönder'),{kind:'png',delivery:'photo'});
 assert.deepEqual(requestedDelivery('TXT oluştur ama gönderme'),{kind:'txt',delivery:'local'});
 assert.equal(requestedDelivery('PNG dosyasını gönderme'),undefined);
 assert.equal(requestedDelivery('bu png hakkında konuşalım'),undefined);
});
test('natural file requests and short PNG imperatives deliver without requiring a slash command',()=>{
 assert.deepEqual(requestedDelivery('Son çıktıyı dosya olarak bana gönder'),{kind:'txt',delivery:'document'});
 assert.deepEqual(requestedDelivery('Şunu PNG olarak at'),{kind:'png',delivery:'document'});
 assert.deepEqual(requestedDelivery('TXT dosyası gönderebilir misin?'),{kind:'txt',delivery:'document'});
 assert.equal(requestedDelivery('Bu PNG dosyasını nasıl gönderebilirim?'),undefined);
 assert.equal(requestedDelivery('Bana normal cevap gönder'),undefined);
});
test('natural delivery accepts punctuation and line breaks after the imperative without matching longer words',()=>{
 assert.deepEqual(requestedDelivery('Tabloyu PNG olarak bana gönder: Ad | Saat'),{kind:'png',delivery:'document'});
 assert.deepEqual(requestedDelivery('PNG olarak at:\nAda 10:00'),{kind:'png',delivery:'document'});
 assert.equal(requestedDelivery('PNG gönderiyorum diye bir cümle yaz'),undefined);
});
test('stage16 output is bound to a new job path and checked before bytes and trusted path are exposed',t=>{
 const root=temporary(t),filter=new OutputFilter([]);
 const pending=prepareOutput(root,'job-a','txt');
 assert.throws(()=>verifyOutput(root,pending,filter));
 writeFileSync(pending.path,'Türkçe\n');
 const verified=verifyOutput(root,pending,filter);
 assert.equal(verified.file.bytes.toString('utf8'),'Türkçe\n');
 assert.equal(verified.path,pending.path);
 assert.throws(()=>verifyOutput(root,{...pending,path:path.join(root,'foreign.txt')},filter));
 writeFileSync(pending.path,'password=SYNTHETIC_SECRET');
 assert.throws(()=>verifyOutput(root,pending,filter));
});
