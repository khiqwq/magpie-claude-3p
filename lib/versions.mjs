// Windows only. The current launcher and the build pipeline are trust anchors;
// neither a file name nor a sidecar edition.json can authorize a switch/delete.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,open,readFile,readdir,realpath,rename,rmdir,unlink,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Notice,waitForExit} from './desktop.mjs';
import {digest,sha256,executableHeaders} from './runtime.mjs';
import {archiveHeaderBytes} from './edition.mjs';
import {windowsShell} from './windows.mjs';

const run=promisify(execFile);
const buildName=/^Claude-3P-(\d{1,5}\.\d{1,5}\.\d{1,5})-local-[a-f0-9]{16}$/;
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const desktopNames=['Claude-3P.exe','Claude-3P-Desktop.exe']; // Current and pre-1.5.1 trees.
const required=['Magpie-Voice.exe','version','resources/app.asar','resources/ion-dist.asar'];
const source=['version','arch','packageFullName','electron','sourceExe','sourceTree','sourceBlockMap','sourceSignature'];
const sameSource=(a,b)=>source.every(k=>a[k]===b[k]);
const backup=sum=>'Claude-3P-backup-'+sum.slice(0,16)+'.exe';
const identity=({folder,manifest,launcher})=>sha256([folder,manifest,launcher].join('\0'));
const unavailable='构建清单、启动器或文件不完整，已禁止操作。';
const stamp=s=>[s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs].join(':');

async function directory(path){
  const s=await lstat(path);
  assert(s.isDirectory()&&!s.isSymbolicLink()&&(await realpath(path)).toLowerCase()===path.toLowerCase());
  return s;
}
async function plain(path,limit=32*1024**2){
  const s=await lstat(path);
  assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=limit);
  const data=await readFile(path);
  assert(data.length===s.size&&stamp(await lstat(path))===stamp(s));
  return data;
}
async function exists(path){
  try{await lstat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}

// The .NET Framework compiler embeds exactly one managed resource. Follow the
// PE/CLR directories, never scan arbitrary bytes/appended JSON or load an EXE.
function embedded(bytes){
  const u16=i=>bytes.readUInt16LE(i),u32=i=>bytes.readUInt32LE(i);
  const pe=u32(60),opt=pe+24,sections=opt+u16(pe+20),count=u16(pe+6);
  assert(u16(0)===0x5a4d&&pe>=64&&u32(pe)===0x4550&&count>0&&count<=96);
  assert([0x10b,0x20b].includes(u16(opt)));
  const tables=opt+(u16(opt)===0x10b?96:112);
  assert(tables+15*8<=sections&&u32(tables-4)>=15);
  function offset(rva,size){
    assert(rva&&size);
    for(let i=0;i<count;i++){
      const at=sections+i*40,delta=rva-u32(at+12),start=u32(at+20)+delta;
      if(delta>=0&&delta+size<=u32(at+16)&&start+size<=bytes.length)return start;
    }
    throw Error('Invalid CLR directory');
  }
  const cli=offset(u32(tables+14*8),72);
  assert(u32(cli)>=72&&(u32(cli+16)&1));
  const metadata=offset(u32(cli+8),u32(cli+12));
  assert(u32(metadata)===0x424a5342&&bytes.subarray(metadata,metadata+u32(cli+12)).includes('edition.json\0'));
  const size=u32(cli+28),at=offset(u32(cli+24),size),length=u32(at);
  assert(length>0&&length<=16*1024**2&&size>=4+length&&size<4+length+16);
  return bytes.subarray(at+4,at+4+length);
}
function parseLauncher(bytes,receipt){
  const launcher=sha256(bytes);
  if(receipt)assert(launcher===receipt.launcher);
  const raw=embedded(bytes),manifest=sha256(raw);
  if(receipt)assert(manifest===receipt.manifest);
  const info=JSON.parse(raw.toString()),{folder,version,arch,files}=info;
  assert(typeof folder==='string'&&buildName.exec(folder)?.[1]===version&&typeof version==='string');
  if(receipt)assert(receipt.folder===folder);
  assert(['x64','arm64'].includes(arch)&&typeof info.packageFullName==='string'&&
    /^Claude_\d+\.\d+\.\d+\.\d+_(x64|arm64)__pzs8sxrjxfjjc$/.test(info.packageFullName)&&
    info.packageFullName.startsWith('Claude_'+version+'.')&&info.packageFullName.endsWith('_'+arch+'__pzs8sxrjxfjjc'));
  assert(/^\d+\.\d+\.\d+$/.test(info.electron)&&source.slice(4).every(k=>hash(info[k])));
  assert(info.locale==='zh-Hans'&&info.desktopTools==='local-tools-v2'&&[undefined,1].includes(info.managerVersion));
  assert([info.matched,info.traditional,info.total].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=info.total));
  assert(desktopNames.filter(k=>Object.hasOwn(files,k)).length===1);
  assert(required.every(k=>Object.hasOwn(files,k))&&!Object.hasOwn(files,'edition.json')&&Object.values(files).every(hash));
  return {launcher,manifest,folder,info};
}

