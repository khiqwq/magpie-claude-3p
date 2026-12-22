import { lstat, readFile, open, rename, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { join, dirname, basename } from 'node:path';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';

const launcher = fileURLToPath(new URL('../Claude-3P.exe', import.meta.url));
export class Notice extends Error {}
export const waitForExit = '请先在 Claude 的「文件 → 退出」完全退出，再重试。';
export const dataRoot = () => process.platform==='darwin' ? join(userInfo().homedir,'Library','Application Support','Claude-3p') : join(process.env.LOCALAPPDATA||'','Claude-3p');
export const supportedOS = sys => sys.platform==='darwin' ? sys.supported!==false : !!sys.win11;
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = s => createHash('sha256').update(s).digest('hex');

export async function native(op) {
  if(!['--probe','--resources','--check-dictionary','--verify-edition','--open-edition'].includes(op))throw new Notice('不支持的启动器操作。');
  if(process.platform==='darwin')return (await import('./mac.mjs')).macNative(op);
  if(process.platform!=='win32')throw new Notice('仅支持 Windows 和 macOS。');
  try {
    const s=await lstat(launcher);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw new Notice('启动器不是普通文件。');
  }catch(err){
    if(err.code!=='ENOENT')throw err;
    if(!['--probe','--resources'].includes(op))throw new Notice('请先构建3P Claude Desktop。');
    try{return await (await import('./windows.mjs')).firstRun(op);}
    catch{throw new Notice('未能读出 Windows 安装信息，请检查原版和 PowerShell。');}
  }
  return new Promise((resolve, reject) => {
    execFile(launcher, [op], {windowsHide:true, timeout:19000, encoding:'utf8'}, (e, out) => {
      if (!e) try { return resolve(JSON.parse(out)); } catch { /* no usable output */ }
      reject(new Notice('无法调用 Windows 组件，请检查 Claude-3P.exe 是否在插件目录内且可运行。'));
    });
  });
}
export async function launch(kind) {
  if(process.platform==='darwin')return (await import('./mac.mjs')).macLaunch(kind);
  if(kind==='open'){
    const result=await native('--open-edition');
    if(!result.ok)throw new Notice(result.error||'无法启动3P Claude Desktop。');
    return;
  }
  if (!['data','assist','showCatalog'].includes(kind)) throw new Notice('不支持的启动操作。');
  const folder = kind==='data' ? dataRoot() : kind==='showCatalog' ? dirname(launcher) : null;
  const args = folder ? [folder] : ['--assist'];
  const exe = folder ? join(process.env.SystemRoot, 'explorer.exe') : launcher;
  return new Promise((resolve, reject) => {
    const subprocess = spawn(exe, args, {stdio:'ignore', windowsHide:false, detached:true});
    subprocess.once('error',()=>reject(new Notice('无法打开，请检查安装位置。')));
    subprocess.once('spawn',()=>{subprocess.unref();resolve();});
  });
}

async function directory(path) {
  const s=await lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink()) throw new Notice('发现重定向目录，已停止操作。');
}
async function documentAt(file) {
  const s=await lstat(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink!==1 || s.size>4194304) throw new Notice('仅支持原版的常规配置文件。');
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(file));
  const obj=JSON.parse(raw.replace(/^﻿/,''));
  if(!obj || Array.isArray(obj) || typeof obj!=='object') throw new Notice('配置文件格式异常。');
  return {file,raw,obj};
}

