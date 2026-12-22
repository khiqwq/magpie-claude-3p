import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {magpieMicMain,magpieMicUI,wireComposerVoice,voicePreload,composerSlots} from '../lib/composer-voice.mjs';
import {magpieOfferedEffort,magpiePinEffort,effortMenu,wireEffortCatalog} from '../lib/effort-menu.mjs';
import {magpie3PModels} from '../lib/agent.mjs';

test('Composer voice stays inside the CommonJS wrapper for both main views and rejects ambiguous hooks',()=>{
  const old='view=cached??new electron.WebContentsView({webPreferences:make(a,b)});';
  const modern='view=new electron.WebContentsView({webPreferences:{...prefs,...own&&{focusOnNavigation:!1},draggableRegions:!0,sandbox:!0,contextIsolation:!0,nodeIntegration:!1}});';
  const site=ctor=>ctor+'let wc=view.webContents;if(ready(wc),tag(wc,kind.CLAUDE_AI_WEB,{}),true)return view;';
  const wrap=body=>`(function (exports, require, module, __filename, __dirname) {function magpie3PVoice(){}function makeView(){${body}}\n}).apply(this,arguments);`;
  for(const constructor of [old,modern]){
    const output=wireComposerVoice(wrap(site(constructor)),'defaults()');
    assert(output.includes('magpieMicMain(wc,()=>view?.webContents===wc&&defaults().voice,magpie3PVoice);if(ready(wc),'));
    assert(output.indexOf('function magpieMicMain(')<output.indexOf('function magpie3PVoice('));
    assert(output.endsWith('}).apply(this,arguments);'));
    assert.throws(()=>wireComposerVoice(output,'defaults()'));
  }
  const watched=modern.replace('...own&&{focusOnNavigation:!1}','focusOnNavigation:!1')+
    'let wc=view.webContents;ready(wc),tag(wc,kind.CLAUDE_AI_WEB,{persistWhile:life.persistWhile,keepRotatingWhile:life.keepRotatingWhile}),life.watch(wc),finish();';
  const output=wireComposerVoice(wrap(watched),'defaults()');
  assert(output.includes('magpieMicMain(wc,()=>view?.webContents===wc&&defaults().voice,magpie3PVoice);ready(wc),tag('));
  for(const body of [site(old)+site(modern),site(modern.replace('sandbox:!0','sandbox:!1')),site(modern).replace('CLAUDE_AI_WEB','OTHER'),
    watched+site(old),watched.replace('life.watch(wc)','other.watch(wc)'),watched.replace('contextIsolation:!0','contextIsolation:!1'),watched.replace('CLAUDE_AI_WEB','OTHER')]){
    assert.throws(()=>wireComposerVoice(wrap(body),'defaults()'),/唯一/);
  }
  const preload='const c=require("electron");if(!process.isMainFrame)noop();else connectPageToApp()';
  assert.throws(()=>voicePreload(preload+preload));
  assert.throws(()=>voicePreload(voicePreload(preload)));
});

test('Chat and both Code layouts receive exactly one adjacent slot even when aliases change',()=>{
  for(const modern of [false,true]){
    const jsx=modern?'It':'tT',input='"data-testid":"chat-input"';
    const chat=`import{gl,An,key}from"fixture";const field={${input}},send={"data-testid":"chat-input-send"},root={"data-cds":"ChatComposer",hubControlsInCard:true,hubDictationActions:open};`+
      (modern?'gl(Panel,{...n,placement:p,disabled:d,rows:r,roomy:s,busy:b.busy,keepsSend:b.keepsSend,onSubmit:f,start:a,end:h,send:u,idle:w,chin:g},p)':'tT(Panel,{gap:g,leading:a,trailing:h,send:u,idle:w})');
    const code=`var ${jsx}=gl,OD=An,group=1;const input={"data-testid":"code-prompt-input",className:"epitaxy-prompt"},send={"data-testid":"code-prompt-send"},cell={"data-testid":"code-prompt-send-cell"},card={"data-testid":"code-prompt-trailing-controls",className:"group/card-trailing flex items-center gap-2",children:iU(q0,OD(e,i,a))};jsx("div","flex items-center gap-xs",iU(q0,OD(ct,$e)))`;
    const entries=new Map([['assets/v1/chat.js',{bytes:chat}],['assets/v1/code.js',{bytes:code}]]);
    const view={entries,read:name=>entries.get(name).bytes},files=new Map();
    const paths=composerSlots(view,files);
    assert(files.get(paths.chat).includes(`An(h,magpieMicSlot(${modern?'gl':'tT'},"chat")),send:u`));
    for(const args of [`e,magpieMicSlot(${jsx},"code"),i,a`,`ct,magpieMicSlot(${jsx},"code"),$e`])assert(files.get(paths.code).includes(`OD(${args})`));
    assert.throws(()=>composerSlots(view,files));
    entries.get(paths.code).bytes+=code;assert.throws(()=>composerSlots(view,new Map()),/唯一/);
    entries.get(paths.chat).bytes+=chat;assert.throws(()=>composerSlots(view,new Map()),/唯一/);
  }
});

