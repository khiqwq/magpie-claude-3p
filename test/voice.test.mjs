import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildVoice,magpie3PVoice,magpieVoiceGate} from '../lib/voice.mjs';
import {magpieVoiceWords,magpieVoiceIndex,magpieVoiceRow,voiceSettings} from '../lib/voice-settings.mjs';

test('Windows inline stop drains synthetic speech; closing stdin or sending another command discards it',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-voice-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await buildVoice(dir);
  // Both modes explicitly select an in-memory wave, never the default input.
  // Compare only status and framing so assertion output cannot include a draft.
  const probe=command=>new Promise(resolve=>{
    const mode=command===undefined?'--inline-self-test':'--inline-stop-self-test';
    const child=execFile(join(dir,'Magpie-Voice.exe'),[mode],{cwd:dir,encoding:'utf8',windowsHide:true,shell:false,timeout:15000},(err,out,stderr)=>{
      resolve({code:err?err.code:0,ready:out.startsWith('ready\n'),draft:!!out.slice(6).trim(),quiet:stderr===''});
    });
    child.stdin.on('error',()=>{});
    if(command!==undefined)child.stdout.once('data',()=>child.stdin.end(command));
  });
  const wave=await probe();
  if(wave.code===3){t.skip('No Windows speech recognizer available');return;}
  assert.deepEqual(wave,{code:0,ready:true,draft:true,quiet:true});
  assert.deepEqual(await probe('stop\n'),wave);
  for(const invalid of ['', 'cancel\n'])assert.deepEqual(await probe(invalid),{code:1,ready:true,draft:false,quiet:true});
});

test('Voice settings bind the switch with or without a ref and respect the listed desktop section',()=>{
  for(const mapped of [false,true]){
    const panel=`import{__ as effect}from"./vendor-frame-fixture.js";const title="Desktop app version",dict=quickEntryDictation;
      const version=jsx(Version,{}),other=jsx(Other,{});section({id:"general-desktop",title:title,children:join(version,other)});
      jsx(Row,{label:title,control:tag("span","text-body text-primary tabular-nums",value)});
      jsx(Switch,{"aria-labelledby":ids.labelId,"aria-describedby":ids.descriptionId,${mapped?'ref:ref,':''}checked:value,onCheckedChange:change});
      const {0:a,1:b}=state(cond?null:value),{0:c,1:d}=state(),i=intl(),p=platform(),w=p?.platform==="${mapped?'darwin':'win32'}";flag("cowork_chrome_automode_default_main");`;
    const index='/* as SearchIndexSource} "Desktop app version" searchPhrases: */'+(mapped?
      `function search(i,o){let{listed:list,features:f,trimmed:t,notificationRows:r}=o,fmt=x=>typeof x=="string"?lookup({id:x,intl:i}).trim():i.formatMessage(x),rows=new Map,extra=[];
       if(!list.has("desktop"))return [];return[...rows.values(),...extra]}
       function options(){return{listed:new Set(g.flatMap(fn)),raven:a,hybrid:b,desktop:c,local:d,features:e}}`:
      `function search({intl:i,...o}){let rows=[],fmt=x=>i.formatMessage(x);if(o.desktopOnly&&!o.isClaudeApp)rows.push({section:"fallback"});return rows}`);
    const entries=new Map([['assets/v1/panel.js',{bytes:panel}],['assets/v1/index.js',{bytes:index}]]);
    const view={entries,read:name=>entries.get(name).bytes},files=new Map();
    const paths=voiceSettings(view,files);
    assert(files.get(paths.panel).includes('magpieVoiceRow(jsx,Row,Switch,state,intl,flag,effect)'));
    const search=runInNewContext(files.get(paths.search)+'\nsearch');
    const intl={locale:'zh-Hans'},lookup=(desktop,listed=true)=>mapped?search(intl,{desktop,listed:new Set(listed?['desktop']:[])}):search({intl,isClaudeApp:desktop});
    assert.equal(lookup(true)[0].label,'本机语音');assert.equal(lookup(false).length,0);
    if(mapped)assert.equal(lookup(true,false).length,0);
    assert.throws(()=>voiceSettings(view,files));
    entries.get(paths.search).bytes+=index;
    assert.throws(()=>voiceSettings(view,new Map()),/唯一/);
  }
});

function fixture(platform='win32'){
  const frame={executeJavaScript:async()=>true}, contents=new EventEmitter(), windows=[], children=[], inserted=[];
  let url='app://localhost/code';
  Object.assign(contents,{mainFrame:frame,focusedFrame:frame,isDestroyed:()=>false,getURL:()=>url,insertText:async text=>inserted.push(text)});
  const win={isDestroyed:()=>false,isFocused:()=>true};
  const electron={dialog:{showMessageBox:async(_,msg)=>windows.push(msg)}};
  const params={isEditable:true,formControlType:'none',frame,selectionText:'Read me',editFlags:{canCopy:true}};
  const require=id=>{
    if(id==='node:path')return {join:(...a)=>a.join('/')};
    assert.equal(id,'node:child_process');
    return {execFile(path,args,opts,cb){
      const proc=new EventEmitter();Object.assign(proc,{path,args,opts,cb,stdin:new EventEmitter(),kill(){proc.killed=true;}});
      proc.stdin.end=t=>{proc.data=t;};children.push(proc);return proc;
    }};
  };
  const menu=runInNewContext('('+magpie3PVoice.toString()+')',{require,process:{platform,resourcesPath:'/fixture/resources'}});
  return {list:(changes={})=>menu(electron,{...params,...changes},contents,win),windows,children,inserted,contents,win,navigate:v=>url=v};
}