export async function compiledLauncher(path,info){
  const build=parseLauncher(await plain(path));
  assert(build.manifest===sha256(info)&&build.info.managerVersion===1);
  return build;
}

// A fresh manifest can describe a stale Electron binary and a new archive.
// Cross-check the actual staged pair before writing anything to version history.
export async function verifyRuntimeArchives(dir,info,pe){
  const limit=512*1024**2,exe=desktopNames[0];
  const headers=executableHeaders(await plain(join(dir,exe),limit),info.files[exe],pe,info);
  for(const [name,expected] of Object.entries(headers)){
    const bytes=await plain(join(dir,'resources',name),limit);
    assert.equal(sha256(bytes),info.files['resources/'+name],`${name} 与构建清单不匹配`);
    assert.equal(sha256(archiveHeaderBytes(bytes)),expected,`${name} 归档头与 Electron 内置摘要不匹配`);
  }
}

// Paths used below come exclusively from directory enumeration, not the
// manifest. Include empty directories, duplicates, links and unexpected files
// in the rejection criteria. Listing counts bytes; mutations also hash them.
async function tree(root,build,full=false){
  const expected=new Map(Object.entries(build?.info.files??{})),parents=new Set();
  if(build)expected.set('edition.json',build.manifest);
  for(const name of expected.keys()){
    for(let i=name.indexOf('/');i!==-1;i=name.indexOf('/',i+1))parents.add(name.slice(0,i));
  }
  const files=[],dirs=[],signature=createHash('sha256');
  let size=0,valid=!!build;
  async function walk(path,prefix){
    assert(prefix.length<32768);
    await directory(path);
    for(const name of (await readdir(path)).sort()){
      assert(!/[\\/:*?"<>|\x00-\x1f]|[ .]$/.test(name)&&!/^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(name));
      const file=join(path,name),key=prefix+name,s=await lstat(file);
      assert(!s.isSymbolicLink());
      signature.update(key+'\0'+stamp(s)+'\0');
      if(s.isDirectory()){
        if(!parents.delete(key))valid=false;
        await walk(file,key+'/');
      }else{
        assert(s.isFile()&&s.nlink===1);
        size+=s.size;
        const sum=expected.get(key);
        if(!expected.delete(key))valid=false;
        else if((full||key==='edition.json')&&(await digest(file)!==sum||stamp(await lstat(file))!==stamp(s)))valid=false;
        files.push([file,stamp(s)]);
      }
    }
    dirs.push(path);
  }
  await walk(root,'');
  return {valid:valid&&!expected.size&&!parents.size,size,files,dirs,signature:signature.digest('hex')};
}

// DPAPI authenticates the separate private receipt book for this Windows user
// and plugin location. No key, command, filename or path comes from a manifest.
async function dpapi(op,data,root){
  const code=`$ErrorActionPreference='Stop';$env:PSModulePath=$PSHOME+'\\Modules';Add-Type -AssemblyName System.Security
    $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());$scope=[Text.Encoding]::UTF8.GetBytes($env:MP_SCOPE)
    $bytes=[Security.Cryptography.ProtectedData]::${op}($inputBytes,$scope,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Write([Convert]::ToBase64String($bytes))`;
  const p=run(windowsShell(),['-NoProfile','-NonInteractive','-Command',code],{
    windowsHide:true,timeout:15000,maxBuffer:2*1024**2,env:{...process.env,MP_SCOPE:'mp-versions-v1:'+root.toLowerCase()}
  });
  p.child.stdin.on('error',()=>{}).end(data.toString('base64'));
  const bytes=Buffer.from((await p).stdout,'base64');assert(bytes.length);return bytes;
}

function permissions(sys,active,build,current){
  const no=reason=>({canRestore:false,canRemove:false,reason});
  if(current)return no('当前构建，不能清理。');
  if(!build)return no(unavailable);
  if(!active||sys.editionFolder!==active.folder)return no('无法确认当前启动器，请先重新构建。');
  if(sys.running!==false||sys.officialRunning||sys.editionRunning||sys.otherEditionRunning)return no(waitForExit);
  if(sys.managed||sys.platform==='darwin')return no('当前环境不允许管理本地构建。');
  const canRestore=!!(sys.installed&&sys.editionReady&&sys.version===build.info.version&&sys.arch===build.info.arch&&sameSource(active.info,build.info));
  return {canRestore,canRemove:true,reason:canRestore?'':'与当前官方版或架构不匹配，仅可清理。'};
}

export class WindowsVersions {
  constructor(root,crypt=dpapi){
    this.root=root;this.crypt=crypt;
    this.private=join(root,'.mp-versions');this.book=join(this.private,'receipts.dat');
    this.launcher=join(root,'Claude-3P.exe');this.lock=join(root,'.mp-build.lock');
  }
  async receipts(){
    if(!await exists(this.private))return new Map();
    await directory(this.private);
    if(!await exists(this.book))return new Map();
    const bytes=await plain(this.book,1024**2),sum=sha256(bytes);
    if(this.cache?.sum!==sum){
      const list=JSON.parse((await this.crypt('Unprotect',bytes,this.root)).toString());
      assert(Array.isArray(list)&&list.every(r=>typeof r.folder==='string'&&buildName.test(r.folder)&&hash(r.launcher)&&hash(r.manifest)&&Number.isSafeInteger(r.created)&&r.created>0));
      this.cache={sum,list};
    }
    return new Map(this.cache.list.map(r=>[r.folder,r]));
  }
  async preserve(bytes){
    const path=join(this.root,backup(sha256(bytes)));
    await writeFile(path,bytes,{flag:'wx',mode:0o600}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    assert((await plain(path)).equals(bytes));
  }
  async replace(pending,launcherHash,old){
    // Windows can transiently hold newly written images. Do not unlink the
    // working launcher or overwrite a file changed during the retry interval.
    for(let attempt=0;;attempt++){
      assert(old?(await plain(this.launcher)).equals(old):!await exists(this.launcher));
      assert(sha256(await plain(pending))===launcherHash);
      try{return await rename(pending,this.launcher);}
      catch(e){
        if(attempt>=3||!['EBUSY','EPERM','EACCES'].includes(e.code))throw e;
        await delay(50*(attempt+1));
      }
    }
  }
  // Called only by buildWindows after --verify-edition on its *newly compiled*
  // output, while build.mjs owns .mp-build.lock. Never run an old or backup EXE.
  async publish({pending,launcherHash,info,createPrivateStage,pe}){
    await directory(this.root);
    const next=await compiledLauncher(pending,info);assert(next.launcher===launcherHash);
    assert(pe?.NtExecutable&&pe?.NtExecutableResource,'缺少 Electron 归档校验依赖');
    const records=await this.receipts();
    const record=async({folder,manifest,launcher,info},legacy)=>{
      const dir=join(this.root,folder),scan=await tree(dir,{info,manifest},legacy);
      assert(scan.valid&&!records.has(folder));
      if(!legacy)await verifyRuntimeArchives(dir,info,pe);
      const created=legacy?Math.trunc((await directory(dir)).birthtimeMs):Date.now();
      records.set(folder,{folder,manifest,launcher,created,signature:scan.signature});
    };
    // Reject a mismatched runtime before even preserving a launcher or sealing a receipt.
    await record(next,false);
    const old=await exists(this.launcher)?await plain(this.launcher):null;
    if(old){
      await this.preserve(old);
      // v1.4: only the previously active launcher may seed a missing receipt.
      // The new build supplies the independently verified MSIX source proof.
      try{
        const prior=parseLauncher(old);
        if(!prior.info.managerVersion&&!records.has(prior.folder)&&sameSource(prior.info,next.info))await record(prior,true);
      }catch{/* Older, foreign or damaged builds stay read-only. */}
    }
    if(!await exists(this.private))await createPrivateStage(this.private);
    await directory(this.private);
    const sealed=await this.crypt('Protect',Buffer.from(JSON.stringify([...records.values()])),this.root);
    assert(sealed.length>0&&sealed.length<=1024**2);
    const temp=join(this.private,randomUUID()+'.tmp');
    await writeFile(temp,sealed,{flag:'wx',mode:0o600});
    try{await rename(temp,this.book);}finally{await unlink(temp).catch(()=>{});}
    assert((await this.receipts()).get(next.folder)?.launcher===launcherHash);
    await this.replace(pending,launcherHash,old);
  }
  async list(sys){
    await directory(this.root);
    const records=await this.receipts().catch(()=>new Map());
    let active,pointed;
    try{
      pointed=parseLauncher(await plain(this.launcher));
      const receipt=records.get(pointed.folder);
      if(receipt&&identity(receipt)===identity(pointed))active=pointed;
    }catch{/* Unknown active launcher: no mutations. */}
    const result=[];
    for(const folder of await readdir(this.root)){
      const match=buildName.exec(folder);if(!match)continue;
      const path=join(this.root,folder),r=records.get(folder),current=folder===sys.editionFolder||folder===pointed?.folder;
      const item={id:identity(r??{folder}),version:match[1],arch:'',created:r?.created??0,size:0,current,canRestore:false,canRemove:false,reason:unavailable};
      try{
        const s=await directory(path);if(!r)item.created=Math.trunc(s.birthtimeMs);
        let build;
        if(current&&pointed?.folder===folder)build=pointed;
        else if(r){
          try{build=parseLauncher(await plain(join(this.root,backup(r.launcher))),r);}
          catch{/* Keep showing the footprint even if the backup is missing. */}
        }
        if(build)item.arch=build.info.arch;
        let scan=await tree(path,build);
        // Metadata is a listing optimization only, never a substitute for the
        // unconditional content checks in change().
        if(!current&&scan.valid&&scan.signature!==r.signature)scan=await tree(path,build,true);
        item.size=scan.size;
        Object.assign(item,permissions(sys,active,scan.valid?build:null,current));
        if(!r&&!current)item.reason='缺少可信构建收据，仅供查看。';
      }catch{/* Never expose filesystem errors or paths. */}
      result.push(item);
    }
    return result.sort((a,b)=>Number(b.current)-Number(a.current)||b.created-a.created);
  }
  async change(action,id,{probe}){
    if(!['rollback','remove'].includes(action)||!hash(id))throw new Notice('请选择有效的历史构建。');
    let lock;
    try{
      await directory(this.root);
      try{lock=await open(this.lock,'wx',0o600);}catch(e){if(e.code==='EEXIST')throw new Notice('已有构建或版本操作，请稍后重试。');throw e;}
      await lock.writeFile(String(process.pid));
      const owned=stamp(await lock.stat());
      const records=await this.receipts(),r=[...records.values()].find(row=>identity(row)===id);
      if(!r)throw new Notice('未找到可信构建收据，请刷新后重试。');
      const approved=this.cache.sum;
      const old=await plain(this.launcher),active=parseLauncher(old),current=records.get(active.folder);
      assert(current&&identity(current)===identity(active));
      if(active.folder===r.folder)throw new Notice('不能操作当前构建。');
      const path=join(this.root,r.folder),saved=join(this.root,backup(r.launcher));
      const bytes=await plain(saved),build=parseLauncher(bytes,r);
      const guard=async()=>{
        assert((await plain(this.launcher)).equals(old));
        const sys=await probe();
        const state=permissions(sys,active,build,sys.editionFolder===r.folder);
        if(!(action==='rollback'?state.canRestore:state.canRemove))throw new Notice(state.reason);
        assert(stamp(await lstat(this.lock))===owned&&(await plain(this.launcher)).equals(old)&&(await plain(saved)).equals(bytes));
        await directory(this.private);
        assert(sha256(await plain(this.book,1024**2))===approved);
      };
      await guard();
      const before=await tree(path,build,true);assert(before.valid);
      await guard();
      const temp=join(this.private,randomUUID());
      if(action==='rollback'){
        await this.preserve(old);
        await writeFile(temp,bytes,{flag:'wx',mode:0o600});
        try{
          const now=await tree(path,build);assert(now.valid&&now.signature===before.signature);
          await this.replace(temp,r.launcher,old);
        }finally{await unlink(temp).catch(()=>{});}
        return '已回退到所选本地构建。';
      }
      // Quarantine atomically so even an old shortcut cannot start this tree.
      // Never use recursive rm: recheck after the move, then unlink only the
      // exact enumerated files. A new/unrecognized entry prevents rmdir.
      await rename(path,temp);
      try{
        await guard(); // A legacy shortcut could have raced the quarantine.
        const now=await tree(temp,build);assert(now.valid&&now.signature===before.signature);
        assert((await plain(this.launcher)).equals(old));
        for(const [file,expected] of now.files){
          assert((await realpath(file)).toLowerCase()===file.toLowerCase()&&stamp(await lstat(file))===expected);
          await unlink(file);
        }
        for(const dir of now.dirs)await rmdir(dir);
      }catch(e){if(!await exists(path))await rename(temp,path);throw e;}
      return '已清理所选历史构建。';
    }catch(e){if(e instanceof Notice)throw e;throw new Notice('版本操作未完成，请检查文件完整性、占用情况及目录权限。');}
    finally{
      if(lock){
        const own=await lock.stat().catch(()=>null);await lock.close().catch(()=>{});
        if(own&&await lstat(this.lock).then(s=>stamp(s)===stamp(own),()=>false))await unlink(this.lock).catch(()=>{});
      }
    }
  }
}

const windows=new WindowsVersions(dirname(dirname(fileURLToPath(import.meta.url))));
export async function publishVersion(options){return windows.publish(options);}
export async function listVersions(sys){
  if(process.platform!=='win32'||sys.platform==='darwin')return [];
  try{return await windows.list(sys);}catch{throw new Notice('无法读取本地构建历史。');}
}
export async function changeVersion(action,id,{probe}){
  if(process.platform!=='win32')throw new Notice('此操作仅适用于 Windows。');
  return windows.change(action,id,{probe});
}