test('Waveform chat and memoized Code cards keep the native send cell and reject mismatched imports',()=>{
  const chat='import{gl,An,key}from"./shared-19-fixture.js";const field={"data-testid":"chat-input","data-cds":"ChatComposer",hubControlsInCard:true},selector=\'[data-testid="chat-input-send"]\';'+
    'c9(Panel,{...n,placement:p,disabled:d,rows:r,roomy:s,busy:b.busy,waveform:w,keepsSend:b.keepsSend,onSubmit:f,start:a,end:h,send:u,idle:y,chin:g},p)';
  const code='var It=gl,OD=An,group=1;const field={"data-testid":"code-prompt-input",className:"epitaxy-prompt"},send={"data-testid":"code-prompt-send"},cell={"data-testid":"code-prompt-send-cell"},o=G2($,128,iU(q0,OD(t,a,j?null:dt)));'+
    'return N2($,129,e,o,0)||($[131]=It("div",{ref:it,"data-testid":"code-prompt-trailing-controls","data-card-trailing":"","data-mic-is-stop":e,className:"group/card-trailing flex items-center gap-2",children:o}));fx("div","flex items-center gap-xs",iU(q0,OD(dt,nt)))';
  const entries=new Map([['assets/v1/chat.js',{bytes:chat}],['assets/v1/code.js',{bytes:code}],['assets/v1/shared-19-fixture.js',{bytes:'{"data-testid":"chat-input-send"}'}]]);
  const view={entries,read:name=>entries.get(name).bytes},files=new Map();
  const paths=composerSlots(view,files);
  assert(files.get(paths.chat).includes('end:An(h,magpieMicSlot(c9,"chat")),send:u'));
  assert(files.get(paths.code).includes('OD(t,magpieMicSlot(It,"code"),a,j?null:dt)'));
  assert(files.get(paths.code).includes('OD(dt,magpieMicSlot(It,"code"),nt)'));
  entries.get(paths.code).bytes=code.replace('children:o','children:other');assert.throws(()=>composerSlots(view,new Map()),/卡片/);
  entries.get(paths.code).bytes=code;entries.get(paths.chat).bytes=chat.replace('shared-19-fixture','shared-19-unknown');
  assert.throws(()=>composerSlots(view,new Map()),/Chat/);
});

function host(){
  const output=[],children=[],voice={},channel='mp:composer-dictation';
  const frame={send:(key,...args)=>{assert.equal(key,channel);output.push(args);}};
  const contents=Object.assign(new EventEmitter(),{ipc:new EventEmitter(),mainFrame:frame,focusedFrame:frame,
    isDestroyed:()=>false,isFocused:()=>true,getURL:()=>'app://localhost/code'});
  const require=id=>{
    if(id==='node:path')return {join:(...items)=>items.join('/')};
    assert.equal(id,'node:child_process');
    return {execFile(path,args,options,complete){
      const child={path,args,options,complete,stdin:new EventEmitter(),stdout:new EventEmitter(),kill(){child.killed=true;}};
      child.stdin.end=s=>{child.sent=s;child.stdin.writableEnded=true;};children.push(child);return child;
    }};
  };
  const inject=runInNewContext('('+magpieMicMain.toString()+')',{process:{resourcesPath:'/app/resources'},require});
  let allow=true;inject(contents,()=>allow,voice);
  const request=(cmd,overrides={})=>contents.ipc.emit(channel,{sender:contents,senderFrame:frame,...overrides},cmd,1);
  return {contents,frame,output,children,voice,request,block:()=>allow=false};
}

