// Build an unsigned, isolated Windows edition. The registered application is
// strictly an input. Publish by replacing only the verified local launcher.
import {createReadStream,createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {archiveView,archiveHeaderBytes,integrity,sha} from './lib/edition.mjs';
import {buildDesktopArchive,toolsVersion} from './lib/desktop-tools.mjs';
import {config,dataRoot} from './lib/desktop.mjs';
import {windowsInstallation,windowsShell} from './lib/windows.mjs';
import {inventory,digest,verifySource,checkExecutable,desktopArchives as archives,executableHeaders} from './lib/runtime.mjs';
import {buildVoice} from './lib/voice.mjs';
import {compiledLauncher,publishVersion} from './lib/versions.mjs';

const here=dirname(fileURLToPath(import.meta.url));
// Electron's Windows toast shortcut uses the same-named launcher one level
// above the versioned EXE, and ProductName for the Start menu entry.
const binary='Claude-3P.exe';

async function verifyArchive(path,name,hash,files){
  const bytes=await readFile(path);
  const {header,entries}=archiveView(bytes,{allowUnpacked:name==='app.asar'});
  assert.equal(sha(archiveHeaderBytes(bytes)),hash,`${name} 归档头与 Electron 内置摘要不匹配`);
  for(const {bytes:data,e} of entries.values()){
    const expected=integrity(data);
    if(!data.length&&e.integrity?.blocks?.length===1)expected.blocks=[expected.hash];
    assert.deepEqual(e.integrity,expected);
  }
  // Unpacked native binaries are Authenticode-signed *after* the ASAR was
  // authored. Their final bytes are authenticated by the signed MSIX map;
  // also require that the transformed ASAR retains their original metadata.
  const unpacked=Object.create(null);
  function walk(dir,prefix){
    for(const [part,entry] of Object.entries(dir.files)){
      const key=prefix+part;
      if(entry.files)walk(entry,key+'/');
      else if(entry.unpacked){assert(Object.hasOwn(files,name+'.unpacked/'+key));unpacked[key]=entry;}
    }
  }
  walk(header,'');
  return {sum:sha(bytes),unpacked};
}
async function verifyOriginal(source,original,pe){
  const headers=executableHeaders(await readFile(join(source.root,'app','claude.exe')),original.exe,pe,source);
  const unpacked={};
  for(const name of archives){
    const record=await verifyArchive(join(source.resources,name),name,headers[name],original.resources);
    assert.equal(record.sum,original.resources[name]);unpacked[name]=record.unpacked;
  }
  return unpacked;
}
// Only this fuse differs between the two verified Windows layouts. Never
// enable extra file:// privileges for a source that has turned them off.
export function fileProtocolPrivileges(wire,{FuseState,FuseVersion,FuseV1Options}){
  const value=wire[FuseV1Options.GrantFileProtocolExtraPrivileges];
  assert(wire.version===FuseVersion.V1&&(value===FuseState.ENABLE||value===FuseState.DISABLE),'不支持的文件协议安全选项');
  return value===FuseState.ENABLE;
}
async function packageRuntime({temp,source,stage,icon,stock,pe,fuses},hashes){
  const {NtExecutable,NtExecutableResource,Resource,Data}=pe;
  const {flipFuses,getCurrentFuseWire,FuseVersion,FuseV1Options:F}=fuses;
  const src=await readFile(join(temp,'stock','electron.exe'));
  assert.equal(sha(src),stock.files['electron.exe']);
  checkExecutable(src,source.electron,source.arch);
  const image=NtExecutable.from(src),res=NtExecutableResource.from(image);
  assert(!res.entries.some(e=>e.type==='INTEGRITY'&&e.id==='ELECTRONASAR'));
  const [vi]=Resource.VersionInfo.fromEntries(res.entries),[lang]=vi.getAllLanguagesForStringValues();
  const version=source.version.split('.').map(Number);
  vi.setFileVersion(...version,0);vi.setProductVersion(...version,0);
  vi.setStringValues(lang,{CompanyName:'Local build',FileDescription:'3P Claude',ProductName:'3P Claude',InternalName:'Magpie 3P Desktop',OriginalFilename:binary,ProductVersion:source.version,FileVersion:source.version});
  vi.outputToResourceEntries(res.entries);
  const [group]=Resource.IconGroupEntry.fromEntries(res.entries);
  const ico=Data.IconFile.from(await readFile(icon));
  Resource.IconGroupEntry.replaceIconsForResource(res.entries,group.id,group.lang,ico.icons.map(i=>i.data));
  const seals=archives.map(name=>({file:'resources\\'+name,alg:'SHA256',value:hashes[name]}));
  const bin=new TextEncoder().encode(JSON.stringify(seals)).buffer;
  res.entries.push({type:'INTEGRITY',id:'ELECTRONASAR',bin,lang:lang.lang,codepage:lang.codepage});
  res.outputResource(image);
  const out=join(stage,binary);
  await writeFile(out,Buffer.from(image.generate()),{flag:'wx'});
  const sourceWire=await getCurrentFuseWire(join(source.root,'app','claude.exe'));
  const count=await flipFuses(out,{
    version:FuseVersion.V1,strictlyRequireAllFuses:true,
    [F.RunAsNode]:false,[F.EnableCookieEncryption]:true,[F.EnableNodeOptionsEnvironmentVariable]:false,
    [F.EnableNodeCliInspectArguments]:false,[F.EnableEmbeddedAsarIntegrityValidation]:true,
    [F.OnlyLoadAppFromAsar]:true,[F.LoadBrowserProcessSpecificV8Snapshot]:false,
    [F.GrantFileProtocolExtraPrivileges]:fileProtocolPrivileges(sourceWire,fuses),[F.WasmTrapHandlers]:true
  });
  assert.equal(count,1);
  assert.deepEqual(await getCurrentFuseWire(out),sourceWire);
  const sum=await digest(out);
  assert.deepEqual(executableHeaders(await readFile(out),sum,pe,source),hashes);
  return sum;
}
function createPrivateStage(stage){
  // Do not inherit write access from shared Downloads folders. Only this new
  // program directory gets a private ACL. The parent and original are untouched.
  const code=`$ErrorActionPreference='Stop'; $p=$env:MP_BUILD_STAGE; if(Test-Path -LiteralPath $p){throw 'Output exists'};
    $acl=New-Object System.Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($true,$false);
    $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;
    foreach($sid in @($user, [System.Security.Principal.SecurityIdentifier]'S-1-5-18', [System.Security.Principal.SecurityIdentifier]'S-1-5-32-544')){
      $rule=[System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); $acl.AddAccessRule($rule)
    }; [void][System.IO.Directory]::CreateDirectory($p,$acl); if(!(Get-Acl -LiteralPath $p).AreAccessRulesProtected){throw 'ACL verification failed'}`;
  execFileSync(windowsShell(),['-NoProfile','-NonInteractive','-Command',code],{windowsHide:true,stdio:'pipe',env:{...process.env,MP_BUILD_STAGE:stage}});
}

export function compileLauncher(stage,icon,output){
  const fw=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319');
  const md=join(process.env.SystemRoot,'System32','WinMetadata');
  const refs=['System.Web.Extensions','System.Drawing','System.Windows.Forms','System.Runtime','System.Runtime.WindowsRuntime',
    ...['WindowsBase','UIAutomationClient','UIAutomationTypes'].map(n=>join(fw,'WPF',n))];
  const args=['/nologo','/target:winexe','/platform:anycpu','/optimize+','/utf8output','/codepage:65001',
    '/win32icon:'+icon,'/out:'+output,'/resource:'+join(stage,'edition.json')+',edition.json',
    ...refs.map(n=>'/r:'+n+'.dll'),...['Management','ApplicationModel','Foundation','Storage','System'].map(n=>'/r:'+join(md,'Windows.'+n+'.winmd')),
    ...['Desktop','Edition','Chinese'].map(n=>join(here,'lib',n+'.cs'))];
  execFileSync(join(fw,'csc.exe'),args,{windowsHide:true,stdio:'pipe'});
}

export async function buildWindows({source,original,profile,getStock,temp,icon,transform,step}){
  assert(process.platform==='win32'&&['x64','arm64'].includes(process.arch)&&toolsVersion==='local-tools-v2');
  const require=createRequire(join(temp,'deps','package.json'));
  const load=id=>import(pathToFileURL(require.resolve(id)));
  const pe=await load('resedit'),fuses=await load('@electron/fuses');
  const runtime=join(temp,'stock'),folder='Claude-3P-'+source.version+'-local-'+randomUUID().replaceAll('-','').slice(0,16);
  const stage=join(here,folder),pending=join(here,'.mp-'+randomUUID()+'.exe');
  step('校验官方程序与两份 ASAR 完整性','原版程序或 ASAR 完整性校验失败，未替换已有版本。');
  const unpacked=await verifyOriginal(source,original,pe);
  step('准备独立程序目录','无法创建独立程序目录，请检查磁盘与权限。');
  createPrivateStage(stage);
  let installed=false;
  try{
    const expected=Object.create(null);
    async function copy(src,name,output,sum){
      const dest=join(stage,output);await mkdir(dirname(dest),{recursive:true});
      // Copy bytes only, not Windows package-specific metadata or hard links.
      await pipeline(createReadStream(join(src,name)),createWriteStream(dest,{flags:'wx'}));expected[output]=sum;
    }
    const output=join(stage,'resources');await mkdir(output,{recursive:true});
    step('适配桌面主进程、截图和听写接口','桌面主进程、截图或听写接口不匹配，未替换已有版本。');
    const main=await buildDesktopArchive(await readFile(join(source.resources,'app.asar')),join(output,'app.asar'));
    step('核对界面设置并生成简繁词表','新版设置面板或语言资源不匹配，未替换已有版本。');
    const {hash,matched,total,traditional,dynamic,traditionalDynamic}=await transform({source:source.resources,output,step});
    assert([matched,total,traditional].every(n=>Number.isSafeInteger(n)&&n>0&&n<=total));
    const hashes={'app.asar':main,'ion-dist.asar':hash};
    for(const name of archives){
      const record=await verifyArchive(join(output,name),name,hashes[name],original.resources);
      assert.deepEqual(record.unpacked,unpacked[name]);expected['resources/'+name]=record.sum;
    }
    const stock=await getStock();
    step('复制已核验的本机资源','无法复制文件，请检查磁盘与权限。');
    for(const [name,sum] of Object.entries(stock.files)){
      if(name==='electron.exe'||name.startsWith('resources/'))continue;
      await copy(runtime,name,name==='electron_wer.dll'?binary.replace('.exe','_wer.dll'):name,sum);
    }
    for(const [name,sum] of Object.entries(original.resources))if(!archives.includes(name))await copy(source.resources,name,'resources/'+name,sum);
    step('核验本地运行时、安全选项与文件清单','本地程序、安全选项或输出清单未通过校验。');
    expected[binary]=await packageRuntime({temp,source,stage,icon,stock,pe,fuses},hashes);
    await buildVoice(stage);
    expected['Magpie-Voice.exe']=await digest(join(stage,'Magpie-Voice.exe'));
    assert.deepEqual(await inventory(stage),expected);
    const info=JSON.stringify({version:source.version,arch:source.arch,packageFullName:source.packageFullName,electron:source.electron,
      sourceExe:original.exe,sourceTree:original.tree,sourceBlockMap:source.proof.blockMap,sourceSignature:source.proof.signature,
      stockZip:stock.zip,folder,locale:'zh-Hans',desktopTools:toolsVersion,managerVersion:1,matched,total,traditional,dynamic,traditionalDynamic,files:expected});
    await writeFile(join(stage,'edition.json'),info,{flag:'wx'});
    step('编译并验证本地启动器','启动器编译或验证失败，请检查 Windows .NET Framework 和本地安装。');
    compileLauncher(stage,icon,pending);
    const {launcher:launcherHash}=await compiledLauncher(pending,info);
    const checked=JSON.parse(execFileSync(pending,['--verify-edition'],{windowsHide:true,encoding:'utf8',stdio:'pipe',timeout:60000}));
    assert(checked.ok&&checked.matched===matched);
    step('复核原版与非受管配置','安装、配置或文件已变化，未替换已有版本。');
    assert.deepEqual(await inventory(runtime),stock.files);
    assert.deepEqual(await verifySource(source),original);
    const current=await windowsInstallation(true);
    assert.deepEqual(current.source,source);
    const active=await config(dataRoot(),current.sys);
    assert(active.ref===profile.ref&&active.profile.raw===profile.profile.raw&&active.prefs.raw===profile.prefs.raw);
    step('保留旧启动器并切换版本','无法切换本地版本，请检查目录权限或退出正在使用的启动器。');
    await publishVersion({pending,launcherHash,info,createPrivateStage,pe});installed=true;
  }finally{
    if(!installed){await rm(pending,{force:true});await rm(stage,{recursive:true,force:true,maxRetries:3});}
  }
}
