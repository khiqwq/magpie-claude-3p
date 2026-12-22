// Build-time only. The platform adapter verifies the signed source, while this
// module verifies the actual interfaces instead of pinning every app release.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Script} from 'node:vm';
import {archiveView,emitArchive,integrity,once,sha} from './edition.mjs';
import {magpie3PModels} from './agent.mjs';
import {magpie3PVoice,magpieVoiceGate} from './voice.mjs';
import {wireComposerVoice,voicePreload} from './composer-voice.mjs';
import {wireEffortCatalog} from './effort-menu.mjs';
import {wireWindowCatalog,codeWindowModule} from './context-window.mjs';
import {desktopExtensions,extensionMenu} from './extensions.mjs';
import {windowsCaptureModule} from './window-capture.mjs';

export const toolsVersion='local-tools-v2';

// Included in the local build. The switch is deliberately not an OS grant.
function magpie3PDefaults(state){
  const profile=state?.staticTier;
  if(magpie3PDefaults.enabled===undefined){
    try{
      const fs=require('node:fs');
      const offset=process.platform==='darwin'?'../../../..':'../..';
      const file=require('node:path').resolve(process.resourcesPath,offset,'.mp-desktop-tools.json');
      const stat=fs.lstatSync(file);
      magpie3PDefaults.enabled=stat.isFile()&&stat.nlink===1&&stat.size<=100&&JSON.parse(fs.readFileSync(file,'utf8')).enabled===true;
    }catch(e){magpie3PDefaults.enabled=e.code==='ENOENT';}
  }
  const local=!!profile&&state.source?.type==='local'&&!state.source.remote&&!state.source.managedUnusable&&
    state.managedKeys?.length===0&&state.managedOverlay===undefined&&!state.managedConfigUnreadable&&
    state.managedTierErrors?.length===0&&!state.pointerInDoubt&&!state.awaitingFirstServedBody&&
    !state.sessionHost&&!profile.bootstrapUrl&&!profile.inferenceBootstrapUrl&&!profile.selfHostedUrl;
  return {
    local,
    disabled:local&&!magpie3PDefaults.enabled,
    voice:local&&profile.voiceModeEnabled!==false&&profile.dictationEnabled!==false&&
      !state.pendingServed?.has?.('dictationEnabled')&&!state.pendingServed?.has?.('voiceModeEnabled'),
    extensions:local&&profile.isDesktopExtensionEnabled===true,
    browser:local&&magpie3PDefaults.enabled&&!Object.hasOwn(profile,'builtinBrowserEnabled')&&
      state.tierOf?.has?.('builtinBrowserEnabled')===false&&state.stoodIn?.has?.('builtinBrowserEnabled')===false,
    computer:local&&magpie3PDefaults.enabled&&(profile.computerUseEnabled===undefined||profile.computerUseEnabled===true)&&
      !state.pendingServed?.has?.('computerUseEnabled')
  };
}

const computerConfig={
  enabled:true,batchOnly:false,teachModeEnabled:true,clipboardPasteMultiline:true,
  coordinateMode:'pixels',dispatchCuGrantTtlMs:1800000,hideBeforeAction:true,
  mouseAnimation:true,pixelValidation:false,screenshotFilter:true
};

function unique(text,pattern,part){
  const all=[...text.matchAll(pattern)];
  assert.equal(all.length,1,`不支持的 3P 接口：${part} 缺失或不唯一`);
  return all[0];
}

