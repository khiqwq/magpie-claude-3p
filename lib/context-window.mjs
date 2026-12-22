import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {once} from './edition.mjs';

// Only the picker uses this metadata. Never patch an engine usage report.
export function magpieWindowRow(surface,row,id,catalog){
  if(surface!=='code'||row.restricted||row.updateRequired||row.sessionHost)return;
  const size=catalog?.byModel.get(id);
  if(size===undefined)return;
  return {context_window:size};
}

// This factory is copied into the Code launch chunk. Keep no session data in
// the catalogue. A plan belongs to one SDK options object, including on claim.
export function magpieCodeWindows(catalog,report=()=>{}){
  const MAX='CLAUDE_CODE_MAX_CONTEXT_TOKENS',AUTO='CLAUDE_CODE_AUTO_COMPACT_WINDOW',
    OUT='CLAUDE_CODE_MAX_OUTPUT_TOKENS',OFF='CLAUDE_CODE_DISABLE_1M_CONTEXT';
  const plans=new WeakMap(),attached=new WeakMap(),side=new WeakMap();
  const number=v=>(typeof v==='string'||typeof v==='number')&&/^\d+$/.test(String(v))&&Number.isSafeInteger(Number(v))&&Number(v)>0?Number(v):undefined;
  const key=id=>typeof id==='string'?id.replace(/\[1m\]$/i,''):'';
  const family=id=>id.includes('.anthropic.claude-');
  const error=()=>new Error('未能确认 Code 模型的上下文窗口，已停止本次发送。');
  const relevant=s=>s&&(s.autoCompactWindow!==undefined||[MAX,AUTO,OFF,OUT].some(k=>s.env?.[k]!==undefined)||
    Object.values(s.modelSettings??{}).some(v=>v?.autoCompactWindow!==undefined));
  function prepare(options,handOver,local){
    if(!local||!options?.env||!options.settings?.env)return;
    const {env,settings,managedSettings}=options;
    if(settings.env[MAX]!=='200000'||relevant(managedSettings)||relevant(handOver?.managedSettings)||
      relevant(handOver?.flagSettings)||handOver?.flagSettings?.env?.ANTHROPIC_BASE_URL!==undefined)return;
    const data=catalog();
    if(!data?.byModel.size)return report('catalog unavailable');
    if(env.ANTHROPIC_BASE_URL!==data.route||
      [settings,managedSettings,handOver?.managedSettings].some(s=>s?.env?.ANTHROPIC_BASE_URL!==undefined&&s.env.ANTHROPIC_BASE_URL!==data.route))return report('route mismatch');
    const defaults=env.ANTHROPIC_DEFAULT_MODEL;
    // The verified Code launcher supplies MAX in --settings. A value in the
    // spawn environment is a separate limit, even if both happen to be 200k.
    const original=Object.fromEntries([MAX,AUTO,OUT,OFF].map(k=>[k,k===MAX?env[k]:settings.env[k]??env[k]]));
    // A host-managed provider pins the actual request to the Agent route.
    // getSettings still reports the user's bare Magpie URL in userSettings.
    const suffix='/agent/claude-desktop-3p';
    const gateway=env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST==='1'&&data.route.endsWith(suffix)?
      data.route.slice(0,-suffix.length):undefined;
    const plan={data,defaults,original,gateway,settings:{modelSettings:settings.modelSettings,autoCompactWindow:settings.autoCompactWindow},
      ready:Promise.withResolvers(),pending:Promise.resolve(),flags:{},written:{},failed:false};
    plans.set(options,plan);
    return plan;
  }
  // Inspect only the window fields. A Desktop flag shadows even a smaller
  // userSettings MAX, so effective.env by itself is insufficient.
  function limits(plan,id,sources){
    const {original,data}=plan;
    const current=catalog(),alias=key(id);
    if(current?.route!==data.route)throw error();
    const size=current.byModel.get(id),known=size!==undefined;
    if(known&&(!Number.isSafeInteger(size)||size<16384||size>4000000))throw error();
    const limit=v=>{
      if(v===undefined||v==='')return Infinity;
      const value=number(v);
      if(!value)throw error();
      return value;
    };
    const compactLimit=s=>s?.autoCompactWindow==='auto'?Infinity:limit(s?.autoCompactWindow);
    let userMax=Infinity,auto=Infinity,envAuto=Infinity,output=Infinity,disable=false;
    let preferCatalog=false;
    const consume=(s,source)=>{
      const env=s?.env;
      envAuto=Math.min(envAuto,limit(env?.[AUTO]));
      auto=Math.min(auto,envAuto,compactLimit(s));
      const saved=s?.modelSettings?.[id]?.autoCompactWindow;
      if(source==='userSettings'&&known&&saved!==undefined&&current.compactOverrides?.get(id)===saved){
        preferCatalog=true;
      }else{
        auto=Math.min(auto,compactLimit(s?.modelSettings?.[alias]),compactLimit(s?.modelSettings?.[id]));
      }
      output=Math.min(output,limit(env?.[OUT]));
      if(/^(1|true|yes|on)$/i.test(env?.[OFF]))disable=true;
    };
    consume({env:original});consume(plan.settings);
    for(const {source,settings} of sources){
      const env=settings?.env;
      const base=env?.ANTHROPIC_BASE_URL;
      const shared=source==='userSettings'&&plan.gateway&&
        (base===plan.gateway||base===plan.gateway+'/');
      if((!['userSettings','projectSettings','localSettings','flagSettings'].includes(source)&&relevant(settings))||
        (base!==undefined&&base!==data.route&&!shared)){
        // Leave a policy-owned launch alone. A previous override on a live
        // query cannot be safely rewritten after a policy or route change.
        if(MAX in plan.written)throw error();
        report(base!==undefined&&!shared&&base!==data.route?'settings route mismatch':'policy limit');
        return {};
      }
      if(source!=='flagSettings'){
        userMax=Math.min(userMax,limit(env?.[MAX]));
        consume(settings,source);
        continue;
      }
      // getSettings echoes applyFlagSettings in the flag tier. Remember real
      // flag limits across switches, without saving unrelated environment keys.
      for(const k of [MAX,AUTO,OUT]){
        if(env?.[k]===undefined||env[k]===plan.written[k]||env[k]===plan.unconfirmed?.[k])continue;
        if(k===MAX&&env[k]==='200000'&&!(MAX in plan.written))continue;
        plan.flags[k]=env[k];
      }
      consume({...settings,env:{...plan.flags,[OFF]:env?.[OFF]}});
    }
    const flagMax=limit(plan.flags[MAX]);
    const cap=Math.min(size??200000,limit(original[MAX]),flagMax===Infinity?userMax:flagMax,
      auto,disable&&size>=1000000?200000:Infinity);
    const target=known?cap:undefined;
    const env={[MAX]:String(cap)};
    // Claude family aliases and explicit [1m] variants can ignore MAX.
    // The native compact-window override itself has a 100k floor.
    const native=family(alias)||id!==alias;
    if(cap<16384||native&&cap<100000)throw error();
    if((preferCatalog&&cap>=100000)||(native&&(cap<1000000||cap<size)))env[AUTO]=String(Math.min(cap,1000000));
    else if(AUTO in plan.written||plan.unconfirmed?.[AUTO]!==undefined)env[AUTO]=envAuto===Infinity?'':String(envAuto);
    if(cap<44000)env[OUT]=String(Math.min(output,Math.floor(cap/4),cap-14000));
    else if(OUT in plan.written||plan.unconfirmed?.[OUT]!==undefined)env[OUT]=output===Infinity?'':String(output);
    return {env,target};
  }
  // Only streamed side chats can wait for engine confirmation. Keep the
  // SDK's single-turn string prompts (recaps and other helpers) untouched.
  function rememberSide(options,handOver,local){
    if(local)side.set(options,{handOver});
  }
  function prepareSide(options,local,kind,prompt){
    const entry=side.get(options);
    if(!entry||!local||kind!=='side_chat'||!prompt?.[Symbol.asyncIterator]||options.settingSources?.length!==0)return;
    return prepare(options,entry.handOver,true);
  }
  // Gate only user input. The SDK still receives its original messages, in
  // order, and retains ownership of initialization, permissions and control.
  // Only bound the wait for a user item, not the native model operation: a
  // timed-out write could still complete, so it must stay in the same queue.
  async function confirmed(plan){
    await plan.ready.promise;
    let pending;
    do{pending=plan.pending;await pending;}while(pending!==plan.pending);
    const live=catalog();
    if(plan.failed||plan.invalid||plan.query?.isClosed?.()||live?.route!==plan.data.route||
      live.byModel.get(plan.model)!==plan.size)throw error();
  }
  function input(options,stream){
    const plan=plans.get(options);
    if(!plan||!stream?.[Symbol.asyncIterator])return stream;
    return (async function*(){
      for await(const item of stream){
        if(item?.type==='user'){
          let timer;
          const expired=new Promise((_,reject)=>{timer=setTimeout(()=>reject(error()),60000);});
          try{await Promise.race([confirmed(plan),expired]);}finally{clearTimeout(timer);}
        }
        yield item;
      }
    })();
  }
  function bind(query,options,initialPush){
    const plan=plans.get(options);
    if(!plan||attached.get(query)===plan)return query;
    if(plan.query||attached.has(query)||!['setModel','getSettings','getContextUsage','applyFlagSettings'].every(k=>typeof query?.[k]==='function')){
      // An incompatible or already-owned query must not receive a new plan.
      plan.invalid=true;
      plan.ready.resolve();return query;
    }
    attached.set(query,plan);
    plan.query=query;
    const set=query.setModel.bind(query),read=query.getContextUsage.bind(query);
    // A renderer poll can arrive between setModel and the window update. Keep
    // its native response intact and wait for the same barrier as the input.
    query.getContextUsage=async(...args)=>{await confirmed(plan);return read(...args);};
    let current;
    // A missing suffix can be native normalization. An explicit [1m]
    // contradicts a standard selection, even if both windows are capped.
    const matches=(reported,id)=>key(reported)===key(id)&&(reported===id||key(id)!==id);
    async function sync(requested,initial=false){
      const {applied,sources}=await query.getSettings();
      if(!Array.isArray(sources))throw error();
      const actual=applied?.model;
      let id=requested==='default'||!requested?actual??plan.defaults:requested;
      if(actual&&actual!=='default'&&!matches(actual,id)){
        if(!initial)throw error();
        id=actual; // a claimed spare may have declined the requested model
      }
      if(id==='default')id=plan.defaults;
      const size=catalog()?.byModel.get(id);
      const {env,target}=limits(plan,id,sources);
      if(target!==undefined||MAX in plan.written||plan.unconfirmed){
        // On a lost reply the next flag snapshot can contain either value.
        // Keep both until we have a validated read-back, including rollback.
        if(!env)throw error();
        plan.unconfirmed=env;
        await query.applyFlagSettings({env});
        const usage=await read({detail:'summary'});
        const raw=usage?.rawMaxTokens,threshold=usage?.autoCompactThreshold;
        if(!key(id)||!matches(usage?.model,id)||!Number.isSafeInteger(raw)||raw<1||usage.maxTokens!==raw||
          !Number.isSafeInteger(threshold)||threshold<=0||threshold>raw)throw error();
        if(target!==undefined){
          const nativeCeiling=family(key(id))&&target>1000000&&raw===1000000&&['model-default','env'].includes(usage.autocompactSource);
          if(raw!==target&&!nativeCeiling||family(key(id))&&raw>1000000)throw error();
        }else if(raw>Number(env[MAX]))throw error();
        plan.written=env;
        plan.unconfirmed=undefined;
        report('confirmed '+raw+' tokens, compact at '+threshold);
      }else if(size===undefined)report('unknown model');
      current=plan.model=id;
      plan.size=size;
      plan.failed=false;
    }
    async function restore(){
      plan.failed=true;
      if(!current)return;
      try{
        await set(current);
        await sync(current);
      }catch{plan.failed=true;}
    }
    const start=async()=>{
      try{await Promise.all([initialPush,query.initializationResult?.()]);}
      catch{plan.invalid=true;throw error();}
      await sync(options.model,true);
    };
    plan.pending=start().catch(()=>{plan.failed=true;console.warn('[3P] Code 上下文窗口未确认，未放行消息。');}).finally(()=>plan.ready.resolve());
    query.setModel=(model,...args)=>{
      const change=async()=>{
        if(plan.invalid||query.isClosed?.())throw error();
        try{await set(model,...args);}
        catch(reason){
          // Native settings can strip [1m] even after a successful switch.
          // For a lost variant reply, reselect and verify the last known
          // window in this queue before releasing input or renderer polls.
          const variant=model!==current&&key(model)===key(current);
          if(current&&(variant||model==='default'||!model)){
            await restore();
          }else{
            try{
              const {applied}=await query.getSettings();
              if(!current||!matches(applied?.model,current))plan.failed=true;
            }catch{plan.failed=true;}
          }
          throw reason;
        }
        try{await sync(model);}
        catch{
          await restore();
          throw error();
        }
      };
      const result=plan.pending.then(change);
      plan.pending=result.catch(()=>{});
      return result;
    };
    return query;
  }
  return {prepare,rememberSide,prepareSide,input,bind};
}

