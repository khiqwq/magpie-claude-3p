// Exercise only the pinned launch, policy and renderer functions. Do not run
// Electron, access an account, or pass model input to the real CLI.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {Script} from 'node:vm';
import {native} from '../lib/desktop.mjs';
import {resources} from '../lib/locale.mjs';
import {desktopDefaults} from '../lib/desktop-tools.mjs';
import {codeWindowModule} from '../lib/context-window.mjs';

function section(s,start,end){
  const a=s.indexOf(start),b=s.indexOf(end,a);
  assert(a>=0&&b>a&&b-a<5000,start);return s.slice(a,b);
}
export async function desktopHarness(data){
  const source=await native('--resources');assert.equal(source.version,'19.39161.4');
  const main='.vite/build/index.chunk-e1eazldm.js',launch='.vite/build/index.chunk-f4900zld.js';
  const [original,session]=await resources(join(source.resources,'app.asar'),[
    [main,'c36cb8c684a52e10c15bf895dec95af78d8d188cdcb9b38e351d7610c006a78f'],
    [launch,'218c2eaeaefa6a4caf18af3e894964c5e657d689ec4490ba353325cddb00230e']]);
  const [render,shared,numbers]=await resources(join(source.resources,'ion-dist.asar'),[
    ['assets/v1/cffce0648-9bKqVNMI.js','87c90facbb1a85093db46fc72a1d3a2f7133c885f303082d24ea09aaa9b59860'],
    ['assets/v1/shared-160-lT6iMCu4.js','81ba4cc5408069c5de3bf3e8d5298a3a1372054eb55ffee84d71d983f1673eaf'],
    ['assets/v1/shared-21-C-os45wN.js','7e8c004915bc7ee0f5ff933de697c2e0c84edd36db02aa45496727c04cdd6b00']]);
  const body=desktopDefaults(original),[,code]=codeWindowModule({entries:new Map([[launch,{bytes:Buffer.from(session)}]]),read:()=>session},main);
  const guard=code.match(/mpCodeWindows\.prepare\(Z,fr,[^;]+;/)?.[0];
  const claim=code.match(/g=f\.claim\(\{prompt:mpCodeWindows\.input\(n\.sdkOptions,n\.inputStream\),options:[^;]+?\}\)\}\)/)?.[0];
  assert(guard&&claim);
  const factory=code.match(/mpCodeWindows=\(function magpieCodeWindows[\s\S]*?\)\(\(\)=>t\.magpieWindowCatalog\(\),msg=>\{[^}]+\}\)/)?.[0];
  assert(factory);
  assert(factory.length>1000&&factory.length<25000);
  const script=new Script(`
    const noop=()=>{}, P=()=>({type:'3p',getApiHost(){return data.route}}),ph=()=>({}),magpie3PDefaults=()=>({local:true}),
      magpie3PModels={windows:data},exports={},Pp=noop,J=noop,ck=()=>({managesProviderRouting:true}),OLr=noop,
      Jmr=noop,xmr=noop,ELr=()=>[],ND=noop,wLr=noop,fhr=x=>x,R={info:noop},${section(body,'MMt={CLAUDE_CODE_INDEXED_',',NMt=')};
    ${section(body,'var Ymr=2e5;','var Qmr=')}
    ${section(body,'function DLr(e)','function OLr(')}
    ${section(body,'exports.magpieWindowCatalog=',';\n//# sourceMappingURL=')};
    const t={...exports,ZSn:noop,a0:noop,sRt:noop},${factory};
    const pushes=new WeakMap(),stub=new Proxy({},{get:()=>noop}),X={Ht:()=>noop,Ft:noop,Gt:noop},Lt=stub,Pr=stub,qi=stub,Zt=stub,St=stub,dn=stub,$r=stub,Oce=noop;
    ${section(code,'function wO(e,t,n)','function gae(')}
    ${section(code,'function ice(e,t)','var ace=')}
    const host={claimedSpares:new WeakMap(),deps:new Proxy({autoModeRulesPushes:()=>pushes},{get:(o,k)=>o[k]??(()=>stub)}),
      ${section(code,'spawnSessionQuery(e,n,r,i,a,o=[]','?.push)}')}?.push)}};
    ${section(shared,'function fL(e)','function T4(')}
    const Y55=()=>false,HV=200000;
    ${section(shared,'function Nq(e)','function w9(')}
    ${section(shared,'function rv(e,t)','function pw(')}
    ${section(numbers,'var Ln={notation:"compact"','function Ls(')}
    ${section(render,'function ru(e,t,n','function R9(')}
    ${section(render,'function RQ({usage:','function j3(')}
    ${section(render,'function Vs(e,t)','function my(')}
    ({prepare(Z,o={kind:'local'},B,x=false,Mo={},fr){
        Z.settings=DLr({cliRunsOnThisHost:!B,spawnEnv:Z.env,surface:'code',moveBelowPolicy:{from:Z.env,names:new Map()}});
        return ${guard}
      },
      spawn:(fn,n,r,i,spare)=>host.spawnSessionQuery(fn,n,r,i,false,[],[],[],spare),
      claim(f,n){let g,e={},m={},A={T:()=>({})};${claim};return g},
      format(usage,servedWindows,locale,tokens,windowFacts=null){
        const result=HE({usage,windowFacts,liveModel:usage.model,pickedModel:usage.model,servedWindows,launchedModelWindow:servedWindows[usage.model]});
        return {...result,...ru({locale,formatNumber:(n,opts)=>new Intl.NumberFormat(locale,opts).format(n)},tokens,result.max)};
      }})`);
  return script.runInNewContext({data,setTimeout,clearTimeout,console},{timeout:1000});
}

export async function checkLaunch(host,model,route){
  const options=()=>({env:{ANTHROPIC_BASE_URL:route},model});
  for(const kind of ['wsl','ssh','cloud','remote'])assert.equal(host.prepare(options(),{kind}),undefined);
  assert.equal(host.prepare(options(),undefined,{kind:'ssh'}),undefined);
  assert.equal(host.prepare(options(),undefined,undefined,true),undefined);
  assert.equal(host.prepare(options(),undefined,undefined,false,{viaHostCliLauncher:true}),undefined);
  const opts=options();assert(host.prepare(opts));
  let size=200000,first;
  const query={async setModel(){},async getSettings(){return {applied:{model},sources:[]};},
    async applyFlagSettings({env}){size=Number(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS);},
    async getContextUsage(){return {model,maxTokens:size,rawMaxTokens:size,autoCompactThreshold:size-33000};}};
  const inputStream=(async function*(){yield {type:'user'};})();
  const claimed=host.claim({claim({prompt}){first=prompt.next();return query;}},{sdkOptions:opts,inputStream});
  assert.equal(host.spawn(null,inputStream,opts,undefined,{query:claimed}),query);
  assert.equal((await first).value.type,'user');assert.equal(size,872000);
}
