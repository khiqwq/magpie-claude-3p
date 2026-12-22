// Optional pinned CLI integration. Only control frames, synthetic aliases and an
// ephemeral loopback endpoint; never inherits a profile, session or credentials.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sha} from '../lib/edition.mjs';
import {magpieCodeWindows} from '../lib/context-window.mjs';

export async function checkEngine(t){
  const exe=process.env.MP_TEST_CODE_EXE;
  if(!exe){t.skip('设置 MP_TEST_CODE_EXE 后运行固定版本 Code 引擎回归');return;}
  assert.equal(sha(await readFile(exe)),'133e0a0bcd1da2ce0184474e050d8976e76b8697e499b46b537adb4af905c9db');
  const tmp=await mkdtemp(join(tmpdir(),'mp-code-'));
  const a='mythos-magpie-1111111111',b='mythos-magpie-2222222222',c='anthropic/magpie-3333333333',
    d='magpie-4444444444.anthropic.claude-opus-5-5',f='mythos-magpie-5555555555',g='mythos-magpie-6666666666',
    h='mythos-magpie-7777777777',j='mythos-magpie-8888888888';
  const base='/agent/claude-desktop-3p',requests=[];let refuse=false;
  const api=createServer(async(req,res)=>{
    const path=req.url?.split('?')[0];
    if(req.method!=='POST'||path!==base+'/v1/messages'){
      res.writeHead(404);res.end();return;
    }
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
    requests.push([req.method,path,body?.model]);
    res.writeHead(refuse?400:200,{'Content-Type':'application/json'});
    res.end(JSON.stringify(refuse?{type:'error',error:{type:'invalid_request_error',message:'invalid model'}}:
      {id:'msg_fixture',type:'message',role:'assistant',model:body?.model??b,content:[{type:'text',text:'fixture'}],stop_reason:'end_turn',usage:{input_tokens:1,output_tokens:1}}));
  });
  api.listen(0,'127.0.0.1');await once(api,'listening');
  let child,end;
  t.after(async()=>{
    try{
      if(child){
        child.stdin.end();const timer=setTimeout(()=>child.kill(),2500);timer.unref();
        try{await end;}finally{clearTimeout(timer);}
      }
    }finally{api.close();api.closeAllConnections();await rm(tmp,{recursive:true,force:true,maxRetries:3});}
  });
  const route='http://127.0.0.1:'+api.address().port+base;
  const data={route,compactOverrides:new Map([[f,500000]]),
    byModel:new Map([[a,872000],[b,100000],[c,32768],[d,872000],[f,872000],[g+'[1m]',1048576],[h,16384],[j,272000]])};
  const MAX='CLAUDE_CODE_MAX_CONTEXT_TOKENS';
  const {SystemRoot,WINDIR}=process.env;
  const env={SystemRoot,WINDIR,USERPROFILE:tmp,HOME:tmp,LOCALAPPDATA:tmp,APPDATA:tmp,TEMP:tmp,TMP:tmp,TMPDIR:tmp,CLAUDE_CONFIG_DIR:tmp,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST:'1',CLAUDE_CODE_ENTRYPOINT:'claude-desktop-3p',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1',HTTP_PROXY:'http://127.0.0.1:1',
    HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1',ANTHROPIC_BASE_URL:route,ANTHROPIC_DEFAULT_MODEL:a,ANTHROPIC_API_KEY:'offline-fixture'};
  const options={env,model:f,settings:{env:{[MAX]:'200000'}}};
  const controller=magpieCodeWindows(()=>data);
  let desktop;
  if(process.env.MP_TEST_DESKTOP==='1'){
    const {desktopHarness,checkLaunch}=await import('./context-desktop.mjs');
    desktop=await desktopHarness(data);
    await checkLaunch(desktop,a,route);
    assert(desktop.prepare(options));assert.equal(options.settings.env[MAX],'200000');
  }else controller.prepare(options,undefined,true);
  // Same advertised capacity on two distinct providers. Only one alias has
  // an explicit user window; a large output preference must survive switches.
  await writeFile(join(tmp,'settings.json'),JSON.stringify({env:{ANTHROPIC_BASE_URL:new URL(route).origin,[MAX]:'1048576',CLAUDE_CODE_MAX_OUTPUT_TOKENS:'128000'},
    modelSettings:{[a]:{autoCompactWindow:'auto'},[f]:{autoCompactWindow:500000}}}),{flag:'wx'});
  const sessionId='00000000-0000-4000-a000-000000000123';
  const transcript=join(tmp,sessionId+'.jsonl');
  const turn='00000000-0000-4000-a000-000000000124';
  const log={sessionId,cwd:tmp,timestamp:new Date().toISOString(),isSidechain:false,userType:'external',version:'2.1.353'};
  await writeFile(transcript,[
    {...log,type:'user',uuid:turn,parentUuid:null,message:{role:'user',content:'offline fixture'}},
    {...log,type:'assistant',uuid:'00000000-0000-4000-a000-000000000125',parentUuid:turn,
      message:{id:'msg_fixture',type:'message',role:'assistant',model:f,content:[{type:'text',text:'fixture'}],
        stop_reason:'end_turn',usage:{input_tokens:162000,output_tokens:1}}}
  ].map(row=>JSON.stringify(row)+'\n').join(''),{flag:'wx'});
  const args=['-p','--bare','--resume',transcript,'--no-session-persistence','--verbose','--input-format','stream-json','--output-format','stream-json','--model',options.model,
    '--setting-sources','user','--strict-mcp-config','--tools','','--disable-slash-commands','--settings',JSON.stringify(options.settings)];
  child=spawn(exe,args,{env,cwd:tmp,windowsHide:true,stdio:['pipe','pipe','ignore']});
  end=once(child,'close');const pending=new Map();let seq=0;
  createInterface({input:child.stdout}).on('line',line=>{
    const msg=JSON.parse(line);if(msg.type==='control_response')pending.get(msg.response.request_id)?.(msg.response);
  });
  const control=(subtype,fields={})=>new Promise((resolve,reject)=>{
    const request_id=String(++seq),timer=setTimeout(()=>reject(Error('timeout '+subtype)),10000);
    pending.set(request_id,r=>{pending.delete(request_id);clearTimeout(timer);
      if(r.subtype==='success')resolve(r.response);else reject(Error('refused '+subtype));});
    child.stdin.write(JSON.stringify({request_id,type:'control_request',request:{subtype,...fields}})+'\n');
  });
  const query={getSettings:()=>control('get_settings'),getContextUsage:q=>control('get_context_usage',q),
    applyFlagSettings:settings=>control('apply_flag_settings',{settings}),setModel:model=>control('set_model',{model})};
  await control('initialize');
  const before=await query.getContextUsage({detail:'summary'});
  assert.equal(before.rawMaxTokens,200000);
  assert.equal(before.totalTokens,162000);
  // Release a synthetic input marker in memory only; do not send a prompt.
  const marker={type:'user'},input=(async function*(){yield marker;})();let first;
  if(desktop){
    const sizes=Object.fromEntries(data.byModel);
    assert.equal(desktop.format(before,sizes,'zh-CN',152000).summary,'15.2万 / 20万 (76%)');
    assert.equal(desktop.format(before,sizes,'zh-CN',123000).summary,'12.3万 / 20万 (62%)');
    const flags=options.settings;delete options.settings;
    assert.equal(desktop.spawn(({prompt})=>{first=prompt;return query;},input,options,flags),query);
  }else{
    controller.bind(query,options);first=controller.input(options,input);
  }
  const initial=await query.getContextUsage({detail:'summary'});
  assert.equal(initial.rawMaxTokens,872000);
  assert.equal(initial.autoCompactThreshold,839000);
  if(desktop)assert.equal(desktop.format(initial,Object.fromEntries(data.byModel),'zh-CN',162000,before).summary,'16.2万 / 87.2万 (19%)');
  assert.equal(initial.totalTokens,162000);
  assert.equal((await first.next()).value,marker);
  async function check(model,raw,threshold){
    const u=await query.getContextUsage({detail:'summary'});
    const {applied}=await query.getSettings();
    assert.equal(applied.model,model);assert.equal(u.model,model);
    assert.equal(u.rawMaxTokens,raw);assert.equal(u.maxTokens,raw);assert.equal(u.autoCompactThreshold,threshold);
    if(desktop){
      const sizes=Object.fromEntries(data.byModel);
      const zh=desktop.format(u,sizes,'zh-CN',152000);
      assert.equal(zh.max,raw);
      if(raw===500000)assert.equal(desktop.format(u,sizes,'zh-CN',123000).summary,'12.3万 / 50万 (25%)');
      if(raw===872000){
        assert.equal(zh.summary,'15.2万 / 87.2万 (17%)');
        assert.equal(desktop.format(u,sizes,'zh-CN',123000).summary,'12.3万 / 87.2万 (14%)');
        assert.equal(desktop.format(u,sizes,'en-US',152000).summary,'152K / 872K (17%)');
      }
    }
  }
  await check(f,872000,839000);
  data.compactOverrides.clear();
  await query.setModel(a);
  await check(a,872000,839000);
  const family='magpie-0000000002.anthropic.claude-opus-5-5';
  data.byModel.set(family+'[1m]',1050000);
  await query.setModel(family+'[1m]');
  const longUsage=await query.getContextUsage({detail:'summary'});
  assert.equal(longUsage.model.replace(/\[1m\]$/i,''),family);
  assert.equal(longUsage.rawMaxTokens,1000000);
  assert.equal(longUsage.maxTokens,1000000);
  assert(longUsage.autoCompactThreshold>0&&longUsage.autoCompactThreshold<1000000);
  for(const args of [[j,272000,239000],[b,100000,67000],[c,32768,11576],[d,872000,839000],[a,872000,839000],[f,500000,467000],
    [g+'[1m]',1048576,1015576],[h,16384,1000],[a,872000,839000],['mythos-magpie-9999999999',200000,167000],[b,100000,67000]]){
    await query.setModel(args[0]);await check(...args);
  }
  // Code caches a successful validation, so use an unseen alias for refusal.
  const denied='mythos-magpie-0000000001';data.byModel.set(denied,272000);
  refuse=true;await assert.rejects(query.setModel(denied),/refused set_model/);refuse=false;
  assert(requests.some(([, ,model])=>model===denied));
  await check(b,100000,67000);await query.setModel(a);await check(a,872000,839000);
  assert(requests.length>0);
  for(const [method,path,model] of requests){
    assert.equal(method,'POST');assert.equal(path,base+'/v1/messages');assert.equal(typeof model,'string');
  }
}

test('pinned Code engine context synchronization',async t=>checkEngine(t));
