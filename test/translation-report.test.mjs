import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir,writeFile,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTranslationReport,indexCatalog,queueRevision} from '../lib/translation-report.mjs';
import {messageKey,translateMissing,loadTranslations,gateway,keepOriginal,parseTranslationsDetailed,translationLockStatus,requestTranslationStop,clearStaleTranslationLock} from '../lib/translation.mjs';
import {workers} from '../lib/jobs.mjs';
import {languagePair} from '../lib/web-build.mjs';

function sample(){
  const main={aaaaaaaaaa:'Open',bbbbbbbbbb:'Close',cccccccccc:'Save',dddddddddd:'Download',eeeeeeeeee:'Edit {name}',
    ffffffffff:'<link>Profile</link>',gggggggggg:'See https://example.invalid/',hhhhhhhhhh:'{n, plural, one {item} other {items}}'};
  const local={shell:[(_,s)=>s==='Close'?'关闭':undefined,()=>null],base:{aaaaaaaaaa:'打开',bbbbbbbbbb:'关',cccccccccc:'保存',eeeeeeeeee:'编辑'},
    dynamic:{aaaaaaaaaa:'打开'},extra:{Save:'储存'},saved:{'zh-Hans':{[messageKey('dddddddddd','Download')]:'下载'}}};
  return {main,dynamic:{aaaaaaaaaa:'Open',dddddddddd:'Upload'},frame:{aaaaaaaaaa:'Ouvrir'},local,locale:'zh-Hans',version:'1.2.3'};
}
test('Report counts actual winning sources, protects placeholders and never double-counts frame or identical dynamic strings',()=>{
  const fixture=sample(),{summary,rows,queue}=indexCatalog(fixture);
  assert.deepEqual(summary.counts,{official:1,shell:1,manual:1,model:1,eligible:2,excluded:3,converted:0,preserved:0,mismatch:0});
  assert.equal(summary.total,9);assert.equal(summary.translated+summary.missing,summary.total);
  assert.equal(summary.missing,summary.eligible+summary.counts.excluded);
  assert.deepEqual(queue.map(r=>r.text),['Upload','Edit {name}']);
  const [cn]=languagePair(fixture.main,'base',fixture.local,t=>t);
  for(const row of rows.filter(r=>r.translation))assert.equal(row.translation,cn[row.id]);
  const traditional=indexCatalog({...fixture,locale:'zh-Hant'});
  assert.equal(traditional.summary.official,0);assert.equal(traditional.summary.pendingConversion,4);
  assert.equal(traditional.summary.eligible,2);
  const built={base:[{aaaaaaaaaa:'打开',bbbbbbbbbb:'旧词'},{aaaaaaaaaa:'打開',bbbbbbbbbb:'關閉'}]};
  const {summary:tw,rows:terms}=indexCatalog({...fixture,locale:'zh-Hant',built});
  assert.equal(tw.pendingConversion,3);assert.equal(terms[0].translation,'打開');
});
test('Marked model mismatches become missing rows and enter the regeneration queue',()=>{
  const fixture=sample(),key=messageKey('eeeeeeeeee','Edit {name}');
  fixture.local.saved.issues={'zh-Hans':{[key]:'invalid-translation'}};
  const {summary,rows,queue}=indexCatalog(fixture);
  const row=rows.find(item=>item.key===key);
  assert.equal(row.source,'mismatch');assert.equal(summary.mismatch,1);assert.equal(summary.missing,5);
  assert.deepEqual(queue.find(item=>item.key===key),{key,text:'Edit {name}',source:'mismatch'});
  assert.equal(summary.eligible,1);
  const normal=queue.map(r=>({...r,source:'eligible'}));
  assert.notEqual(queueRevision(fixture.locale,queue),queueRevision(fixture.locale,normal));
});
test('Stale mismatch flags do not requeue excluded strings or translations with a valid source',()=>{
  const fixture=sample(),issues={};
  for(const id of ['aaaaaaaaaa','dddddddddd','ffffffffff','gggggggggg'])issues[messageKey(id,fixture.main[id])]='invalid-translation';
  fixture.local.saved.issues={'zh-Hans':issues};
  const {summary,queue}=indexCatalog(fixture);
  assert.equal(summary.mismatch,0);
  assert.deepEqual(queue.map(row=>row.text),['Upload','Edit {name}']);
});
test('Only complete names, formats, shortcuts and literal-free templates are kept, not English commands',()=>{
  for(const text of ['Claude','@Claude','Claude Code','Claude Sonnet 5','Notion','Google Play','{page} – Claude','PDF (.pdf)','Word (.docx)','Markdown (.md)','JSON','Ctrl+Alt+K','{label} ›','{count}/{max}','{menuLabel}, {title}','“{sample}”','{percent}%','{name} ({size})','{width} × {height}','{a.b} • {c}']){
    assert.equal(keepOriginal(text),true,text);
  }
  for(const text of ['Open','Save','CANCEL','STAMPED','Ask Claude','Open {label}','Open PDF (.pdf)','Select {name} ›','Download JSON','Sign in with Google','{n, plural, one {item} other {items}}','<link>Open</link>']){
    assert.equal(keepOriginal(text),false,text);
  }
  const batch=['Claude','PDF (.pdf)','{label} ›','Open','Open {label}'].map((text,i)=>({key:String(i),text}));
  const parsed=parseTranslationsDetailed(batch,JSON.stringify(batch.map(row=>row.text)));
  assert.deepEqual(parsed.valid,{});assert.deepEqual(parsed.rejected.map(r=>r.index),[3,4]);
});
test('Previously misclassified names leave both queues and remain originals for both languages without rewriting the cache',async()=>{
  const f=sample(),key=messageKey('aaaaaaaaaa','Claude');
  f.main={aaaaaaaaaa:'Claude',bbbbbbbbbb:'PDF (.pdf)',cccccccccc:'{label} ›',dddddddddd:'Open {name}',eeeeeeeeee:'Notion',ffffffffff:'Send'};
  f.dynamic={};f.frame={};f.local.base={};f.local.shell=[()=>null,()=>null];
  const issues=Object.fromEntries(Object.entries(f.main).slice(0,5).map(([id,text])=>[messageKey(id,text),'invalid-translation']));
  f.local.saved={issues:{'zh-Hans':issues,'zh-Hant':issues},'zh-Hans':{[key]:'错误音译'}};
  const before=JSON.stringify(f.local.saved);
  for(const locale of ['zh-Hans','zh-Hant']){
    const index=indexCatalog({...f,locale}),{summary,queue}=index;
    assert.equal(summary.preserved,4);assert.equal(summary.translated,0);assert.equal(summary.missing,2);
    assert.equal(summary.translated+summary.missing+summary.preserved,summary.total);
    assert.deepEqual(queue.map(r=>[r.text,r.source]),[['Open {name}','mismatch'],['Send','eligible']]);
    const report=createTranslationReport({load:async()=>index});
    for(const [filter,count] of Object.entries({preserved:4,translated:0,missing:2,eligible:1,mismatch:1,model:0}))assert.equal((await report({locale,filter})).matched,count);
  }
  const pair=languagePair(f.main,'base',f.local,t=>t);assert.deepEqual(pair,[{},{}]);
  assert.equal(JSON.stringify(f.local.saved),before);
  f.local.base.aaaaaaaaaa='官方译文';assert.equal(indexCatalog(f).rows[0].source,'official');
});

