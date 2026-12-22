import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname} from 'node:path';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {runInNewContext} from 'node:vm';
import {observeBuild,workers} from '../lib/jobs.mjs';
import {gateway,gatewayAddress,parseTranslations,translateMissing,messageKey,loadTranslations} from '../lib/translation.mjs';
import {reverseIcon} from '../lib/icon.mjs';
import {emptyIconModule,iconBytes,pageIcon,publishIcons} from '../lib/app-icons.mjs';
import {languagePair,shellCatalog} from '../lib/web-build.mjs';
import {readTools,writeTools} from '../lib/preferences.mjs';

async function temporary(t){
  const dir=await mkdtemp(join(tmpdir(),'magpie-build-'));
  t.after(()=>rm(dir,{force:true,recursive:true,maxRetries:3}));return join(dir,'data.json');
}
async function fakeBuild(t){
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  const finished=Promise.withResolvers();
  const jobs=workers({client:{},build:report=>observeBuild(child,report),
    translate:({progress})=>{progress('补译中');return '补译完成';},finished:async(...args)=>finished.resolve(args)});
  t.after(()=>jobs.close());jobs.start('build',true);await Promise.resolve();
  return {jobs,stdout:child.stdout,stderr:child.stderr,finish(code){child.emit('close',code);return finished.promise;}};
}

test('Build status decodes split UTF-8 frames, clears bytes on a new step and keeps translations separate',async t=>{
  const {jobs,stdout,finish}=await fakeBuild(t);
  const detail='获取匹配的官方 Electron 发行包';
  const lines=Buffer.from(`3P: ${detail}\r\n3P-PROGRESS: {"index":5,"count":18,"received":0,"total":8}\r\n`);
  for(const byte of lines)stdout.write(Buffer.of(byte));
  assert.deepEqual(jobs.status(),{kind:'build',active:true,detail,progress:{index:5,count:18,received:0,total:8}});
  stdout.write('3P-PROGRESS: {"index":5,"count":18,"received":4,"total":8}\n');
  assert.deepEqual(jobs.status().progress,{index:5,count:18,received:4,total:8});
  stdout.write('3P: 网络传输失败，改用 GitHub CLI 重试\n3P-PROGRESS: {"index":5,"count":18,"received":2}\n');
  assert.deepEqual(jobs.status().progress,{index:5,count:18,received:2});
  stdout.write('3P: 校验 Electron 发行摘要与解压文件\n3P-PROGRESS: {"index":6,"count":18}\n');
  assert.deepEqual(jobs.status().progress,{index:6,count:18});
  const [kind,message,ok]=await finish(0);assert.equal(kind,'build');assert.equal(ok,true);assert.match(message,/构建已完成/);
  assert.equal(jobs.status().active,false);assert.equal(jobs.status().ok,true);
  jobs.start('translate',{confirm:true,locale:'zh-Hans',limit:10,model:'test'});await Promise.resolve();
  assert.deepEqual(jobs.status(),{kind:'translate',active:true,detail:'补译中',locale:'zh-Hans',concurrency:1,saved:0,flagged:0});
});

test('Malformed, oversized or private output cannot change build progress or replace the public failure',async t=>{
  const {jobs,stdout,stderr,finish}=await fakeBuild(t);
  stdout.write('3P: 检查原版与 3P 配置\n3P-PROGRESS: {"index":1,"count":7}\n');
  const before=jobs.status();
  for(const invalid of [{index:0},{index:2.5},{index:8},{count:0},{count:101},{index:'2'},
    {received:-1},{received:2.5},{received:true},{received:null},{received:'4'},{received:2**53},
    {received:512*1024**2+1},{total:8},{total:0,received:0},{received:9,total:8},{received:2,total:1e12},
    {received:1,total:'2'},{url:'https://example.org/secret'}]){
    stdout.write('3P-PROGRESS: '+JSON.stringify({index:2,count:7,...invalid})+'\n');
  }
  stdout.write('3P-PROGRESS: null\n3P-PROGRESS: [1,2]\n3P-PROGRESS: {bad}\n3P-PROGRESS:{"index":2,"count":7}\n');
  stdout.write('x'.repeat(1500)+'3P-PROGRESS: {"index":2,"count":7}');stdout.write('\n');
  stdout.write('3P: 文件 D:\\private\\secret\n3P: 地址 https://example.org/secret\n');
  stderr.write('3P: 无效信息。\n3P-PROGRESS: {"index":3,"count":7}\n');
  assert.deepEqual(jobs.status(),before);
  const detail='仅支持 Windows 11 x64/ARM64 或 macOS，需安装 Node.js 24+。';
  stdout.write('3P: '+detail+'\r\n');assert.deepEqual(await finish(1),['build',detail,false]);
  assert.equal(jobs.status().ok,false);assert.equal(jobs.status().detail,detail);
});

