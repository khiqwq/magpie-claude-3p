import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativeStatus, buildCatalog, resources} from '../lib/locale.mjs';
import {createHash} from 'node:crypto';

const one='flatKey:"computerUseEnabled",support:{enabled:{scopes:["1p"],availableInVersion:"5.1231.0"}}';
test('A policy or a Magpie tool never establishes native access', ()=>{
  assert.equal(nativeStatus(one,true,false),'first-party-only');
  for(const text of ['',one+one,one.replace('1p','3p'),one.replace('1p','1p","3p'),one.replace('computerUse','builtinBrowser')]) assert.equal(nativeStatus(text,true,false),'unknown');
  assert.equal(nativeStatus(one,false,false),'unknown');assert.equal(nativeStatus(one,true,true),'unknown');
});
test('Retain message placeholders, disallow markup and ambiguous six-character aliases',()=>{
  const en={aaaaaa0000:'File',aaaaaa0001:'Files',bbbbbb0000:'Open {name}',cccccc0000:'Open {n}',dddddd0000:'Plain',eeeeee0000:'{n, plural, one {a} other {b}}','secret:a':'Test',ffffff0000:'Only in English'};
  const zh={aaaaaa0000:'错误',aaaaaa0001:'文件列表',bbbbbb0000:'打开 {name}',cccccc0000:'打开 {name}',dddddd0000:'<b>文本</b>',eeeeee0000:'{n} 个','secret:a':'测试'};
  const p=buildCatalog(en,zh,{File:'文件'});
  assert.equal(p.matched,3);assert.equal(p.manual,1);assert.equal(p.cached,2);assert.equal(p.aliases,1);
  assert.equal(p.messages.aaaaaa0000,'文件');assert.equal(p.messages.aaaaaa,undefined);assert.equal(p.messages.bbbbbb,'打开 {name}');
  for(const k of ['cccccc0000','dddddd0000','eeeeee0000','secret:a','ffffff0000'])assert.equal(p.messages[k],undefined);
});
test('Resource reader checks headers, entry and expected digests before use',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'code-zh-assets-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'fixture.asar');
  const text='{"test":"中文测试"}', bytes=Buffer.from(text), hash=createHash('sha256').update(bytes).digest('hex');
  const hdr=Buffer.from(JSON.stringify({files:{test:{offset:'0',size:bytes.length,integrity:{hash}}}}));
  const buf=Buffer.alloc(16);buf.writeUInt32LE(4);buf.writeUInt32LE(hdr.length+8,4);buf.writeUInt32LE(hdr.length+4,8);buf.writeUInt32LE(hdr.length,12);
  await writeFile(file,Buffer.concat([buf,hdr,bytes]));assert.deepEqual(await resources(file,[['test',hash]]),[text]);
  await assert.rejects(resources(file,[['test','bad']]));await assert.rejects(resources(file,[['absent']]));
  const changed=await readFile(file);changed[changed.length-1]=0;await writeFile(file,changed);await assert.rejects(resources(file,[['test']]));
  await writeFile(file,Buffer.alloc(16));await assert.rejects(resources(file,[['test']]));
});