test('Read-only search, paging, source and latest-batch filters never return storage keys',async()=>{
  const fixture=sample();for(let i=0;i<44;i++)fixture.main[String(i).padStart(10,'0')]='Hello '+i;
  let calls=0;const report=createTranslationReport({load:async()=>{calls++;return indexCatalog(fixture);}});
  const opts={locale:'zh-Hans'};
  const all=await report(opts);assert.equal(all.matched,53);assert.equal(all.pages,3);assert.equal(all.rows.length,20);
  assert.equal((await report({...opts,page:3})).rows.length,13);
  assert.equal((await report({...opts,filter:'missing'})).matched,49);
  assert.equal((await report({...opts,query:'储存'})).rows[0].source,'manual');
  assert.equal((await report({...opts,query:'EDIT'})).matched,1);
  const recent=await report({...opts,filter:'recent'},new Set([messageKey('dddddddddd','Download')]));
  assert.equal(recent.matched,1);assert.equal(recent.rows[0].translation,'下载');assert(!('key' in recent.rows[0]));assert.equal(calls,1);
  report.invalidate();await report(opts);assert.equal(calls,2);
  for(const bad of [{page:0},{query:'x'.repeat(101)},{locale:'de'},{filter:'../'}])await assert.rejects(report({...opts,...bad}));
});
test('Confirmed worker routes the chosen model, splits the real index by scope and preserves valid results',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'worker-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const locale='zh-Hans',model='demo/team/flash',fixture=sample(),path=join(dir,'cache.json');
  const sent=[],reported=[];
  const client=gateway(3427,async(url,options)=>{
    const route=new URL(url).pathname;
    if(route==='/agent/claude-desktop-3p/api/hello')return Response.json({name:'magpie'});
    if(route==='/agent/claude-desktop-3p/v1/models')return Response.json({data:[{id:model}]});
    assert.equal(route,'/agent/claude-desktop-3p/v1/chat/completions');
    const body=JSON.parse(options.body);assert.equal(body.model,model);
    sent.push(JSON.parse(body.messages[1].content));
    const reply=sent.length===1?['上传','没有占位符']:['编辑 {name}'];
    return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
  });
  const index=saved=>indexCatalog({...fixture,local:{...fixture.local,saved:{...saved,[locale]:{...fixture.local.saved[locale],...saved[locale]}}}});
  const key=messageKey('eeeeeeeeee','Edit {name}');
  async function start(scope,limit){
    const done=Promise.withResolvers();
    const jobs=workers({cachePath:path,client,onSaved:keys=>reported.push(...keys),finished:async()=>done.resolve(),
      translate:opts=>translateMissing({...opts,list:async()=>index(await loadTranslations(path)).queue})});
    const {summary}=index(await loadTranslations(path));
    jobs.start('translate',{locale,model,scope,limit,confirm:true,revision:summary.revision});
    await done.promise;const result=jobs.status();jobs.close();assert.equal(result.ok,true,result.detail);return result;
  }
  const first=await start('all','all');assert.equal(first.saved,1);assert.equal(first.flagged,1);
  assert.equal((await loadTranslations(path)).issues[locale][key],'invalid-translation');
  const second=await start('all',10);assert.equal(second.saved,0);assert.equal(sent.length,1);
  const retry=await start('mismatch','all');assert.equal(retry.saved,1);assert.equal(retry.flagged,0);
  assert.deepEqual(sent,[['Upload','Edit {name}'],['Edit {name}']]);
  assert.deepEqual(reported,[messageKey('dddddddddd','Upload'),key]);
  const saved=await loadTranslations(path);assert.equal(index(saved).queue.length,0);assert.deepEqual(saved.issues,{});
});

