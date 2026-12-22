import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Script} from 'node:vm';
import {native} from '../lib/desktop.mjs';
import {resources} from '../lib/locale.mjs';
import {archiveView} from '../lib/edition.mjs';
import {desktopDefaults} from '../lib/desktop-tools.mjs';
import {magpieWindowRow} from '../lib/context-window.mjs';
import {pathToFileURL} from 'node:url';
// Only this offline test evaluates code, so pin the fixture, not the builder.
const fixtures=new Map([
  ['19.28495.1',{mainChunk:'.vite/build/index.chunk-ChZLEha3.js',
    fixtureHash:'c6bdd16ff6e732e801c025476d63c89423158aed9e3cfc7652f874f79d54879e',
    executorHash:'831b6868973cf9b394742aacda1d31a6960cf4243904fabc7a6697fb370c3b16'}],
  ['19.39161.4',{mainChunk:'.vite/build/index.chunk-e1eazldm.js',
    fixtureHash:'c36cb8c684a52e10c15bf895dec95af78d8d188cdcb9b38e351d7610c006a78f',
    executorHash:'c45c704eea06f4fcd3b2cf0097610d766eacf8f81fddb6fda6dc250bb56dc00a',windowScoped:true}]
]);
const status=process.platform==='win32'?await native('--probe').catch(()=>null):null;
const target=status?.version,fixture=fixtures.get(target);
const {mainChunk,fixtureHash}=fixture??{};
export const {executorHash,windowScoped=false}=fixture??{};
export const built=fixture&&process.env.MP_TEST_APP_ASAR?pathToFileURL(process.env.MP_TEST_APP_ASAR):
  new URL(`../${fixture&&status.toolsSwitch&&status.editionReady?status.editionFolder:'unbuilt'}/resources/app.asar`,import.meta.url);

// Use the same Code model list and write validator that the actual picker
// uses. The only inputs are a synthetic loopback profile and stub constants.
export async function effortFixture(){
  const source=await native('--resources');assert.equal(source.version,target);
  const [original]=await resources(join(source.resources,'app.asar'),[[mainChunk,fixtureHash]]);
  const text=desktopDefaults(original);
  const segment=(from,to)=>{
    const a=text.indexOf(from),b=text.indexOf(to,a);assert(a>=0&&b>a,from);return text.slice(a,b);
  };
  const resolver=windowScoped?`
    const jd=['low','medium','high','xhigh','max'],UJ=['code'],AVt=/^never$/,Ad=[],CO=x=>x;
    ${segment('function Nd(e){','function GSt(')}
    ${segment('function sO(e){','var _Cr=')}
    ${segment('function GO(e){','var qO=')}
    ${segment('var Ses=','var zes=')}
    ${segment('function Sns(e){','var Tns=')}
    ${segment('function Ons(e){','function drs(')}
    const list=urs,write=Gns;`:`
    const Rd=['low','medium','high','xhigh','max'],fY=['code'],TBt=/^never$/,Ld=[],wO=x=>x;
    ${segment('function Bd(e){','function Qxt(')}
    ${segment('function rO(e){','var Fhr=')}
    ${segment('function ZO(e){','var $O=')}
    ${segment('var s3o=','var w3o=')}
    ${segment('function o8o(e){','var l8o=')}
    ${segment('function f8o(e){','function Y8o(')}
    const list=J8o,write=k8o;`;
  const script=new Script(`${resolver}
    const profile={models:[{id,name:'Test',labelOverride:'Astra',supports1m:true,maxEffort:cap}]};
    const rows=list(profile,'code'),windows=rows.map(m=>m.context_window);
    const offered=rows.map(m=>m.thinking?.effort_options?.map(o=>o.id));
    const result=write({},'code',{model:id+'[1m]',thinking:{type:'effort',effort:pick}},profile);
    ({offered,windows,ok:result.ok,written:result.next?.code?.thinking_by_model?.[id+'[1m]']?.effort,reason:result.reason})`);
  return (pick,levels,cap)=>{
    const id='mythos-magpie-1234567890';
    const windows={byModel:new Map([[id,200000],[id+'[1m]',1048576]])};
    return script.runInNewContext({id,pick,cap,magpieWindowRow,exports:{magpieWindowCatalog:()=>windows},magpie3PModels:{levels:new Map([[id,levels]])}},{timeout:1000});
  };
}