test('The job panel distinguishes actual byte percentages, indeterminate steps, final states and cancellation',async()=>{
  // Load the real render function without a browser, network requests or a preview service.
  const source=await readFile(new URL('../ui/app.js',import.meta.url),'utf8');
  const element=()=>({children:[],textContent:'',classList:{toggle(){}},append(...nodes){this.children.push(...nodes);},
    setAttribute(k,v){this[k]=v;},toggleAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},addEventListener(){},remove(){}});
  const job=element(),document={documentElement:{dataset:{}},getElementById:id=>id==='job'?job:element(),
    createElement:element,createElementNS:element,querySelector:element,querySelectorAll:()=>[],addEventListener(){}};
  const bootstrap=/\n\(async\(\)=>\{[\s\S]*?\}\)\(\);\s*$/;
  assert.match(source,bootstrap);
  const render=runInNewContext(source.replace(bootstrap,'\nrenderJob;'),
    {document,management:{},URLSearchParams,location:{search:'?theme=dark'}});
  const [line,meter]=job.children,[check,message,stage,stop]=line.children,[bar,stats]=meter.children,[amount,percent]=stats.children;
  const build={kind:'build',active:true,detail:'下载发行包'},step={index:5,count:18};
  render({...build,progress:{...step,received:1024,total:2048}});
  assert.equal(stage.textContent,'第 5 / 18 步');assert.equal(bar.value,1024);assert.equal(bar.max,2048);
  assert.equal(percent.textContent,'50%');assert.equal(amount.textContent,'已下载 1.0 KiB / 2.0 KiB');
  render({...build,progress:{...step,received:2047,total:2048}});assert.equal(percent.textContent,'99%');
  render({...build,progress:{...step,received:512}});
  assert.equal(bar.value,undefined);assert.equal(percent.textContent,'');assert.equal(amount.textContent,'已下载 512 B');
  render({...build,progress:{index:6,count:18}});assert.equal(meter.hidden,false);assert.equal(stats.hidden,true);
  render({...build,active:false,ok:false,detail:'校验失败。'});assert.equal(meter.hidden,true);assert.match(message.textContent,/构建失败/);
  render({...build,active:false,ok:true,detail:'构建已完成。'});assert.equal(check.hidden,false);assert.equal(meter.hidden,true);
  render({kind:'translate',active:true,detail:'正在补译'});assert.equal(stop.hidden,false);assert.equal(meter.hidden,true);
  render(null);assert.equal(job.hidden,true);
});

