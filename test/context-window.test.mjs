import {test} from 'node:test';
import assert from 'node:assert/strict';
import {magpieCodeWindows,magpieWindowRow} from '../lib/context-window.mjs';
import {magpie3PModels} from '../lib/agent.mjs';
import {setImmediate as turn} from 'node:timers/promises';
const AUTO='CLAUDE_CODE_AUTO_COMPACT_WINDOW',OUT='CLAUDE_CODE_MAX_OUTPUT_TOKENS';

const MAX='CLAUDE_CODE_MAX_CONTEXT_TOKENS';
const route='http://127.0.0.1:34786/agent/claude-desktop-3p';
const a='mythos-magpie-1111111111';
const b='mythos-magpie-2222222222';
const small='mythos-magpie-3333333333';

function fixture(sources=[],settings={},envMax=undefined,nativeFail=()=>false,initialPush=Promise.resolve(),host=false){
  const data={route,byModel:new Map([[a,872000],[b,100000],[small,32768]])};
  const options={
    env:{ANTHROPIC_BASE_URL:route,ANTHROPIC_DEFAULT_MODEL:a,[MAX]:envMax,CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST:host?'1':'0'},
    model:a,
    settings:{env:{[MAX]:'200000'},...settings}
  };
  let model=a,raw=200000,wrongReadback=false;
  const applied=[],setCalls=[],faults={};
  sources=structuredClone(sources);
  let flags=sources.find(row=>row.source==='flagSettings');
  if(!flags){flags={source:'flagSettings',settings:{env:{[MAX]:'200000'}}};sources.push(flags);}
  const reported=()=>faults.stripSuffix?model.replace(/\[1m\]$/i,''):model;
  const query={
    isClosed:()=>faults.closed,
    async getSettings(){return {applied:{model:reported()},sources};},
    async getContextUsage(){
      return {model:reported(),rawMaxTokens:raw,maxTokens:raw,
        autoCompactThreshold:Math.max(1000,raw-33000),autocompactSource:'env',...faults.usage};
    },
    async applyFlagSettings({env}){
      applied.push({...env});
      await faults.wait;
      if(wrongReadback){wrongReadback=false;return;}
      Object.assign(flags.settings.env,env);
      const next=Number(env?.[MAX]);
      if(Number.isSafeInteger(next)&&next>0)raw=next;
      if(faults.lost){faults.lost=false;throw Error('lost response');}
    },
    async setModel(next){
      if(nativeFail(next))throw Error('offline');
      setCalls.push(next);model=next;
      if(faults.lostModel){faults.lostModel=false;throw Error('lost model response');}
    }
  };
  const controller=magpieCodeWindows(()=>data);
  const plan=controller.prepare(options,undefined,true);
  assert(plan,'fixture must match the local 3P default path');
  const bound=controller.bind(query,options,initialPush);
  const user=async()=>{
    const marker={type:'user'};
    const stream=controller.input(options,(async function*(){yield marker;})());
    assert.equal((await stream.next()).value,marker);
  };
  return {controller,data,options,query,bound,plan,user,applied,setCalls,faults,sources,
    failReadback(){wrongReadback=true;}};
}

test('maps the exact catalogue window only for eligible Code rows',()=>{
  const catalog={byModel:new Map([[a,872000],[a+'[1m]',1048576]])};
  assert.deepEqual(magpieWindowRow('code',{},a,catalog),{context_window:872000});
  assert.deepEqual(magpieWindowRow('code',{},a+'[1m]',catalog),{context_window:1048576});
  for(const row of [{restricted:true},{updateRequired:true},{sessionHost:true}])
    assert.equal(magpieWindowRow('code',row,a,catalog),undefined);
  assert.equal(magpieWindowRow('chat',{},a,catalog),undefined);
  assert.equal(magpieWindowRow('code',{},'unknown',catalog),undefined);
});

test('does not treat the third-party 200k process default as a user limit',async()=>{
  const f=fixture();
  await f.user();
  const usage=await f.query.getContextUsage();
  assert.equal(usage.rawMaxTokens,872000);
  assert.equal(f.applied.at(-1)[MAX],'872000');
});