// Keep both the host's local-only branch and its validator. A policy, a
// bootstrap/remote profile or a hybrid pointer never consumes the Agent file.
function withModels(text){
  const [,load]=unique(text,/let c=a\|\|o\?\{\}:([\w$]+)\(\),l=a\?e:void 0,u=/g,'本机配置来源');
  const signature=`function ${load}(){let e=`;
  const at=text.indexOf(signature);
  const [validate,fn]=unique(text,/return ([\w$]+)\(n,\{allowedKeys:[\w$]+\([\w$]+\),platform:[\w$]+,onInvalid:[\w$]+\("local"\),onFailClosed:e=>[\w$]+\.local\.add\(e\),sealedValues:"keep"\}\)\}/g,'本机模型校验器');
  const loader=text.slice(at,text.indexOf(validate));
  assert(at>=0&&loader.length<1600&&loader.includes('(e?.hybridPointer)')&&loader.includes('t?')&&loader.includes('Object.keys(n)'), '不支持的本机配置读取器');
  const gate=unique(text,/let f=a\?"managed":Object\.keys\(c\)\.length>0\?"local":"none",p=\{type:f,remote:([\w$]+)!==void 0&&f!=="none"/g,'远程策略');
  const managed=unique(text,/managedConfigUnreadable:([\w$]+),managedPlists:[\w$]+,machinePlistTier:[\w$]+,managedTier:s,managedTierReports:t,managedTierErrors:([\w$]+)\.filter/g,'设备管理');
  text=once(text,signature,`function ${load}(magpieLocal=false){let e=`);
  // Also invalidate the previous catalogue when a new profile skips the local loader.
  text=once(text,`let c=a||o?{}:${load}(),l=`,
    `magpie3PModels.windows=undefined;let c=a||o?{}:${load}(!n.length&&!i.length&&${gate[1]}===void 0&&!${managed[1]}&&!${managed[2]}.some(x=>x.tier==="managed")),l=`);
  return once(text,validate,`return ${fn}(magpieLocal&&!t?magpie3PModels(n):n,`+validate.slice(validate.indexOf('{allowedKeys:')));
}