test('The desktop-tools toggle is local to the edition and cannot overwrite malformed settings',async t=>{
  const path=await temporary(t);assert.equal(await readTools(path),true);
  await writeTools(false,path);assert.equal(await readTools(path),false);
  await writeTools(true,path);assert.equal(await readTools(path),true);
  await writeFile(path,'bad');await assert.rejects(writeTools(true,path));assert.equal(await readFile(path,'utf8'),'bad');
});
test('Reverse only the two icon layers, preserving transparency and silhouette',()=>{
  const data=Buffer.alloc(24*24*4);
  for(let y=2;y<22;y++)for(let x=2;x<22;x++)data.set(x>7&&x<16?[255,255,255,255]:[219,110,70,255],(y*24+x)*4);
  data[(24*2+3)*4+3]=125;
  const {size,pixels}=reverseIcon({width:24,height:24,data});
  assert.equal(size,20);assert.equal(pixels[7],125);assert.equal(pixels[0],255);assert(pixels[10*4+2]<100);
  const original=reverseIcon({width:24,height:24,data},true);
  assert.equal(original.size,size);assert.equal(original.pixels[7],125);
  assert.deepEqual([...original.pixels.subarray(0,3)],[219,110,70]);
  assert.deepEqual([...original.pixels.subarray(40,43)],[255,255,255]);
  assert.throws(()=>reverseIcon({width:24,height:24,data:Buffer.alloc(24*24*4)}));
});
test('The local icon module is data only: unbuilt fallback, strict PNG size and no code evaluation or clobbering',async t=>{
  const root=dirname(await temporary(t)),file=join(root,'ui','local-icons.js');
  await mkdir(join(root,'ui'));await writeFile(file,emptyIconModule);await writeFile(join(root,'claude-3p.agent.js'),'// fixture');
  assert.equal(await pageIcon('official',root),null);assert.equal(await pageIcon('other',root),null);
  assert.throws(()=>iconBytes('data:image/png;base64,AAAA'));
  const invalid={official:Buffer.from('not PNG'),edition:Buffer.from('not PNG')};
  await assert.rejects(publishIcons(invalid,root));assert.equal(await readFile(file,'utf8'),emptyIconModule);
  // A changed thumbnail must not touch the watched Agent entry or make
  // Magpie reload and disconnect it. Synthetic header, dimensions and IEND.
  const entry=join(root,'claude-3p.agent.js');await utimes(entry,1700000000,1700000000);
  const png=Buffer.from('89504e470d0a1a0a0000000d4948445200000060000000600806000000000000000000000049454e44ae426082','hex');
  await publishIcons({official:png,edition:png},root);
  assert.deepEqual(await pageIcon('edition',root),png);
  assert.equal((await stat(entry)).mtimeMs,1700000000000);assert.equal(await readFile(entry,'utf8'),'// fixture');
  const changed=emptyIconModule+'throw Error("invalid data")';await writeFile(file,changed);
  assert.equal(await pageIcon('edition',root),null);await assert.rejects(publishIcons(invalid,root));
  assert.equal(await readFile(file,'utf8'),changed);
});
test('Traditional shell, local conversion, cache and parameter handling',()=>{
  const shell=shellCatalog({x:'Open',y:'Open',z:'Save'},{x:'開啟',y:'打開',z:'儲存'});
  assert.equal(shell('x','Open'),'開啟');assert.equal(shell('w','Open'),null);assert.equal(shell('w','Save'),'儲存');
  const en={x:'Open',z:'Save',a:'My {name}',b:'Example'};
  const saved={'zh-Hant':{[messageKey('b','Example')]:'範例'}};
  const [cn,tw]=languagePair(en,'base',{shell:[()=>null,shell],extra:{'My {name}':'我的 {name}',Save:'保存'},base:{},saved},s=>s.replace('name','錯誤'));
  assert.equal(cn.z,'保存');assert.equal(tw.z,'儲存');assert.equal(tw.a,'我的 {name}');assert.equal(tw.b,'範例');
});
test('Gateway uses only loopback, checks identity and never sends anything but static labels',async()=>{
  await assert.rejects(gatewayAddress('5000/path'));await assert.rejects(gatewayAddress('https://example.org'));
  const calls=[];
  const api=gateway(3427,async(url,options)=>{
    assert.equal(options.redirect,'error');assert.equal(new URL(url).origin,'http://127.0.0.1:3427');calls.push(url);
    if(url.endsWith('/api/hello'))return Response.json({name:'magpie'});
    if(url.endsWith('/v1/models'))return Response.json({data:[{id:'a/b',owned_by:'a',secret:'should-not-appear'},{id:'a/b'},{id:'image',modalities:{output:['image']}}]});
    const body=JSON.parse(options.body);assert.equal(body.model,'a/b');assert.equal(body.messages[1].content,'["Open {name}"]');
    return Response.json({choices:[{message:{content:'["打开 {name}"]'}}]});
  });
  assert.deepEqual(await api.models(),[{id:'a/b',name:'a/b',provider:''}]);
  assert.deepEqual(await api.translate('a/b','zh-Hans',[{key:'a',text:'Open {name}'}]),{a:'打开 {name}'});
  assert.deepEqual(calls.map(url=>new URL(url).pathname),[
    '/agent/claude-desktop-3p/api/hello','/agent/claude-desktop-3p/v1/models','/agent/claude-desktop-3p/v1/chat/completions'
  ]);
  await assert.rejects(gateway(3427,async()=>Response.json({name:'unknown'})).models(),/不是 Magpie/);
});
test('Malformed model answers, lost placeholders, markup and unapproved models are rejected',async()=>{
  const batch=[{key:'x',text:'Open {item}'}];
  for(const answer of ['["打开"]','["打开 {item}<b>"]','["链接 {item} https://example.org"]'])assert.deepEqual(parseTranslations(batch,answer),{});
  for(const answer of ['bad','[]','{}'])assert.throws(()=>parseTranslations(batch,answer));
  await assert.rejects(translateMissing({locale:'zh-Hant',model:'not-listed',limit:10,client:{models:async()=>[]}}),/不可用/);
});
test('Translation checkpoints survive a cancellation without retaining source texts or model secrets',async t=>{
  const path=await temporary(t),ctrl=new AbortController();let calls=0;
  const list=async()=>Array.from({length:11},(_,i)=>({key:messageKey(String(i),'Open'),text:'Open'}));
  const client={models:async()=>[{id:'safe'}],translate:async(model,locale,batch)=>{
    if(++calls===2)ctrl.abort();return Object.fromEntries(batch.map(x=>[x.key,'開啟']));
  }};
  const options={path,locale:'zh-Hant',limit:50,model:'safe',list,client,progress:()=>{},signal:ctrl.signal};
  await assert.rejects(translateMissing(options),/停止/);
  const saved=await loadTranslations(path);assert.equal(Object.keys(saved['zh-Hant']).length,10);
  assert.doesNotMatch(await readFile(path,'utf8'),/Open|safe/);
  await translateMissing({...options,limit:10,signal:new AbortController().signal});
});