test('only the exact shared gateway root in user settings can coexist with a pinned Agent route',async()=>{
  const origin=new URL(route).origin;
  for(const [base,source,host,eligible] of [
    [origin,'userSettings',true,true],[origin+'/','userSettings',true,true],
    [origin,'projectSettings',true,false],[origin,'localSettings',true,false],
    [origin,'userSettings',false,false],[origin+'/other','userSettings',true,false],
    [origin+'0','userSettings',true,false],[origin+'?query','userSettings',true,false]
  ]){
    const f=fixture([{source,settings:{env:{ANTHROPIC_BASE_URL:base}}}],{},undefined,undefined,undefined,host);
    const usage=await f.query.getContextUsage();
    assert.equal(usage.rawMaxTokens,eligible?872000:200000);
    assert.equal(f.options.env.ANTHROPIC_BASE_URL,route);
  }
});

test('a 3P capacity choice overrides only the selected user window and clears on switch',async()=>{
  for(const [saved,project,raw] of [[500000,undefined,872000],[500000,320000,320000],[300000,undefined,300000]]){
    const f=fixture([{source:'userSettings',settings:{modelSettings:{[a]:{autoCompactWindow:saved}}}},
      {source:'projectSettings',settings:{autoCompactWindow:project}}]);
    f.data.compactOverrides=new Map([[a,500000]]);
    assert.equal((await f.query.getContextUsage()).rawMaxTokens,raw);
    assert.equal(f.applied[0][AUTO],saved===500000?String(raw):undefined);
    await f.query.setModel(b);
    assert.equal(f.applied.at(-1)[AUTO],saved===500000?'':undefined);
    assert.equal((await f.query.getContextUsage()).rawMaxTokens,100000);
  }
});

test('keeps an explicit lower user MAX window',async()=>{
  const f=fixture([{source:'userSettings',settings:{env:{[MAX]:'500000'}}}]);
  await f.user();
  assert.equal((await f.query.getContextUsage()).rawMaxTokens,500000);
  assert.equal(f.applied.at(-1)[MAX],'500000');
});

test('uses a model-specific auto window as the specific setting',async()=>{
  const f=fixture([
    {source:'userSettings',settings:{env:{[MAX]:'401000'}}},
    {source:'flagSettings',settings:{env:{[MAX]:'872000'}}}
  ],{modelSettings:{[a]:{autoCompactWindow:500000}}});
  await f.user();
  assert.equal((await f.query.getContextUsage()).rawMaxTokens,500000);
});

test('auto compact preference leaves catalogue, numeric, environment and policy limits intact',async()=>{
  const long=a+'[1m]',automatic={autoCompactWindow:'auto'};
  const settings={...automatic,modelSettings:{[a]:automatic,[long]:{autoCompactWindow:500000}}};
  const f=fixture([{source:'userSettings',settings}]);
  f.data.byModel.set(long,1048576);
  await f.user();
  assert.equal((await f.query.getContextUsage()).rawMaxTokens,872000);
  await f.query.setModel(long);
  assert.equal((await f.query.getContextUsage()).rawMaxTokens,500000);
  await f.query.setModel(a);
  assert.equal((await f.query.getContextUsage()).rawMaxTokens,872000);
  for(const cap of [{env:{[MAX]:'300000'}},{env:{[AUTO]:'300000'}},{autoCompactWindow:300000}]){
    const limited=fixture([{source:'userSettings',settings:cap}],settings);
    await limited.user();
    assert.equal((await limited.query.getContextUsage()).rawMaxTokens,300000);
  }
  const managed=fixture([{source:'policySettings',settings:{autoCompactWindow:300000}}],settings);
  await managed.user();
  assert.equal(managed.applied.length,0);
});

test('only autoCompactWindow accepts the exact auto sentinel',async()=>{
  for(const settings of [{env:{[MAX]:'auto'}},{env:{[AUTO]:'auto'}},{env:{[OUT]:'auto'}},
    {autoCompactWindow:'AUTO'},{modelSettings:{[a]:{autoCompactWindow:'invalid'}}}]){
    const f=fixture([{source:'userSettings',settings}]);
    await assert.rejects(f.user(),/上下文窗口/);
    assert.equal(f.applied.length,0);
  }
});

