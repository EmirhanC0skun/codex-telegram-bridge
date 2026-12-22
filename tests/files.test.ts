import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,symlinkSync,writeFileSync,linkSync} from 'node:fs';
import path from 'node:path';
import {FileTransfers, safeFileName, attachmentFromMessage} from '../src/files.ts';
import {OutputFilter} from '../src/security.ts';
import {temporary} from './helpers.ts';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6n6sAAAAASUVORK5CYII=','base64');
test('attachment metadata accepts documents and selects a bounded photo without executing captions',()=>{
  assert.equal(attachmentFromMessage({document:{file_id:'abc',file_name:'demo.ts',mime_type:'text/plain',file_size:3}})?.name,'demo.ts');
  assert.equal(attachmentFromMessage({photo:[{file_id:'small',file_size:30,width:1,height:1},{file_id:'large',file_size:400,width:2,height:2}],caption:'/ask forbidden'})?.fileId,'large');
  assert.throws(()=>attachmentFromMessage({document:{file_id:'abc',file_name:'../outside.txt',mime_type:'text/plain',file_size:4}}));
});
test('unsafe Windows names, credentials and executable binaries are refused',()=>{
  for(const name of ['../a.txt','C:\\a.txt','CON.txt','x.txt:secret','.env','auth.json','id_rsa','script.exe','x.txt.','a\u202Etxt.exe'])assert.throws(()=>safeFileName(name),name);
  assert.equal(safeFileName('örnek kod.ts'),'örnek kod.ts');
});
test('uploads are unique files inside a fixed project inbox and preserve UTF8',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter([]));
  const a=files.save(root,'örnek.ts','text/plain',Buffer.from('const ad = "Çağrı";'));
  const b=files.save(root,'örnek.ts','text/plain',Buffer.from('different'));
  assert.notEqual(a.relativePath,b.relativePath);assert.ok(a.relativePath.startsWith('.telegram-bridge/'));
  assert.equal(readFileSync(path.join(root,a.relativePath),'utf8'),'const ad = "Çağrı";');
  assert.equal(files.export(root,a.relativePath).bytes.toString(),'const ad = "Çağrı";');
});
test('UTF8 BOM text is accepted while secret-bearing file names remain blocked',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter(['SECRET_NAME']));
  assert.ok(files.save(root,'windows.txt','text/plain',Buffer.from('\uFEFFÇağrı\r\n')).size>0);
  assert.throws(()=>files.save(root,'SECRET_NAME.txt','text/plain',Buffer.from('safe')));
});
test('MIME spoofing, broken images, binary text, over-size and secret inputs fail closed',t=>{
  const root=temporary(t),files=new FileTransfers(new OutputFilter(['SECRET_CANARY']),1024);
  assert.throws(()=>files.save(root,'x.png','image/png',Buffer.from('not an image')));
  assert.throws(()=>files.save(root,'x.txt','image/png',Buffer.from('text')));
  assert.throws(()=>files.save(root,'x.txt','text/plain',Buffer.from([0xff,0,1])));
  assert.throws(()=>files.save(root,'x.txt','text/plain',Buffer.alloc(1025,65)));
  assert.throws(()=>files.save(root,'x.txt','text/plain',Buffer.from('SECRET_CANARY')));
  assert.equal(files.save(root,'pixel.png','image/png',png).mime,'image/png');
});
test('exports block traversal, sensitive files and foreign junctions and filter text',t=>{
  const root=temporary(t),outside=temporary(t),files=new FileTransfers(new OutputFilter([]));
  writeFileSync(path.join(root,'demo.txt'),'safe\npassword=private');
  assert.ok(!files.export(root,'demo.txt').bytes.toString().includes('private'));
  for(const relative of ['../outside.txt','C:\\outside.txt','.git/config','.env','auth.json'])assert.throws(()=>files.export(root,relative));
  symlinkSync(outside,path.join(root,'foreign'),'junction');writeFileSync(path.join(outside,'outside.txt'),'foreign');
  assert.throws(()=>files.export(root,'foreign/outside.txt'));
  mkdirSync(path.join(root,'.telegram-bridge'));symlinkSync(outside,path.join(root,'.telegram-bridge','inbox'),'junction');
  assert.throws(()=>files.save(root,'new.txt','text/plain',Buffer.from('never outside')));
});
test('exports reject Windows directory aliases and hardlinks to outside files',t=>{
  const root=temporary(t),outside=temporary(t),files=new FileTransfers(new OutputFilter([]));
  mkdirSync(path.join(root,'.aws'));writeFileSync(path.join(root,'.aws','settings.json'),'opaque-private-value');
  for(const relative of ['.aws /settings.json','.git./config.json','safe./demo.txt'])assert.throws(()=>files.export(root,relative),/unsafe_file_path/);
  writeFileSync(path.join(outside,'opaque.txt'),'opaque-value');linkSync(path.join(outside,'opaque.txt'),path.join(root,'linked.txt'));
  assert.throws(()=>files.export(root,'linked.txt'),/unsafe_file_path/);
});

test('sensitive selected working directories cannot hide above the transfer-relative path',t=>{
  const project=temporary(t),files=new FileTransfers(new OutputFilter([]));
  for(const dir of ['.aws','.git','.codex','.ssh']){
    const cwd=path.join(project,dir);mkdirSync(cwd);writeFileSync(path.join(cwd,'settings.json'),'opaque-value');
    assert.throws(()=>files.export(cwd,'settings.json',project),/unsafe_file_path/);
    assert.throws(()=>files.save(cwd,'new.txt','text/plain',Buffer.from('safe'),project),/unsafe_file_path/);
  }
  const child=path.join(project,'ordinary');mkdirSync(child);
  const saved=files.save(child,'new.txt','text/plain',Buffer.from('safe'),project);
  assert.equal(files.export(child,saved.relativePath,project).bytes.toString(),'safe');
  assert.throws(()=>files.save(temporary(t),'x.txt','text/plain',Buffer.from('safe'),project),/unsafe_file_path/);
});
