import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {archiveView,emitArchive,fullCatalog,once,sha} from '../lib/edition.mjs';

test('Catalogs preserve exact keys, safe parameters, and untranslated ICU fallbacks',()=>{
  const en={abcdef1234:'Open {name}',aaaabbbbbb:'Settings',ccccddddee:'{n, plural, one {item} other {items}}',eeeeffffgg:'Unknown'};
  const zh={abcdef1234:'打开 {file}',aaaabbbbbb:'旧译文',ccccddddee:'内容',notpresent:'忽略'};
  const result=fullCatalog(en,zh,{Settings:'设置'});
  assert.deepEqual(result.values,{...en,aaaabbbbbb:'设置'});
  assert.equal(result.matched,1);assert.equal(result.total,4);
  assert.equal(once('a_b','_','$&'),'a$&b');
  for(const str of ['a','b_b_b'])assert.throws(()=>once(str,'_','c'));
});
test('Unpacked native modules keep metadata, never receive payload offsets or become writable',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-3p-unpacked-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const header={files:{native:{unpacked:true,size:90,integrity:{hash:'external'}}}};
  const path=join(dir,'test.asar');
  await emitArchive({header,entries:new Map()},new Map(),path);
  const b=await readFile(path);assert.throws(()=>archiveView(b),/文件边界/);
  const view=archiveView(b,{allowUnpacked:true});
  assert.deepEqual(view.header,header);assert.equal(view.entries.size,0);assert.throws(()=>view.read('native'));
  await assert.rejects(emitArchive(view,new Map([['native','bad']]),join(dir,'modified.asar')),/语言文件名/);
});
test('Build a new archive without altering originals; check hashes, offsets and no overwrite',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-3p-pack-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const out=join(dir,'ion-dist.asar');
  const bytes=Buffer.from('unaltered content'),entry={size:bytes.length,offset:'0',integrity:{hash:sha(bytes)}};
  const header={files:{i18n:{files:{}},asset:entry}};
  const view={header,entries:new Map([['asset',{e:entry,bytes}]])};
  const text='中'.repeat(1500000),payload=new Map([['i18n/zh-Hans.json',text]]);
  const expected=await emitArchive(view,payload,out);
  const buf=await readFile(out);assert.equal(sha(buf.subarray(16,16+buf.readUInt32LE(12))),expected);
  const output=archiveView(buf);assert.equal(output.read('asset'),'unaltered content');assert.ok(output.read('i18n/zh-Hans.json')===text);
  const info=output.entries.get('i18n/zh-Hans.json').e.integrity;
  assert.deepEqual(info.blocks,[sha(Buffer.from(text).subarray(0,4194304)),sha(Buffer.from(text).subarray(4194304))]);
  await assert.rejects(emitArchive(view,payload,out),{code:'EEXIST'});
  await assert.rejects(emitArchive(view,new Map([['i18n/unsafe.js','no']]),out),/语言文件名/);
  buf[buf.length-1]^=1;assert.throws(()=>archiveView(buf).read('i18n/zh-Hans.json'));
  assert.throws(()=>archiveView(buf.subarray(0,buf.length-2)),/文件边界/);
});
