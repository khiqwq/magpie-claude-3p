import {readFile,statfs,access} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resources} from './locale.mjs';
import {gatewayAddress} from './translation.mjs';
import {windowsNpmCli} from './windows.mjs';
const runFile=promisify(execFile);
const here=fileURLToPath(new URL('../',import.meta.url));

// On demand only. No provider requests, session discovery, microphone, signing,
// clipboard, install, or repairs. Results never contain local paths or raw errors.
export async function diagnostics({info,status,run,gatewayPort,checkGateway=ping,checkInterfaces=interfaces,dependencies=dependenciesFor}){
  const {sys,c,issue}=info, rows=[];
  const add=(name,state,detail)=>rows.push({name,state,detail});
  const verified=!!(sys.editionReady&&!issue&&await run('--verify-edition').then(r=>r.ok===true).catch(()=>false));
  add('官方安装',status.compatible?'ok':'error',status.compatible?`${sys.version} · ${sys.arch}`:'未找到受支持的系统架构或原版安装。');
  add('3P 配置',issue?'error':'ok',issue||'本机非受管配置');
  add('3P Claude Desktop 校验',verified?'ok':sys.editionReady?'error':'warn',verified?'启动器完整性校验通过。':sys.editionReady?'无法验证，请检查文件与配置后重建。':'需要从当前官方安装构建。');
  if(sys.otherEditionRunning||sys.officialRunning)add('进程','warn',sys.otherEditionRunning?'旧版仍在运行，请先正常退出。':'官方版仍在运行。');
  else if(sys.editionRunning)add('进程','ok','当前 3P Claude Desktop 正在运行。');
  else if(sys.running===false)add('进程','ok','桌面版已退出。');
  else add('进程','warn','无法确认桌面版已退出，自动重建和版本操作已暂停。');
  const dep=await dependencies(sys).catch(()=>({}));
  add('构建环境',dep.ready?'ok':'warn',dep.ready?'已找到 Node.js 24+、npm 和平台构建工具。':'请检查 Node.js 24+、npm 和系统构建工具。');
  add('构建盘',dep.free>=2?'ok':'warn',dep.free==null?'无法读取可用空间。':`可用 ${dep.free.toFixed(1)} GiB，至少需要 2 GiB。`);
  const checks=sys.installed&&!sys.managed?await checkInterfaces(run,sys).catch(()=>({})):{};
  for(const [name,flag] of [['桌面接口','main'],['简繁词表','languages'],['模型参数','models'],['扩展接口','extensions']]){
    add(name,checks[flag]?'ok':'warn',checks[flag]?'原版资源中识别到所需结构。':'未能验证接口。构建还会检查签名及完整资源。');
  }
  const reachable=await checkGateway(gatewayPort).catch(()=>false);
  add('Magpie 网关',reachable?'ok':'warn',reachable?'本机网关响应正常，未发起推理。':'检查网关是否已开启，以及 gatewayPort 是否正确。');
  const agent=status.agent;
  add('3P Claude Desktop Agent',agent.issue||['changed','other'].includes(agent.load)?'warn':'info',
    agent.connected?`本机网关配置匹配，已保存 ${agent.count} 个模型。${agent.detail??''}`:agent.issue||'未检测到独立模型配置。可在 Magpie 的 Agent 页面选择 3P Claude Desktop。');
  add('桌面工具',status.toolsIssue?'warn':'info',status.toolsIssue||`浏览器${status.editionBrowser?'已配置':'未启用'}，电脑操作${status.editionComputerUse?'已配置':'未启用'}。当前会话授权需另行确认。`);
  add('语音',status.voiceAvailable?'info':'warn',status.voiceAvailable?'已配置本机语音。1.5.2 起可在「设置 → 桌面应用」开关 Windows 发送键旁的听写按钮及朗读菜单。未访问麦克风。':'未检测到可用的本机语音入口。');
  add('扩展安装',checks.noInstall?'warn':'info',checks.noInstall?'当前 3P 缺少原生安装所需的组织策略服务。':'以客户端运行时权限与签名要求为准。');
  add('会话同步',status.sessions.issue?'warn':'info',status.sessions.issue||(status.sessions.enabled?'官方账号登录版与共用 3P 库已开启双向补全。':status.agent.requested?'开关已打开，仍需确认当前配对。':status.sessions.mode==='history'?'仅共用现有会话正文，未开启自动同步。':'官方 API 与 3P Claude Desktop 默认共用，未开启登录版同步。'));
  // The Agent toggle is the only opt-in. Never discover sessions as part of
  // diagnostics; a requested but unconfirmed pair still needs explicit review.
  const pairing=!!(status.agent.requested&&status.sessions.available&&!status.readOnly&&!issue&&(!status.sessions.confirmed||status.sessions.issue));
  return {at:Date.now(),rows,pairing};
}
async function ping(port){
  const address=await gatewayAddress(port);
  const r=await fetch(address+'/api/hello',{redirect:'error',signal:AbortSignal.timeout(3500)});
  return r.ok&&(await r.json())?.name==='magpie';
}
async function dependenciesFor(sys){
  const s=await statfs(here),free=s.bavail*s.bsize/1024**3;
  try{
    const win=sys.platform!=='darwin';
    const options={windowsHide:true,timeout:5000,env:{...process.env,NODE_DISABLE_COMPILE_CACHE:'1',TEMP:here,TMP:here,TMPDIR:here}};
    const {stdout}=await runFile(win?'node.exe':'node',['-p','JSON.stringify([process.versions.node,process.execPath])'],options);
    const [version,executable]=JSON.parse(stdout);if(parseInt(version)<24)throw Error();
    if(win){
      const dir=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319');
      await windowsNpmCli(executable);
      for(const path of [join(process.env.SystemRoot,'System32','curl.exe'),join(dir,'csc.exe'),join(dir,'WPF','System.Speech.dll')])await access(path);
    }else{
      await runFile('/usr/bin/which',['npm'],options);
      for(const file of ['codesign','sips','ditto','plutil'])await access('/usr/bin/'+file);
    }
    return {ready:true,free};
  }catch{return {ready:false,free};}
}
async function interfaces(run,sys){
  const source=await run('--resources');if(source.version!==sys.version)return {};
  const app=join(source.resources,'app.asar'),web=join(source.resources,'ion-dist.asar');
  const [schema]=await resources(app,[['.vite/build/managedConfigSchemas.js']]);
  const check={models:['inferenceModels','defaultModelEffort','alwaysStartWithDefaultModel','maxEffort','prefer1m'].every(k=>schema.includes(k)),extensions:schema.includes('isDesktopExtensionEnabled')};
  try{
    const [{archiveView},{desktopChunk,desktopDefaults}]=await Promise.all([import('./edition.mjs'),import('./desktop-tools.mjs')]);
    const view=archiveView(await readFile(app),{allowUnpacked:true}),text=view.read(desktopChunk(view));
    check.extensions&&=['isLocalExtensionInstallAllowed','showInstallDxtDialog','getInstalledExtensionsWithState','setExtensionSettings','deleteExtension'].every(k=>text.includes(k));
    check.noInstall=/localExtensionInstallAllowed:[\w$]+\(\)\.hasOrgPolicyBackend\(\)&&/.test(text)&&text.includes('hasOrgPolicyBackend(){return!1}hasClaudeAiProductFeatures(){return!1}');
    if(process.platform==='win32'){
      const {windowsCaptureModule}=await import('./window-capture.mjs');
      windowsCaptureModule(view,desktopChunk(view));
    }
    check.main=!!desktopDefaults(text);
  }catch{check.main=false;}
  try{
    const [index,shell]=await resources(web,[['index.html'],['frame-shell.html'],['i18n/en-US.json'],['i18n/dynamic/en-US.json'],['i18n/frame-shell/fr-FR.json']]);
    await resources(app,[['resources/i18n/zh-Hans.json'],['resources/i18n/zh-Hant.json']]);
    check.languages=index.includes('data-i18n-catalogs=')&&shell.includes('data-shipped=');
  }catch{check.languages=false;}
  return check;
}
