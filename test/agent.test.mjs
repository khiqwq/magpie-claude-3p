import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runInNewContext} from 'node:vm';
import {agent,connect} from '../claude-3p.agent.js';
import {agentStatus,magpie3PModels,setAlways} from '../lib/agent.mjs';
import {sessionControl} from '../lib/session-control.mjs';

const gateway={url:'http://127.0.0.1:3555',key:'must-not-be-stored'};
const profile={inferenceProvider:'gateway',inferenceGatewayBaseUrl:gateway.url+'/',inferenceModels:['untouched']};
const models=[{id:'hello',name:'Test',context:1000000,efforts:['high']},{id:'other',name:'Test',context:32768}];
test('Agent model aliases use Magpie FNV-1a, respect context preference, never alter profile or change gateway',()=>{
  assert.equal(agent.id,'claude-desktop-3p');assert.equal(agent.settings[0].default,false);
  assert.match(agent.icon,/^data:image\/(?:png;base64,iVBORw0KGgo|svg\+xml,%3Csvg)/);
  const prefs=connect({gateway,models});assert(!JSON.stringify(prefs).includes(gateway.key));
  assert.throws(()=>connect({gateway:{url:'http://outside.invalid:8000'},models}));
  assert.throws(()=>connect({gateway,models:[]}));
  const resolved=magpie3PModels(profile,prefs);
  assert.equal(resolved.inferenceGatewayBaseUrl,`${gateway.url}/agent/${agent.id}`);
  assert.equal(profile.inferenceGatewayBaseUrl,gateway.url+'/');
  const list=resolved.inferenceModels;
  assert.equal(list[0].name,'mythos-magpie-'+String(0xa430d84680aabd0bn%10000000000n).padStart(10,'0'));
  assert.equal(list[0].prefer1m,false);assert.equal(list[1].supports1m,undefined);
  assert.notEqual(list[0].labelOverride,list[1].labelOverride);
  assert(magpie3PModels(profile,{...prefs,preferLongContext:true}).inferenceModels[0].prefer1m);
  for(const p of [{inferenceProvider:'other'},{bootstrapUrl:'x'},{selfHostedUrl:'y'},{inferenceGatewayBaseUrl:'http://127.0.0.1:3333'}]){
    const input={...profile,...p};assert.equal(magpie3PModels(input,prefs),input);
  }
  assert.equal(magpie3PModels(profile,{...prefs,catalog:[prefs.catalog[0],prefs.catalog[0]]}),profile);
  assert.deepEqual(profile.inferenceModels,['untouched']);
});

test('An invalid catalogue size cannot enable a long variant even with an old long flag',()=>{
  for(const context of ['1048576',1048576.5,4000001,Infinity,undefined,872000]){
    const connection=connect({gateway,models:[{...models[0],context}]});
    connection.catalog[0].long=true;
    const [model]=magpie3PModels(profile,{...connection,preferLongContext:true}).inferenceModels;
    assert.equal(model.supports1m,undefined);
    assert.equal(model.prefer1m,undefined);
    assert.equal(magpie3PModels.windows.byModel.size,0);
  }
});

test('3P routes only the matching local Agent through its registered path without changing the shared profile',()=>{
  for(const host of ['127.0.0.1','[::1]','localhost']){
    const localGateway=`http://${host}:3555`,connection=connect({gateway:{url:localGateway+'/'},models});
    const p=Object.freeze({...profile,inferenceGatewayBaseUrl:localGateway,inferenceGatewayAuthScheme:'bearer'});
    const resolved=magpie3PModels(p,connection);
    assert.equal(resolved.inferenceGatewayBaseUrl,`${localGateway}/agent/${agent.id}`);
    assert.equal(resolved.inferenceGatewayAuthScheme,p.inferenceGatewayAuthScheme);
    assert.equal(magpie3PModels(resolved,connection),resolved);
    assert.equal(magpie3PModels(p,{}),p);
    for(const addr of [localGateway+'/other',localGateway+'/?x=1',localGateway+'/#x','https://localhost:3555','http://example.invalid:3555']){
      const bad={...p,inferenceGatewayBaseUrl:addr};
      assert.equal(magpie3PModels(bad,{...connection,localGateway:addr}),bad);
    }
  }
});