export function desktopDefaults(source){
  assert(typeof source==='string'&&!/magpie3P(?:Defaults|Models)/.test(source),'不支持重复适配主进程');
  const [browser,read,pending]=unique(source,/builtinBrowserEnabled\(\)\{return ([\w$]+)\(\)\.builtinBrowser\.enabled&&!([\w$]+)\("builtinBrowserEnabled"\)\}/g,'内置浏览器');
  const [,test,state]=unique(source,/function ([\w$]+)\(e\)\{return ([\w$]+)\(\)\.pendingServed\.has\(e\)\}/g,'策略判定');
  assert.equal(test,pending,'浏览器策略函数不一致');
  const [main,base]=unique(source,/hardcodedMainGrowthBookFeatures\(\)\{return ([\w$]+\(\{builtinBrowserEnabled:this\.builtinBrowserEnabled\(\),iosSimulatorEnabled:[\w$]+\(\),selfHostedSessions:[\w$]+\([\w$]*\)\}\))\}/g,'主进程功能表');
  const [,wrap]=unique(source,/function ([\w$]+)\(e\)\{return\{value:e,on:!!e,off:!e,source:"force",experiment:null,experimentResult:null\}\}/g,'功能表条目');
  const [web]=unique(source,/function [\w$]+\(e\)\{let t=[\w$]+\(e\),n=\{\};for\(let\[r,i\]of Object\.entries\([\w$]+\)\)n\[r\]=\{defaultValue:[\w$]+\(r,i,e,t\)\?\?null\};return n\}/g,'界面功能表');
  assert(source.includes(browser+main+'growthBookRemoteAllowedKeys()')&&source.includes('withholdsSessionText(){return!0}'+browser),'不支持的 3P 配置提供器');
  for(const key of ['4293378213','36693946','40173473','1291166712','computerUseRollout','computerUseLocal','computerUseCodeTab','chicagoEnabled','managedOverlay','pointerInDoubt','awaitingFirstServedBody','staticTier','stoodIn','tierOf','pendingServed']){
    assert(source.includes(key),'不支持的桌面能力或策略字段：'+key);
  }
  unique(source,/4112513247:\{rule:"when",condition:"builtinBrowserEnabled",value:!0\}/g,'浏览器界面策略');
  const defaults=`magpie3PDefaults(${state}())`;
  let text=wireWindowCatalog(wireEffortCatalog(withModels(source)),defaults);
  text=once(text,browser,`builtinBrowserEnabled(){const local=${defaults};return !local.disabled&&(${read}().builtinBrowser.enabled||local.browser)&&!${pending}("builtinBrowserEnabled")}`);
  const flags=`4293378213:${wrap}(!0),36693946:${wrap}(!0),40173473:${wrap}(!0),1291166712:${wrap}(${JSON.stringify(computerConfig)})`;
  text=once(text,main,`hardcodedMainGrowthBookFeatures(){const base=${base};return ${defaults}.computer?{...base,${flags}}:base}`);
  // This new key describes only our local controls. It is not the hosted voice
  // feature. Derive its numeric lookup using the renderer's string convention.
  let voiceKey=0;
  for(const ch of 'magpie_3p_local_voice')voiceKey=(voiceKey*31+ch.charCodeAt(0))>>>0;
  assert(!source.includes(voiceKey+':'),'本机语音标识冲突');
  const patch=web.replace('n={};',()=>`local=${defaults},n=local.computer?{745998442:{defaultValue:!0},709117870:{defaultValue:!0}}:{};if(local.voice)n[${voiceKey}]={defaultValue:!0};`);
  text=once(text,web,`${magpie3PModels.toString()}\n${magpie3PDefaults.toString()}\n${patch}`);
  // Extend the native menu, not the web page. Validate both its event source
  // and the insertion point together so a reused menu can't inherit these actions.
  const [menu,host]=unique(text,/let a=new ([\w$]+)\.Menu,o=i\?\.hostWindow\?\?\1\.BrowserWindow\.fromWebContents\(n\),s=!1,c=\(\)=>\{s&&=\(a\.append\(new \1\.MenuItem\(\{type:"separator"\}\)\),!1\)\};if\(t\.dictionarySuggestions/g,'原生右键菜单');
  const [end]=unique(text,/role:"selectAll"\}\)\),s=!0\);(?=let v=.{0,35}artifactAppContextMenuItems\?\.\(t,n\))/g,'右键菜单位置');
  const handler=text.slice(text.indexOf(menu),text.indexOf(end));
  assert(handler.length<10000&&handler.includes('let{editFlags:p}=t')&&handler.includes('t.isEditable'),'不支持的输入框菜单');
  const [signature,open]=unique(text,/var ([\w$]+)=\(e,t,n,r,i\)=>\{(?=let a=new [\w$]+\.Menu,o=i\?\.hostWindow)/g,'右键菜单回调');
  assert(text.includes(signature+menu)&&text.includes(`try{${open}(e,t,n,a,r)||a()}`),'不支持的菜单生命周期');
  // The hook returns true while awaiting a single boolean. Returning false
  // from the original handler must still run its normal onClosed callback.
  text=once(text,signature,`var ${open}=(e,t,n,r,i,mpVoice)=>{if(mpVoice===undefined&&${defaults}.voice&&magpieVoiceGate(t,n,enabled=>${open}(e,t,n,r,i,enabled),r))return true;`);
  const extras=`{const config=${defaults},extra=mpVoice===true&&config.voice?magpie3PVoice(${host},t,n,o):[];if(config.extensions&&!t.frame?.parent){const ext=extensionMenu(n);if(ext)extra.push(ext);}if(extra.length){c();for(const spec of extra)a.append(new ${host}.MenuItem(spec));s=!0;}}`;
  text=once(text,end,end+extras);
  const helpers=[magpieVoiceGate,magpie3PVoice,desktopExtensions,extensionMenu].map(fn=>fn.toString()).join('\n');
  text=once(text,'function magpie3PDefaults(',`${helpers}\nfunction magpie3PDefaults(`);
  if(process.platform==='win32'){
    text=wireComposerVoice(text,defaults);
    const scoped=text.includes('.getStore()?.windowsShown()??{}');
    const slot=scoped?'exports.zSn=':'exports.DSn=';
    assert(!text.includes('magpieLocalCapture')&&text.includes(slot)&&text.includes(scoped?'exports.pvt=':'exports.cyt='),'不支持的 Windows 截图策略');
    text=once(text,slot,`exports.magpieLocalCapture=()=>${defaults}.computer,${slot}`);
  }
  new Script(text,{filename:'desktop-main.js'}); // Compile only; never run the program at build time.
  return text;
}

