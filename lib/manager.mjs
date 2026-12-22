import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { native, config, launch, dataRoot, latest, atomic, change, Notice, supportedOS } from './desktop.mjs';
import { backups } from './backup.mjs';
import { diagnostics } from './diagnostics.mjs';
import { workers } from './jobs.mjs';
import { createTranslationReport } from './translation-report.mjs';
import { maxTranslationConcurrency,translationLockStatus } from './translation.mjs';
import { maintenance,compatible as supportsBuild } from './maintenance.mjs';
import { sessionControl } from './session-control.mjs';
import { extensionInfo,setExtensions } from './extensions.mjs';
import { readTools,writeTools } from './preferences.mjs';
import { capability, exportCatalog, target } from './locale.mjs';

const period = 4 * 60 * 60 * 1000;
const initial = () => ({ auto:false, history:[], undo:{} });
const names = {backup:'备份设置',restoreBackup:'恢复设置',extensionSwitch:'桌面扩展',autoBuild:'自动重建',versionApply:'版本管理',previewSessions:'预览会话',alwaysSync:'双向同步',syncOnce:'仅同步一次',shareExisting:'共用现有会话',tools:'桌面工具',build:'本机构建',translate:'模型补译',stopTranslation:'停止补译',clearTranslationLock:'清理残留翻译锁',browser:'内置浏览器',language:'中文支持',auto:'定时检查',open:'打开 3P Claude Desktop',assist:'悬停翻译',data:'数据目录',check:'检查更新',refresh:'读取状态',cancel:'取消等待',dictionary:'校验词表',catalog:'生成界面译文',showCatalog:'打开译文位置'};
export const displayError = e => e instanceof Notice ? e.message : '操作未完成，请检查原版设置或文件权限。';
function log(state,action,detail,ok=true) {
  state.history.unshift({time:Date.now(),action,ok,detail});state.history.length=Math.min(80,state.history.length);
}
function allowUndo(u,kind) {
  return u && /^[0-9a-f]{64}$/.test(u.ref) && [u.before,u.to].every(v=>v===null || (kind==='browser'?typeof v==='boolean':typeof v==='string' && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(v)));
}
async function load(file) {
  try {
    const stat=await lstat(file);
    if(!stat.isFile() || stat.isSymbolicLink() || stat.nlink!==1 || stat.size>150000) throw Error();
    const s=JSON.parse(await readFile(file,'utf8'));
    if(!Array.isArray(s.history) || s.history.some(r=>!r||!Number.isFinite(r.time)||typeof r.action!=='string'||typeof r.detail!=='string') || Array.isArray(s.undo) || !s.undo || typeof s.undo!=='object') throw Error();
    for(const k of ['browser','language']) if(s.undo[k] && !allowUndo(s.undo[k],k)) throw Error();
    return s;
  } catch(e) { if(e.code==='ENOENT') return initial(); throw new Notice('Magpie 中的插件状态文件不可用，已保留原文件。'); }
}