export function codeWindowModule(view,main){
  const files=[...view.entries].filter(([name,item])=>/^\.vite\/build\/index\.chunk-[\w-]+\.js$/.test(name)&&
    item.bytes.includes('inFlightStartsHoldModelForStart')&&item.bytes.includes('envBelowPolicy'));
  assert.equal(files.length,1,'无法唯一定位 Code 会话模块');
  const name=files[0][0];let text=view.read(name);
  const use=`t=require("./${main.split('/').pop()}")`;
  assert(!text.includes('mpCodeWindows')&&text.indexOf(use)>0&&text.indexOf(use)<1000,'不支持的 Code 主模块引用');
  text=once(text,use,`${use},mpCodeWindows=(${magpieCodeWindows.toString()})(()=>t.magpieWindowCatalog(),msg=>{t.jwn?.info?.("[3P] Code window: "+msg)})`);
  const [,options]=match(text,/,([\w$]+)=\{cwd:[\w$]+,model:![\w$]+&&[\w$]+\.model\|\|[\w$]+\.send\|\|"default",effort:/g,'启动模型');
  const [,policy,remote,hand,cloud]=match(text,/\.\.\.t\.([\w$]+)\(\{cliRunsOnThisHost:([\w$]+)===void 0,handOver:([\w$]+),spawnEnv:[\w$]+,surface:"code",moveBelowPolicy:([\w$]+)\?void 0:/g,'本机启动策略');
  const [split,opt,guard]=match(text,/cwd:([\w$]+)\.cwd,worktreePath:[\w$]+,outOfReach:([\w$]+\|\|[\w$]+\.viaHostCliLauncher===!0(?:\|\|\([\w$]+\?\?[\w$]+\?\?[\w$]+\)\.glacier!==void 0)?)\}\);([\w$]+)&&\(\1\.settings=[\w$]+\(\1\.settings,\3\)\);(?=let [\w$]+=[^;]{1,130}\?\{argv:void 0,stdin:void 0\})/g,'设置拆分');
  const [,backend,run]=match(text,/\.argv;let [\w$]+=\(([\w$]+)\.kind==="local"\|\|\1\.kind==="wsl"\)&&!([\w$]+),/g,'后端类型');
  assert(opt===options&&run===cloud&&guard.startsWith(cloud+'||')&&text.includes(`sdkOptions:${opt},startsBelow:`),'Code 启动参数不一致');
  text=once(text,split,split+`mpCodeWindows.prepare(${opt},${hand},${backend}.kind==="local"&&${remote}===void 0&&!(${guard}));`);
  // Let Desktop finish its own argv/stdin split and permissions push first.
  const spawn='try{p=t({prompt:n,options:r})}finally{i()}';
  const [end]=match(text,/\.set\(p,\[\.\.\.s\]\),[\w$]+\.s\(p,r\),p\}/g,'查询返回');
  const [,push]=match(text,/(this\.(?:deps\.)?autoModeRulesPushes(?:\(\))?)\.set\(p,[\w$]+\(p,m\)\)/g,'启动设置推送');
  const signature='spawnSessionQuery(e,n,r,i,a,o=[],s=[],c=[],l,u,d){';
  const body=text.slice(text.indexOf(signature),text.indexOf(end));
  assert(body.includes(spawn)&&body.includes('p=l.query')&&body.includes(push)&&body.length<4000,'Code 查询入口不匹配');
  text=once(text,spawn,spawn.replace('prompt:n','prompt:mpCodeWindows.input(r,n)'));
  text=once(text,end,end.slice(0,-2)+`mpCodeWindows.bind(p,r,${push}.get(p)?.push)}`);
  const claim='g=f.claim({prompt:n.inputStream,options:';
  text=once(text,claim,'g=f.claim({prompt:mpCodeWindows.input(n.sdkOptions,n.inputStream),options:');
  const [fork,fn,target,launcher,source]=match(text,/let [\w$]+=t\.([\w$]+)\(\{cliRunsOnThisHost:!([\w$]+)&&!([\w$]+)\.viaHostCliLauncher,handOver:([\w$]+)\.handOver,spawnEnv:[\w$]+,surface:"code",moveBelowPolicy:/g,'辅助会话策略');
  assert(fn===policy&&text.includes('buildBaseSdkOptions:async(e,n,r,i,a)=>')&&text.includes('n.lateRebind?.(a,o);'),'辅助会话模型不匹配');
  text=once(text,fork,`mpCodeWindows.rememberSide(e,${source}.handOver,!${target}&&!${launcher}.viaHostCliLauncher);`+fork);
  const side='let _=s({prompt:n.prompt,options:a});';
  assert(text.indexOf(side)>text.indexOf('n.lateRebind?.(a,o);'),'辅助会话模型尚未确定');
  text=once(text,side,'mpCodeWindows.prepareSide(a,e?.backend.kind==="local"&&!e.backend.remoteTarget,n.kind,n.prompt);let _=s({prompt:mpCodeWindows.input(a,n.prompt),options:a});mpCodeWindows.bind(_,a);');
  new Script(text,{filename:name});
  return [name,text];
}

function match(text,re,what){
  const hits=[...text.matchAll(re)];
  assert.equal(hits.length,1,'不支持的 Code 上下文接口：'+what);
  return hits[0];
}

export function wireWindowCatalog(text,defaults){
  const [,constant]=match(text,/\.managesProviderRouting&&\{env:\{CLAUDE_CODE_MAX_CONTEXT_TOKENS:String\(([\w$]+)\)\}\}/g,'托管默认值');
  assert(text.includes(`var ${constant}=2e5;`),'不支持的 Code 默认窗口');
  const [,deployment]=match(text,/function [\w$]+\(e\)\{let t=([\w$]+)\(\);if\(!e.cliRunsOnThisHost&&e.surface!=="code"\)return;/g,'部署类型');
  const base='v={id:a.id,name:p,description:g,thinking:',variant='return[v,{...v,id:y,';
  const rows=text.slice(text.indexOf(base),text.indexOf(variant));
  assert(rows.length<1500&&rows.includes('return[v];let y=`${a.id}[1m]`;'),'不支持的 Code 长窗口变体');
  text=once(text,base,'v={...magpieWindowRow(t,a,a.id,exports.magpieWindowCatalog()),id:a.id,name:p,description:g,thinking:');
  text=once(text,variant,variant+'...magpieWindowRow(t,a,y,exports.magpieWindowCatalog()),');
  const end=';\n//# sourceMappingURL=index.chunk-';
  return once(text,end,`;\n${magpieWindowRow.toString()}\nexports.magpieWindowCatalog=()=>{if(!${defaults}.local)return;const data=magpie3PModels.windows;if(!data)return;const host=${deployment}();if(host.type==="3p"&&host.getApiHost()===data.route)return data}${end}`);
}