test('Bundled local loader follows Magpie and ignores old panel overrides while keeping the extension toggle',()=>{
  const files={
    'connection.json':connect({gateway,models}),
    'preferences.json':{allowExtensions:true,primary:'old',overrides:{old:{label:'Stale',context:'standard'}}}
  };
  const fs={lstatSync:()=>({isDirectory:()=>true,isFile:()=>true,nlink:1,size:100}),readFileSync:path=>JSON.stringify(files[path])};
  const modules={'node:fs':fs,'node:os':{homedir:()=>'/demo'},'node:path':{join:(...items)=>items.at(-1)},
    'node:crypto':{createHash:()=>({update:()=>({digest:()=>'old'})})}};
  const apply=runInNewContext(`(${magpie3PModels.toString()})`,{URL,TextEncoder,require:key=>modules[key]});
  const resolved=apply(profile);
  assert.equal(resolved.inferenceGatewayBaseUrl,`${gateway.url}/agent/${agent.id}`);
  assert.equal(resolved.inferenceModels[0].labelOverride,models[0].name);
  assert.equal(resolved.inferenceModels[0].supports1m,true);
  assert.equal(resolved.alwaysStartWithDefaultModel,undefined);
  assert.equal(resolved.isDesktopExtensionEnabled,true);
  assert.equal(files['preferences.json'].primary,'old');
  const id=resolved.inferenceModels[1].name;
  files['connection.json'].catalog[1].context=872000;
  files['context-windows.json']={[id]:{capacity:872000,replaceUserWindow:500000}};
  apply(profile);
  assert.equal(apply.windows.compactOverrides.get(id),500000);
  files['connection.json'].catalog[1].context=272000;
  apply(profile);
  assert.equal(apply.windows.compactOverrides.size,0);
});

test('Agent explains the optional login pairing without referring to a removed home-page button',()=>{
  const item=agent.settings.find(s=>s.path==='alwaysSyncSessions');
  assert.equal(item.default,false);assert.equal(item.key,'always-sync-sessions');
  assert.match(item.hints.zh,/默认共用/);assert.match(item.hints.zh,/本机 Code/);
  assert.match(item.hints.zh,/不含云端/);assert.match(item.hints.zh,/关闭后保留/);
  assert.doesNotMatch(item.hints.zh,/「会话同步」/);
});

