import {homedir} from 'node:os';
import {join, dirname} from 'node:path';
import {lstat, readFile, mkdir} from 'node:fs/promises';
import {atomic, Notice, replaceSetting} from './desktop.mjs';

export const connectionPath=()=>join(homedir(),'.config','magpie-claude-3p','connection.json');

// Desktop includes only this function, at the boundary between the local
// profile and its existing validator. Never move credentials or change hosts.
export function magpie3PModels(profile, connection, options={}, hashId) {
  magpie3PModels.levels=undefined;
  magpie3PModels.windows=undefined;
  if (!profile?.inferenceProvider || profile.bootstrapUrl || profile.inferenceBootstrapUrl || profile.selfHostedUrl) return profile;
  try {
    if (connection===undefined) {
      const fs=require('node:fs'), path=require('node:path');
      const dir=path.join(require('node:os').homedir(),'.config','magpie-claude-3p');
      if(!fs.lstatSync(dir).isDirectory())return profile;
      function load(name,limit){
        const file=path.join(dir,name);
        try{
          const info=fs.lstatSync(file);
          if(!info.isFile()||info.nlink!==1||info.size>limit)return {};
          return JSON.parse(fs.readFileSync(file,'utf8'))||{};
        }catch{return {};}
      }
      // Keep Code window choices separate from the Agent and legacy model overrides.
      options={allowExtensions:load('preferences.json',262144).allowExtensions,
        codeWindows:load('context-windows.json',32768)};
      connection=load('connection.json',524288);
    }
    if(options.allowExtensions===true&&!Object.hasOwn(profile,'isDesktopExtensionEnabled')){
      profile={...profile,isDesktopExtensionEnabled:true};
    }
    if(profile.inferenceProvider!=='gateway')return profile;
    const {localGateway,catalog,preferLongContext}=connection;
    const base=new URL(profile.inferenceGatewayBaseUrl), gateway=new URL(localGateway);
    if(!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{2,5}\/$/.test(gateway.href)||base.href!==gateway.href||
      !Array.isArray(catalog)||!catalog.length||catalog.length>200)return profile;
    // Magpie desktop.go: stable FNV-1a over the UTF-8 provider ID, not the
    // label. The gateway resolves these aliases against its Desktop catalogue.
    const used=new Set(), labels=new Set();
    const list=[], levels=['low','medium','high','xhigh','max'],available=new Map();
    const windows=new Map(),compactOverrides=new Map(),route=gateway.origin+'/agent/claude-desktop-3p';
    let primary=false,defaultEffort;
    for(const item of catalog){
      const {id,name,long,reasoning,context}=item;
      if(typeof id!=='string'||!id.trim()||id.length>400||typeof name!=='string'||name.length>400||
        /[\p{Cc}\p{Cf}]/u.test(id+name)||typeof long!=='boolean'||typeof reasoning!=='boolean')return profile;
      let h=14695981039346656037n;
      for(const byte of new TextEncoder().encode(id))h=BigInt.asUintN(64,(h^BigInt(byte))*1099511628211n);
      const number=String(h%10000000000n).padStart(10,'0');
      if(used.has(number))return profile;
      used.add(number);
      const family=/(?:^|[/.])(claude-(?:opus|haiku|sonnet|fable|mythos)-\d+(?:[-.]\d+)?)(?:$|[-:])/i.exec(id)?.[1];
      const alias=!reasoning?'anthropic/magpie-'+number:family?'magpie-'+number+'.anthropic.'+family.replace('.','-').toLowerCase():'mythos-magpie-'+number;
      const token=hashId?.(id), pref=token&&options.overrides?.[token];
      let label=typeof pref?.label==='string'&&pref.label.length<=64&&!/[\p{Cc}\p{Cf}<>]/u.test(pref.label)&&pref.label.trim()||name.trim()||id;
      if(labels.has(label))label+=' · '+id;
      if(labels.has(label))return profile;
      labels.add(label);
      const entry={name:alias,labelOverride:label};
      const validContext=Number.isSafeInteger(context)&&context>=16384&&context<=4000000&&long===(context>=1000000);
      if(validContext&&long){
        entry.supports1m=pref?.context!=='standard';
        entry.prefer1m=pref?.context==='long'||(!['standard','both'].includes(pref?.context)&&preferLongContext===true);
      }
      // A standard 1M-capable row and its explicit long variant are different
      // CLI selections. Never infer capacity from the alias or a label alone.
      if(validContext){
        windows.set(alias,long&&!entry.prefer1m?200000:context);
        if(entry.supports1m)windows.set(alias+'[1m]',context);
        const choice=options.codeWindows?.[alias];
        if(choice?.capacity===windows.get(alias)&&choice.capacity>=100000&&
          Number.isSafeInteger(choice.replaceUserWindow)&&choice.replaceUserWindow>0&&choice.replaceUserWindow<choice.capacity)
          compactOverrides.set(alias,choice.replaceUserWindow);
      }
      const offered=v=>reasoning&&levels.includes(v)&&Array.isArray(item.efforts)&&item.efforts.includes(v);
      if(offered(pref?.effort))entry.maxEffort=pref.effort;
      if(Array.isArray(item.efforts))available.set(alias,levels.filter(offered));
      if(token&&options.primary===token){
        list.unshift(entry);primary=true;
        if(offered(options.defaultEffort)&&(!entry.maxEffort||levels.indexOf(options.defaultEffort)<=levels.indexOf(entry.maxEffort)))defaultEffort=options.defaultEffort;
      }else list.push(entry);
    }
    // Session catalogue metadata stays in this main process, never in the
    // profile schema or the gateway request. Publish only after validation.
    magpie3PModels.levels=available;
    magpie3PModels.windows={route,byModel:windows,compactOverrides};
    // Magpie's AgentPath tags requests independently of the shared Desktop
    // profile. Only change the validated, same-origin local copy, never the key.
    return {...profile,inferenceGatewayBaseUrl:route,
      inferenceModels:list,modelDiscoveryEnabled:false,
      ...(primary?{alwaysStartWithDefaultModel:true}:{}),...(defaultEffort?{defaultModelEffort:defaultEffort}:{})};
  }catch{return profile;}
}