test('One click starts one bounded local helper, second click stops, only the original view gets the draft',()=>{
  const {request,children,output,voice}=host();request('query');assert.equal(children.length,0);
  request('start');assert.equal(children.length,1);const child=children[0];
  assert.equal(child.args.join(),'inline');assert.equal(child.path,'/app/resources/../Magpie-Voice.exe');
  assert(!child.options.shell&&child.options.timeout<75000);assert.equal(voice.active,child);
  child.stdout.emit('data','ready\n');assert.equal(output.at(-1)[0],'listening');
  request('stop');assert.equal(child.sent,'stop\n');child.complete(null,'ready\n今天天气很好');
  assert.deepEqual(output.at(-1),['result','今天天气很好',1]);assert.equal(voice.active,null);
});
test('Helper failures report a bounded reason, not native messages or partial drafts',()=>{
  for(const [code,reason] of [[3,'recognizer'],[5,'microphone'],[6,'timeout'],[7,'limit'],['ENOENT','helper'],[1,'error']]){
    const t=host();t.request('start');const child=t.children[0];
    child.complete({code,message:'sensitive'},'ready\npartial');
    assert.deepEqual(t.output.at(-1),[reason,undefined,1]);assert.equal(t.voice.active,null);
  }
});

// Exercise only our isolated preload with a fake DOM and transport. The trusted
// event flag is supplied by this test double, not by an in-page start API.
function composer(kind='code'){
  const sent=[],inserted=[],listeners=new Map();
  class Element extends EventTarget {
    dataset={};style={};isConnected=true;
    setAttribute(k,v){this[k]=v;}
    append(child){child.parentElement=this;this.child=child;}
    remove(){this.isConnected=false;}
    matches(s){return s==='span[data-mp-mic]';}
    closest(s){return s==='.epitaxy-prompt'||s.startsWith('[data-cds=')?root:s==='[data-session-id]'?root:s.includes('[data-read-only]')&&this.readOnly?this:null;}
    getClientRects(){return [1];}
    getBoundingClientRect(){return {right:50,top:100};}
    querySelector(){return this.child.child;}
    focus(){document.activeElement=this;}
    setSelectionRange(from,to){this.selection=[from,to];}
    contains(node){return node===this;}
    addEventListener(type,fn,opts){if(this.dataset.testid==='mp-local-dictation')listeners.set(type,fn);else super.addEventListener(type,fn,opts);}
  }
  const root=new Element(),slot=new Element(),field=new Element(),wrapper=new Element();
  root.dataset.sessionId='session';slot.dataset.mpMic=kind;
  const selection={rangeCount:1,anchorNode:field,focusNode:field};
  const window=new EventTarget();window.top=window;
  const document=Object.assign(new EventTarget(),{body:new Element(),activeElement:field,documentElement:{lang:'zh-Hans'},
    createElement:()=>new Element(),createElementNS:()=>new Element(),querySelectorAll:()=>[slot],hasFocus:()=>true,
    getSelection:()=>selection,execCommand:(...args)=>{inserted.push(args);return true;}});
  field.isContentEditable=true;wrapper.querySelectorAll=()=>[field];root.querySelectorAll=()=>[kind==='code'?wrapper:field];
  const ui=runInNewContext('('+magpieMicUI.toString()+')',{window,document,Element,AbortController,location:{href:'app://localhost/code'},
    localStorage:{getItem:()=>null},innerWidth:800,innerHeight:600,setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){}});
  let receive;
  ui({on:(_,fn)=>receive=fn,send:(_,cmd,id)=>sent.push([cmd,id])});
  const reply=(state,text,id=1)=>receive(null,state,text,id);reply('available');
  const press=(type='click',isTrusted=true)=>{
    let prevented=false;listeners.get(type)({button:0,isTrusted,preventDefault(){prevented=true;},stopPropagation(){}});return prevented;
  };
  return {field,root,document,selection,press,reply,sent,inserted};
}

