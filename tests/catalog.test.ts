import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { ProjectCatalog } from '../src/catalog.ts';
import { temporary } from './helpers.ts';

test('project catalog requires canonical directory boundaries rather than string prefixes', t => {
  const root = temporary(t);
  mkdirSync(path.join(root, 'child'));
  const catalog = new ProjectCatalog([{ id: 'demo', root }]);
  assert.equal(catalog.project(root)?.id, 'demo');
  assert.equal(catalog.project(path.join(root, 'child'))?.id, 'demo');
  assert.equal(catalog.project(root + '-outside'), undefined);
  assert.equal(catalog.project(path.dirname(root)), undefined);
  assert.equal(catalog.project('C:\\missing\\path'), undefined);
});

test('a Windows directory junction cannot escape the permitted project', { skip: process.platform !== 'win32' }, t => {
  const root = temporary(t), outside = temporary(t);
  symlinkSync(outside, path.join(root, 'escape'), 'junction');
  const catalog = new ProjectCatalog([{ id: 'demo', root }]);
  assert.equal(catalog.project(path.join(root, 'escape')), undefined);
});

test('a project cannot include a protected Codex credential/state directory', t => {
  const root = temporary(t);
  assert.throws(() => new ProjectCatalog([{ id: 'too-broad', root }], [path.join(root, '.codex')]), /unsafe_project/);
});

test('thread listing follows pagination and filters foreign projects before retaining permitted titles', async t => {
  const root = temporary(t);
  let calls = 0;
  const rpc = { async request(method: string, params: any) {
    assert.equal(method, 'thread/list');
    assert.equal(params.useStateDbOnly, true);
    calls++;
    return params.cursor ? { data: [{ id: 'b', cwd: root, status: { type: 'idle' }, name: 'İzinli başlık' }], nextCursor: null } : { data: [{ id: 'a', cwd: root, status: { type: 'notLoaded' } }, { id: 'x', cwd: root + '-foreign', status: { type: 'idle' } }], nextCursor: 'next' };
  } };
  const catalog = new ProjectCatalog([{ id: 'demo', root }]);
  assert.deepEqual(await catalog.list(rpc), [{ id: 'a', projectId: 'demo', status: 'notLoaded' }, { id: 'b', projectId: 'demo', status: 'idle', name: 'İzinli başlık' }]);
  assert.equal(calls, 2);
});

test('catalog preserves actual cli vscode appServer sources without calling every appServer WebUI',async t=>{
  const root=temporary(t),catalog=new ProjectCatalog([{id:'demo',root}]);
  const sources=['cli','vscode','appServer'];
  const list=await catalog.list({async request(){return {data:sources.map(source=>({id:source,cwd:root,source,status:{type:'idle'}})),nextCursor:null};}});
  assert.deepEqual(list.map(thread=>thread.source),sources);
});

test('oversized native catalog pages fail closed instead of exceeding the documented bound',async t=>{
  const root=temporary(t),catalog=new ProjectCatalog([{id:'demo',root}]);
  await assert.rejects(catalog.list({async request(){return {data:Array.from({length:101},(_,id)=>({id:`t-${id}`,cwd:root,status:{type:'idle'}})),nextCursor:null};}}),/protocol/);
});

test('catalog retains permitted native title preview and update metadata and sorts newest first',async t=>{
  const root=temporary(t),catalog=new ProjectCatalog([{id:'demo',root}]);
  const list=await catalog.list({async request(){return {data:[
    {id:'old',cwd:root,name:'  Özel isim  ',preview:'İlk soru',updatedAt:1700000000,status:{type:'idle'}},
    {id:'new',cwd:root,name:null,preview:'Yeni soru',updatedAt:1700000100,status:{type:'active'}},
    {id:'foreign',cwd:root+'-outside',name:'HASSAS_FOREIGN',updatedAt:1800000000,status:{type:'idle'}}
  ],nextCursor:null};}});
  assert.deepEqual(list.map(t=>t.id),['new','old']);
  assert.equal(list[1]?.name,'  Özel isim  ');assert.equal(list[0]?.preview,'Yeni soru');
  assert.equal(list[0]?.updatedAt,1700000100);
});