export function desktopChunk(view){
  const hits=[];
  for(const [name,entry] of view.entries){
    if(/^\.vite\/build\/index\.chunk-[\w-]+\.js$/.test(name)&&entry.bytes.includes('hardcodedMainGrowthBookFeatures(){')&&entry.bytes.includes('builtinBrowserEnabled(){'))hits.push(name);
  }
  assert.equal(hits.length,1,'不支持的 app.asar 主模块：缺失或不唯一');
  return hits[0];
}
// Caches are optional, but an unknown layout must not silently shadow the JS.
export function dropChunkCache(view,chunk,launch=false){
  const name=chunk.split('/').pop(),dir=launch?'compile-cache/launch-chunks':'compile-cache';
  const prefix=dir+'/'+name+'.';
  for(const [path,entry] of view.entries){
    if(!path.includes(name)||path===chunk)continue;
    assert(path.startsWith(prefix)&&/^(x64|arm64)\.jsc$/.test(path.slice(prefix.length)),'不支持的编译缓存布局');
    const files=dir.split('/').reduce((items,key)=>items[key].files,view.header.files),leaf=path.split('/').pop();
    assert.equal(files[leaf],entry.e,'编译缓存索引不一致');
    view.entries.delete(path);delete files[leaf];
  }
}
export async function buildDesktopArchive(input,out){
  assert(input.length>16,'原版 app.asar 缺失或被截断');
  const view=archiveView(input,{allowUnpacked:true});
  const chunk=desktopChunk(view),text=desktopDefaults(view.read(chunk));
  const pre=view.read('.vite/build/index.pre.js');
  assert(pre.includes('index.chunk-')&&pre.includes('compile-cache')&&pre.includes('.jsc'),'不支持的主模块加载器');
  dropChunkCache(view,chunk);
  const changes=new Map([[chunk,text]]);
  const [session,sessionBody]=codeWindowModule(view,chunk);
  dropChunkCache(view,session,true);
  changes.set(session,sessionBody);
  if(process.platform==='win32'){
    assert(pre.includes('launch-chunks'),'不支持的 Windows 编译缓存加载器');
    const [executor,body]=windowsCaptureModule(view,chunk);
    dropChunkCache(view,executor,true);
    changes.set(executor,body);
    const path='.vite/build/mainView.js';
    assert(![...view.entries.keys()].some(name=>name.startsWith('compile-cache/mainView.js.')),'不支持的主视图编译缓存');
    const preload=voicePreload(view.read(path));
    new Script(preload,{filename:'mainView.js'});
    changes.set(path,preload);
  }
  const hash=await emitArchive(view,changes,out);
  const bytes=await readFile(out);
  assert.equal(sha(bytes.subarray(16,16+bytes.readUInt32LE(12))),hash);
  const result=archiveView(bytes,{allowUnpacked:true});
  assert.equal(result.entries.size,view.entries.size);
  for(const [file,body] of changes)assert(result.read(file)===body,'桌面模块写入失败：'+file);
  for(const [path,item] of result.entries){
    assert(item.bytes.equals(view.entries.get(path).bytes),'内容不匹配：'+path);
    assert.deepEqual(item.e.integrity,integrity(item.bytes),'分块校验失败：'+path);
  }
  return hash;
}