test('Pressing the microphone preserves editor focus, stops once and inserts only into the validated draft',()=>{
  for(const kind of ['chat','code']){
    const t=composer(kind);
    t.press('click',false);assert.equal(t.sent.length,0);
    t.press();t.reply('listening');assert(t.press('pointerdown'));assert(t.press('mousedown'));
    t.press();t.press();assert.deepEqual(t.sent,[['start',1],['stop',1]]);
    t.reply('result',' draft ');t.reply('result','late');
    assert.deepEqual(t.inserted,[['insertText',false,'draft']]);
    t.press();t.reply('microphone',undefined,2);assert.match(t.document.body.child.textContent,/默认麦克风/);
  }
});

test('Stale selections, disabled editors, changed sessions and focus loss discard late results',()=>{
  for(const mode of ['blur','input','compositionstart','selection','session','editor','ambiguous','readonly']){
    const t=composer();
    if(mode==='readonly')t.field.readOnly=true;
    if(mode==='ambiguous')t.root.querySelectorAll=()=>[t.field,t.field];
    t.press();
    if(mode==='selection')t.selection.anchorNode=t.root;
    if(mode==='session')t.root.dataset.sessionId='elsewhere';
    if(mode==='editor')t.document.activeElement=t.root;
    if(['blur','compositionstart','input'].includes(mode)){
      t.field.dispatchEvent(new Event(mode));assert.deepEqual(t.sent.at(-1),['cancel',1]);
    }
    if(['ambiguous','readonly'].includes(mode))assert.equal(t.sent.length,0);
    t.reply('result','stale');assert.deepEqual(t.inserted,[],mode);
  }
});