// Replace exactly one top-level scalar; never serialize the rest of a profile
// (encrypted keys, numeric IDs, whitespace, line endings and BOM remain intact).
export function replaceSetting(raw,key,value) {
  const doc=JSON.parse(raw.replace(/^﻿/,''));
  if (!doc || Array.isArray(doc) || typeof doc!=='object') throw new Notice('不是 JSON 对象。');
  const tokens=raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|true|false|null|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?\d+)?/g);
  let level=0,start=-1,end=-1,lastComma=-1,closing,first,member,removeComma;
  const keys=new Set();
  for(const t of tokens) {
    const token=t[0];
    if(level===1 && token[0]==='"' && /^\s*:/.test(raw.slice(t.index+token.length))) {
      const k=JSON.parse(token);
      if(keys.has(k)) throw new Notice('配置包含重复字段，请先在原版保存配置。');
      keys.add(k);
      if(first===undefined) first=t.index;
      if(k===key) {member=t.index;removeComma=lastComma;start=t.index+token.length+raw.slice(t.index+token.length).match(/^\s*:\s*/)[0].length;}
    }
    if(t.index===start) {
      if(!/^(true|false|null|")/.test(token)) throw new Notice('不支持的偏好类型。');
      end=start+token.length;
    }
    if(level===1 && token===',') lastComma=t.index;
    if(level===1 && token==='}') closing=t.index;
    if(token==='{'||token==='[') level++;
    else if(token==='}'||token===']') level--;
  }
  if(start>=0 && end<0) throw new Notice('配置值不完整。');
  let result;
  if(value===undefined) {
    if(start<0) return raw;
    if(removeComma>=0) result=raw.slice(0,removeComma)+raw.slice(end);
    else result=raw.slice(0,member)+raw.slice(end).replace(/^\s*,\s*/,'');
  } else if(start>=0) result=raw.slice(0,start)+JSON.stringify(value)+raw.slice(end);
  else {
    const at=first??closing, prefix=raw.slice(raw.indexOf('{')+1,at);
    result=raw.slice(0,at)+JSON.stringify(key)+': '+JSON.stringify(value)+(first===undefined?'':','+prefix)+raw.slice(at);
  }
  const changed=JSON.parse(result.replace(/^﻿/,''));
  if(changed[key]!==value) throw new Notice('写入前的校验未通过。');
  delete changed[key]; delete doc[key];
  if(JSON.stringify(changed)!==JSON.stringify(doc)) throw new Notice('其他字段发生变化，已停止。');
  return result;
}

export async function atomic(file,text,beforeRename=async()=>{}) {
  const tmp=join(dirname(file),`.${basename(file)}.${randomUUID()}.tmp`);
  const handle=await open(tmp,'wx',0o600);
  try {
    try {await handle.writeFile(text,'utf8');await handle.sync();} finally {await handle.close();}
    await beforeRename();
    await rename(tmp,file);
  } catch(e) {await unlink(tmp).catch(()=>{}); throw e;}
}

export async function config(root,sys) {
  if(!sys.installed) throw new Notice('未发现官方 Claude Desktop，请先安装原版。');
  if(!supportedOS(sys)) throw new Notice('当前系统或原版资源不在适配范围内。');
  if(sys.managed)throw new Notice('设备已有管理策略，请通过管理端更改。');
  if(!sys.active) throw new Notice('请先在原版配置并切换到第三方推理模式。');
  const lib=join(root,'configLibrary'); await directory(root); await directory(lib);
  const {obj:{appliedId}}=await documentAt(join(lib,'_meta.json'));
  if(!guid.test(appliedId)) throw new Notice('找不到生效的 3P 配置。');
  const profile=await documentAt(join(lib,appliedId+'.json'));
  const prefs=await documentAt(join(root,'config.json'));
  if(typeof profile.obj.inferenceProvider!=='string'||!profile.obj.inferenceProvider.trim()||profile.obj.selfHostedUrl||Object.keys(profile.obj).some(k=>/^(?:bootstrap|inferenceBootstrap|adminConsole|managedOverlay)/i.test(k))) throw new Notice('请使用本机非受管 3P 配置，或在管理端修改此配置。');
  const language=prefs.obj.locale, browser=profile.obj.builtinBrowserEnabled;
  if(profile.obj.computerUseEnabled!==undefined && typeof profile.obj.computerUseEnabled!=='boolean')throw new Notice('电脑操作配置值不正确，请先在原版中检查配置。');
  if((language!==undefined && (typeof language!=='string' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language))) || (browser!==undefined && typeof browser!=='boolean')) throw new Notice('偏好类型与原版不一致，请先在原版中保存配置。');
  return {profile,prefs,ref:hash(appliedId),language,browser,limited:Array.isArray(profile.obj.coworkEgressAllowedHosts) && !profile.obj.coworkEgressAllowedHosts.includes('*')};
}

export async function change({root,probe,kind,want,undo,record}) {
  const sys=await probe();
  if(sys.running) throw new Notice(waitForExit);
  if(sys.managed) throw new Notice('设备已有管理策略，请通过管理端更改。');
  const cfg=await config(root,sys);
  if(kind!=='language'&&kind!=='browser')throw new Notice('未知配置项。');
  if(want!=='restore'&&(kind==='browser'?typeof want!=='boolean':!['zh-Hans','zh-Hant','en-US'].includes(want)))throw new Notice('无效的配置值。');
  if(kind==='language' && (want==='zh-Hans' && (!sys.chinese || sys.webChinese!==true)||want==='zh-Hant'&&sys.webTraditional!==true)) throw new Notice('未检测到对应的官方 3P 中文资源，请在 3P Claude Desktop 语言菜单切换。');
  const key=kind==='browser'?'builtinBrowserEnabled':'locale', slot=kind==='browser'?'profile':'prefs';
  const doc=cfg[slot], current=doc.obj[key];
  if(want==='restore' && (!undo || undo.ref!==cfg.ref || current!==undo.to)) throw new Notice('配置已改变，无法安全还原。请刷新或在原版手动设置。');
  const next=want==='restore'?(undo.before??undefined):want;
  if(current===next) return;
  const raw=replaceSetting(doc.raw,key,next);
  const pending={ref:cfg.ref,before:undo?.ref===cfg.ref && undo.to===current ? undo.before : current??null,to:next??null};
  // Store only the old switch/locale, not a backup copy of the underlying file.
  if(want!=='restore') await record(pending);
  try {
    await atomic(doc.file, raw, async()=>{
      const again=await probe();
      if(again.running || again.managed) throw new Notice('客户端或管理策略已变动，请退出并刷新。');
      const check=await config(root,again);
      if(check.ref!==cfg.ref || check[slot].raw!==doc.raw) throw new Notice('原版刚更新了配置，请刷新后再试。');
    });
  } catch(e) { if(want!=='restore') await record(undo); throw e; }
  if(want==='restore' || pending.before===pending.to) await record(undefined);
}

export async function latest(arch,request=fetch) {
  if(!['x64','arm64'].includes(arch)) throw new Notice('不支持此安装架构。');
  const response=await request(`https://claude.ai/api/desktop/win32/${arch}/msix/latest/redirect`, {redirect:'manual',signal:AbortSignal.timeout(12500)});
  await response.body?.cancel();
  const target=new URL(response.headers.get('location')||'https://invalid.local/');
  const match=/^\/releases\/win32\/(x64|arm64)\/(\d+\.\d+\.\d+)\/[^/]+\.msix$/i.exec(target.pathname);
  if(![301,302,303,307,308].includes(response.status)||target.origin!=='https://downloads.claude.ai'||!match||match[1]!==arch) throw new Notice('暂时无法核实官网版本，请稍后重试。');
  return match[2];
}