export async function prepareAgent(file=connectionPath()){
  const dir=dirname(file);
  await mkdir(dir,{recursive:true,mode:0o700});
  if(!(await lstat(dir)).isDirectory())throw new Notice('Agent 目录异常。');
}

export async function readAgent(file){
  try{
    if(!(await lstat(dirname(file))).isDirectory())throw Error();
    const stat=await lstat(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size>524288)throw Error();
    const raw=await readFile(file,'utf8');
    const value=JSON.parse(raw);
    if(!value||typeof value!=='object'||Array.isArray(value)||
      (value.alwaysSyncSessions!==undefined&&typeof value.alwaysSyncSessions!=='boolean'))throw Error();
    return {raw,value,mtimeMs:Math.floor(stat.mtimeMs)};
  }catch(e){if(e.code==='ENOENT')return {raw:'{}',value:{},mtimeMs:0};throw new Notice('Agent 配置无法读取，已暂停同步。');}
}

// Only Magpie can change the connection. File times can warn about a stale
// process, but neither the file nor a newer process proves a live connection.
export function agentLoadStatus(sys,mtimeMs){
  const start=sys?.editionStartedAt;
  if(sys?.otherEditionRunning)return {load:'other',detail:'旧构建仍在运行。下次打开当前版本时会读取保留的配置。'};
  if(sys?.editionRunning===false)return {load:'stopped',detail:'当前 3P 未运行。下次启动时会读取保留的配置。'};
  if(sys?.editionRunning!==true||!Number.isSafeInteger(start)||start<=0||start>Date.now()||
     !Number.isSafeInteger(mtimeMs)||mtimeMs<=0||mtimeMs===start||mtimeMs>Date.now())
    return {load:'unknown',detail:'无法确认当前 3P 是否已加载这份配置。'};
  if(mtimeMs>start)return {load:'changed',detail:'Agent 配置文件在 3P 启动后更新过。若模型未更新，请保存工作后正常退出并重开 3P。'};
  return {load:'beforeStart',detail:'配置在当前 3P 启动前已保存。实际接入请以 Magpie 的 3P 路由记录为准。'};
}

export async function agentStatus(file,profile,sys){
  if(!file)return {requested:false,connected:false,count:0};
  try{
    const {value,mtimeMs}=await readAgent(file);
    const resolved=magpie3PModels(profile,value),connected=!!resolved&&resolved!==profile;
    return {requested:value.alwaysSyncSessions===true,connected,count:connected?resolved.inferenceModels.length:0,
      ...(connected?agentLoadStatus(sys,mtimeMs):{}),
      issue:value.localGateway&&!connected?'Agent 未匹配。请检查模型选择与原版 3P 的本机 Magpie 网关。':''};
  }catch(e){return {requested:false,connected:false,count:0,issue:e.message};}
}
export async function setAlways(file,on){
  if(!file||typeof on!=='boolean')throw new Notice('无法修改同步设置。');
  const {raw}=await readAgent(file);
  const updated=replaceSetting(raw,'alwaysSyncSessions',on);
  await atomic(file,updated,async()=>{
    if((await readAgent(file)).raw!==raw)throw new Notice('Agent 设置刚刚变化，请刷新后重试。');
  });
}
