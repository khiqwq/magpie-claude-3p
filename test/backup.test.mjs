import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {backups} from '../lib/backup.mjs';
import {diagnostics} from '../lib/diagnostics.mjs';
import {defaults,optionsFile} from '../lib/model-options.mjs';

async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'mp-snap-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const agentFile=join(directory,'connection.json'),toolsPath=join(directory,'tools.json'),cachePath=join(directory,'cache.json');
  const state={auto:true,pair:{binding:'private'},history:[{detail:'private'}],rebuild:{enabled:true}};
  const settings={catalog:[{id:'private'}],localGateway:'http://localhost:3112',preferLongContext:true,alwaysSyncSessions:true,secret:'private'};
  const opt={...defaults(),allowExtensions:true,overrides:{['a'.repeat(64)]:{context:'both',label:'测试',effort:'high'}}};
  const set=(file,value)=>writeFile(file,JSON.stringify(value));const get=async file=>JSON.parse(await readFile(file,'utf8'));
  await set(agentFile,settings);await set(toolsPath,{enabled:false});await set(optionsFile(agentFile),opt);
  await set(cachePath,{'zh-Hans':{['1'.repeat(64)]:'打开'}});
  let now=100,busy=false,fail=false;
  const ctx={directory,agentFile,toolsPath,cachePath,state,save:async()=>{if(fail)throw Error('disk full');},now:()=>now,blocked:()=>busy};
  const ctl=backups(ctx);
  return {ctl,ctx,settings,opt,set,get,path:id=>join(directory,'claude-3p-backups',id+'.json'),expire:()=>now+=61000,busy:v=>busy=v,fail:()=>{fail=true;}};
}
test('Only whitelisted preferences and label cache enter backups; restore keeps new gateway, session and extension settings',async t=>{
  const {ctl,ctx,settings,get,set,path}=await fixture(t);
  const row=await ctl.create();assert.equal(row.models,1);assert.equal(row.words,1);
  assert.doesNotMatch(await readFile(path(row.id),'utf8'),/private|localhost|alwaysSyncSessions|rebuild|binding|localGateway/);
  const ticket=(await ctl.prepare(row.id,'ref')).ticket;
  await set(ctx.agentFile,{...settings,preferLongContext:false,secret:'changed',alwaysSyncSessions:false});
  await set(optionsFile(ctx.agentFile),defaults());await set(ctx.toolsPath,{enabled:true});await set(ctx.cachePath,{});
  await ctl.restore(ticket,'ref');const a=await get(ctx.agentFile);
  assert(a.preferLongContext&&!a.alwaysSyncSessions);assert.equal(a.secret,'changed');
  assert.equal((await get(ctx.toolsPath)).enabled,false);assert.equal((await get(optionsFile(ctx.agentFile))).allowExtensions,false);
  assert.equal((await get(ctx.cachePath))['zh-Hans']['1'.repeat(64)],'打开');assert.equal((await ctl.list()).rows.length,2);
  await assert.rejects(ctl.restore(ticket,'ref'));
});
test('Untrusted backup path, stale tickets, tampering, read-only, busy, and mismatched profile are rejected',async t=>{
  const {ctl,ctx,expire,busy,path}=await fixture(t);const row=await ctl.create();
  await assert.rejects(ctl.prepare('../other'));await assert.rejects(backups({...ctx,readOnly:true}).create());
  let p=await ctl.prepare(row.id,'a');await assert.rejects(ctl.restore(p.ticket,'b'));
  p=await ctl.prepare(row.id,'a');expire();await assert.rejects(ctl.restore(p.ticket,'a'));
  busy(true);await assert.rejects(ctl.create());busy(false);p=await ctl.prepare(row.id,'a');
  await writeFile(path(row.id),'{}');await assert.rejects(ctl.restore(p.ticket,'a'));assert.equal((await ctl.list()).rejected,1);
});
test('Failed settings save rolls back all files and releases the translation lock',async t=>{
  const {ctl,ctx,fail,get,set}=await fixture(t);const row=await ctl.create();const p=await ctl.prepare(row.id,'a');
  await set(ctx.toolsPath,{enabled:true});await set(ctx.cachePath,{});fail();await assert.rejects(ctl.restore(p.ticket,'a'));
  assert.deepEqual(await get(ctx.cachePath),{});assert.deepEqual(await get(ctx.toolsPath),{enabled:true});await assert.rejects(access(ctx.cachePath+'.lock'));
});
test('Diagnostics distinguishes unverified capabilities from privilege grants and redacts raw failures',async()=>{
  const report=await diagnostics({info:{sys:{editionReady:true,installed:true,version:'19.1.1',arch:'x64'},c:{}},status:{agent:{},sessions:{},editionComputerUse:true},
    run:async()=>{throw Error('private path');},dependencies:async()=>({ready:true,free:1}),checkInterfaces:async()=>({noInstall:true}),checkGateway:async()=>false});
  assert(!JSON.stringify(report).includes('private'));assert.equal(report.rows.find(r=>r.name==='3P Claude Desktop 校验').state,'error');
  assert.equal(report.rows.find(r=>r.name==='构建盘').state,'warn');assert.equal(report.rows.find(r=>r.name==='扩展安装').state,'warn');
  assert.equal(report.rows.find(r=>r.name==='桌面工具').state,'info');
  assert.equal(report.rows.find(r=>r.name==='进程').state,'warn');
  assert.equal(report.pairing,false);
});
test('Pair review appears only when an Agent request needs confirmation, not for normal or read-only users',async()=>{
  const info={sys:{installed:false},c:{}};
  const check=async(requested,confirmed,readOnly=false)=>diagnostics({info,status:{agent:{requested},sessions:{available:true,confirmed},readOnly},
    dependencies:async()=>({}),checkGateway:async()=>false});
  assert.equal((await check(true,false)).pairing,true);
  assert.equal((await check(true,true)).pairing,false);
  assert.equal((await check(false,false)).pairing,false);
  assert.equal((await check(true,false,true)).pairing,false);
});