// Plugin state stores only counts, settings and pair fingerprints, never session paths or bodies.
export async function manager({directory,root=dataRoot(),probe=()=>native('--probe'),run=native,start=launch,check=latest,inspectNative=capability,generate=exportCatalog,readOnly=false,gatewayPort,client,translate,build,toolsPath,agentFile,sessionOptions,preview,sync,versions,changeVersion,now,cachePath,diagnose=diagnostics,report=createTranslationReport({run,cachePath})}) {
  const file=join(directory,'claude-3p-assistant.json');
  const state=await load(file);
  delete state.computer; // Retire the pre-1.2.1 switch on the next normal save.
  let waiting=new Map(), serial=Promise.resolve(), timer, next=state.auto?Date.now()+period:null;
  const serialise=fn=>{const result=serial.then(fn);serial=result.catch(()=>{});return result;};
  async function save(){if(!readOnly) await atomic(file,JSON.stringify(state));}
  // Only IDs for the latest translation job are held in memory. The local
  // cache stays the single source of the actual translations across restarts.
  const recent=new Set();let recentLocale;
  const translations=async options=>{
    const keys=recentLocale===options.locale?recent:new Set();
    const data=await report(options,keys);
    return {...data,recent:keys.size};
  };
  const jobs=workers({gatewayPort,client,translate,build,cachePath,run,onSaved:keys=>{
    for(const key of keys)recent.add(key);
    report.invalidate?.();
  },finished:(kind,detail,ok)=>serialise(async()=>{
    report.invalidate?.();
    if(kind==='build')await upkeep.finished(ok);
    log(state,names[kind],detail,ok);await save();
  })});
  const blocked=()=>!!(jobs.status()?.active||waiting.size);
  const upkeep=maintenance({state,save,probe,jobs,readOnly,now,blocked,versions,changeVersion});
  const archive=backups({directory,agentFile,toolsPath,cachePath,state,save,blocked,readOnly,now});
  async function read() {
    const sys=await probe();let c,issue='';
    try {c=await config(root,sys);} catch(e){issue=displayError(e);}
    if(sys.managed) issue='检测到设备管理策略，请由管理员修改。';
    return {sys,c,issue};
  }
  const sessions=sessionControl({file:agentFile,options:sessionOptions,state,read,save,readOnly,preview,sync,
    stillCurrent:async ({c,sys})=>{try{return (await config(root,sys)).ref===c.ref;}catch{return false;}}});
  async function view(info) {
    const {sys,c,issue}=info||await read();
    const canUndo=k=>Boolean(c && state.undo[k]?.ref===c.ref && state.undo[k].to===c[k]);
    const nativeComputerUse=await inspectNative(sys);
    const isMac=sys.platform==='darwin';
    const compatible=supportsBuild(sys);
    const job=jobs.status();
    const translationLock=cachePath?await translationLockStatus(cachePath):null;
    const translationBusy=!!(job?.active||translationLock?.present);
    const canBuild=!!(compatible&&c&&!issue&&!waiting.size&&!translationBusy);
    const canGenerate=!!c && !issue && sys.version===target && sys.webChinese===false && !readOnly;
    // The edition defaults are not grants. Keep the saved 3P switch separate
    // from what the local build requests when that switch is absent.
    const local=!!(c && !issue && sys.editionReady && sys.editionTools && compatible && !c.profile.obj.selfHostedUrl);
    const canToggleTools=local && sys.toolsSwitch===true;
    let toolsEnabled=local,toolsIssue='';
    if(canToggleTools){
      try{toolsEnabled=await readTools(toolsPath);}catch(e){toolsEnabled=false;toolsIssue=displayError(e);}
    }
    const editionBrowser=local?toolsEnabled&&(c.browser??true):isMac&&c&&!issue?c.browser===true:null;
    const editionComputerUse=toolsEnabled && (c.profile.obj.computerUseEnabled===undefined || c.profile.obj.computerUseEnabled===true);
    const voiceAvailable=!!(local&&sys.toolsSwitch===true&&c.profile.obj.dictationEnabled!==false&&c.profile.obj.voiceModeEnabled!==false);
    // The launcher reports its embedded build folder even when SameSource
    // refuses to start it. Expose just the bound version, never the folder.
    const {editionFolder,editionVersion,...other}=sys;
    const bound=/^Claude-3P-(\d+\.\d+\.\d+)-local-[0-9a-f]{16}$/.exec(editionFolder)?.[1];
    const publicState={...other,voiceAvailable,toolsIssue,editionVersion:bound??(/^\d+\.\d+\.\d+$/.test(editionVersion)?editionVersion:null)};
    return {...publicState,...upkeep.status(),...await sessions.status({sys,c,issue}),platform:sys.platform??'win32',issue,compatible,canBuild,canToggleTools:canToggleTools&&!toolsIssue,toolsEnabled,nativeComputerUse,editionBrowser,editionComputerUse,canGenerate,catalog:state.catalog?.version===sys.version?state.catalog:null,profile:!!c,canOpen:!!(supportedOS(sys)&&sys.installed&&sys.active),
      maxTranslationConcurrency,language:c?.language??null,browser:c?.browser===true,browserConfigured:c?.browser!==undefined,limited:!!c?.limited,
      canUndo:{language:canUndo('language'),browser:canUndo('browser')},
      translationLock,job,
      latest:state.latest||null,checked:state.checked||null,auto:!!state.auto,next,history:state.history,
      waiting:[...waiting.keys()],dictionary:state.dictionary?.version===sys.version?state.dictionary.total:null,readOnly};
  }
  async function modify(kind,want) {
    const undo=state.undo[kind];
    await change({root,probe,kind,want,undo,record:async entry=>{state.undo[kind]=entry; await save();}});
    log(state,names[kind],want==='restore'?'已还原原来的设置':want===false?'已关闭，下次启动生效':'已设置，下次启动生效');
  }
  async function versionCheck(sys,label) {
    if(sys.platform==='darwin')throw new Notice('请使用 macOS 官方版检查更新。');
    if(!sys.installed) throw new Notice('未检测到本机安装。');
    let version;try {version=await check(sys.arch);} catch {throw new Notice('官网暂时无法访问，保留上次检查结果。');}
    state.latest=version;state.checked=Date.now();
    log(state,label,version===sys.version?'本机版本与官网一致':`官网 ${version}，本机 ${sys.version}`);
  }
  async function perform(name,value) {
    if(!Object.hasOwn(names,name) && name!=='clear') throw new Notice('未知操作。');
    if(readOnly && !['refresh','check','dictionary','clear'].includes(name)) throw new Notice('预览模式不会修改本机。');
    const info=await read(),{sys,c,issue}=info;
    if(name==='backup'){
      if(value!==true||issue||!c)throw new Notice(issue||'请先确认创建本机备份。');
      const data=await archive.create();log(state,names[name],`已保存本机备份 · ${data.words} 条补译 · ${data.models} 组模型偏好`);
    }else if(name==='restoreBackup'){
      if(issue||!c)throw new Notice(issue||'请检查原版配置。');
      const detail=await archive.restore(value,c.ref);
      recent.clear();report.invalidate?.();
      next=state.auto?Date.now()+period:null;log(state,names[name],detail);
    }else if(name==='extensionSwitch'){
      if(issue||!c||blocked())throw new Notice(issue||'请等待当前任务结束。');
      await setExtensions(agentFile,c.profile.obj,value);
      log(state,names[name],'偏好已保存，下次启动 1.5 或更高版本的3P Claude Desktop生效');
    }else if(name==='autoBuild'){
      await upkeep.toggle(value,info);
      log(state,names.autoBuild,value?'原版更新并退出客户端后自动重建':'已关闭自动重建');
    }else if(name==='versionApply'){
      const result=await upkeep.apply(value,info);
      log(state,names.versionApply,result||'版本操作完成');
    }else if(['previewSessions','syncOnce','shareExisting','alwaysSync'].includes(name)){
      log(state,names[name],await sessions.act(name,value,info));
    }else if(name==='tools'){
      if(typeof value!=='boolean'||issue||jobs.status()?.active||!(await view(info)).canToggleTools)throw new Notice(issue||'请先构建支持功能开关的3P Claude Desktop。');
      await writeTools(value,toolsPath);
      log(state,names[name],(value?'已启用':'已关闭')+'，下次启动3P Claude Desktop生效');
    }else if(name==='build'||name==='translate'){
      if(issue)throw new Notice(issue);
      if(!(await view(info)).canBuild)throw new Notice('请检查版本、3P 配置和正在进行的任务。');
      jobs.start(name,value);
      if(name==='translate'){recent.clear();recentLocale=value.locale;}
      log(state,names[name],name==='build'?'开始从本机原版构建':value.scope==='mismatch'?'开始重新生成模型不匹配词条':value.limit==='all'?'开始全部补译可安全处理的词条':'开始按批次补译界面');
    }else if(name==='stopTranslation'){
      const detail=await jobs.cancel();log(state,names[name],detail||'已请求停止补译');
    }else if(name==='clearTranslationLock'){
      if(value!==true&&value!=='confirm')throw new Notice('残留锁清理请求无效。');
      log(state,names[name],await jobs.clearLock(value==='confirm'));
    }else if(name==='clear') state.history=[];
    else if(name==='check') await versionCheck(sys,names.check);
    else if(name==='refresh') {
      if(state.history.length===0 || state.history[0].action!==names.refresh || Date.now()-state.history[0].time>60000)
        log(state,names.refresh,issue||`Desktop ${sys.version} · 原版数据目录`,!issue);
    } else if(name==='catalog') {
      if(issue || sys.version!==target || sys.webChinese!==false) throw new Notice(issue||'当前构建不适用此语言文件。');
      const stats=await generate();
      state.catalog={...stats,version:sys.version};
      log(state,names[name],`已生成 ${stats.matched} 条译文，需在 Desktop 手动加载`);
    } else if(name==='showCatalog') {
      if(state.catalog?.version!==sys.version) throw new Notice('请先生成当前版本的语言文件。');
      await start('showCatalog');log(state,names[name],'已请求打开插件目录');
    } else if(name==='dictionary') {
      const r=await run('--check-dictionary'); if(!r.ok) throw new Notice('无法匹配本机词表。');
      state.dictionary={version:sys.version,total:r.total};log(state,names[name],`本机可用 ${r.total} 条控件译文`);
    } else if(name==='auto') {
      if(typeof value!=='boolean'||(sys.platform==='darwin'&&value)) throw new Notice('无效的开关。');
      state.auto=value;
      next=value?Date.now()+period:null;
      log(state,names.auto,value?'每 4 小时检查官网版本':'已关闭');
    } else if(name==='language'||name==='browser') {
      if(issue) throw new Notice(issue);
      if(jobs.status()?.active)throw new Notice('请等待构建或翻译完成。');
      if(name==='language'&&value==='zh-Hant'&&sys.webTraditional!==true)throw new Notice('未检测到原版 3P 繁体中文资源，请在3P Claude Desktop语言菜单切换。');
      if(name==='language' && value==='zh-Hans' && (!sys.chinese || sys.webChinese!==true)) throw new Notice('未检测到 3P 简体中文界面包，未更改语言。');
      if(value!=='restore' && (name==='browser'?typeof value!=='boolean':!['zh-Hans','zh-Hant','en-US'].includes(value))) throw new Notice('无效的配置值。');
      if(value==='restore' && !((await view(info)).canUndo[name])) throw new Notice('没有可还原的设置，或它已被其他程序更改。');
      if(sys.running) {
        waiting.set(name,{value,ref:c.ref,old:c[name],expires:Date.now()+30*60000});
        log(state,names[name],'已排队，等待正常退出 Claude（限 30 分钟）');
      } else {waiting.delete(name);await modify(name,value);}
    } else if(name==='cancel') {
      if(value!=='browser' && value!=='language') throw new Notice('未知设置。');
      waiting.delete(value);log(state,names[name],names[value]+'：不再等待退出');
    } else {
      if(!sys.active || !sys.installed || !supportedOS(sys)) throw new Notice(issue||'请先在原版中启用 3P。');
      if(name==='open' && waiting.size) throw new Notice('有设置等待生效，请先正常退出 Claude，等待写入完成。');
      if(name==='open'){
        if(issue||!c)throw new Notice(issue||'请先配置原版 3P。');
        if(jobs.status()?.active&&jobs.status().kind==='build')throw new Notice('请等待构建完成。');
        if(!sys.editionReady||(!sys.editionTools&&sys.platform!=='darwin')||!(await view(info)).compatible||sys.editionVersion&&sys.editionVersion!==sys.version)throw new Notice('没有匹配的本地3P Claude Desktop，请先构建或使用官方原版。');
        if(sys.otherEditionRunning)throw new Notice('请先在其他 3P Claude Desktop 中选择「文件 → 退出」，再打开 3P Claude Desktop。');
        if(sys.officialRunning||sys.running&&!sys.editionRunning)throw new Notice('请先在原版选择 File → Exit（文件 → 退出），再打开3P Claude Desktop。');
      }
      if(name==='assist'&&!sys.running) throw new Notice('请先打开 Claude Desktop。');
      await start(name);log(state,names[name],{data:'已请求打开原有 3P 目录',assist:'已请求切换悬停翻译',open:'已启动本地3P Claude Desktop'}[name]);
    }
    await save();return view();
  }
  const action=(name,value)=>serialise(async()=>{
    try {return await perform(name,value);} catch(e){
      if(Object.hasOwn(names,name)){log(state,names[name],displayError(e),false);await save();}throw e;
    }
  });
  async function tick() {
    await sessions.tick();
    if(!waiting.size && !upkeep.due() && (!next || Date.now()<next)) return;
    return serialise(async()=>{
      const info=await read(),{sys,c,issue}=info;
      if(upkeep.due()){
        if(await upkeep.check(info))log(state,names.autoBuild,'检测到官方安装更新：'+sys.version);
        await save();
      }
      if (sys.running && !issue && (!next || next>Date.now()) && [...waiting].every(([kind,p])=>p.expires>=Date.now() && c?.ref===p.ref && p.old===c?.[kind])) return;
      for(const [kind,p] of waiting) {
        if(p.expires<Date.now() || issue || p.ref!==c?.ref || p.old!==c?.[kind]) {
          waiting.delete(kind);log(state,names[kind],'已取消：等待超时或原版配置已变动。',false);
        } else if(!sys.running) {
          waiting.delete(kind);try {await modify(kind,p.value);} catch(e){log(state,names[kind],displayError(e),false);}
        }
      }
      if(next && next<=Date.now()) {next=Date.now()+period;try{await versionCheck(sys,'定时检查');}catch(e){log(state,'定时检查',displayError(e),false);}}
      await save();
    });
  }
  if(!readOnly){timer=setInterval(()=>{tick().catch(()=>{});},3500);timer.unref?.();}
  const inspect=section=>serialise(async()=>{
    const info=await read();
    if(section==='versions')return upkeep.list(info.sys);
    if(section==='diagnostics')return diagnose({info,status:await view(info),run,gatewayPort});
    if(section==='backups')return archive.list();
    if(info.issue||!info.c)throw new Notice(info.issue||'请先完成本机 3P 配置。');
    if(section==='extensions')return extensionInfo(root,agentFile,info.c.profile.obj);
    throw new Notice('未知管理面板。');
  });
  const prepare=(operation,id)=>serialise(async()=>{
    const info=await read();
    if(readOnly||info.issue||!info.c)throw new Notice(info.issue||'请先退出预览并检查 3P 配置。');
    if(operation==='restoreBackup')return archive.prepare(id,info.c.ref);
    return upkeep.prepare(operation,id,info);
  });
  return {status:()=>serialise(()=>view()),models:jobs.models,translations,action,inspect,prepare,tick,close:()=>{sessions.close();jobs.close();clearInterval(timer);waiting.clear();}};
}
