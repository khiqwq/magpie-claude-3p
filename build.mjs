// Explicit build only. No postinstall, prebuilt launcher or global dependencies.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir,mkdtemp,rm,statfs,open,copyFile,lstat,realpath} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {scratchPath,windowsNpmCli} from './lib/windows.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const win=process.platform==='win32';
const run=promisify(execFile);
const log=message=>console.log('3P: '+message);
let failure='无法准备本地构建，请检查插件目录权限。';
// One stage per operation, not per download tick. Keep the readable 3P lines
// for CLI / older plugin hosts; the page only consumes numeric progress fields.
const count=win?19:7;
let index=0,stage='';
function report(message,error,bytes){
  failure=error;
  if(stage!==message){stage=message;log(message);}
  const data={index,count};
  if(bytes){data.received=bytes.received;data.total=bytes.total;}
  console.log('3P-PROGRESS: '+JSON.stringify(data));
}
function step(message,error){index++;report(message,error);}

async function dependencies(temp){
  const dir=join(temp,'deps'),pkg=join(dir,'package.json');await mkdir(dir);
  const lock=join(root,'edition-deps.lock.json');
  const {dependencies}=JSON.parse(await readFile(lock,'utf8')).packages[''];
  await copyFile(lock,join(dir,'package-lock.json'));
  await writeFile(pkg,JSON.stringify({name:'deps',private:true,dependencies}),{flag:'wx'});
  const args=['ci','--prefix',dir,'--ignore-scripts','--no-fund','--no-audit','--registry=https://registry.npmjs.org/'];
  if(win)args.unshift(await windowsNpmCli());
  await run(win?process.execPath:'npm',args,{cwd:dir,timeout:180000,windowsHide:true});
  return createRequire(pkg);
}
async function build(temp){
  failure='仅支持 Windows 11 x64/ARM64 或 macOS，需安装 Node.js 24+。';
  if((!win&&process.platform!=='darwin')||parseInt(process.versions.node)<24)throw Error();
  failure='构建源码不完整，请检查插件文件。';
  const {config,dataRoot}=await import('./lib/desktop.mjs');
  const {windowsInstallation}=await import('./lib/windows.mjs');
  const {runtime,verifySource}=await import('./lib/runtime.mjs');
  const {buildWeb}=await import('./lib/web-build.mjs');
  const {createIcon}=await import('./lib/icon.mjs');
  step('检查原版与 3P 配置','请检查官方安装、系统架构和本机非受管 3P 配置。');
  const mac=win?null:await import('./lib/mac.mjs');
  const {sys,source}=win?await windowsInstallation(true):{sys:await mac.macNative('--probe'),source:await mac.macNative('--resources')};
  if(!sys.installed||!sys.supported||!sys.active||sys.managed)throw Error();
  const profile=win?await config(dataRoot(),sys):null;
  const space=await statfs(root),scratch=await statfs(temp);
  const split=win&&(await lstat(root)).dev!==(await lstat(temp)).dev;
  // With a separate scratch volume the project only receives the verified
  // edition (~820 MiB on x64), launcher and receipts. Keep both checks.
  if(scratch.bavail*scratch.bsize<2*1024**3||space.bavail*space.bsize<(split?1.5:2)*1024**3){
    failure=split?'临时盘需至少 2 GiB，成品盘需至少 1.5 GiB。':'请在构建盘留出至少 2 GiB 空间。';throw Error();
  }
  let original;
  if(win){
    step('核验签名 MSIX 文件集和 Electron 版本','原版安装文件或运行时版本未通过校验，请检查官方安装。');
    original=await verifySource(source);
  }
  step('下载并校验构建依赖','构建依赖安装失败，请检查 npm、网络和磁盘空间。');
  const req=await dependencies(temp);
  step('从官方安装生成反色图标','无法识别原版图标，未替换已有版本。');
  const {icon,previews}=await createIcon({source:source.resources,temp,PNG:req('pngjs').PNG});
  const transform=opts=>buildWeb({...opts,convert:req('opencc-js/cn2t').Converter({from:'cn',to:'twp'})});
  if(win){
    // Do the compatibility work once, before spending time on the large ZIP.
    const getStock=()=>{
      step(process.env.MAGPIE_ELECTRON_ZIP?'读取指定的官方 Electron 发行包':'获取匹配的官方 Electron 发行包','无法获取 Electron 发行包或校验表，请检查网络、离线文件与发行版本。');
      return runtime(temp,source,(message,error,bytes)=>{
        if(bytes||message.startsWith('网络传输失败'))report(message,error,bytes);
        else step(message,error);
      });
    };
    failure='Windows 本地构建未完成，请检查原版结构与构建环境。';
    const {buildWindows}=await import('./build-edition.mjs');
    await buildWindows({source,original,profile,getStock,temp,icon,transform,step});
  }else{
    failure='macOS 本地构建未完成，请检查原版结构与构建环境。';
    await mac.buildMac({transform,icon,log:message=>step(message,failure)});
  }
  // Never publish thumbnails from a failed build or undo a verified launcher
  // switch just because a UI file is locked.
  try{await (await import('./lib/app-icons.mjs')).publishIcons(previews);}
  catch{log('客户端构建成功，但本地图标未更新，请检查插件目录写入权限。');}
}
const lock=join(root,'.mp-build.lock');
let handle,temp;
try{
  handle=await open(lock,'wx',0o600);
  await handle.writeFile(String(process.pid));
  let base=root;
  if(win&&process.env.MAGPIE_BUILD_TEMP){
    // CLI only. Use an existing private, local, non-junction directory; the
    // only directory removed below is the fresh random child we create here.
    failure='请将 MAGPIE_BUILD_TEMP 指向已有的非系统盘私有目录，不能使用链接或联接点。';
    const requested=scratchPath(process.env.MAGPIE_BUILD_TEMP);
    const dir=await lstat(requested);
    if(!dir.isDirectory()||dir.dev===(await lstat(process.env.SystemRoot)).dev||
      (await realpath(requested)).toLowerCase()!==requested.toLowerCase())throw Error();
    base=requested;
  }
  temp=await mkdtemp(join(base,'.mp-build-'));
  // This must precede even the first PowerShell probe on a source-only install.
  Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp,npm_config_cache:join(temp,'npm-cache'),
    npm_config_logs_dir:join(temp,'npm-logs'),npm_config_update_notifier:'false',PSModuleAnalysisCachePath:join(temp,'ps-cache')});
  await build(temp);
  log('构建成功');
}catch(e){
  log(!handle&&e.code==='EEXIST'?'已有构建任务，请等待完成。':failure);process.exitCode=1;
}finally{
  // A cleanup error after the atomic switch must not report a failed build.
  if(temp)await rm(temp,{recursive:true,force:true,maxRetries:4}).catch(()=>log('临时构建目录尚未清理。'));
  if(handle){await handle.close().catch(()=>{});await rm(lock,{force:true}).catch(()=>log('构建锁未能清理。'));}
}
