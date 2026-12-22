// Windows build-time trust boundary. No npm dependencies, no Desktop execution.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {createReadStream,lstatSync} from 'node:fs';
import {readFile,lstat,readdir,mkdir,realpath,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import assert from 'node:assert/strict';
import {windowsShell} from './windows.mjs';

const run=promisify(execFile);
const zipLimit=512*1024**2;
const pins={
  '45.7.0':{
    x64:{size:158514720,zip:'911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82',
      tree:'e83a9e7889af5b8a283f90de950b65ed899e65b6690eab82adfbd940e92d65fd',
      exe:'ec4ab5bd768c11b5aa5768faabe122ccd007ebb17718c8280cff4b5c608bbe7e'},
    arm64:{zip:'b4756526bc623e05e30449d5b514f7bd80e4b0c9179bffd0ef3898d88b6f3c4f',
      tree:'b0575f41b21046a835491d0d59368ada45464c60040ede8f8e961570de03e778',
      exe:'bbd82a46939f7164ffe6bfbe95160383b5d8de267b54b0faf4a7b157d19cdf79'}
  }
};
const sumPattern=/^[a-f0-9]{64}$/;
const stable=/^[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const sha256=data=>createHash('sha256').update(data).digest('hex');
export async function digest(path){
  const h=createHash('sha256');for await(const b of createReadStream(path))h.update(b);return h.digest('hex');
}
export function release(version,arch){
  assert(typeof version==='string'&&version.length<=64&&stable.test(version)&&['x64','arm64'].includes(arch));
  const name=`electron-v${version}-win32-${arch}.zip`;
  return {name,url:`https://github.com/electron/electron/releases/download/v${version}/`,pin:pins[version]?.[arch]};
}
export function releaseDigest(text,version,arch){
  const {name}=release(version,arch);
  const matches=text.split(/\r?\n/).filter(line=>line.endsWith(name));
  assert(matches.length===1&&matches[0].slice(66)===name&&/^[a-f0-9]{64} [ *]/.test(matches[0]));
  return matches[0].slice(0,64);
}

// Confirm the PE machine and the Electron version built into the executable,
// independently of the MSIX version and the adjacent Electron 'version' file.
export function checkExecutable(bytes,version,arch){
  release(version,arch);
  const offset=bytes.readUInt32LE(0x3c);
  assert(bytes.readUInt16LE(0)===0x5a4d&&offset>=64&&bytes.readUInt32LE(offset)===0x4550);
  assert(bytes.readUInt16LE(offset+4)===(arch==='x64'?0x8664:0xaa64)&&bytes.readUInt16LE(offset+24)===0x20b);
  const marker=Buffer.from('Electron/');let pos=-1,seen=false;
  while((pos=bytes.indexOf(marker,pos+1))!==-1){
    const start=pos+marker.length;
    const value=bytes.subarray(start,start+66).toString('latin1');
    if(!/^\d/.test(value))continue;
    assert(value.startsWith(version+'\0'));seen=true;
  }
  assert(seen);
}

export const desktopArchives=Object.freeze(['app.asar','ion-dist.asar']);

// Only parse the PE resource table. Never load or execute a staged binary.
export function executableHeaders(bytes,expected,{NtExecutable,NtExecutableResource},source){
  assert.equal(sha256(bytes),expected);
  checkExecutable(bytes,source.electron,source.arch);
  const parsed=NtExecutable.from(bytes,{ignoreCert:true});
  const records=NtExecutableResource.from(parsed).entries.filter(e=>e.type==='INTEGRITY'&&e.id==='ELECTRONASAR');
  assert.equal(records.length,1);
  const values=JSON.parse(Buffer.from(records[0].bin).toString('utf8'));
  assert(Array.isArray(values)&&values.length===desktopArchives.length);
  return Object.fromEntries(desktopArchives.map(name=>{
    const item=values.find(e=>e.file==='resources\\'+name);
    assert(item?.alg==='SHA256'&&typeof item.value==='string'&&sumPattern.test(item.value));
    return [name,item.value];
  }));
}

function safeName(name){
  return typeof name==='string'&&name.split('/').every(part=>part&&!/[\\:*?"<>|\x00-\x1f]|[ .]$/.test(part)&&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}
function table(rows){
  assert(Array.isArray(rows)&&rows.length);
  const seen=new Set(),files=Object.create(null);
  for(const {name,hash} of rows){
    assert(safeName(name)&&sumPattern.test(hash)&&!seen.has(name.toLowerCase()));
    seen.add(name.toLowerCase());files[name]=hash;
  }
  return files;
}
export async function inventory(dir,{packageFiles=false}={}){
  const rows=[];
  async function walk(path,prefix){
    const st=await lstat(path);
    assert(st.isDirectory()&&!st.isSymbolicLink()&&(await realpath(path)).toLowerCase()===path.toLowerCase());
    for(const name of await readdir(path)){
      assert(safeName(name));
      const file=join(path,name),entry=await lstat(file);
      assert(!entry.isSymbolicLink());
      if(entry.isDirectory())await walk(file,prefix+name+'/');
      else{
        // MSIX single-instancing creates legitimate hard links across package
        // versions. Generated programs and stock extraction must have none.
        assert(entry.isFile()&&(packageFiles||entry.nlink===1));
        rows.push({name:prefix+name,hash:await digest(file)});
      }
    }
  }
  await walk(dir,'');return table(rows);
}
export function treeDigest(files){
  return sha256(Object.keys(files).sort().map(name=>files[name]+' '+name+'\n').join(''));
}
export async function verifySource(source){
  const {root,version,arch,packageFullName,electron,proof}=source;
  release(electron,arch);
  assert(/^\d+\.\d+\.\d+$/.test(version)&&/^Claude_\d+\.\d+\.\d+\.\d+_(x64|arm64)__pzs8sxrjxfjjc$/.test(packageFullName));
  assert(packageFullName.startsWith('Claude_'+version+'.')&&packageFullName.endsWith('_'+arch+'__pzs8sxrjxfjjc'));
  assert(sumPattern.test(proof.blockMap)&&sumPattern.test(proof.signature));
  const expected=table(proof.files),actual=Object.create(null);
  for(const name of ['AppxManifest.xml','assets/Square310x310Logo.scale-400.png'])actual[name]=await digest(join(root,name));
  const app=join(root,'app');
  const files=await inventory(app,{packageFiles:true});
  for(const [name,sum] of Object.entries(files))actual['app/'+name]=sum;
  assert.deepEqual(actual,expected);
  const exe=await readFile(join(app,'claude.exe'));
  assert(sha256(exe)===files['claude.exe']&&(await readFile(join(app,'version'),'utf8')).trim()===electron);
  checkExecutable(exe,electron,arch);
  const resources=Object.create(null);
  for(const [name,sum] of Object.entries(files))if(name.startsWith('resources/'))resources[name.slice(10)]=sum;
  assert(resources['app.asar']&&resources['ion-dist.asar']);
  return {exe:files['claude.exe'],resources,tree:treeDigest(files)};
}

// Measure the file written by curl/gh, not their diagnostic output. For curl,
// wait for the asset response: a redirect body is not part of the download.
export async function trackZip(file,transfer,{report,total},curl=false){
  let timer,received=-1;
  function update(size){
    if(size<=received)return;
    received=size;
    if(size>total)total=undefined;
    report(total?{received,total}:{received});
  }
  function sample(){
    let info;
    try{info=lstatSync(file);}catch{return;} // Not created yet, or temporarily locked.
    if(!info.isFile()||info.nlink!==1)return;
    if(info.size>zipLimit){transfer.child.kill();return;}
    update(info.size);
  }
  function start(){update(0);timer=setInterval(sample,350);}
  if(curl){
    let pending='';
    transfer.child.stdout.on('data',chunk=>{
      if(timer)return;
      const blocks=(pending+chunk).split(/\r?\n\r?\n/);pending=blocks.pop();
      for(const block of blocks){
        if(!/^HTTP\/[\d.]+ 200(?:\s|$)/.test(block))continue;
        const lengths=block.match(/^content-length:.*$/gim);
        if(!total&&lengths?.length===1&&!/^transfer-encoding:/im.test(block)){
          const size=Number(/^content-length:[ \t]*(\d+)[ \t]*$/i.exec(lengths[0])?.[1]);
          if(Number.isSafeInteger(size)&&size>0&&size<=zipLimit)total=size;
        }
        start();break;
      }
    });
  }else start();
  try{
    const result=await transfer;
    if(timer)sample();
    return result;
  }finally{clearInterval(timer);}
}

// Use the system curl (including its system trust store), not an npm mirror,
// gh credentials, a local .curlrc, or a program resolved from the project.
async function download(temp,url,name,limit,progress){
  const dest=join(temp,name,name);
  await mkdir(dirname(dest));
  for(let i=0;i<4;i++){
    const u=new URL(url);
    assert(['https://github.com','https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'].includes(u.origin)&&!u.username&&!u.password);
    const transfer=run(join(process.env.SystemRoot,'System32','curl.exe'),[
      '-q','--fail','--silent','--proto','=https','--connect-timeout','30','--max-time','300','--max-filesize',String(limit),
      ...(progress?['--suppress-connect-headers','--dump-header','-']:[]),
      '--output',dest,'--write-out','\\n%{http_code}\\n%{redirect_url}',u.href
    ],{cwd:temp,windowsHide:true,timeout:310000});
    // Keep headers and signed redirects private, even on a subprocess error.
    const {stdout}=await (progress?trackZip(dest,transfer,progress,true):transfer).catch(({code})=>{
      throw Object.assign(Error('发行包传输失败'),{code});
    });
    const [status,next]=stdout.split(/\r?\n/).slice(-2);
    if(status==='200')return dest;
    assert(['301','302','303','307','308'].includes(status)&&next);url=next;
    // The next response may send its headers well before its first body bytes.
    await rm(dest,{force:true});
  }
  throw Error('发行地址异常');
}

// Compute the ZIP hash on a read-locked stream BEFORE opening the archive.
// Hash entries directly from that same stream, then compare the exact set of
// extracted files against these authenticated contents, even for new releases.
const extract=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$env:PSModulePath=Join-Path $PSHOME 'Modules'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$sha=[Security.Cryptography.SHA256]::Create()
function Digest($stream){[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}
$inputFile=[IO.File]::Open($env:MP_ZIP,'Open','Read','Read')
try{
  if((Digest $inputFile) -cne $env:MP_DIGEST){throw 'Bad ZIP digest'}
  $inputFile.Position=0
  $archive=[IO.Compression.ZipArchive]::new($inputFile,'Read')
  try{
    $files=foreach($entry in $archive.Entries){
      $name=$entry.FullName.Replace('\','/')
      if($name.EndsWith('/') -and !$entry.Length){continue}
      foreach($part in $name.Split('/')){
        if(!$part -or $part -match '[:*?"<>|\x00-\x1f]|[ .]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)'){throw 'Invalid entry'}
      }
      $path=[IO.Path]::GetFullPath([IO.Path]::Combine($env:MP_STOCK,$name))
      if(!$path.StartsWith($env:MP_STOCK+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid destination'}
      [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
      $stream=$entry.Open()
      try{$hash=Digest $stream}finally{$stream.Dispose()}
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$path,$false)
      [pscustomobject]@{name=$name;hash=$hash}
    }
    ConvertTo-Json -InputObject @($files) -Compress
  }finally{$archive.Dispose()}
}finally{$inputFile.Dispose()}`;

export async function unpackStock(temp,zip,expected){
  assert(sumPattern.test(expected));
  const stock=join(temp,'stock');
  await mkdir(stock);
  const {stdout}=await run(windowsShell(),['-NoProfile','-NonInteractive','-Command',extract],{
    cwd:temp,windowsHide:true,timeout:300000,maxBuffer:16*1024*1024,
    env:{...process.env,TEMP:temp,TMP:temp,TMPDIR:temp,PSModuleAnalysisCachePath:join(temp,'ps-cache'),MP_ZIP:zip,MP_DIGEST:expected,MP_STOCK:stock}
  });
  const files=await inventory(stock);
  assert.deepEqual(files,table(JSON.parse(stdout.replace(/^﻿/,''))));
  return files;
}

export async function runtime(temp,{electron,arch},progress=()=>{}){
  const {name,url,pin}=release(electron,arch);
  const sums='SHASUMS256.txt';
  const expected=pin?.zip??releaseDigest(await readFile(await download(temp,url+sums,sums,2**20),'utf8'),electron,arch);
  // A manual or cached ZIP is data, never a runtime path. Require the same
  // digest and stock inventory; no HTTP endpoint accepts a filesystem path.
  let zip=process.env.MAGPIE_ELECTRON_ZIP;
  if(!zip){
    const total=pin?.size;
    try{
      zip=await download(temp,url+name,name,zipLimit,{total,report:bytes=>
        progress('获取匹配的官方 Electron 发行包','无法获取 Electron 发行包或校验表，请检查网络、离线文件与发行版本。',bytes)});
    }catch(error){
      if(![6,7,18,22,28,35,52,55,56,92].includes(error.code)||!process.env.ProgramFiles)throw error;
      // Only retry a failed transfer. Do not retry or ignore bad checksums,
      // unexpected redirects, or certificate/size validation failures.
      const gh=join(process.env.ProgramFiles,'GitHub CLI','gh.exe');
      if(!(await lstat(gh).catch(()=>null))?.isFile())throw error;
      zip=join(temp,'github-release',name);await mkdir(dirname(zip));
      const transfer=run(gh,['release','download','v'+electron,'--repo','github.com/electron/electron','--pattern',name,'--output',zip],
        {cwd:temp,windowsHide:true,timeout:310000,env:{...process.env,GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',GH_CACHE_DIR:join(temp,'gh-cache')}});
      await trackZip(zip,transfer,{total,report:bytes=>
        progress('网络传输失败，改用 GitHub CLI 重试','无法下载指定的 Electron 发行包，请检查网络或指定已下载的官方 ZIP。',bytes)})
        .catch(()=>{throw Error('发行包传输失败');});
    }
  }
  progress('校验 Electron 发行摘要与解压文件','Electron 文件或摘要不匹配，请从官方发行页重新获取，未切换版本。');
  const info=await lstat(zip);
  assert(info.isFile()&&info.nlink===1&&info.size<=zipLimit&&(!pin?.size||info.size===pin.size));
  const files=await unpackStock(temp,zip,expected),exe=files['electron.exe'];
  assert(exe&&files.version&&(await readFile(join(temp,'stock','version'),'utf8')).trim()===electron);
  if(pin)assert(treeDigest(files)===pin.tree&&exe===pin.exe);
  return {files,zip:expected};
}