test('Local voice menu is inert until clicked; no browser, password, child frame or remote contents',()=>{
  const t=fixture();assert.equal(t.list().length,2);
  for(const changes of [{frame:{}},{formControlType:'input-password'},{frameURL:'https://example.invalid/'},{selectionText:'',isEditable:false},{isEditable:false,editFlags:{canCopy:false}}])assert.equal(t.list(changes).length,0);
  for(const url of ['app://localhost.evil/','https://example.invalid/','file:///test']){t.navigate(url);assert.equal(t.list().length,0);}
  assert.equal(t.children.length,0);
});
test('Local voice search and the real menu preference stay in sync, without microphone or IPC',async()=>{
  for(const [locale,word] of [['zh-Hans','本机语音'],['zh-Hant','本機語音'],['en-US','Local voice']]){
    const [entry]=magpieVoiceIndex({locale},true);
    assert.equal(entry.section,'desktop');assert.equal(entry.label,word);
    assert.equal(entry.label,magpieVoiceWords(locale).title);
    for(const term of ['语音','聽寫','朗读','voice'])assert(entry.searchPhrases.includes(term));
  }
  assert.deepEqual(magpieVoiceIndex({locale:'zh-Hans'},false),[]);
  const prefs=new Map(),localStorage={getItem:k=>prefs.get(k)??null,setItem:(k,v)=>prefs.set(k,v)};
  const row=runInNewContext('('+magpieVoiceRow.toString()+')',{localStorage,magpieVoiceWords});
  const control=(allow=true)=>row((_,p)=>p,'Row','Switch',val=>[typeof val==='function'?val():val,()=>{}],()=>({locale:'zh-Hans'}),()=>allow,()=>{}).control({});
  const t=fixture(),frame=t.contents.mainFrame;
  frame.executeJavaScript=async script=>runInNewContext(script,{localStorage});
  const menu=()=>new Promise(resolve=>{assert(magpieVoiceGate({isEditable:true,frame},t.contents,enabled=>{resolve(enabled?t.list():[]);return true;},()=>assert.fail('unexpected close')));});
  assert(control().checked);assert.equal((await menu()).length,2);assert.equal(prefs.size,0);
  control().onCheckedChange(false);assert(!control().checked);assert.deepEqual(await menu(),[]);
  assert(control(false).disabled);control(false).onCheckedChange(true);assert.deepEqual(await menu(),[]);
  control().onCheckedChange(true);assert.equal((await menu()).length,2);assert.equal(prefs.size,1);
  localStorage.getItem=()=>{throw Error('storage denied');};assert(control().disabled);assert.deepEqual(await menu(),[]);
  assert.equal(t.children.length,0);
});
test('Only a current local right click can open voice; blocked reads fall back to the regular menu',async()=>{
  const {contents,navigate}=fixture(),frame=contents.mainFrame,awaiting=[],opened=[];let closed=0;
  frame.executeJavaScript=()=>new Promise(resolve=>awaiting.push(resolve));
  const start=(extra={})=>magpieVoiceGate({isEditable:true,...extra},contents,flag=>{opened.push(flag);return true;},()=>closed++);
  assert(!start({frame:{}}));assert(!start({formControlType:'input-password'}));assert(!start({isEditable:false}));
  assert(start());assert(start());awaiting[0](true);awaiting[1]('not boolean');await Promise.resolve();
  assert.deepEqual(opened,[false]);assert.equal(closed,1);
  assert(start());navigate('https://example.org/');awaiting[2](true);await Promise.resolve();
  assert.equal(closed,2);assert(!start());assert.deepEqual(opened,[false]);
});
test('Speak via stdin only, supports explicit stop and never inserts; macOS uses native roles',async()=>{
  const t=fixture(),text='not a command; ${x}';t.list({selectionText:text})[1].click();
  const [p]=t.children;assert.equal(p.data,text);assert.equal(p.args.join(), 'speak');assert.equal(p.opts.shell,false);
  t.list().at(-1).click();assert(p.killed);await p.cb(null,'not a draft');assert.deepEqual(t.inserted,[]);
  const mac=fixture('darwin');assert.equal(mac.list()[1].role,'startSpeaking');assert.equal(mac.list()[2].role,'stopSpeaking');
});
test('Only an approved transcript inserts text; cancel, navigation, error, and focus changes never submit',async()=>{
  for(const kind of ['approved','cancel','navigation','error','focus']){
    const t=fixture();await t.list()[0].click();const [p]=t.children;
    assert.equal(p.args.join(),'dictate');assert.equal(p.data,'');
    if(kind==='navigation')t.contents.emit('did-start-navigation');
    if(kind==='focus')t.contents.focusedFrame={};
    await p.cb(kind==='error'?Error():null,kind==='cancel'?'':'  测试  ');
    assert.deepEqual(t.inserted,kind==='approved'?['测试']:[]);
    if(kind==='navigation')assert(p.killed);
  }
});