test('Mismatch scope regenerates marked rows and clears their issue markers',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mismatch-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'cache.json'),locale='zh-Hans',key=messageKey('a','Open'),other=messageKey('b','Close');
  const rows=[{key,text:'Open',source:'mismatch'},{key:other,text:'Close',source:'eligible'}];
  await import('node:fs/promises').then(fs=>fs.writeFile(path,JSON.stringify({issues:{[locale]:{[key]:'invalid-translation'}}})));
  const calls=[];const client={models:async()=>[{id:'demo'}],translateDetailed:async(model,lang,batch)=>{calls.push(batch.map(row=>row.key));return {valid:{[key]:'打开'},rejected:[]};}};
  await translateMissing({path,model:'demo',locale,limit:'all',scope:'mismatch',revision:queueRevision(locale,rows),list:async()=>rows,client});
  const saved=await loadTranslations(path);assert.deepEqual(calls,[[key]]);assert.equal(saved[locale][key],'打开');assert.deepEqual(saved.issues,{});
});
async function batchFixture(t,size){
  const dir=await mkdtemp(join(tmpdir(),'parallel-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'cache.json'),locale='zh-Hans',model='demo/parallel';
  const rows=Array.from({length:size},(_,i)=>({key:messageKey(String(i),'Open'),text:'Open',source:'eligible'}));
  const options={path,model,locale,limit:'all',concurrency:4,revision:queueRevision(locale,rows),list:async()=>rows};
  const client={models:async()=>[{id:model}]};
  const values=batch=>Object.fromEntries(batch.map(r=>[r.key,'打开']));
  const cache=async()=>loadTranslations(path);
  return {rows,options,client,cache,values,dir};
}

test('Batch pool refills before the slowest reply, writes in completion order and never duplicates work',{timeout:6000},async t=>{
  const {rows,options,client,values,cache,dir}=await batchFixture(t,83);
  // Keep each first-wave request pending until all four have started. Hold
  // the first one longer so a barrier between waves would deadlock the test.
  const wave=Promise.withResolvers(),first=Promise.withResolvers(),refilled=Promise.withResolvers(),seen=[],saved=[],progress=[];
  let active=0,peak=0;
  client.translate=async(model,locale,batch)=>{
    const number=seen.length;seen.push(batch);peak=Math.max(peak,++active);
    if(number===3)wave.resolve();
    await wave.promise;
    if(number===0)await first.promise;
    if(number===4)refilled.resolve();
    active--;return values(batch);
  };
  const result=translateMissing({...options,client,progress:s=>progress.push(s),onSaved:keys=>saved.push(...keys)});
  await refilled.promise;
  try{
    assert.equal(peak,4);assert.ok(saved.length>=10);
    assert.equal((await cache())[options.locale][rows[0].key],undefined);
    assert((await readdir(dir)).includes('cache.json.lock'));
    await assert.rejects(translateMissing({...options,client}),/已有翻译/);
  }finally{first.resolve();}
  assert.match(await result,/83 \/ 83/);assert.equal(peak,4);
  assert.deepEqual(seen.map(b=>b.length),[10,10,10,10,10,10,10,10,3]);
  assert.deepEqual(seen.flat(),rows);assert.equal(new Set(saved).size,83);
  assert.deepEqual((await cache())[options.locale],values(rows));
  assert.deepEqual(await readdir(dir),['cache.json']);
  assert(progress.some(s=>s.includes('并发 4/4')));
  const processed=progress.map(msg=>Number(/已处理 (\d+)/.exec(msg)[1]));
  assert.deepEqual(processed,[...processed].sort((a,b)=>a-b));assert.equal(processed.at(-1),83);
});

test('Parallel cancellation aborts all pending requests, keeps the checkpoint and holds the lock until drained',{timeout:6000},async t=>{
  const {options,client,values,cache,dir}=await batchFixture(t,100);
  const controller=new AbortController(),firstSaved=Promise.withResolvers(),release=Promise.withResolvers();
  let sent=0,aborted=0;
  client.translate=async(model,lang,batch,signal)=>{
    if(++sent===1)return values(batch);
    signal.addEventListener('abort',()=>aborted++,{once:true});
    await release.promise;return values(batch);
  };
  const result=translateMissing({...options,client,signal:controller.signal,onSaved:()=>{controller.abort();firstSaved.resolve();}});
  await firstSaved.promise;assert.equal(aborted,3);assert.equal(sent,4);
  assert((await readdir(dir)).includes('cache.json.lock'));release.resolve();
  await assert.rejects(result,/停止/);assert.equal(Object.keys((await cache())[options.locale]).length,10);
  assert.deepEqual(await readdir(dir),['cache.json']);assert.equal(sent,4);
});

test('A second page can request stop through the lease without deleting the active lock',{timeout:6000},async t=>{
  const {options,client,values}=await batchFixture(t,20),started=Promise.withResolvers(),aborted=Promise.withResolvers(),release=Promise.withResolvers();
  client.translate=async(model,locale,batch,signal)=>{
    started.resolve();signal.addEventListener('abort',()=>aborted.resolve(),{once:true});
    await release.promise;return values(batch);
  };
  const result=translateMissing({...options,client});await started.promise;
  assert.deepEqual(await translationLockStatus(options.path),{present:true,state:'active',owner:'current'});
  assert.match(await requestTranslationStop(options.path),/停止/);await aborted.promise;
  assert.deepEqual((await translationLockStatus(options.path)).state,'active');release.resolve();
  await assert.rejects(result,/停止/);assert.equal(await translationLockStatus(options.path),null);
});

test('Only a proven dead lease can be cleared, while a legacy lock remains protected',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lock-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'cache.json'),token='123e4567-e89b-12d3-a456-426614174000';
  await writeFile(path+'.lock',JSON.stringify({version:1,pid:Number.MAX_SAFE_INTEGER,token,createdAt:Date.now()}));
  assert.deepEqual(await translationLockStatus(path),{present:true,state:'stale',owner:'dead'});
  assert.match(await clearStaleTranslationLock(path),/清理/);assert.equal(await translationLockStatus(path),null);
  await writeFile(path+'.lock','');assert.deepEqual(await translationLockStatus(path),{present:true,state:'unknown',owner:'unknown'});
  await assert.rejects(clearStaleTranslationLock(path),/仍可能/);
  const old=Date.now()-60000;await utimes(path+'.lock',old/1000,old/1000);
  assert.match(await clearStaleTranslationLock(path,{allowUnknown:true}),/确认/);assert.equal(await translationLockStatus(path),null);
});

