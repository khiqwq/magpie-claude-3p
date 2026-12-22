import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {connect} from '../claude-3p.agent.js';
import {magpie3PModels} from '../lib/agent.mjs';
import {modelOptions,readOptions,updateModel} from '../lib/model-options.mjs';
import {desktopExtensions,extensionInfo,setExtensions,extensionMenu} from '../lib/extensions.mjs';

const gateway={url:'http://127.0.0.1:3777'},profile={inferenceProvider:'gateway',inferenceGatewayBaseUrl:gateway.url};
const hash=id=>createHash('sha256').update(id).digest('hex');
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'mp-prefs-')),file=join(root,'connection.json');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const value=connect({gateway,models:[{id:'one',name:'First',context:32000},{id:'two',name:'Second',context:1000000,efforts:['low','high','max']}]});
  await writeFile(file,JSON.stringify(value));return {file,root,value};
}
test('Only offered model capabilities are applied to the local copy, with a stable default, separate cap and editable label',async t=>{
  const {file,value}=await setup(t);const {rows,revision}=await modelOptions(file,profile);
  const p={revision,id:rows[1].id,primary:true,effort:'high',defaultEffort:'low',context:'long',label:'长文'};
  for(const invalid of [{id:rows[0].id},{effort:'medium'},{defaultEffort:'max'},{label:'\nsecret'},{revision:'stale'}])await assert.rejects(updateModel(file,profile,{...p,...invalid}));
  await updateModel(file,profile,p);await assert.rejects(updateModel(file,profile,p));
  const prefs=(await readOptions(file)).data;
  const r=magpie3PModels(profile,value,prefs,hash);assert(r.alwaysStartWithDefaultModel);assert.equal(r.defaultModelEffort,'low');
  const m=r.inferenceModels[0];assert.equal(m.labelOverride,'长文');assert(m.supports1m&&m.prefer1m);assert.equal(m.maxEffort,'high');
  assert.equal(profile.inferenceModels,undefined);assert.equal(await readFile(file,'utf8'),JSON.stringify(value));
  const current=await modelOptions(file,profile);await updateModel(file,profile,{...p,revision:current.revision,primary:false,context:'standard',defaultEffort:''});
  const a=magpie3PModels(profile,value,(await readOptions(file)).data,hash);assert(!a.alwaysStartWithDefaultModel);assert.equal(a.inferenceModels[1].supports1m,false);
});
test('The panel shows catalogue capacity only when the corresponding Code selection is valid',async t=>{
  const {file,value}=await setup(t);
  const read=async()=>(await modelOptions(file,profile)).rows.map(r=>[r.contextTokens,r.long]);
  assert.deepEqual(await read(),[[32000,false],[1000000,true]]);
  value.catalog[0].long=true;
  value.catalog[1].context=4000001;
  await writeFile(file,JSON.stringify(value));
  assert.deepEqual(await read(),[[0,false],[0,false]]);
});
test('Disconnected Agents have an empty read-only model catalogue; stale edits and mismatched gateways still fail',async t=>{
  const {file,value}=await setup(t);
  const {rows,revision}=await modelOptions(file,profile);
  const disconnected=JSON.stringify({preferLongContext:true,alwaysSyncSessions:false});
  await writeFile(file,disconnected);
  assert.deepEqual((await modelOptions(file,profile)).rows,[]);
  await assert.rejects(updateModel(file,profile,{id:rows[0].id,revision}),/模型目录/);
  assert.equal(await readFile(file,'utf8'),disconnected);
  await writeFile(file,JSON.stringify({...value,localGateway:'http://127.0.0.1:3999'}));
  await assert.rejects(modelOptions(file,profile),/本机网关/);
});
test('Local extension preferences cannot overrule explicit policy or publish secrets',async t=>{
  const {file,root}=await setup(t);await setExtensions(file,profile,true);
  const prefs=(await readOptions(file)).data;
  assert(magpie3PModels(profile,{},prefs,hash).isDesktopExtensionEnabled);
  const off={...profile,isDesktopExtensionEnabled:false};assert(!magpie3PModels(off,{},prefs,hash).isDesktopExtensionEnabled);
  await assert.rejects(setExtensions(file,off,true));
  const dir=join(root,'Claude Extensions','demo'),settings=join(root,'Claude Extensions Settings');
  await mkdir(dir,{recursive:true});await mkdir(settings);
  await writeFile(join(dir,'manifest.json'),JSON.stringify({display_name:'测试',version:'1.0.0',server:{command:'private'}}));
  await writeFile(join(settings,'demo.json'),JSON.stringify({isEnabled:true,userConfig:{key:'private'},orgBlockedReason:'private'}));
  const status=await extensionInfo(root,file,profile);assert.deepEqual(status.list,[{name:'测试',version:'1.0.0',status:'策略限制'}]);assert(!JSON.stringify(status).includes('private'));
});
test('Extension actions never appear in external pages, untrusted contexts or a navigated window',async()=>{
  let url='https://example.org/',calls=0;const contents={getURL:()=>url,isDestroyed:()=>false,mainFrame:{executeJavaScript:async()=>calls++}};
  assert.equal(extensionMenu(contents),null);url='app://localhost/code';const item=extensionMenu(contents);url='https://example.org/';item.click();assert.equal(calls,0);
  await runInNewContext('('+desktopExtensions.toString()+')()',{location:{protocol:'https:',host:'localhost'}});
});

test('Native extension panel uses trusted user gestures and checks policy again before invoking Desktop',async()=>{
  const actions=[],buttons=new Map();let install=false,approved=false,restricted=false;
  const row={id:'sample',displayName:'Sample',manifest:{version:'1.0'},settings:{isEnabled:false,privateField:'not displayed'}};
  const bridge={isExtensionsEnabled:async()=>true,isLocalExtensionInstallAllowed:async()=>install,
    getInstalledExtensionsWithState:async()=>[{...row,settings:{...row.settings,orgBlockUnchecked:restricted}}],
    setExtensionSettings:async(id,settings)=>{assert.equal(settings.privateField,'not displayed');row.settings=settings;actions.push('toggle');},
    deleteExtension:async()=>actions.push('remove'),showInstallDxtDialog:async()=>actions.push('install')};
  const window={confirm:()=>approved,alert:()=>{}};window.top=window;
  const element=()=>({style:{},append(...nodes){for(const n of nodes)if(n.tag==='button')buttons.set(n.textContent,n);},
    addEventListener(){},replaceChildren(){buttons.clear();},showModal(){this.open=true;},close(){this.open=false;}});
  const document={body:element(),getElementById:()=>null,createElement:tag=>({...element(),tag})};
  await runInNewContext('('+desktopExtensions.toString()+')()',{window,document,location:{protocol:'app:',host:'localhost'},'claude.settings':{Extensions:bridge}});
  const click=label=>buttons.get(label).onclick({isTrusted:true});
  assert(buttons.get('安装本地扩展…').disabled);await click('启用');assert.deepEqual(actions,[]);
  approved=true;await buttons.get('启用').onclick({isTrusted:false});assert.deepEqual(actions,[]);
  await click('启用');assert(row.settings.isEnabled);await click('停用');assert(!row.settings.isEnabled);
  restricted=true;await click('卸载');assert.deepEqual(actions,['toggle','toggle']);
  restricted=false;await click('卸载');install=true;await click('刷新');
  assert(!buttons.get('安装本地扩展…').disabled);install=false;await click('安装本地扩展…');
  assert.deepEqual(actions,['toggle','toggle','remove']);install=true;await click('安装本地扩展…');
  assert.deepEqual(actions,['toggle','toggle','remove','install']);
});