test('serializes model changes and shrinks the confirmed window',async()=>{
  const f=fixture();
  await f.user();
  await f.bound.setModel(b);
  assert.equal((await f.query.getContextUsage()).model,b);
  assert.equal((await f.query.getContextUsage()).rawMaxTokens,100000);
  assert.deepEqual(f.applied.slice(-2).map(x=>x[MAX]),['872000','100000']);
});

test('a failed native model switch leaves the old model and window intact',async()=>{
  const f=fixture([],{},undefined,next=>next===b);
  await f.user();
  await assert.rejects(f.bound.setModel(b));
  const usage=await f.query.getContextUsage();
  assert.equal(usage.model,a);
  assert.equal(usage.rawMaxTokens,872000);
  assert.equal(f.applied.at(-1)[MAX],'872000');
});

test('lost variant replies restore the exact previous selection even with stripped native suffixes',async()=>{
  const long=a+'[1m]';
  for(const stripSuffix of [false,true])for(const previous of [a,long]){
    const f=fixture([],{},undefined,next=>next===b);
    f.data.byModel.set(a,200000).set(long,1048576);
    f.faults.stripSuffix=stripSuffix;
    await f.user();
    if(previous===long)await f.query.setModel(long);
    const next=previous===a?long:a;
    const window=()=>f.query.getContextUsage().then(u=>u.rawMaxTokens);
    assert.equal(await window(),f.data.byModel.get(previous));
    f.faults.lostModel=true;
    await assert.rejects(f.query.setModel(next),/lost model response/);
    assert.deepEqual(f.setCalls.slice(-2),[next,previous]);
    assert.equal(await window(),f.data.byModel.get(previous));
    await f.user();
    await assert.rejects(f.query.setModel(b),/offline/);
    assert.equal(await window(),f.data.byModel.get(previous));
    await f.query.setModel(next);
    assert.equal(await window(),f.data.byModel.get(next));
  }
});

test('an unconfirmed variant rollback blocks input and usage until a new successful selection',async()=>{
  for(const failure of ['set','size','variant']){
    const long=a+'[1m]';
    const f=fixture([],{},undefined,next=>failure==='set'&&next===a);
    f.data.byModel.set(a,200000).set(long,1048576);
    f.faults.stripSuffix=true;
    await f.user();
    f.faults.lostModel=true;
    if(failure==='size')f.faults.usage={rawMaxTokens:1048576,maxTokens:1048576};
    if(failure==='variant')f.faults.usage={model:long};
    await assert.rejects(f.query.setModel(long),/lost model response/);
    await assert.rejects(f.user(),/上下文窗口/);
    await assert.rejects(f.query.getContextUsage(),/上下文窗口/);
    delete f.faults.usage;
    await f.query.setModel(b);
    await f.user();
    assert.equal((await f.query.getContextUsage()).rawMaxTokens,100000);
  }
});

test('a successful apply with a stale read-back restores the prior model',async()=>{
  const f=fixture();
  await f.user();
  f.failReadback();
  await assert.rejects(f.bound.setModel(b),/上下文窗口/);
  const usage=await f.query.getContextUsage();
  assert.equal(usage.model,a);
  assert.equal(usage.rawMaxTokens,872000);
  assert.equal(f.applied.at(-1)[MAX],'872000');
});

test('an incomplete query fails closed before user input',async()=>{
  const data={route,byModel:new Map([[a,872000]])};
  const options={env:{ANTHROPIC_BASE_URL:route,ANTHROPIC_DEFAULT_MODEL:a,[MAX]:'200000'},model:a,
    settings:{env:{[MAX]:'200000'}}};
  const controller=magpieCodeWindows(()=>data);
  controller.prepare(options,undefined,true);
  controller.bind({getSettings:async()=>({applied:{model:a},sources:[]})},options,Promise.resolve());
  const marker={type:'user'};
  const stream=controller.input(options,(async function*(){yield marker;})());
  await assert.rejects(stream.next(),/上下文窗口/);
});

