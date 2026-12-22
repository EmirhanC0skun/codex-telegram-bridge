import test from 'node:test';
import assert from 'node:assert/strict';
import { threadTitle, clipText, searchKey, updatedLabel } from '../src/threads.ts';

test('thread title prefers nonempty name then preview then a short stable ID',()=>{
  assert.equal(threadTitle({id:'1234567890abcdef',name:'  İsim  ',preview:'Soru'}),'İsim');
  assert.equal(threadTitle({id:'abc',name:' \n ',preview:'  Önizleme  '}),'Önizleme');
  assert.match(threadTitle({id:'1234567890abcdef'}),/Başlıksız sohbet.*90abcdef/);
});
test('Turkish case matching respects dotted and dotless I and canonical Unicode',()=>{
  assert.equal(searchKey('İSTANBUL'),searchKey('istanbul'));
  assert.equal(searchKey('IŞIK'),searchKey('ışık'));
  assert.equal(searchKey('I\u0307ZMİR'),searchKey('izmir'));
});
test('title truncation respects UTF16 limits without breaking emoji',()=>{
  for(const limit of [1,2,3,64,96]){
    const title=clipText('🧪'.repeat(400),limit);
    assert.ok(title.length<=limit);assert.ok(title.isWellFormed());
  }
  assert.equal(clipText('kısa',64),'kısa');
});
test('native Unix seconds render in Turkish time and invalid dates stay explicit',()=>{
  assert.match(updatedLabel(1794568228),/2026-11-13.*TSİ/);
  assert.equal(updatedLabel(undefined),'zaman belirtilmedi');
  assert.equal(updatedLabel(Number.POSITIVE_INFINITY),'zaman belirtilmedi');
});
