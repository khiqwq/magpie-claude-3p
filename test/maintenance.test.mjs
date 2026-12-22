import {test} from 'node:test';
import assert from 'node:assert/strict';
import {maintenance} from '../lib/maintenance.mjs';
function fixture(){
  const sys={platform:'win32',arch:'arm64',running:false,installed:true,supported:true,win11:true,editionReady:true,version:'20.0.1'};
  const info={sys,c:{ref:'a'.repeat(64)}};
  const state={},events=[],rows=[{id:'one',current:true},{id:'two',version:'20.0.1',canRestore:true,canRemove:true,path:'private'}];
  let now=0,busy=false;
  const ctl=maintenance({state,probe:async()=>sys,now:()=>now,blocked:()=>busy,save:async()=>events.push('saved'),
    jobs:{start:(kind)=>events.push(kind)},versions:async()=>rows,changeVersion:async(kind,id)=>events.push(kind+':'+id)});
  return {ctl,info,state,sys,rows,events,advance:()=>{now+=600001;},busy:v=>{busy=v;}};
}
test('Automatic builds are opt-in; only installed changes qualify, never run concurrently, no failure loop',async()=>{
  const x=fixture();const {ctl,sys,info,events}=x;
  assert(!ctl.due());await ctl.toggle(true,info);assert.deepEqual(events.splice(0),['saved']);
  x.advance();assert(ctl.due());assert(!await ctl.check(info));
  sys.version='21.0.0';sys.editionReady=false;sys.running=true;x.advance();assert(!await ctl.check(info));
  delete sys.running;x.advance();assert(!await ctl.check(info));
  sys.running=false;x.busy(true);x.advance();assert(!await ctl.check(info));
  x.advance();x.busy(false);assert(await ctl.check(info));assert.deepEqual(events,['saved','build']);
  await ctl.finished(false);x.advance();assert(!await ctl.check(info));assert.equal(events.length,2);
  sys.version='21.1.0';info.c.ref='changed';x.advance();assert(!await ctl.check(info));
  info.c.ref='a'.repeat(64);x.advance();assert(await ctl.check(info));sys.editionReady=true;await ctl.finished(true);
  x.advance();assert(!await ctl.check(info));await ctl.toggle(false,info);assert(!ctl.status().autoBuild&&!ctl.due());
});
test('Failed opt-in, opt-out and pre-launch writes never arm a new schedule or start a build',async()=>{
  const {info,sys,state}=fixture();let clock=100,fail=true,builds=0;
  const ctl=maintenance({state,now:()=>clock,blocked:()=>false,jobs:{start:()=>builds++},
    save:async()=>{if(fail)throw Error('disk full');}});
  await assert.rejects(ctl.toggle(true,info));assert.equal(ctl.status().autoBuild,false);
  assert.equal(ctl.status().nextBuildCheck,null);
  fail=false;await ctl.toggle(true,info);const before=ctl.status();
  fail=true;await assert.rejects(ctl.toggle(false,info));assert.deepEqual(ctl.status(),before);
  clock+=600001;sys.version='21.2.0';sys.editionReady=false;
  await assert.rejects(ctl.check(info));assert.equal(builds,0);assert.equal(state.rebuild.attempt,undefined);
  fail=false;clock+=600001;assert(await ctl.check(info));assert.equal(builds,1);
});
test('Version confirmations expire when the active build changes, even for the same official release',async()=>{
  const {ctl,info,rows,events}=fixture();
  for(const op of ['rollback','remove']){
    const {ticket}=await ctl.prepare(op,'two',info);
    rows[0].id+='-new';
    await assert.rejects(ctl.apply(ticket,info),/版本已变化/);
    await assert.rejects(ctl.apply(ticket,info),/失效/);
  }
  delete info.sys.running;await assert.rejects(ctl.prepare('remove','two',info));
  assert.deepEqual(events,[]);
});
test('Version operations use a fresh single-use receipt; never accept paths, stale pairs, active releases or busy sessions',async()=>{
  const x=fixture(),{ctl,info,sys,events,rows}=x;
  assert(!JSON.stringify(await ctl.list(sys)).includes('private'));
  const prepare=()=>ctl.prepare('rollback','two',info);
  for(const target of ['../two','one','missing',''])await assert.rejects(ctl.prepare('remove',target,info));
  let p=await prepare();await ctl.apply(p.ticket,info);await assert.rejects(ctl.apply(p.ticket,info));
  p=await prepare();sys.running=true;await assert.rejects(ctl.apply(p.ticket,info));sys.running=false;
  p=await prepare();x.advance();await assert.rejects(ctl.apply(p.ticket,info));
  p=await prepare();rows[1].current=true;await assert.rejects(ctl.apply(p.ticket,info));
  rows[1].current=false;p=await ctl.prepare('remove','two',info);await ctl.apply(p.ticket,info);
  assert.deepEqual(events,['rollback:two','remove:two']);
});