test('HTTP 429 stops dispatch, drains other successful requests and reports the error without retries',{timeout:6000},async t=>{
  const {options,cache,dir}=await batchFixture(t,100);let sent=0;
  const draining=Promise.withResolvers(),pending=Promise.withResolvers();
  const client=gateway(3427,async(url,opts)=>{
    if(url.endsWith('/api/hello'))return Response.json({name:'magpie'});
    if(url.endsWith('/v1/models'))return Response.json({data:[{id:options.model}]});
    if(++sent===1)return new Response('',{status:429});
    await pending.promise;
    assert.equal(opts.signal.aborted,false);
    return Response.json({choices:[{message:{content:JSON.stringify(Array(10).fill('打开'))}}]});
  });
  const result=translateMissing({...options,client,progress:s=>{if(s.includes('正在收尾'))draining.resolve();}});
  await draining.promise;assert.equal(sent,4);pending.resolve();
  await assert.rejects(result,/429.*降低并发/);assert.equal(sent,4);
  assert.equal(Object.keys((await cache())[options.locale]).length,30);assert.deepEqual(await readdir(dir),['cache.json']);
});

test('Misclassified originals are skipped even for an older queue, and invalid concurrency never starts a request',async t=>{
  const {options,client,values}=await batchFixture(t,2);let checks=0;
  client.models=async()=>{checks++;return [{id:options.model}];};
  for(const concurrency of [0,-2,2.5,'8',null,NaN,9,Infinity])await assert.rejects(translateMissing({...options,client,concurrency}),/并发数/);
  assert.equal(checks,0);
  const sent=[];client.translate=async(m,l,batch)=>{sent.push(...batch.map(row=>row.text));return values(batch);};
  for(const scope of ['all','mismatch']){
    const queue=['Claude','PDF (.pdf)','{label} ›','Open'].map(text=>({text,key:messageKey(text,text),source:scope==='all'?'eligible':'mismatch'}));
    await translateMissing({...options,client,scope,concurrency:8,list:async()=>queue,revision:queueRevision(options.locale,queue)});
  }
  assert.deepEqual(sent,['Open','Open']);
});