test('catalogue sizes come only from validated numeric context and matching long flags',()=>{
  const localGateway='http://127.0.0.1:34786';
  const profile={inferenceProvider:'gateway',inferenceGatewayBaseUrl:localGateway};
  const sizes=[872000,922000,272000,500000,1000000,1048576,1050000,100000,200000,262144,32768,16384];
  const catalog=sizes.map((context,i)=>({id:i===1?'vendor/claude-opus-5-5':`vendor/${i}`,name:'Same',context,long:context>=1000000,reasoning:i!==2}));
  for(const preferLongContext of [true,false]){
    const result=magpie3PModels(profile,{localGateway,catalog,preferLongContext});
    const {byModel}=magpie3PModels.windows;
    assert.equal(new Set(result.inferenceModels.map(m=>m.labelOverride)).size,sizes.length);
    assert.match(result.inferenceModels[1].name,/\.anthropic\.claude-opus-5-5$/);
    assert.match(result.inferenceModels[2].name,/^anthropic\//);
    result.inferenceModels.forEach(({name},i)=>{
      const {context,long}=catalog[i];
      assert.equal(byModel.get(name),long&&!preferLongContext?200000:context);
      assert.equal(byModel.get(name+'[1m]'),long?context:undefined);
    });
  }
  for(const context of [0,-1,undefined,'872000',Infinity,0.25,16383,4000001,1000000]){
    magpie3PModels(profile,{localGateway,catalog:[{...catalog[0],context}]});
    assert.equal(magpie3PModels.windows.byModel.size,0);
  }
  magpie3PModels(profile,{localGateway,catalog:[{...catalog[0],long:true}]});
  assert.equal(magpie3PModels.windows.byModel.size,0);
  assert.equal(magpie3PModels(profile,{localGateway,catalog:[...catalog,catalog[0]]}),profile);
  assert.equal(magpie3PModels.windows,undefined);
});

test('a direct 200k environment value is explicit, and a local restriction survives reordered sources',async()=>{
  const direct=fixture([],{},'200000');await direct.user();assert.equal(direct.applied[0][MAX],'200000');
  for(const names of [['localSettings','projectSettings','userSettings'],['userSettings','localSettings','projectSettings']]){
    const f=fixture(names.map(source=>({source,settings:{env:{[MAX]:source==='localSettings'?'200000':'1050000'}}})));
    await f.user();assert.equal(f.applied[0][MAX],'200000');
  }
});

test('actual flag echoes release small output and family AUTO while retaining external caps',async()=>{
  const f=fixture([{source:'userSettings',settings:{env:{[OUT]:'12000'}}}]);
  const family='magpie-1234567890.anthropic.claude-opus-5-5';f.data.byModel.set(family,500000);
  await f.user();await f.query.setModel(small);assert.equal(f.applied.at(-1)[OUT],'8192');
  await f.query.setModel(family);
  assert.deepEqual(f.applied.at(-1),{[MAX]:'500000',[AUTO]:'500000',[OUT]:'12000'});
  await f.query.setModel(a);
  assert.deepEqual(f.applied.at(-1),{[MAX]:'872000',[AUTO]:'',[OUT]:'12000'});
  const long=fixture([{source:'userSettings',settings:{env:{CLAUDE_CODE_DISABLE_1M_CONTEXT:'1'}}}]);
  long.data.byModel.set(a+'[1m]',1048576);await long.user();await long.query.setModel(a+'[1m]');
  assert.equal(long.applied.at(-1)[MAX],'200000');
});

test('input and renderer wait for initial push and the entire switching queue, independently per query',async()=>{
  const start=Promise.withResolvers(),change=Promise.withResolvers();
  const f=fixture([],{},undefined,undefined,start.promise),other=fixture();
  delete f.options.settings; // native argv/stdin split can remove the property
  let released=false;const user=f.user().then(()=>{released=true;});
  await turn();assert(!released);assert.equal(f.applied.length,0);
  start.resolve();await user;
  f.faults.wait=change.promise;
  const first=f.query.setModel(b),second=f.query.setModel(small);
  released=false;const next=f.user().then(()=>{released=true;});
  const poll=f.query.getContextUsage();await other.user();await turn();
  assert.deepEqual(f.setCalls,[b]);assert(!released);assert.equal(other.applied.length,1);
  change.resolve();await Promise.all([first,second,next]);
  assert.equal((await poll).rawMaxTokens,32768);assert.deepEqual(f.setCalls,[b,small]);
  assert.equal(f.controller.bind(f.query,f.options),f.query);assert.equal(f.applied.length,3);
  f.faults.closed=true;await assert.rejects(f.user(),/上下文窗口/);
  await assert.rejects(f.query.setModel(a),/上下文窗口/);
});

test('failed settings pushes or inconsistent readbacks block user input even on SDK success',async()=>{
  const push=fixture([],{},undefined,undefined,Promise.reject(Error('failed push')));
  await assert.rejects(push.user(),/上下文窗口/);assert.equal(push.applied.length,0);
  await assert.rejects(push.query.setModel(b));
  for(const usage of [{maxTokens:200000},{model:b},{autoCompactThreshold:undefined},{autoCompactThreshold:0},{autoCompactThreshold:900000}]){
    const f=fixture();f.faults.usage=usage;await assert.rejects(f.user(),/上下文窗口/);
  }
  const f=fixture();await f.user();f.faults.lost=true;
  await assert.rejects(f.query.setModel(small));await f.user();
  assert.equal(f.applied.at(-1)[MAX],'872000');assert.equal(f.applied.at(-1)[OUT],'');
  f.faults.usage={maxTokens:1};await assert.rejects(f.query.setModel(b));
  await assert.rejects(f.user());delete f.faults.usage;await f.query.setModel(a);await f.user();
});

test('policy, unknown tiers and unrelated routes never opt in via a local model id',async()=>{
  const f=fixture();await f.user();
  for(const opts of [{...f.options,env:{ANTHROPIC_BASE_URL:route+'/other'}},{...f.options,managedSettings:{env:{[MAX]:'50000'}}}])
    assert.equal(f.controller.prepare(opts,undefined,true),undefined);
  assert.equal(f.controller.prepare({...f.options},undefined,false),undefined);
  for(const hand of [{managedSettings:{env:{[MAX]:'300000'}}},{flagSettings:{env:{[MAX]:'200000'}}},{flagSettings:{env:{ANTHROPIC_BASE_URL:route}}}])
    assert.equal(f.controller.prepare({...f.options},hand,true),undefined);
  for(const source of ['policySettings','newTier']){
    const p=fixture([{source,settings:{env:{[MAX]:'100000'}}}]);await p.user();assert.equal(p.applied.length,0);
  }
  const invalid=fixture([{source:'userSettings',settings:{env:{[MAX]:'bogus'}}}]);await assert.rejects(invalid.user());
  f.data.byModel.delete(a);await assert.rejects(f.user());await f.query.setModel(a);
  assert.equal(f.applied.at(-1)[MAX],'200000');
  const replaced=fixture();await replaced.user();replaced.controller.bind({},replaced.options);await assert.rejects(replaced.user());
});

test('a streamed local side chat uses the rebound model and leaves single-turn helpers alone',async()=>{
  const f=fixture();await f.user();const ctrl=f.controller;
  const options={...f.options,settingSources:[]};ctrl.rememberSide(options,undefined,true);
  options.model=b;
  const prompt=(async function*(){yield {type:'control'};yield {type:'user'};})();
  assert.equal(ctrl.prepareSide(options,true,'recap','single'),undefined);
  assert.equal(ctrl.input(options,'single'),'single');
  assert.equal(ctrl.prepareSide(options,false,'side_chat',prompt),undefined);
  assert(ctrl.prepareSide(options,true,'side_chat',prompt));
  const input=ctrl.input(options,prompt);assert.equal((await input.next()).value.type,'control');
  const first=input.next();let size;
  ctrl.bind({async setModel(){},async applyFlagSettings({env}){size=Number(env[MAX]);},
    async getSettings(){return {applied:{model:b},sources:[]};},
    async getContextUsage(){return {model:b,maxTokens:size,rawMaxTokens:size,autoCompactThreshold:size-33000};}},options);
  assert.equal((await first).value.type,'user');assert.equal(size,100000);
});
