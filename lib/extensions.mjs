import {lstat,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Notice} from './desktop.mjs';
import {readOptions,writeOptions} from './model-options.mjs';

// Only a local inventory. Do not export argument vectors, environment variables,
// extension settings, installation paths, or userConfig to the plugin page.
async function metadata(path){
  const stat=await lstat(path);
  if(!stat.isFile()||stat.nlink!==1||stat.size>1048576)throw Error();
  return JSON.parse(await readFile(path,'utf8'));
}
async function directory(path){
  try{const s=await lstat(path);if(!s.isDirectory())throw Error();return true;}
  catch(e){if(e.code==='ENOENT')return false;throw new Notice('扩展目录无法安全读取。');}
}
export async function extensionInfo(root,file,profile){
  const {data}=await readOptions(file);
  const explicit=Object.hasOwn(profile,'isDesktopExtensionEnabled');
  const enabled=explicit?profile.isDesktopExtensionEnabled===true:data.allowExtensions;
  const list=[],folder=join(root,'Claude Extensions'),settings=join(root,'Claude Extensions Settings');
  let skipped=0;
  if(await directory(root)&&await directory(folder)){
    const hasSettings=await directory(settings);
    for(const d of await readdir(folder,{withFileTypes:true})){
      if(!d.isDirectory()||!/^[a-z0-9_@][\w.@-]{0,190}$/i.test(d.name)||list.length>=200){skipped++;continue;}
      try{
        const parent=join(folder,d.name);if(!await directory(parent))continue;
        const manifest=await metadata(join(parent,'manifest.json'));
        const name=manifest.display_name||manifest.name;
        if(typeof name!=='string'||!name.trim()||name.length>140||/[\p{Cc}\p{Cf}]/u.test(name))throw Error();
        const version=typeof manifest.version==='string'&&/^[\w.+-]{1,45}$/.test(manifest.version)?manifest.version:'';
        let status='未确认';
        if(hasSettings){
          try{
            const s=await metadata(join(settings,d.name+'.json'));
            status=s.orgBlockedReason||s.orgBlockUnchecked?'策略限制':s.configDegraded?'配置异常':s.isEnabled===true?'已启用':s.isEnabled===false?'已停用':status;
          }catch{/* Settings can be missing or protected. */}
        }
        list.push({name,version,status});
      }catch{skipped++;}
    }
  }
  return {list,skipped,explicit,enabled,signed:profile.isDesktopExtensionSignatureRequired===true};
}
export async function setExtensions(file,profile,value){
  if(Object.hasOwn(profile,'isDesktopExtensionEnabled')||typeof value!=='boolean')throw new Notice('请在原版配置中管理已指定的扩展策略。');
  const {raw,data}=await readOptions(file);
  await writeOptions(file,raw,{...data,allowExtensions:value});
}

