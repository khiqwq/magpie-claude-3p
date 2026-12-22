import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readdir,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PassThrough} from 'node:stream';
import {release,releaseDigest,checkExecutable,verifySource,sha256,digest,unpackStock,trackZip} from '../lib/runtime.mjs';
import {windowsShell} from '../lib/windows.mjs';
import {fileProtocolPrivileges} from '../build-edition.mjs';

test('Mirror only a known file protocol fuse and never grant extra privileges for an unknown state',()=>{
  const fuses={FuseState:{ENABLE:49,DISABLE:48},FuseVersion:{V1:'1'},FuseV1Options:{GrantFileProtocolExtraPrivileges:7}};
  assert.equal(fileProtocolPrivileges({version:'1',7:48},fuses),false);
  assert.equal(fileProtocolPrivileges({version:'1',7:49},fuses),true);
  for(const wire of [{version:'1'},{version:'2',7:49},{version:'1',7:114},{version:'1',7:144},{version:'1',7:'49'}])
    assert.throws(()=>fileProtocolPrivileges(wire,fuses),/文件协议安全选项/);
});

async function scratch(t){
  const root=await mkdtemp(join(fileURLToPath(new URL('../',import.meta.url)),'.mp-runtime-test-'));
  t.after(()=>rm(root,{force:true,recursive:true,maxRetries:3}));return root;
}
function pe(arch,version){
  const bytes=Buffer.alloc(512);bytes.write('MZ');bytes.writeUInt32LE(128,60);bytes.write('PE',128);
  bytes.writeUInt16LE(arch==='arm64'?0xaa64:0x8664,132);bytes.writeUInt16LE(0x20b,152);
  bytes.write('Electron/'+version,320);return bytes;
}

test('Known binaries stay pinned; future releases require one exact checksum for the requested architecture',()=>{
  assert.equal(release('45.7.0','x64').pin.size,158514720);
  assert.equal(release('45.7.0','arm64').pin.size,undefined);
  assert.equal(release('45.7.0','x64').pin.zip,'911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82');
  assert.equal(release('45.7.0','arm64').pin.zip,'b4756526bc623e05e30449d5b514f7bd80e4b0c9179bffd0ef3898d88b6f3c4f');
  const ver='52.18.1',arch='arm64',entry=release(ver,arch),hash='a'.repeat(64);
  assert.equal(entry.pin,undefined);assert.equal(entry.name,'electron-v52.18.1-win32-arm64.zip');
  const line=hash+' *'+entry.name;
  assert.equal(releaseDigest(hash+'  '+release(ver,'x64').name+'\r\n'+line+'\r\n',ver,arch),hash);
  for(const text of [line+'\n'+line,line.slice(1),hash+'  ../'+entry.name,line.replace(arch,'x64'),line.replace(ver,'52.18.2')])
    assert.throws(()=>releaseDigest(text,ver,arch));
  for(const value of ['v52.18.1','52.18.1-beta','52.18.1/../','52.18.1\n','52.018.1'])assert.throws(()=>release(value,arch));
  assert.throws(()=>release(ver,'ia32'));
});

function fakeTransfer(file,{curl=true,total}={}){
  const {promise,resolve,reject}=Promise.withResolvers(),stdout=new PassThrough(),events=[];
  promise.child={stdout};
  const done=trackZip(file,promise,{report:bytes=>events.push(bytes),total},curl);
  return {resolve,reject,stdout,events,done};
}

test('ZIP progress counts actual writes, not redirects, headers, paths or repeated polls',async t=>{
  const file=join(await scratch(t),'asset.zip');
  t.mock.timers.enable({apis:['setInterval']});
  const redirect=fakeTransfer(file);
  redirect.stdout.write('HTTP/2 302\r\nLocation: https://example.org/?secret=test\r\nContent-Length: 2\r\n\r\n');
  await writeFile(file,'ab');t.mock.timers.tick(500);
  redirect.resolve();await redirect.done;assert.deepEqual(redirect.events,[]);
  const zip=fakeTransfer(file);
  zip.stdout.write('HTTP/2 200\r\nContent-Len');zip.stdout.write('gth: 8\r\nX-Private: secret\r\n\r\n');
  await writeFile(file,'abc');t.mock.timers.tick(1000);
  assert.deepEqual(zip.events,[{received:0,total:8},{received:3,total:8}]);
  await writeFile(file,'abcdefgh');zip.resolve();await zip.done;
  assert.deepEqual(zip.events.at(-1),{received:8,total:8});
});

