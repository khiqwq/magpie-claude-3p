import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {link,mkdir,mkdtemp,readFile,readdir,rm,symlink,unlink,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Notice} from '../lib/desktop.mjs';
import {sha256} from '../lib/runtime.mjs';
import {emitArchive} from '../lib/edition.mjs';
import {WindowsVersions} from '../lib/versions.mjs';

// Generate inert data with the part of the CLR header used for embedded
// resources. No test ever invokes a launcher or uses the production root.
function stub(manifest){
  const json=Buffer.from(manifest),b=Buffer.alloc(1028+json.length);
  const word=(at,x)=>b.writeUInt16LE(x,at),dword=(at,x)=>b.writeUInt32LE(x,at);
  b.write('MZ');dword(60,128);b.write('PE',128);word(134,1);word(148,224);
  word(152,0x10b);dword(244,16);dword(360,0x2000);
  dword(388,0x2000);dword(392,b.length-512);dword(396,512);
  dword(512,72);dword(520,0x2080);dword(524,160);dword(528,1);
  dword(536,0x2200);dword(540,4+json.length);
  b.write('BSJB',640);b.write('edition.json',690);dword(1024,json.length);json.copy(b,1028);
  return b;
}
// Only the PE resource reader is a stand-in. The checks use the real ASAR
// writer and the SHA-256 of each actual file, including the inert PE fixture.
const pe={NtExecutable:{from:bytes=>bytes},NtExecutableResource:{from:bytes=>({
  entries:[{type:'INTEGRITY',id:'ELECTRONASAR',bin:bytes.subarray(512)}]
})}};
async function runtime(path,arch,version,count,stale){
  const prefix=Buffer.alloc(512),seals=[];
  prefix.write('MZ');prefix.writeUInt32LE(128,60);prefix.write('PE',128);
  prefix.writeUInt16LE(arch==='arm64'?0xaa64:0x8664,132);prefix.writeUInt16LE(0x20b,152);
  prefix.write('Electron/'+version,320);
  await mkdir(join(path,'resources'),{recursive:true});
  for(const name of ['app.asar','ion-dist.asar']){
    const view={header:{files:{asset:{}}},entries:new Map([['asset',{}]])};
    const hash=await emitArchive(view,new Map([['asset',name+count]]),join(path,'resources',name));
    seals.push({file:'resources\\'+name,alg:'SHA256',value:name===stale?sha256('previous'):hash});
  }
  return Buffer.concat([prefix,Buffer.from(JSON.stringify(seals))]);
}
async function fixture(t,{native=false}={}){
  const root=await mkdtemp(join(fileURLToPath(new URL('../',import.meta.url)),'.mp-versions-test-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  // A process-local opaque store instead of Windows DPAPI for portable tests.
  const store=new Map();
  const seal=async(op,data)=>{
    if(op==='Protect'){const key=sha256(data);store.set(key,data);return Buffer.from(key);}
    assert(store.has(data.toString()));return store.get(data.toString());
  };
  const history=new WindowsVersions(root,native?undefined:seal);
  const system=build=>({installed:true,platform:'win32',version:build.version,arch:build.arch,editionReady:true,editionFolder:build.folder,running:false});
  let count=0;
  async function make({version='2.3.4',arch='x64',legacy=false,revision=0,stale}={}){
    const folder=`Claude-3P-${version}-local-${(++count).toString(16).padStart(16,'0')}`,path=join(root,folder);
    const data={'Magpie-Voice.exe':'voice','version':'45.7.0','resources/dir/test.txt':'test'};
    const files={};let size=0;
    if(legacy)Object.assign(data,{'Claude-3P-Desktop.exe':'data','resources/app.asar':'app'+count,'resources/ion-dist.asar':'web'});
    else{
      data['Claude-3P.exe']=await runtime(path,arch,data.version,count,stale);
      for(const name of ['resources/app.asar','resources/ion-dist.asar']){
        const bytes=await readFile(join(path,name));files[name]=sha256(bytes);size+=bytes.length;
      }
    }
    for(const [name,text] of Object.entries(data)){
      await mkdir(dirname(join(path,name)),{recursive:true});await writeFile(join(path,name),text);
      files[name]=sha256(text);size+=Buffer.byteLength(text);
    }
    const manifest={folder,version,arch,managerVersion:legacy?undefined:1,locale:'zh-Hans',desktopTools:'local-tools-v2',
      packageFullName:`Claude_${version}.${revision}_${arch}__pzs8sxrjxfjjc`,electron:data.version,matched:1,traditional:1,total:2,
      sourceExe:sha256('exe'),sourceTree:sha256('tree'),sourceBlockMap:sha256('map'),sourceSignature:sha256('sig'),files};
    const info=JSON.stringify(manifest),json=join(path,'edition.json');await writeFile(json,info);size+=Buffer.byteLength(info);
    const pending=join(root,`.mp-pending-${count}.dll`);
    if(native){
      // A non-executable test library checks resource layout with the same .NET
      // Framework compiler as a real launcher, without building the application.
      const code=join(root,'Example.cs');await writeFile(code,'public class Example {}');
      const env={...process.env,TEMP:root,TMP:root,TMPDIR:root,PSModuleAnalysisCachePath:join(root,'ps-cache')};
      execFileSync(join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
        ['/nologo','/target:library','/out:'+pending,'/resource:'+json+',edition.json',code],{cwd:root,env,stdio:'pipe',windowsHide:true});
    }else await writeFile(pending,stub(info));
    const bytes=await readFile(pending),launcherHash=sha256(bytes),backup=join(root,'Claude-3P-backup-'+launcherHash.slice(0,16)+'.exe');
    const publish=(reader=pe)=>history.publish({pending,launcherHash,info,createPrivateStage:mkdir,pe:reader});
    return {version,arch,folder,path,manifest,info,json,size,bytes,backup,publish,pending};
  }
  async function pair(){
    const prior=await make({legacy:true});await writeFile(history.launcher,prior.bytes);
    const next=await make();await next.publish();
    const sys=system(next),probe=async()=>sys;
    const [current,old]=await history.list(sys);
    return {prior,next,sys,probe,old,current};
  }
  return {root,history,make,pair,system};
}

test('Upgrade records the active v1.4 launcher only; rollback, reselect and clean never run the backups',async t=>{
  const {history,pair,system,root}=await fixture(t);
  const {prior,next,old,current,probe}=await pair();
  assert.equal(old.canRestore,true);assert.equal(old.canRemove,true);assert.equal(old.current,false);
  assert.equal(current.current,true);assert.equal(current.canRemove,false);assert.equal(current.canRestore,false);
  assert.equal(old.size,prior.size);assert.equal(current.size,next.size);assert(old.created>0);
  assert.match(old.id,/^[a-f0-9]{64}$/);assert.equal(old.arch,prior.arch);assert.equal(old.version,prior.version);
  assert(!JSON.stringify([old,current]).includes('Claude-3P-'));
  await assert.rejects(history.change('remove',current.id,{probe}),Notice);
  assert.match(await history.change('rollback',old.id,{probe}),/回退/);
  assert.deepEqual(await readFile(history.launcher),prior.bytes);
  assert.deepEqual(await readFile(next.backup),next.bytes);
  const [active,previous]=await history.list(system(prior));
  assert.equal(active.id,old.id);assert.equal(previous.id,current.id);assert(previous.canRestore);
  await history.change('rollback',previous.id,{probe:async()=>system(prior)});
  assert.deepEqual(await readFile(history.launcher),next.bytes);
  assert.match(await history.change('remove',old.id,{probe}),/清理/);
  assert.deepEqual(await readFile(prior.backup),prior.bytes);
  assert.deepEqual(await readFile(next.json,'utf8'),next.info);
  assert.deepEqual(await history.list(system(next)),[current]);
  await assert.rejects(history.change('remove',old.id,{probe}),Notice);
  assert(!(await readdir(root)).includes('.mp-build.lock'));
});

test('A matching manifest cannot publish stale Electron archive seals or modify the active receipt',async t=>{
  const {history,make,root}=await fixture(t);
  const active=await make();await active.publish();
  const book=await readFile(history.book);
  for(const stale of ['app.asar','ion-dist.asar']){
    const next=await make({stale});
    await assert.rejects(next.publish(null),/缺少 Electron 归档校验依赖/);
    await assert.rejects(next.publish(),e=>e.message.startsWith(stale+' 归档头与 Electron 内置摘要不匹配'));
    assert.deepEqual(await readFile(history.launcher),active.bytes);
    assert.deepEqual(await readFile(history.book),book);
    assert.deepEqual(await readFile(next.pending),next.bytes);
    assert(!(await readdir(root)).some(name=>name.startsWith('Claude-3P-backup-')));
  }
  const altered=await make();
  await writeFile(join(altered.path,'resources','app.asar'),'changed after build');
  await assert.rejects(altered.publish(),/app\.asar 与构建清单不匹配/);
  assert.deepEqual(await readFile(history.book),book);
  assert.deepEqual(await readFile(history.launcher),active.bytes);
});

test('Selection is bound to a specific receipt, not whichever backup was written last',async t=>{
  const {history,make,system}=await fixture(t);
  const first=await make();await first.publish();
  const [chosen]=await history.list(system(first));
  const second=await make();await second.publish();
  const third=await make();await third.publish();
  await history.change('rollback',chosen.id,{probe:async()=>system(third)});
  assert.deepEqual(await readFile(history.launcher),first.bytes);
  assert.deepEqual(await readFile(second.backup),second.bytes);
  assert.deepEqual(await readFile(third.backup),third.bytes);
});

test('Only identical official source and architecture allow rollback; a receipt is not a version override',async t=>{
  const {history,system,make}=await fixture(t);
  for(const options of [{version:'2.1.1'},{arch:'arm64'},{revision:1},{}]){
    const build=await make(options);await build.publish();
    const sys=system(build),rows=await history.list(sys);
    for(const row of rows.slice(1)){
      assert.equal(row.canRestore,false);assert.equal(row.canRemove,true);assert(row.reason);
      await assert.rejects(history.change('rollback',row.id,{probe:async()=>sys}),Notice);
    }
  }
});

test('An unreceipted directory or scanned backup is read-only, even alongside an eligible build',async t=>{
  const {history,pair,make,root}=await fixture(t);
  const other=await make({legacy:true});await writeFile(other.backup,other.bytes);
  const {sys,probe,old,next}=await pair();
  const locked=(await history.list(sys)).find(row=>!row.current&&row.id!==old.id);
  assert(locked);assert(!locked.canRestore&&!locked.canRemove);assert(locked.reason);assert.equal(locked.size,other.size);
  for(const id of [locked.id,'../Claude-3P.exe','a'.repeat(64),{},null])await assert.rejects(history.change('remove',id,{probe}),Notice);
  await assert.rejects(history.change('erase',locked.id,{probe}),Notice);
  assert.deepEqual(await readFile(other.json,'utf8'),other.info);
  assert.deepEqual(await readFile(history.launcher),next.bytes);
  assert((await readdir(root)).includes(other.folder));
});

test('Modified manifest paths/hashes, backups, unrecognized files and links cannot authorize removal or rollback',async t=>{
  const {history,pair,root}=await fixture(t);
  const {sys,probe,prior,next,old}=await pair(),outside=join(root,'unrelated');
  await mkdir(outside);const important=join(outside,'keep.txt');await writeFile(important,'keep');
  const denied=async()=>{
    for(const action of ['rollback','remove'])await assert.rejects(history.change(action,old.id,{probe}),Notice);
    assert.equal(await readFile(important,'utf8'),'keep');assert.deepEqual(await readFile(history.launcher),next.bytes);
  };
  const archive=join(prior.path,'resources/app.asar');
  await writeFile(archive,'evil');await denied();
  assert.equal((await history.list(sys))[1].canRemove,false);
  await writeFile(prior.json,JSON.stringify({...prior.manifest,folder:'../unrelated',files:{...prior.manifest.files,
    'resources/app.asar':sha256('evil'),'../unrelated/keep.txt':sha256('keep')}}));
  await denied();await writeFile(prior.json,prior.info);await writeFile(archive,'app1');
  await writeFile(prior.backup,Buffer.concat([prior.bytes,Buffer.from('changed')]));await denied();
  assert.equal((await history.list(sys))[1].canRemove,false);await writeFile(prior.backup,prior.bytes);
  const extra=join(prior.path,'extra');
  await writeFile(extra,'extra');await denied();await unlink(extra);
  await mkdir(extra);await denied();await rm(extra,{recursive:true});
  await symlink(outside,extra,process.platform==='win32'?'junction':'dir');await denied();await unlink(extra);
  await link(important,extra);await denied();await unlink(extra);
  await unlink(archive);await denied();
});

test('A stale selection, changed process state, concurrent build or changed target is rejected under the lock',async t=>{
  const {history,pair,root}=await fixture(t);
  const {sys,probe,prior,next,old}=await pair();
  await writeFile(history.lock,'other');await assert.rejects(history.change('remove',old.id,{probe}),/已有构建/);
  assert.equal(await readFile(history.lock,'utf8'),'other');await unlink(history.lock);
  for(const update of [{running:true},{editionRunning:true},{officialRunning:true},{otherEditionRunning:true},{managed:true},{editionFolder:prior.folder}]){
    const changed=async()=>({...sys,...update});
    await assert.rejects(history.change('remove',old.id,{probe:changed}),Notice);
    await assert.rejects(history.change('rollback',old.id,{probe:changed}),Notice);
  }
  for(const action of ['remove','rollback']){
    let calls=0;
    await assert.rejects(history.change(action,old.id,{probe:async()=>({...sys,running:++calls>1})}),/退出/);
    assert.equal(calls,2);
  }
  const extra=join(prior.path,'added-during-probe');let calls=0;
  await assert.rejects(history.change('remove',old.id,{probe:async()=>{
    if(++calls===2)await writeFile(extra,'new');return sys;
  }}),Notice);
  assert.equal(await readFile(extra,'utf8'),'new');assert.equal(await readFile(prior.json,'utf8'),prior.info);
  await unlink(extra);
  calls=0;
  await assert.rejects(history.change('remove',old.id,{probe:async()=>({...sys,otherEditionRunning:++calls===3})}),/退出/);
  assert.equal(await readFile(prior.json,'utf8'),prior.info);
  const corrupt=Buffer.concat([next.bytes,Buffer.from('corrupt')]);await writeFile(history.launcher,corrupt);
  calls=0;
  await assert.rejects(history.change('remove',old.id,{probe:async()=>{calls++;return sys;}}),Notice);
  assert.equal(calls,0,'must not invoke a changed launcher');
  assert.deepEqual(await readFile(history.launcher),corrupt);assert(!(await readdir(root)).includes('.mp-build.lock'));
});

test('A damaged v1.4 tree is preserved, not enrolled; a conflicting backup cannot be overwritten',async t=>{
  const {history,make,system}=await fixture(t);
  const prior=await make({legacy:true}),next=await make();await writeFile(history.launcher,prior.bytes);
  await writeFile(prior.backup,'other');await assert.rejects(next.publish());
  assert.deepEqual(await readFile(history.launcher),prior.bytes);assert.equal(await readFile(prior.backup,'utf8'),'other');
  await unlink(prior.backup);await writeFile(join(prior.path,'resources/app.asar'),'changed');
  await next.publish();assert.deepEqual(await readFile(prior.backup),prior.bytes);
  const [,row]=await history.list(system(next));assert(!row.canRemove&&!row.canRestore);
});

test('Real .NET resource layout and Windows current-user receipt survive restart; tampering fails closed',{skip:process.platform!=='win32'},async t=>{
  const {history,root,make,system}=await fixture(t,{native:true});
  const prior=await make({legacy:true});await writeFile(history.launcher,prior.bytes);
  const next=await make();await next.publish();
  const fresh=new WindowsVersions(root),sys=system(next);
  const [,old]=await fresh.list(sys);assert(old.canRestore&&old.canRemove);
  const data=await readFile(history.book);assert(!data.includes(prior.folder));data[0]^=1;await writeFile(history.book,data);
  assert((await fresh.list(sys)).every(row=>!row.canRestore&&!row.canRemove));
  await assert.rejects(fresh.change('remove',old.id,{probe:async()=>sys}),Notice);
});
