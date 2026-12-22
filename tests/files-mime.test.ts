import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {FileTransfers} from '../src/files.ts';
import {OutputFilter} from '../src/security.ts';
import {temporary} from './helpers.ts';

const windowsTypeScriptMime='video/vnd.dlna.mpeg-tts';
const source=Buffer.from('export const selam: string = "Çağrı, özgür, şüphe";\r\n','utf8');

test('Windows TypeScript MIME saves UTF8 bytes and SHA256 as inert text',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter([]));
  const saved=files.save(root,'test_code.ts',windowsTypeScriptMime,source);
  assert.equal(saved.mime,'text/plain');assert.equal(saved.size,source.length);
  assert.equal(saved.sha256,createHash('sha256').update(source).digest('hex'));
  assert.deepEqual(readFileSync(path.join(root,saved.relativePath)),source);
  assert.deepEqual(files.export(root,saved.relativePath).bytes,source);
});

test('Windows MIME alias preserves BOM and uppercase TypeScript extension',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter([]));
  const bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),source]);
  const saved=files.save(root,'demo.TS',windowsTypeScriptMime,bytes);
  assert.deepEqual(readFileSync(path.join(root,saved.relativePath)),bytes);
});

test('Windows TypeScript MIME cannot admit malformed UTF8 or binary transport streams',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter([]));
  for(const bytes of [Buffer.from([0xc3,0x28]),Buffer.from([0xff,0xfe,0x41,0]),Buffer.from('const x=1;\0'),Buffer.from([0x47,0x40,0,0x10,0xff,0xff]),Buffer.from('x\u007fy')]){
    assert.throws(()=>files.save(root,'renamed.ts',windowsTypeScriptMime,bytes),/file_rejected/);
  }
  assert.deepEqual(readdirSync(root),[]);
});

test('Windows MIME exception is not a general video or other-extension allowlist',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter([]));
  for(const [name,mime] of [['demo.txt',windowsTypeScriptMime],['demo.tsx',windowsTypeScriptMime],['clip.mp4',windowsTypeScriptMime],['demo.ts','video/mp4'],['demo.ts','video/mp2t'],['demo.ts','video/unknown'],['demo.ts',windowsTypeScriptMime+'; arbitrary=1']]){
    assert.throws(()=>files.save(root,name!,mime!,source),/file_rejected/);
  }
  assert.deepEqual(readdirSync(root),[]);
});

test('Windows MIME exception retains size, filename and secret-content rejection',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter(['SYNTHETIC_PRIVATE_CANARY']),256);
  assert.throws(()=>files.save(root,'large.ts',windowsTypeScriptMime,Buffer.alloc(257,65)),/file_rejected/);
  for(const name of ['../outside.ts','C:\\outside.ts','CON.ts','x.ts:stream','SYNTHETIC_PRIVATE_CANARY.ts'])assert.throws(()=>files.save(root,name,windowsTypeScriptMime,source));
  assert.throws(()=>files.save(root,'code.ts',windowsTypeScriptMime,Buffer.from('const x="SYNTHETIC_PRIVATE_CANARY";')),/file_rejected/);
  assert.deepEqual(readdirSync(root),[]);
});