// Use the exact pinned program declarations, without loading an Electron main
// process or connecting to an account. Only the host, profile and grants are
// fixtures. Check the reference hash before compiling any extracted code.
export async function desktopFixture(enhanced=true){
  const source=await native('--resources');assert.equal(source.version,target);
  const [original]=await resources(join(source.resources,'app.asar'),[[mainChunk,fixtureHash]]);
  const adapted=desktopDefaults(original);
  const text=enhanced ? adapted : original;
  const archive=archiveView(await readFile(built),{allowUnpacked:true});
  assert(archive.read(mainChunk)===adapted);
  assert(!archive.entries.has('compile-cache/'+mainChunk.split('/').pop()+'.x64.jsc'));
  assert(archive.entries.has('compile-cache/index.pre.js.x64.jsc'));
  assert.throws(()=>desktopDefaults(adapted),/不支持/);
  const section=(start,end)=>{
    const a=text.indexOf(start),b=text.indexOf(end,a);assert(a>=0&&b>a,start);return text.slice(a,b);
  };
  const bindings=windowScoped?`
    const ph=()=>state, J=()=>({builtinBrowser:{enabled:state.staticTier.builtinBrowserEnabled??false}}),
      Nh=k=>state.pendingServed.has(k), qcs=()=>false, Cx=()=>!!state.sessionHost,
      vns=()=>({}), provider=new class {
        ${section('builtinBrowserEnabled(){','growthBookRemoteAllowedKeys(){return gns}')}
      };
    ${section('var $ts=','function vns(e)')}
    ${section('function yns(e,t,n,r)','var xns=')}
    const browser=provider.builtinBrowserEnabled(), flags=provider.hardcodedMainGrowthBookFeatures(),
      web=bns({builtinBrowserEnabled:browser,autoMode:{},selfHostedSessions:!!state.sessionHost}),
      Y=id=>flags[id]?.on===true, Hg=(id,key,d)=>flags[id]?.value?.[key]??d,
      Iqr={isBlocked:()=>prefs.siteBlocked}, Mqr='17519066', SA=()=>false, Yf=k=>prefs[k],
      XI='1291166712', $Ni=false, A=()=>{}, j=()=>{}, O=()=>{},
      IU=(_,read)=>read(), Z4t=()=>false, N$n=()=>!prefs.deviceBlocked, nNi=()=>true, tNi=()=>false, op=()=>false,
      eI=()=>true, JMi=()=>true, Mg=()=>true, ZI=()=>true, rTi=()=>false;
    ${section('function EA(){','var Uqr;')}
    ${section('function rPi(){','function mPi(')}
    ${section('function p7a(){','function h7a(')}
    const app=p7a,feature=m7a,browserOn=DA,computerOn=QI,enabled=$I,flag=Y,configId=XI;`:`
    const Eh=()=>state, Y=()=>({builtinBrowser:{enabled:state.staticTier.builtinBrowserEnabled??false}}),
      Kh=k=>state.pendingServed.has(k), Pns=()=>false, Rx=()=>!!state.sessionHost,
      n8o=()=>({}), provider=new class {
        ${section('builtinBrowserEnabled(){','growthBookRemoteAllowedKeys(){return e8o}')}
      };
    ${section('var R6o=','function n8o(e)')}
    ${section('function r8o(e,t,n,r)','var a8o=')}
    const browser=provider.builtinBrowserEnabled(), flags=provider.hardcodedMainGrowthBookFeatures(),
      web=i8o({builtinBrowserEnabled:browser,autoMode:{},selfHostedSessions:!!state.sessionHost}),
      X=id=>flags[id]?.on===true, Jg=(id,key,d)=>flags[id]?.value?.[key]??d,
      Czr={isBlocked:()=>prefs.siteBlocked}, yzr='17519066', DA=()=>false, ep=k=>prefs[k],
      tL='1291166712', pAi=false, A=()=>{}, j=()=>{}, O=()=>{},
      HU=(_,read)=>read(), S2t=()=>false, zE=()=>!prefs.deviceBlocked, Cki=()=>true, Ski=()=>false, fp=()=>false,
      oI=()=>true, gki=()=>true, Rg=()=>true, nL=()=>true, rvi=()=>false;
    ${section('function jA(){','var Azr;')}
    ${section('function _Ai(){','function OAi(')}
    ${section('function AYa(){','function MYa(')}
    const app=AYa,feature=jYa,browserOn=MA,computerOn=rL,enabled=iL,flag=X,configId=tL;`;
  const harness=new Script(`
    const process={platform:'win32',resourcesPath:'mock'};
    const require=key=>key==='node:path'?{resolve:()=>'/fixture'}:{lstatSync:()=>({isFile:()=>true,nlink:1,size:20}),readFileSync:()=>JSON.stringify({enabled:!prefs.toolsOff})};
    ${bindings}
    ({web,appFeatures:{computerUse:app(),computerUseRollout:feature('computerUseRollout'),
      computerUseLocal:feature('computerUseLocal'),computerUseCodeTab:feature('computerUseCodeTab')},
      browser:browserOn(), webBrowser:web[4112513247].defaultValue===true, voice:web[3925021282]?.defaultValue===true,
      computer:computerOn(), enabled:enabled(), bridge:flag('4293378213')&&flag('36693946'),
      webComputer:web[745998442]?.defaultValue===true&&web[709117870]?.defaultValue===true,
      config:flags[configId]?.value})`);
  return function run(staticTier={},extra={},prefs={}){
    const state={source:{type:'local'},staticTier,managedKeys:[],managedTierErrors:[],
      tierOf:new Set(Object.keys(staticTier)),pendingServed:new Set(),stoodIn:new Set(),...extra};
    return harness.runInNewContext({state,prefs:{chicagoEnabled:false,...prefs}},{timeout:1000});
  }
}