// Runs inside the trusted app://localhost top frame only. No IPC endpoint
// for the page service, no arbitrary filenames, no direct writes to extension
// settings. Install and uninstall use Desktop's own implementation.
export async function desktopExtensions(){
  if(location.protocol!=='app:'||location.host!=='localhost'||window!==window.top)return;
  const bridge=globalThis['claude.settings']?.Extensions;
  const alertUser=message=>window.alert(message);
  const ask=message=>window.confirm(message);
  const id='mp3p-extensions-panel';
  const existing=document.getElementById(id);
  if(existing)return;
  if(!bridge?.getInstalledExtensionsWithState)return alertUser('当前页面没有提供桌面扩展接口。');
  const dialog=document.createElement('dialog');dialog.id=id;
  Object.assign(dialog.style,{width:'min(500px,92vw)',maxHeight:'75vh',margin:'auto',padding:'20px',border:'1px solid #8886',borderRadius:'16px',overflow:'auto',color:'CanvasText',background:'Canvas',boxShadow:'0 18px 80px #0004',font:'14px/1.5 system-ui'});
  const add=(parent,tag,text)=>{
    const item=document.createElement(tag);item.textContent=text;parent.append(item);
    if(['header','section','footer'].includes(tag))Object.assign(item.style,{display:'flex',gap:'8px',alignItems:'center',justifyContent:'space-between',padding:'10px 0',borderBottom:'1px solid #8884'});
    if(tag==='span')Object.assign(item.style,{flex:'1',overflowWrap:'anywhere'});
    if(tag==='p')Object.assign(item.style,{marginBlock:'12px',opacity:'.78'});
    if(tag==='button')Object.assign(item.style,{flexShrink:'0',padding:'5px 10px',borderRadius:'7px',background:'#8882',cursor:'pointer',color:'inherit'});
    return item;
  };
  let working=false;
  const button=(row,text,action,disabled=false)=>{
    const b=add(row,'button',text);b.type='button';b.disabled=disabled;
    b.onclick=async event=>{
      if(!event.isTrusted||working||!dialog.open)return;
      working=true;b.disabled=true;
      try{await action();if(dialog.open)await refresh();}
      catch{alertUser('操作未完成，请检查客户端策略、扩展来源及配置。');}
      finally{working=false;b.disabled=disabled;}
    };
  };
  const locked=settings=>!settings||settings.orgBlockedReason||settings.orgBlockUnchecked||settings.configDegraded;
  const title=ext=>String(ext.displayName||ext.manifest?.name||'未命名扩展').replace(/[\p{Cc}\p{Cf}]/gu,'').slice(0,96);
  async function change(ext,remove){
    const message=remove?'卸载此扩展？':ext.settings.isEnabled?'停用此扩展？':'启用后该扩展可在电脑上执行代码，请仅启用可信来源。';
    if(!ask(message+'\n'+title(ext)))return;
    const latest=await bridge.getInstalledExtensionsWithState();
    const found=latest.filter(e=>e.id===ext.id);
    const fresh=found[0];
    if(found.length!==1||locked(fresh.settings)||fresh.settings.isEnabled!==ext.settings.isEnabled||
      fresh.manifest?.version!==ext.manifest?.version||title(fresh)!==title(ext)||!await bridge.isExtensionsEnabled())throw Error();
    if(remove)await bridge.deleteExtension(fresh.id);
    else await bridge.setExtensionSettings(fresh.id,{...fresh.settings,isEnabled:!fresh.settings.isEnabled});
  }
  async function refresh(){
    const enabled=await bridge.isExtensionsEnabled();
    const install=enabled&&await bridge.isLocalExtensionInstallAllowed?.()===true&&typeof bridge.showInstallDxtDialog==='function';
    const list=enabled?await bridge.getInstalledExtensionsWithState():[];
    if(!dialog.open)return;
    dialog.replaceChildren();
    const head=add(dialog,'header','');add(head,'strong','桌面扩展');button(head,'关闭',()=>dialog.close());
    add(dialog,'p',!enabled?'扩展未启用或受策略限制。':install?'仅安装可信来源的扩展。安装仍需客户端确认。':'当前客户端策略不允许本地安装。不会更改签名或组织限制。');
    for(const ext of list){
      const row=add(dialog,'section','');add(row,'span',title(ext));
      const disabled=!!locked(ext.settings)||typeof ext.id!=='string'||!ext.id;
      button(row,disabled?'受限':ext.settings.isEnabled?'停用':'启用',()=>change(ext,false),disabled||!bridge.setExtensionSettings);
      button(row,'卸载',()=>change(ext,true),disabled||!bridge.deleteExtension);
    }
    if(enabled&&!list.length)add(dialog,'p','尚未安装桌面扩展。');
    const foot=add(dialog,'footer','');button(foot,'刷新',()=>{});
    button(foot,'安装本地扩展…',async()=>{
      if(!await bridge.isExtensionsEnabled()||!await bridge.isLocalExtensionInstallAllowed())throw Error();
      dialog.close();await bridge.showInstallDxtDialog();
    },!install);
  }
  document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();add(dialog,'p','正在检查桌面扩展…');
  try{await refresh();}catch{dialog.close();alertUser('无法加载扩展列表，请检查 Desktop 设置。');}
}

// Fixed script, no data interpolated from user input, a page, or a manifest.
export function extensionMenu(contents){
  if(contents.isDestroyed()||!/^app:\/\/localhost(?:[/?#]|$)/.test(contents.getURL()))return null;
  const frame=contents.mainFrame;
  return {label:'管理桌面扩展…',click:()=>{
    if(contents.isDestroyed()||contents.mainFrame!==frame||!/^app:\/\/localhost(?:[/?#]|$)/.test(contents.getURL()))return;
    frame.executeJavaScript('('+desktopExtensions.toString()+')()').catch(()=>{});
  }};
}
