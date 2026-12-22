import { test } from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {manager} from '../lib/manager.mjs';
import {config,replaceSetting,latest,change,native} from '../lib/desktop.mjs';
import {listen} from '../lib/service.mjs';
import {detachedPageUrl,launchDetachedPage} from '../lib/detached-page.mjs';

const guid='6dc40977-1563-4fd5-bade-0bcd11234567';
const original='﻿{\r\n  "inferenceProvider": "gateway",\r\n  "preserve": [ {"builtinBrowserEnabled": false}, 1234567890123456789, "中文 } { : ,\\\"" ],\r\n  "nested": { "privateValue": "secret-placeholder" }\r\n}\r\n';
async function setup(t,opts={}) {
  const d=await mkdtemp(join(tmpdir(),'mp-3p-'));const root=join(d,'mock-profile');const lib=join(root,'configLibrary');
  const meta=join(lib,'_meta.json'),profile=join(lib,guid+'.json'),prefs=join(root,'config.json');
  await mkdir(lib,{recursive:true});await writeFile(meta,JSON.stringify({appliedId:guid}));await writeFile(profile,original);await writeFile(prefs,'{"locale":"ja-JP","custom":12345678901234567899}');
  const sys={installed:true,win11:true,version:'19.9903.1',arch:'x64',running:false,chinese:true,webChinese:true,managed:false,active:true};
  let executions=0;
  const options={directory:d,root,probe:async()=>({...sys}),inspectNative:async()=>sys.active&&!sys.managed?'first-party-only':'unknown',start:async()=>{executions++;},run:async()=>{executions++;return {ok:true};},check:async()=>sys.version,...opts};
  const m=await manager(options);t.after(async()=>{m.close();await rm(d,{force:true,recursive:true});});
  return {d,m,sys,options,profile,meta,prefs,root,read:()=>readFile(profile,'utf8'),runs:()=>executions};
}