test('All translation checks the confirmed scope before the first request, writes 10 per batch and resumes from cache',async t=>{
  const root=await mkdtemp(join(tmpdir(),'report-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'cache.json'),locale='zh-Hans',calls=[],recent=[];
  const rows=Array.from({length:23},(_,i)=>({key:messageKey(String(i),'Open'),text:'Open'}));
  const client={models:async()=>[{id:'demo'}],async translate(model,lang,batch){calls.push(batch.length);return Object.fromEntries(batch.map(r=>[r.key,'打开']));}};
  const opts={path,model:'demo',locale,limit:'all',list:async(_,saved)=>rows.filter(r=>!saved[r.key]),client,onSaved:keys=>recent.push(...keys)};
  await assert.rejects(translateMissing(opts),/核对/);await assert.rejects(translateMissing({...opts,revision:queueRevision(locale,rows.slice(1))}),/变化/);
  assert.equal(calls.length,0);await translateMissing({...opts,revision:queueRevision(locale,rows)});
  assert.deepEqual(calls,[10,10,3]);assert.equal(recent.length,23);assert.equal(Object.keys((await loadTranslations(path))[locale]).length,23);
  assert.match(await translateMissing({...opts,revision:queueRevision(locale,[])}),/没有/);
  assert.doesNotMatch(await readFile(path,'utf8'),/Open|demo/);
});