test('No start outside the current trusted window or for disabled devices, no page-specified commands',()=>{
  for(const mode of ['policy','focus','iframe','sender','remote','subdomain','arbitrary','competing']){
    const {contents,request,children,voice,block}=host();
    if(mode==='policy')block();if(mode==='focus')contents.isFocused=()=>false;
    if(mode==='remote')contents.getURL=()=>'https://localhost/';if(mode==='subdomain')contents.getURL=()=>'app://localhost.example';
    if(mode==='competing')voice.active={};
    request(mode==='arbitrary'?{file:'helper',args:['inline']}:'start',mode==='iframe'?{senderFrame:{}}:mode==='sender'?{sender:{}}:{});
    assert.equal(children.length,0,mode);
  }
});
test('Cancel, lost focus, navigation, a late reply or helper errors never insert a transcript',()=>{
  for(const mode of ['cancel','blur','destroyed','render-process-gone','did-start-navigation','policy','error','length','wrong-frame','malformed']){
    const t=host();t.request('start');const child=t.children[0];
    if(mode==='cancel')t.request('cancel');else if(mode==='policy')t.block();else if(mode==='wrong-frame')t.contents.focusedFrame={};
    else t.contents.emit(mode==='error'?'helper-error':mode,{isMainFrame:true});
    if(['cancel','blur','destroyed','render-process-gone','did-start-navigation'].includes(mode))assert(child.killed,mode);
    if(mode==='cancel')t.request('start');
    child.complete(mode==='error'?Error('no microphone'):null,mode==='malformed'?'partial':'ready\n'+(mode==='length'?'x'.repeat(4001):'stale'));
    assert(!t.output.some(([kind])=>kind==='result'),mode);
    if(mode==='cancel')assert.equal(t.voice.active,t.children[1]);
  }
});
test('Menu intersects native levels with the gateway catalogue, including sparse and 1M aliases',()=>{
  const localGateway='http://127.0.0.1:15555',catalog=[{id:'fixture',name:'example',long:true,reasoning:true,efforts:['low','high','max']}];
  const {inferenceModels:[{name}]}=magpie3PModels({inferenceProvider:'gateway',inferenceGatewayBaseUrl:localGateway},{localGateway,catalog});
  const original={effort_options:['low','medium','high','xhigh'].map(id=>({id}))};
  const filtered=magpieOfferedEffort('code',name+'[1m]',original,magpie3PModels.levels);
  assert.deepEqual(filtered.effort_options.map(o=>o.id),['low','high']);assert.equal(original.effort_options.length,4);
  assert.equal(magpieOfferedEffort('code','unrelated',original,magpie3PModels.levels),original);
  assert.equal(magpieOfferedEffort('chat',name,original,magpie3PModels.levels),original);
  assert.equal(magpieOfferedEffort('code',name,original,new Map([[name,[]]])),undefined);
});
test('Pin only a switchable Magpie Code submenu, never an inline, separate or managed picker',()=>{
  const model={id:'mythos-magpie-1234567890[1m]',thinking:{effort_options:['low','high','max'].map(id=>({id}))}};
  const config={mpCodeEffort:true};
  assert(magpiePinEffort(config,model));
  assert(!magpiePinEffort({...config,thinkingStyle:'inline'},model));
  assert(!magpiePinEffort({...config,effortPreset:{}},model));
  assert(!magpiePinEffort({...config,thinkingStyle:'separate'},model));
  assert(!magpiePinEffort({},model));
  for(const extra of [{disabled:true},{id:'other'},{thinking:undefined},{thinking:{effort_options:[{id:'low'},{id:'high',disabled:true}]}}]){
    assert(!magpiePinEffort(config,{...model,...extra}));
  }
});
test('Keep the new preset-aware effort group in the footer only for the selected model',()=>{
  const gate='(ie?.models.filter(e=>e.section==="main"||e.section==="overflow"&&!J).length??0)>25';
  const host='import{Lj,pm,t6,zu}from"./shared-19-fixture.js";const entry={"data-testid":"epitaxy-cds-model-selector",onEffortPicked:pick,effortLocked:w=!1,showEffortSection:g,disabled:c,contextModel:l};render({disabled:c,shapedCatalog:items,config:cfg,effortSliderOverlay:overlay});'+
    `function check(ie,J){return ${gate}}`;
  const popup=`/* "data-effort-id" pt("Popup") pt("Effort") beforeSearch:t,footer:i oq(Mr.Provider, c9 as M2,VC as Cn, levels:c,level:l,modes:u,model:d,size:f An("effort",t,o?.thinkingStyle!=="inline") */
    var Of=ED(null),_O=ED(!1),Mr=ED("");function ro(e){}
    function render(){return M2(fH,{..._,ref:t,searchLabel:p,beforeSearch:i||void 0,children:f})}
    function plain(){return M2(fe,{..._,...s&&{"data-cds-model-selector-digits":""},ref:t,header:i,children:oq(_O.Provider,s,m)})}
    function Pp(e){let $=J9(48),s=e.config,d=e.model,D=s?.effortPreset,j=e.group,A,x,i,T,C,p,n,h,O,g,M;return J5($,27,s?.settingsStyle,g,j,A,x,i,T,C,p,n,D,h,O)?(D?.renderEntry({effortRows:T?O:A,inline:T,requested:!!x})??j):null}
    function other(){return An(gl(Fa,{}),item)}`;
  const entries=new Map([['assets/v1/host.js',{bytes:host}],['assets/v1/shared-19-fixture.js',{bytes:popup}]]);
  const view={entries,read:name=>entries.get(name).bytes},files=new Map();
  const paths=effortMenu(view,files);assert(files.get(paths.code).includes('mpCodeEffort:!!g&&!w&&!c'));
  const check=runInNewContext(files.get(paths.code).slice(files.get(paths.code).indexOf('function check('))+'\ncheck');
  for(const size of [6,25,26,69]){
    const models=Array.from({length:size},(_,i)=>({id:'mythos-magpie-'+String(i).padStart(10,'0'),section:'main'}));
    assert.equal(check({models},false),size>25);
  }
  const model={},part={model,footer:false};
  const render=runInNewContext(files.get(paths.popup)+'\nPp',{ED:()=>({}),_T:()=>part,J9:()=>[],J5:()=>true,
    Cn:(_type,rows)=>rows,hx:{},An:(...nodes)=>nodes,gl:()=>'-',Fa:{}});
  assert.equal(render({model,group:'effort'}),null);
  part.footer=true;assert.deepEqual(render({model,group:'effort'}),['-','effort']);
  assert.equal(render({model:{},group:'unrelated'}),'unrelated');
  entries.get(paths.popup).bytes=popup.replace('VC as Cn,','VC as Other,');
  assert.throws(()=>effortMenu(view,new Map()),/预设/);
});

test('Unknown app layouts and malformed preloads stop rather than guess',()=>{
  for(const patch of [composerSlots,effortMenu])assert.throws(()=>patch({entries:new Map()},new Map()));
  assert.throws(()=>wireEffortCatalog(''));assert.throws(()=>voicePreload(''));
});
