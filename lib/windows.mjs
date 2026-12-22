// Source-only installs have no launcher. Only Windows registration can supply
// the install path; never use a user-provided path, a glob, or the old edition.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {dirname,join,win32,isAbsolute} from 'node:path';

// A scratch override must stay off the actual Windows volume. A drive letter
// is not an OS identifier, and an alias/junction is not a private directory.
export function scratchPath(input,systemRoot=process.env.SystemRoot){
  const path=input.replaceAll('/','\\').replace(/\\+$/,'');
  if(!/^[a-z]:\\.+/i.test(path)||!/^[a-z]:[\\/]/i.test(systemRoot)||
     path.slice(0,2).toLowerCase()===systemRoot.slice(0,2).toLowerCase()||win32.normalize(path)!==path)
    throw Error('请为 MAGPIE_BUILD_TEMP 指定非系统盘的绝对目录。');
  return path;
}

// The Windows installer normally ships npm alongside Node. With a separate
// npm installation, npm run build supplies its own CLI entry. Never search
// the working directory or run an arbitrary npm.cmd through a shell.
export async function windowsNpmCli(executable=process.execPath,invoker=process.env.npm_execpath){
  const bundled=join(dirname(executable),'node_modules','npm','bin','npm-cli.js');
  for(const file of [bundled,invoker]){
    if(!file||!isAbsolute(file)||!/[\\/]npm[\\/]bin[\\/]npm-cli\.js$/i.test(file))continue;
    try{
      const cli=await realpath(file),manifest=join(dirname(dirname(cli)),'package.json');
      if(!/[\\/]npm[\\/]bin[\\/]npm-cli\.js$/i.test(cli)||!(await lstat(cli)).isFile())continue;
      const pkg=JSON.parse(await readFile(manifest,'utf8'));
      if(pkg.name==='npm'&&pkg.bin?.npm?.replace(/^\.\//,'')==='bin/npm-cli.js')return cli;
    }catch{/* Try the other supported installation layout. */}
  }
  throw Error('找不到 npm，请安装完整的 Node.js 或使用 npm run build。');
}

const run=promisify(execFile);
export const windowsShell=()=>join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const probe=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$env:PSModulePath=Join-Path $PSHOME 'Modules'
function Check($ok){if(!$ok){throw 'Unsupported installation'}}
function Plain($file){
  $item=Get-Item -LiteralPath $file -Force
  Check (!(($item.Attributes) -band [IO.FileAttributes]::ReparsePoint))
}
function Hex($bytes){[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()}

# Verify the signed block map itself, not a list of hashes generated from
# whatever files happened to be on disk. P7X = PKCX + PKCS#7 signed data.
function Proof($root,$pkg,$auth){
  Add-Type -AssemblyName System.Security
  $sha=[Security.Cryptography.SHA256]::Create()
  $p7=[IO.File]::ReadAllBytes((Join-Path $root 'AppxSignature.p7x'))
  Check ([Text.Encoding]::ASCII.GetString($p7,0,4) -ceq 'PKCX')
  $cms=[Security.Cryptography.Pkcs.SignedCms]::new()
  $cms.Decode($p7[4..($p7.Length-1)])
  $cms.CheckSignature($true)
  Check ($cms.SignerInfos.Count -eq 1 -and $cms.ContentInfo.ContentType.Value -eq '1.3.6.1.4.1.311.2.1.4')
  if([string]$pkg.SignatureKind -eq 'Developer'){
    Check ($cms.SignerInfos[0].Certificate.Thumbprint -ceq $auth.SignerCertificate.Thumbprint)
  }else{$cms.CheckSignature($false)}
  $data=$cms.ContentInfo.Content
  $pos=[Text.Encoding]::ASCII.GetString($data).IndexOf('APPXAXPC',[StringComparison]::Ordinal)
  Check ($pos -ge 0 -and ($data.Length-$pos-4)%36 -eq 0)
  $map=[IO.File]::ReadAllBytes((Join-Path $root 'AppxBlockMap.xml'))
  $digest=Hex $sha.ComputeHash($map)
  $matchesMap=0
  for($i=$pos+4; $i -lt $data.Length; $i+=36){
    if([Text.Encoding]::ASCII.GetString($data,$i,4) -ceq 'AXBM'){
      Check ((Hex $data[($i+4)..($i+35)]) -ceq $digest); $matchesMap++
    }
  }
  Check ($matchesMap -eq 1)
  $doc=[xml]::new(); $doc.XmlResolver=$null
  $doc.Load([IO.MemoryStream]::new($map))
  Check ($doc.BlockMap.HashMethod -ceq 'http://www.w3.org/2001/04/xmlenc#sha256')
  $files=foreach($f in $doc.BlockMap.File){
    $name=$f.Name.Replace('\','/')
    if($name -notlike 'app/*' -and $name -notin 'AppxManifest.xml','assets/Square310x310Logo.scale-400.png'){continue}
    # Current MSIX has a whole-file b4:FileHash for multiblock files. A
    # single uncompressed 64 KiB block is already a whole-file digest.
    if($f.FileHash.Hash){$sum=$f.FileHash.Hash}
    elseif([long]$f.Size -eq 0){$sum=[Convert]::ToBase64String($sha.ComputeHash([byte[]]@()))}
    else{Check ([long]$f.Size -le 65536 -and @($f.Block).Count -eq 1); $sum=$f.Block.Hash}
    [pscustomobject]@{name=$name;hash=(Hex ([Convert]::FromBase64String($sum)))}
  }
  [pscustomobject]@{blockMap=$digest;signature=(Hex $sha.ComputeHash($p7));files=@($files)}
}

$managed=$false
foreach($view in 'Registry64','Registry32'){
  foreach($hive in 'LocalMachine','CurrentUser'){
    $key=[Microsoft.Win32.RegistryKey]::OpenBaseKey($hive,$view).OpenSubKey('SOFTWARE\Policies\Claude')
    if($key){if($key.ValueCount -or $key.SubKeyCount){$managed=$true}; $key.Dispose()}
  }
}
$win11=[Environment]::Is64BitOperatingSystem -and [int](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').CurrentBuildNumber -ge 22000
$packages=@(Get-AppxPackage -Name Claude -PackageTypeFilter Main | Where-Object {$_.PackageFamilyName -ceq 'Claude_pzs8sxrjxfjjc'} | Sort-Object {[Version]$_.Version} -Descending)
$install=$null
if($packages.Count){
  $pkg=$packages[0]
  $arch=([string]$pkg.Architecture).ToLowerInvariant()
  $version=[Version]$pkg.Version
  $full='Claude_'+$version.ToString(4)+'_'+$arch+'__pzs8sxrjxfjjc'
  Check ($pkg.PackageFullName -ceq $full -and $pkg.PublisherId -ceq 'pzs8sxrjxfjjc')
  Check ([string]$pkg.SignatureKind -in 'Developer','Store' -and $pkg.IsDevelopmentMode -eq $false -and [string]$pkg.Status -eq 'Ok')
  Check (!$pkg.IsFramework -and !$pkg.IsResourcePackage -and !$pkg.IsBundle -and !$pkg.IsPartiallyStaged)
  Check ($arch -in 'x64','arm64' -and $arch -eq [string][Runtime.InteropServices.RuntimeInformation]::OSArchitecture)
  $pm=[Windows.Management.Deployment.PackageManager, Windows.Management.Deployment, ContentType=WindowsRuntime]::new()
  $reg=$pm.FindPackageForUser('', $full)
  Check ($reg.Status.VerifyIsOK() -and !$reg.IsStub -and !$reg.IsOptional -and $reg.EffectiveLocation.Path -eq $pkg.InstallLocation)
  # Windows may register a junction for an app moved to another package
  # volume. Both ends must be this exact package in online package stores.
  $allowed=foreach($vol in $pm.FindPackageVolumes()){
    if(!$vol.IsOffline -and $vol.PackageStorePath -match '^[a-z]:\\(?:[^\\]+\\)*WindowsApps$'){[IO.Path]::Combine($vol.PackageStorePath,$full)}
  }
  $root=$pkg.InstallLocation; Check ($root -in $allowed)
  $entry=Get-Item -LiteralPath $root -Force
  if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){
    Check ($entry.LinkType -eq 'Junction' -and @($entry.Target).Count -eq 1)
    $root=$entry.Target[0]; Check ($root -in $allowed)
  }
  Plain $root
  foreach($path in 'app','app\claude.exe','app\version','app\resources','app\resources\app.asar','app\resources\ion-dist.asar','AppxManifest.xml','AppxBlockMap.xml','AppxSignature.p7x'){
    Plain (Join-Path $root $path)
  }
  $manifest=Get-AppxPackageManifest -Package $pkg
  $identity=$manifest.Package.Identity
  Check ($identity.Name -ceq 'Claude' -and $identity.Publisher -ceq $pkg.Publisher -and $identity.Version -eq $version.ToString(4) -and $identity.ProcessorArchitecture -eq $arch)
  Check (@($manifest.Package.Applications.Application | Where-Object {$_.Id -ceq 'Claude' -and $_.Executable -eq 'app\Claude.exe'}).Count -eq 1)
  $exe=Join-Path $root 'app\claude.exe'
  $auth=Get-AuthenticodeSignature -LiteralPath $exe
  Check ([string]$auth.Status -eq 'Valid' -and [string]$auth.SignatureType -eq 'Authenticode' -and $auth.SignerCertificate.Subject -ceq $pkg.Publisher)
  $info=[Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
  Check ($info.ProductName -ceq 'Claude' -and $info.OriginalFilename -eq 'claude.exe' -and $info.ProductVersion -in $version.ToString(3),$version.ToString(4))
  $r=[IO.BinaryReader]::new([IO.File]::OpenRead($exe))
  try{
    Check ($r.ReadUInt16() -eq 0x5a4d); $r.BaseStream.Position=60; $r.BaseStream.Position=$r.ReadUInt32()
    Check ($r.ReadUInt32() -eq 0x4550 -and $r.ReadUInt16() -eq @{x64=0x8664;arm64=0xaa64}[$arch])
  }finally{$r.Dispose()}
  $file=Get-Item -LiteralPath (Join-Path $root 'app\version'); Check ($file.Length -le 64)
  $electron=[IO.File]::ReadAllText($file.FullName).Trim()
  Check ($electron -cmatch '^[1-9][0-9]*\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$')
  $proof=$null
  if($env:MP_SOURCE_PROOF -eq '1'){
    Plain (Join-Path $root 'assets'); Plain (Join-Path $root 'assets\Square310x310Logo.scale-400.png')
    $proof=Proof $root $pkg $auth
  }
  $install=[pscustomobject]@{root=$root;version=$version.ToString(3);packageFullName=$full;arch=$arch;electron=$electron;proof=$proof}
}
[pscustomobject]@{install=$install;managed=$managed;win11=$win11;
  officialRunning=[bool](Get-Process -Name Claude -ErrorAction SilentlyContinue | Where-Object {
    !$_.Path -or $_.Path -match '[\\/]Claude_[0-9.]+_(x64|arm64)__pzs8sxrjxfjjc[\\/]app[\\/]claude\.exe$' -or
    [IO.File]::Exists([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.Path),'resources','app.asar'))
  });
  otherEditionRunning=[bool](Get-Process -Name Claude-3P-Desktop,Claude-3P -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessName -eq 'Claude-3P-Desktop' -or !$_.Path -or
    [IO.File]::Exists([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.Path),'resources','app.asar'))
  })} | ConvertTo-Json -Depth 6 -Compress`;

async function activeProfile(){
  try{
    const root=join(process.env.LOCALAPPDATA,'Claude-3p'),file=join(root,'claude_desktop_config.json');
    const st=await lstat(file);
    if((await lstat(root)).isSymbolicLink()||!st.isFile()||st.nlink!==1||st.size>4194304)return false;
    const mode=JSON.parse((await readFile(file,'utf8')).replace(/^﻿/,'')).deploymentMode;
    return ['3p','custom-3p'].includes(mode);
  }catch{return false;}
}

export async function windowsInstallation(full=false){
  const {stdout}=await run(windowsShell(),['-NoProfile','-NonInteractive','-Command',probe],{
    windowsHide:true,timeout:full?60000:16000,maxBuffer:16*1024*1024,
    env:{...process.env,MP_SOURCE_PROOF:full?'1':'0'}
  });
  const {install,...s}=JSON.parse(stdout.replace(/^﻿/,''));
  if(install){
    if((await realpath(install.root)).toLowerCase()!==install.root.toLowerCase())throw Error('原版安装目录异常。');
    install.resources=join(install.root,'app','resources');
  }
  const sys={...s,installed:!!install,version:install?.version??null,arch:install?.arch??null,supported:!!install&&s.win11,
    active:await activeProfile(),platform:'win32',running:s.officialRunning||s.otherEditionRunning,
    editionReady:false,editionRunning:false,editionTools:false,editionMatched:0,editionTotal:0,traditionalMatched:0,
    webChinese:null,chinese:null,needsBuild:true};
  return {sys,source:install};
}

export async function firstRun(op){
  if(!['--probe','--resources'].includes(op))throw Error('请先构建本地版。');
  const {sys,source}=await windowsInstallation();
  if(op==='--probe')return sys;
  if(!source)throw Error('未检测到官方版。');
  const {version,arch,resources}=source;
  return {version,arch,resources};
}