async function mock(t){
  const dir=await mkdtemp(join(tmpdir(),'mp-agent-')),file=join(dir,'connection.json');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(file,JSON.stringify(connect({gateway,models})));
  const info={c:{ref:'a'.repeat(64),profile:{obj:profile}}},state={};
  const row={ready:true,binding:'b'.repeat(64),loginCount:1,apiCount:0,toApi:1,toLogin:0,created:0,skipped:0,issue:''};
  let reads=0,writes=0,at=0;
  const opts={file,state,save:async()=>{},read:async()=>info,preview:async()=>{reads++;return row;},now:()=>at,
    sync:async({binding,authorized})=>{assert.equal(binding,row.binding);assert(await authorized());writes++;return {...row,created:1};}};
  return {info,file,state,opts,reads:()=>reads,writes:()=>writes,advance:()=>{at+=62000;}};
}
test('a rebuilt 3P reads the same Agent configuration; version times do not claim a live connection',async t=>{
  const x=await mock(t),before=await readFile(x.file,'utf8');
  const when=1700000000000;
  await utimes(x.file,when/1000,when/1000);
  for(const [sys,load] of [
    [{editionRunning:false,officialRunning:true},'stopped'],
    [{editionRunning:true,editionStartedAt:when+1000},'beforeStart'],
    [{editionRunning:true,editionStartedAt:when-1000},'changed'],
    [{editionRunning:false,otherEditionRunning:true},'other'],
    [{editionRunning:true},'unknown'],[{},'unknown'],
    [{editionRunning:true,editionStartedAt:when},'unknown'],
    [{editionRunning:true,editionStartedAt:0},'unknown'],
    [{editionRunning:true,editionStartedAt:String(when)},'unknown']
  ]){
    const {agent:a,sessions}=await sessionControl(x.opts).status({...x.info,sys});
    assert.equal(a.load,load);assert.equal(a.connected,true);assert.equal(a.count,2);
    assert(!a.requested&&!sessions.enabled);assert.doesNotMatch(a.detail,/已接入|已连接/);
    assert(!JSON.stringify(a).includes(gateway.url));assert(!JSON.stringify(a).includes('mtimeMs'));
  }
  assert.equal(await readFile(x.file,'utf8'),before);
  assert.equal(x.reads(),0);assert.equal(x.writes(),0);
  const mismatch=await agentStatus(x.file,{...profile,inferenceGatewayBaseUrl:'http://localhost:4334'});
  assert(!mismatch.connected&&mismatch.issue&&!mismatch.load);
  await writeFile(x.file,'{"alwaysSyncSessions":true}');
  const detached=await agentStatus(x.file,profile,{editionRunning:true,editionStartedAt:when});
  assert(detached.requested&&!detached.connected&&!detached.load);
  const missing=await agentStatus(x.file+'.absent',profile);assert(!missing.requested&&!missing.connected);
});
test('Agent intent alone and status do not inspect sessions; confirmed timer survives restart, pauses on profile change and stops on disable',async t=>{
  const x=await mock(t);let ctl=sessionControl(x.opts);
  assert((await ctl.status(x.info)).agent.connected);await ctl.tick();assert.equal(x.reads(),0);
  await setAlways(x.file,true);await ctl.tick();assert.equal(x.writes(),0);
  await assert.rejects(ctl.act('alwaysSync',true,x.info));
  await ctl.act('previewSessions',undefined,x.info);const snap=await ctl.status(x.info);
  assert(!JSON.stringify(snap).includes('b'.repeat(64)));
  assert(!JSON.stringify(snap).includes(x.file));
  await ctl.act('alwaysSync',snap.sessions.preview,x.info);await ctl.tick();await ctl.tick();assert.equal(x.writes(),1);
  ctl.close();ctl=sessionControl(x.opts);await ctl.tick();assert.equal(x.writes(),2);
  x.info.c.ref='d'.repeat(64);x.advance();await ctl.tick();assert.equal(x.writes(),2);
  await ctl.act('alwaysSync',false,x.info);x.advance();await ctl.tick();assert.equal(x.writes(),2);
  const value=JSON.parse(await readFile(x.file,'utf8'));assert.equal(value.alwaysSyncSessions,false);assert.equal(value.catalog.length,2);
});
test('An Agent switch turned off during pairing cannot be re-enabled by a pending confirmation',async t=>{
  const x=await mock(t),ctl=sessionControl(x.opts);t.after(ctl.close);
  await setAlways(x.file,true);
  await ctl.act('previewSessions',undefined,x.info);
  const id=(await ctl.status(x.info)).sessions.preview;
  await setAlways(x.file,false);
  await assert.rejects(ctl.act('alwaysSync',id,x.info),/Agent/);
  assert.equal((await ctl.status(x.info)).agent.requested,false);
  await ctl.tick();assert.equal(x.writes(),0);assert.equal(x.state.pair,undefined);
});
test('Share existing files only after preview; switching from both directions never leaves a background writer',async t=>{
  const x=await mock(t);let ctl=sessionControl(x.opts);
  const preview=async()=>{await ctl.act('previewSessions',undefined,x.info);return (await ctl.status(x.info)).sessions.preview;};
  await assert.rejects(ctl.act('shareExisting',true,x.info));assert.equal(x.writes(),0);
  await setAlways(x.file,true);
  await ctl.act('alwaysSync',await preview(),x.info);await ctl.tick();assert.equal(x.writes(),1);
  assert.equal((await ctl.status(x.info)).sessions.mode,'both');
  const id=await preview();await ctl.act('shareExisting',id,x.info);
  assert.equal(x.writes(),2);assert.equal((await ctl.status(x.info)).sessions.mode,'history');
  assert.equal((await agentStatus(x.file)).requested,false);assert(!x.opts.state.pair);
  await assert.rejects(ctl.act('shareExisting',id,x.info));ctl.close();
  ctl=sessionControl(x.opts);x.advance();await ctl.tick();assert.equal(x.writes(),2);
  assert.equal((await ctl.status(x.info)).sessions.mode,'history');
  x.info.c.ref='b'.repeat(64);assert.equal((await ctl.status(x.info)).sessions.mode,'off');ctl.close();
});
test('One-off pairing is single use, expires and rejects a changed profile, read-only mode, and broken settings',async t=>{
  const x=await mock(t);const ctl=sessionControl(x.opts);
  const preview=async()=>{await ctl.act('previewSessions',undefined,x.info);return (await ctl.status(x.info)).sessions.preview;};
  const token=await preview();await ctl.act('syncOnce',token,x.info);assert.equal(x.writes(),1);
  await assert.rejects(ctl.act('syncOnce',token,x.info));
  const late=await preview();for(let i=0;i<5;i++)x.advance();await assert.rejects(ctl.act('syncOnce',late,x.info));
  const old=await preview();x.info.c.ref='z';await assert.rejects(ctl.act('syncOnce',old,x.info));
  await assert.rejects(sessionControl({...x.opts,readOnly:true}).act('previewSessions',undefined,x.info));
  await writeFile(x.file,'{broken');assert(!(await agentStatus(x.file,profile)).requested);
  await assert.rejects(setAlways(x.file,true));assert.equal(await readFile(x.file,'utf8'),'{broken');
});