test('Only a single bounded length or a pin supplies totals; a CLI retry starts over and stops sampling on failure',async t=>{
  const file=join(await scratch(t),'retry.zip');await writeFile(file,'ab');
  t.mock.timers.enable({apis:['setInterval']});
  for(const header of ['','Content-Length: 0','Content-Length: 999999999','Content-Length: 3.5',
    'Content-Length: 5\r\nContent-Length: 5','Content-Length: 8\r\nTransfer-Encoding: chunked']){
    const zip=fakeTransfer(file);
    zip.stdout.write(`HTTP/1.1 200 OK\r\n${header}\r\n\r\n`);zip.resolve();await zip.done;
    assert.deepEqual(zip.events,[{received:0},{received:2}]);
  }
  const pinned=fakeTransfer(file,{total:9});
  pinned.stdout.write('HTTP/2 200\r\nContent-Length: 5\r\n\r\n');pinned.resolve();await pinned.done;
  assert.deepEqual(pinned.events,[{received:0,total:9},{received:2,total:9}]);
  const retry=fakeTransfer(file,{curl:false,total:9});t.mock.timers.tick(500);
  retry.reject(Error('failed'));await assert.rejects(retry.done,/failed/);
  await writeFile(file,'abcdefgh');t.mock.timers.tick(1000);
  assert.deepEqual(retry.events,[{received:0,total:9},{received:2,total:9}]);
  assert.equal(pinned.events.length,2);
});

test('PE machine, Electron marker, and release must agree for both platforms',()=>{
  for(const arch of ['x64','arm64']){
    const exe=pe(arch,'50.0.1');checkExecutable(exe,'50.0.1',arch);
    assert.throws(()=>checkExecutable(exe,'50.0.1',arch==='x64'?'arm64':'x64'));
    assert.throws(()=>checkExecutable(exe,'50.0.2',arch));
    exe.write('Electron/51.0.0',380);assert.throws(()=>checkExecutable(exe,'50.0.1',arch));
  }
});

test('Source inventory follows the signed file set, not a count; extras, replacements and ambiguity are rejected',async t=>{
  const root=await scratch(t),files=[];
  const source={root,arch:'arm64',version:'22.1.7',electron:'50.0.1',packageFullName:'Claude_22.1.7.3_arm64__pzs8sxrjxfjjc',
    proof:{blockMap:sha256('map'),signature:sha256('sig'),files}};
  const data={'app/claude.exe':pe(source.arch,source.electron),'app/version':source.electron,'app/resources/app.asar':'app',
    'app/resources/ion-dist.asar':'web','AppxManifest.xml':'manifest','assets/Square310x310Logo.scale-400.png':'icon'};
  for(const [name,bytes] of Object.entries(data)){
    const path=join(root,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
    files.push({name,hash:sha256(bytes)});
  }
  const before=await verifySource(source);
  const extra='app/resources/new.dat';await writeFile(join(root,extra),'new');await assert.rejects(verifySource(source));
  files.push({name:extra,hash:sha256('new')});assert.notEqual((await verifySource(source)).tree,before.tree);
  files.push({name:extra.toUpperCase(),hash:sha256('new')});await assert.rejects(verifySource(source));files.pop();
  await writeFile(join(root,'app/resources/ion-dist.asar'),'tampered');await assert.rejects(verifySource(source));
});

test('The ZIP is authenticated before any entry is written; extracted paths and sums match the ZIP',{skip:process.platform!=='win32'},async t=>{
  const root=await scratch(t),zip=join(root,'download','sample.zip');
  for(const folder of ['download','input','bad','good'])await mkdir(join(root,folder));
  await writeFile(join(root,'input','version'),'55.0.0');
  execFileSync(windowsShell(),['-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;[IO.Compression.ZipFile]::CreateFromDirectory($env:MP_INPUT,$env:MP_ZIP)"],
    {windowsHide:true,stdio:'pipe',env:{...process.env,TEMP:root,TMP:root,TMPDIR:root,PSModuleAnalysisCachePath:join(root,'ps-cache'),MP_INPUT:join(root,'input'),MP_ZIP:zip}});
  await assert.rejects(unpackStock(join(root,'bad'),zip,'0'.repeat(64)));
  assert.deepEqual(await readdir(join(root,'bad','stock')),[]);
  const files=await unpackStock(join(root,'good'),zip,await digest(zip));
  assert.deepEqual({...files},{version:sha256('55.0.0')});
});