test('Byte-preserving browser update; language & browser rollback survive reload',async t=>{
  const {m,options,d,root,prefs,read}=await setup(t);const before=await readFile(prefs,'utf8');
  await m.action('language','zh-Hans');await m.action('browser',true);
  assert.equal(await readFile(prefs,'utf8'),before.replace('ja-JP','zh-Hans'));assert.ok((await read()).includes('1234567890123456789'));
  const status=await m.status();assert.equal(status.browser,true);assert.equal(status.language,'zh-Hans');
  assert.ok(!JSON.stringify(status).includes('secret-placeholder'));assert.ok(!(await readFile(join(d,'claude-3p-assistant.json'),'utf8')).includes('secret-placeholder'));
  const after=await manager(options);t.after(after.close);await after.action('clear');await after.action('language','restore');await after.action('browser','restore');
  assert.equal(await readFile(prefs,'utf8'),before);assert.equal(await read(),original);
  assert.deepEqual((await readdir(root)).sort(),['config.json','configLibrary']);assert.deepEqual((await readdir(d)).sort(),['claude-3p-assistant.json','mock-profile']);
});
test('Shell translations alone never enable or queue an unsupported 3P language',async t=>{
  const {m,sys,prefs}=await setup(t);const before=await readFile(prefs,'utf8');
  for(const running of [true,false]) for(const available of [undefined,null,false]){
    sys.running=running;sys.webChinese=available;
    await assert.rejects(m.action('language','zh-Hans'),/3P/);
    assert.deepEqual((await m.status()).waiting,[]);
  }
  assert.equal(await readFile(prefs,'utf8'),before);
  sys.webChinese=true;await m.action('language','zh-Hans');
  sys.webChinese=false;await m.action('language','restore');assert.equal(await readFile(prefs,'utf8'),before);
});
test('Language export preserves preferences and the read-only native capability report',async t=>{
  let exports=0;
  const {m,sys,read,prefs}=await setup(t,{generate:async()=>{exports++;return {matched:5,total:8,stem:'test'};}});
  const before=await readFile(prefs,'utf8');sys.webChinese=false;
  assert.equal((await m.status()).nativeComputerUse,'first-party-only');
  const s=await m.action('catalog');assert.equal(s.nativeComputerUse,'first-party-only');assert.equal(s.catalog.matched,5);assert.equal(s.language,'ja-JP');
  assert.deepEqual(s.waiting,[]);assert.equal(await read(),original);assert.equal(await readFile(prefs,'utf8'),before);
  sys.version='20.0000.1';assert.equal((await m.status()).catalog,null);await assert.rejects(m.action('catalog'));await assert.rejects(m.action('showCatalog'));
  sys.version='19.9903.1';sys.managed=true;await assert.rejects(m.action('catalog'));assert.equal(exports,1);
});
test('An official update reports the bound version without exposing paths or accepting the old build',async t=>{
  const {m,sys,runs}=await setup(t);
  sys.editionFolder='Claude-3P-19.9903.1-local-0123456789abcdef';sys.version='19.28495.1';sys.editionReady=false;
  const s=await m.status();assert.equal(s.editionVersion,'19.9903.1');assert.equal(s.canBuild,true);
  assert(!JSON.stringify(s).includes('0123456789abcdef'));await assert.rejects(m.action('open'),/匹配/);assert.equal(runs(),0);
  sys.editionFolder='../'+sys.editionFolder;assert.equal((await m.status()).editionVersion,null);
});
test('Do not switch accounts or open Desktop without an active profile',async t=>{
  const {m,sys,runs,read}=await setup(t);sys.active=false;await assert.rejects(m.action('open'));await assert.rejects(m.action('browser',true));assert.equal(runs(),0);assert.equal(await read(),original);
});
test('Only start an eligible local edition; never redirect into the other process or write the language',async t=>{
  const calls=[];
  const {m,sys,prefs,read}=await setup(t,{start:async name=>calls.push(name)});
  const before=await readFile(prefs,'utf8');
  sys.webChinese=false;sys.editionReady=false;await assert.rejects(m.action('open'),/匹配/);
  sys.editionReady=true;await assert.rejects(m.action('open'),/匹配/);
  sys.editionTools=true;sys.managed=true;await assert.rejects(m.action('open'),/策略/);sys.managed=false;
  sys.editionVersion='19.9903.1';sys.version='20.1.0';await assert.rejects(m.action('open'),/匹配/);
  for(const arch of ['arm64','x64']){sys.arch=arch;assert.equal((await m.status()).canBuild,true);}
  sys.arch='ia32';assert.equal((await m.status()).canBuild,false);sys.arch='x64';sys.version='19.9903.1';
  sys.running=sys.officialRunning=true;await assert.rejects(m.action('open'),/File → Exit/);
  sys.officialRunning=false;await assert.rejects(m.action('open'),/退出/);
  sys.editionRunning=true;await assert.rejects(m.action('original'),/未知操作/);
  assert.deepEqual(calls,[]);sys.editionRunning=sys.running=false;
  await m.action('open');await assert.rejects(m.action('original'),/未知操作/);assert.deepEqual(calls,['open']);
  assert.equal(await read(),original);assert.equal(await readFile(prefs,'utf8'),before);
});
test('Local tools do not change the original profile, grant control or ignore an explicit off',async t=>{
  const {m,sys,profile,read,runs}=await setup(t);const before=await read();
  assert.equal((await m.status()).editionBrowser,null);
  sys.editionReady=sys.editionTools=true;
  const status=await m.status();assert.equal(status.browser,false);assert.equal(status.editionBrowser,true);
  assert.equal(status.editionComputerUse,true);assert.equal(status.nativeComputerUse,'first-party-only');
  await m.action('open');assert.equal(await read(),before);assert.equal(runs(),1);
  await m.action('browser',false);assert.equal((await m.status()).editionBrowser,false);
  await m.action('browser','restore');assert.equal((await m.status()).editionBrowser,true);assert.equal(await read(),before);
  await writeFile(profile,JSON.stringify({inferenceProvider:'gateway',computerUseEnabled:false}));
  assert.equal((await m.status()).editionComputerUse,false);
  await writeFile(profile,original);
  sys.managed=true;assert.equal((await m.status()).editionBrowser,null);assert.equal((await m.status()).editionComputerUse,false);
  sys.managed=false;sys.running=sys.otherEditionRunning=true;
  await assert.rejects(m.action('open'),/其他 3P Claude Desktop/);await assert.rejects(m.action('original'),/未知操作/);
  assert.equal(runs(),1);assert.equal(await read(),original);
});
test('Direct tools toggle changes the next launch, never the shared profile',async t=>{
  const {d,sys,options,m,read}=await setup(t);m.close();
  const model=await manager({...options,toolsPath:join(d,'tools.json')});t.after(model.close);
  await assert.rejects(model.action('tools',true));
  sys.editionReady=sys.editionTools=sys.toolsSwitch=sys.running=true;
  assert.equal((await model.status()).toolsEnabled,true);
  const off=await model.action('tools',false);assert.equal(off.toolsEnabled,false);
  assert.equal(off.editionBrowser,false);assert.equal(off.editionComputerUse,false);
  assert.equal((await model.action('tools',true)).toolsEnabled,true);
  sys.managed=true;await assert.rejects(model.action('tools',false),/策略/);
  await assert.rejects(model.action('original'),/未知操作/);assert.equal(await read(),original);
});
test('Queued change waits for exit, has explicit cancel, applies once',async t=>{
  const {m,sys,read}=await setup(t);sys.running=true;
  await m.action('browser',true);await m.action('language','zh-Hans');assert.deepEqual((await m.status()).waiting,['browser','language']);
  await m.action('cancel','language');await m.tick();assert.equal(await read(),original);sys.running=false;await m.tick();const s=await m.status();assert.equal(s.language,'ja-JP');assert.equal(s.browser,true);assert.deepEqual(s.waiting,[]);
});
test('A different active profile cannot inherit queued changes',async t=>{
  const {m,sys,read,meta}=await setup(t);sys.running=true;await m.action('browser',true);await writeFile(meta,JSON.stringify({appliedId:'../other'}));sys.running=false;await m.tick();assert.deepEqual((await m.status()).waiting,[]);assert.equal(await read(),original);
});
test('Conflicting preference changes prevent stale rollback',async t=>{
  const {m,prefs}=await setup(t);await m.action('language','zh-Hans');await writeFile(prefs,'{"locale":"de-DE"}');await assert.rejects(m.action('language','restore'));assert.equal((await m.status()).language,'de-DE');
});
test('Concurrent edits are preserved; temporary files cleaned',async t=>{
  const {sys,profile,read,root}=await setup(t);let n=0;await assert.rejects(change({root,probe:async()=>{if(n++)await writeFile(profile,original+' ');return sys;},kind:'browser',want:true,record:async()=>{}}));assert.equal(await read(),original+' ');assert.equal((await readdir(join(root,'configLibrary'))).length,2);
});
test('Managed, non-Win11, bootstrap, invalid path and missing settings fail closed',async t=>{
  const {m,sys,read,meta,profile,root}=await setup(t);sys.managed=true;await assert.rejects(m.action('browser',true));await assert.rejects(m.action('open'),/策略/);sys.managed=false;sys.win11=false;await assert.rejects(config(root,sys));sys.win11=true;assert.equal(await read(),original);
  await writeFile(profile,JSON.stringify({inferenceProvider:'gateway',bootstrapUrl:'not-used'}));await assert.rejects(config(root,sys));await writeFile(meta,'{"appliedId":"../other"}');await assert.rejects(config(root,sys));await rm(meta);await assert.rejects(config(root,sys));
});
test('Suspicious JSON or duplicated fields refused; nested keys not touched',()=>{
  const samples=['{}','{"n":1}','{\n\t"nested": {"locale":"x"}\n}',original];
  for(const doc of samples)assert.equal(replaceSetting(replaceSetting(doc,'locale','zh-Hans'),'locale',undefined),doc);
  for(const raw of ['{"locale":"es","locale":"es"}','{"x":1,"\\u0078":2}','{"locale": {}}','[]','no json'])assert.throws(()=>replaceSetting(raw,'locale','zh-Hans'));
});
test('Version resolver uses HTTPS, ignores nonofficial/other-architecture redirects',async()=>{
  const r=url=>async(_u,o)=>{assert.equal(o.redirect,'manual');return new Response(null,{status:307,headers:{location:url}});};
  const good='https://downloads.claude.ai/releases/win32/x64/19.9903.1/Claude-build.msix';assert.equal(await latest('x64',r(good)),'19.9903.1');
  for(const url of [good.replace('https:','http:'),good.replace('x64','arm64'),good.replace('claude.ai','example.com')])await assert.rejects(latest('x64',r(url)));
});
test('Retired window actions cannot be re-enabled or forwarded to the helper',async t=>{
  const {m,runs}=await setup(t);
  assert.equal('operate' in m,false);assert.equal('computer' in await m.status(),false);
  for(const key of ['computer','computer_use','operate'])await assert.rejects(m.action(key,true),/未知操作/);
  for(const flag of ['--operate','--test-controls'])await assert.rejects(native(flag),/不支持/);
  assert.equal(runs(),0);
});
test('Old enabled preference is discarded without losing the rest of the plugin state',async t=>{
  const {d,options,m}=await setup(t);m.close();
  const file=join(d,'claude-3p-assistant.json');const history=[{time:8,action:'检查更新',ok:true,detail:'test'}];
  const retained={history,undo:{},auto:true,latest:'19.9903.1'};
  await writeFile(file,JSON.stringify({...retained,computer:true}));
  const reloaded=await manager(options);t.after(reloaded.close);
  const status=await reloaded.action('refresh');assert.equal('computer' in status,false);
  const saved=JSON.parse(await readFile(file,'utf8'));assert.equal('computer' in saved,false);
  assert.deepEqual({...saved,history:saved.history.slice(1)},retained);
});
test('Opt-in and the last attempted release survive a manager restart; no automatic retry or real build',async t=>{
  let builds=0,clock=100;
  const {m,options,sys,read}=await setup(t,{now:()=>clock,build:async()=>{builds++;throw Error('simulated failure');}});
  await assert.rejects(m.action('autoBuild',true));
  sys.editionReady=true;
  assert.equal((await m.action('autoBuild',true)).autoBuild,true);
  m.close();
  const next=await manager(options);t.after(next.close);
  sys.version='20.0.1';sys.editionReady=false;sys.running=true;
  await next.tick();assert.equal(builds,0);
  sys.running=false;clock+=600001;
  await Promise.all([next.tick(),next.tick()]);
  assert.equal((await next.status()).job?.ok,false);assert.equal(builds,1);
  next.close();
  const after=await manager(options);t.after(after.close);
  await after.tick();assert.equal(builds,1);assert.match((await after.status()).rebuildNote,/手动重试/);
  await after.action('autoBuild',false);sys.version='20.0.2';clock+=600001;
  await after.tick();assert.equal(builds,1);assert.equal(await read(),original);
});
test('Loopback version selection and confirmation are serialized, single-use and bound to the selected build',async t=>{
  const calls=[],rows=[{id:'current',current:true},{id:'old',version:'19.9903.1',canRestore:true,canRemove:true,created:100,size:2048}];
  const {m,read}=await setup(t,{versions:async()=>rows,changeVersion:async (op,id)=>{calls.push([op,id]);return 'ok';}});
  const server=await listen(m,0);t.after(()=>{server.closeAllConnections?.();server.close();});
  const url=`http://127.0.0.1:${server.address().port}/`;
  const html=await (await fetch(url)).text();
  const headers={'x-3p-page':/name="page-key" content="([a-f0-9]{64})"/.exec(html)[1],'content-type':'application/json'};
  const post=(route,name,value)=>fetch(url+'api/'+route,{headers,method:'POST',body:JSON.stringify({name,value})});
  const ticket=async name=>{
    const res=await post('prepare',name,'old');assert.equal(res.status,200);
    const data=await res.json();assert.equal(data.size,2048);assert.equal(data.action,name);return data.ticket;
  };
  const apply=value=>post('action','versionApply',value);
  const first=await ticket('rollback');await ticket('remove');
  assert.equal((await apply(first)).status,409);assert.deepEqual(calls,[]);
  const id=await ticket('rollback');const results=await Promise.all([apply(id),apply(id)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(calls,[['rollback','old']]);assert.equal(await read(),original);
});
test('Local translation search stays out of history; only confirmed jobs can submit a scoped queue',async t=>{
  const revision='a'.repeat(64),calls=[];
  const {m,d}=await setup(t,{report:async(o,keys)=>({locale:o.locale,matched:keys.size,revision}),
    translate:async opts=>{calls.push([opts.model,opts.locale,opts.limit,opts.scope,opts.revision,opts.concurrency]);opts.onSaved(['a'.repeat(64)]);return '已保存。';}});
  const server=await listen(m,0);t.after(()=>{server.closeAllConnections?.();server.close();});
  const url=`http://127.0.0.1:${server.address().port}/`,html=await (await fetch(url)).text();
  const token=/name="page-key" content="([a-f0-9]{64})"/.exec(html)[1];
  const opts={locale:'zh-Hans',filter:'all',query:'private search'};
  const call=(path,data,key=token)=>fetch(url+'api/'+path,{method:'POST',headers:{'X-3P-Page':key,'Content-Type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await call('translations',opts,'bad')).status,403);
  for(const bad of [{path:'bad'},{filter:'secret'},{locale:'ru'},{query:[]},{query:'x'.repeat(101)},{page:-1}])assert.equal((await call('translations',{...opts,...bad})).status,400);
  assert.equal((await call('translations',opts)).status,200);assert.equal(calls.length,0);
  assert.equal((await call('translations',{...opts,filter:'preserved'})).status,200);
  const value={model:'demo',locale:'zh-Hans',limit:'all',confirm:true};
  assert.equal((await call('action',{name:'translate',value})).status,409);
  assert.equal((await call('action',{name:'translate',value:{...value,revision,query:'bad'}})).status,400);
  for(const concurrency of [0,-1,1.5,'4',null,true,9,10000]){
    assert.equal((await call('action',{name:'translate',value:{...value,revision,concurrency}})).status,409);
  }
  assert.equal(calls.length,0);
  const response=await call('action',{name:'translate',value:{...value,revision,concurrency:4}});
  assert.equal(response.status,200);
  const state=await response.json();assert.equal(state.maxTranslationConcurrency,8);assert.equal(state.job.concurrency,4);
  assert.deepEqual(calls,[['demo','zh-Hans','all','all',revision,4]]);assert.equal((await (await call('translations',opts)).json()).recent,1);
  assert.equal((await (await call('translations',{...opts,locale:'zh-Hant'})).json()).recent,0);
  assert.doesNotMatch(await readFile(join(d,'claude-3p-assistant.json'),'utf8'),/private search|demo/);
});
test('Detached launcher only accepts the local plugin page and uses a supported browser',async()=>{
  const files=[];let started;
  const root=join(tmpdir(),'sample installation');
  const env={LOCALAPPDATA:join(root,'AppData','Local'),PROGRAMFILES:join(root,'Program Files'),'PROGRAMFILES(X86)':join(root,'Program Files (x86)')};
  const accessFile=async file=>{if(file.endsWith('msedge.exe'))files.push(file);else throw Error('missing');};
  const result=await launchDetachedPage(detachedPageUrl(34786),{platform:'win32',env,accessFile,startProcess:async(...args)=>{started=args;}});
  assert.equal(result.browser,files[0]);assert.deepEqual(started,[files[0],['--window-size=820,900','--app=http://127.0.0.1:34786/?detached=1','--new-window']]);
  await assert.rejects(launchDetachedPage('https://example.org/?detached=1',{platform:'win32',env,accessFile,startProcess:async()=>{}}),/本机插件页面/);
  await assert.rejects(launchDetachedPage('http://127.0.0.1:34786/?detached=0',{platform:'win32',env,accessFile,startProcess:async()=>{}}),/本机插件页面/);
});

test('Detached page handoff shares service state and expires safely',async t=>{
  let clock=1000;const calls=[];const {m}=await setup(t);
  const server=await listen(m,0,{now:()=>clock,openDetached:async url=>calls.push(url)});t.after(()=>{server.closeAllConnections?.();server.close();});
  const url=`http://127.0.0.1:${server.address().port}/`,html=await (await fetch(url)).text();
  const token=/name="page-key" content="([a-f0-9]{64})"/.exec(html)[1];
  const call=body=>fetch(url+'api/action',{method:'POST',headers:{'X-3P-Page':token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await call({name:'detach',value:false})).status,400);
  const launched=await call({name:'detach',value:true});assert.equal(launched.status,200);assert.equal((await launched.json()).detached,'launching');
  assert.deepEqual(calls,[`http://127.0.0.1:${server.address().port}/?detached=1`]);
  const ready=await call({name:'detachedReady'});assert.equal(ready.status,200);assert.equal((await ready.json()).detached,'ready');
  const duplicate=await call({name:'detach',value:true});assert.equal(duplicate.status,200);assert.equal((await duplicate.json()).detached,'ready');assert.equal(calls.length,1);
  clock+=16000;assert.equal((await (await fetch(url+'api/status',{headers:{'X-3P-Page':token}})).json()).detached,'embedded');
  assert.equal((await call({name:'detachedReady',value:true})).status,400);
});

test('Loopback service: sandbox origin, page key, method and action validation',async t=>{
  const {m,read}=await setup(t);const server=await listen(m,0);t.after(()=>{server.closeAllConnections?.();server.close();});
  const url=`http://127.0.0.1:${server.address().port}/`;
  const res=await fetch(url);const html=await res.text();const token=/name="page-key" content="([a-f0-9]{64})"/.exec(html)[1];assert.ok(res.headers.get('content-security-policy').includes('connect-src'));assert.equal((await fetch(url+'api/status')).status,403);
  const headers={origin:'null','x-3p-page':token,'content-type':'application/json'};
  assert.equal((await fetch(url+'api/status',{headers:{...headers,origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(url+'api/action',{headers,method:'OPTIONS'})).status,204);
  assert.equal((await fetch(url+'api/action',{headers})).status,400);
  const call=body=>fetch(url+'api/action',{headers,method:'POST',body:JSON.stringify(body)});
  for(const name of ['operate','computer','computer_use','__proto__'])assert.equal((await call({name,value:true})).status,409);
  assert.doesNotMatch(html,/打开官方原版|data-open="features"|窗口操作|data-open="preferences"|模型管理|data-open="sessions"|会话同步/i);
  assert.match(html,/data-open="versions"[^>]*>.*版本管理/);
  const panelScript=await (await fetch(url+'app.js')).text();
  assert.doesNotMatch(panelScript,/panel==='sessions'|openPanel\('sessions'\)/);
  assert.equal((await fetch(url+'api/preferences',{headers})).status,400);
  await assert.rejects(m.action('modelPreference',{}),/未知操作/);
  await assert.rejects(m.inspect('preferences'),/未知管理面板/);
  assert.match(html,/role="menuitemcheckbox" id="desktopTools"/);assert.match(html,/Computer Use 与内置浏览器/);
  assert.equal((await call({name:'language',value:'invalid'})).status,409);assert.equal(await read(),original);
  const response=await call({name:'browser',value:true});assert.equal(response.headers.get('access-control-allow-origin'),'null');assert.ok((await response.json()).browser);
  assert.equal((await fetch(url+'index.mjs')).status,404);assert.equal((await fetch(url+'app.js')).status,200);
  assert.equal((await fetch(url+'manage.js')).status,200);
  assert.doesNotMatch(html,/i-burst/);
  const icons=[];
  for(const key of ['official','edition']){
    assert(html.includes(`src="${key}-icon.png"`));
    const res=await fetch(url+key+'-icon.png?v=1');assert.equal(res.status,200);
    assert.match(res.headers.get('content-type'),/^image\/(png|svg\+xml)/);
    icons.push(Buffer.from(await res.arrayBuffer()));
  }
  assert(!icons[0].equals(icons[1]));assert.equal((await fetch(url+'local-icons.js')).status,404);
  for(const section of ['backups','extensions','versions','diagnostics','preferences'])assert.equal((await fetch(url+'api/'+section)).status,403);
  for(const body of [{name:'modelPreference',value:{id:'a',path:'bad'}},{name:'backup',value:{file:'bad'}},{name:'versionApply',value:{run:'bad'}},{name:'autoBuild',path:'bad'}])assert.equal((await call(body)).status,400);
  assert.equal((await call({name:'versionApply',value:'../bad'})).status,409);
  assert.equal((await call({name:'restoreBackup',value:'../bad'})).status,409);
  assert.equal((await fetch(url+'api/prepare',{method:'POST',headers,body:JSON.stringify({name:'arbitrary',value:'bad'})})).status,409);
});
