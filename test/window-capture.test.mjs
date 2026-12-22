import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Script} from 'node:vm';
import {magpieForegroundCapture,windowsCaptureModule} from '../lib/window-capture.mjs';
import {desktopChunk,dropChunkCache} from '../lib/desktop-tools.mjs';
import {archiveView,sha} from '../lib/edition.mjs';
import {native} from '../lib/desktop.mjs';
import {built,executorHash,windowScoped} from './desktop-fixture.mjs';

// Synthetic BGRA buffers. Each mock JPEG identifies exactly one buffer. These
// tests never use a real window, a desktop source or an application permission.
const grey=[30,30,30,255],black=[0,0,0,255],blue=[210,80,10,255],green=[80,120,10,255];
const app='test-app',host='test-host';
function fixture({appId=app,hostId=host,windowScoped=false}={}){
  const store=new Map();
  function encode(bytes,width,height){
    const jpeg=Buffer.from([255,216,255,store.size,255,217]);
    store.set(jpeg.toString('base64'),{getSize:()=>({width,height}),toBitmap:()=>bytes});
    return jpeg;
  }
  const picture=(width,height,color)=>({width,height,base64:encode(Buffer.alloc(width*height*4,Buffer.from(color)),width,height).toString('base64')});
  const images={createFromBuffer:buf=>store.get(buf.toString('base64')),createFromBitmap:(bytes,{width,height})=>({toJPEG:()=>encode(bytes,width,height)})};
  const bitmap=p=>store.get(p.base64).toBitmap();
  const pixel=(p,x,y)=>Array.from(bitmap(p).subarray(4*(y*p.width+x),4*(y*p.width+x+1)));
  const state={local:true,mode:'allowlist',ids:[appId],front:appId,remote:false,live:true,color:blue,shots:[],probes:0,
    owner:{bundleId:appId,pid:20},hit:{bundleId:appId,pid:20},
    guard:{screenLocked:false,inputDesktopReadable:true,secureInputActive:false,secureInputUnknown:false,foregroundElevated:false},
    caps:{wgcSupported:true,dpiAwarenessPmv2:true,runningElevated:false,testAllowElevatedSelf:false,ownIntegrityReadable:true,ownUiAccess:false,virtualDesktopApi:true},
    display:{displayId:7,isPrimary:true,width:400,height:240,originX:-400,originY:80,scaleFactor:1.5},
    rects:[{x:-400,y:80,width:399,height:239},{x:-350,y:96,width:300,height:200}],
    windows:[{windowId:5,isMain:true,isMinimized:false,isOffSpace:false,isElevated:false,isHung:false,bounds:{x:-300,y:120,w:160,h:120}}],
    pic:{...picture(200,120,grey),displayId:7,displayWidth:400,displayHeight:240,originX:-400,originY:80,frameWidth:320,frameHeight:192}};
  const binding={getFrontmostAppInfo:()=>({bundleId:state.front}),cuIsRemoteSession:()=>state.remote,cuMaskedWindowRects:()=>state.rects,
    cuAppProbeCapabilities:async()=>{state.probes++;return state.caps;},cuAppSessionGuardState:async()=>state.guard,
    cuAppListWindows:async()=>structuredClone(state.windows),cuAppIsWindowLive:async()=>state.live,
    cuAppWindowOwner:async()=>state.owner,cuAppUnderPoint:()=>state.hit,
    cuAppCaptureWindow:async opts=>{
      state.shots.push(opts);
      const shot={...picture(opts.targetWidth,opts.targetHeight,state.color),resolvedWindowId:5,windowBounds:{...state.windows[0].bounds},
        captureBackend:'wgc',frameStale:false,frameAgeMs:5,restoredFromMinimized:false,foreignPanelPresent:false,degraded:false};
      await state.during?.(shot);return shot;
    }};
  if(windowScoped)state.shown={};
  const maskFor=ids=>({mode:state.mode,allowedBundleIds:[...ids,hostId],...(Object.hasOwn(state,'shown')?{browserWindowsShown:state.shown}:{})});
  const options={native:binding,images,host:hostId,displays:()=>[state.display],local:()=>state.local,maskFor,hideToasts:()=>false,windowScoped,
    note:message=>state.notes.push(message)};
  state.notes=[];
  const handle=magpieForegroundCapture(options);
  const capture=(region=null,pic=state.pic,id=7)=>handle(state.ids,id,region,async m=>{state.originalMask=m;return pic;});
  return {state,options,handle,capture,picture,pixel,bitmap,binding};
}

test('Restore only the original granted foreground app on a fresh grey canvas, preserving scale and display origin',async()=>{
  const {state:s,capture,pixel,bitmap}=fixture();
  // Simulate the JPEG block along the 1px DIP rounding fringe.
  bitmap(s.pic).fill(225,0,200*4);
  const out=await capture();assert.notEqual(out.base64,s.pic.base64);
  assert.deepEqual({...out,base64:s.pic.base64},s.pic);
  assert.deepEqual(s.originalMask,{mode:'allowlist',allowedBundleIds:[app,host]});
  assert.deepEqual(s.shots,[{bundleId:app,windowId:5,cropX:0,cropY:0,cropWidth:160,cropHeight:120,targetWidth:80,targetHeight:60,
    includeSummary:false,policy:{askThePage:false,restoreMinimized:false,wakeCoveredChromium:false}}]);
  for(const [x,y] of [[0,0],[49,20],[130,79],[100,80],[199,119]])assert.deepEqual(pixel(out,x,y),grey);
  for(const [x,y] of [[50,20],[129,79],[100,45]])assert.deepEqual(pixel(out,x,y),blue);
  s.color=green;s.during=shot=>{shot.frameAgeMs=12500;};
  assert.deepEqual(pixel(await capture(),65,36),green);assert.equal(s.shots.length,2);assert.equal(s.probes,1);
});

test('Zoom crops only the intersection in physical window pixels, including a partially off-display window',async()=>{
  const {state:s,capture,pixel,picture}=fixture();
  const area={x:140.1,y:20.2,w:200,h:100},pic=picture(100,50,grey);
  const out=await capture(area,pic);
  assert.deepEqual(pixel(out,0,10),blue);assert.deepEqual(pixel(out,59,49),blue);
  assert.deepEqual(pixel(out,60,49),grey);assert.deepEqual(pixel(out,55,9),grey);
  assert.deepEqual(Object.keys(out).sort(),['base64','height','width']);
  const request=s.shots[0];assert.deepEqual([request.cropX,request.cropY,request.cropWidth,request.cropHeight],[40,0,120,80]);
  s.windows[0].bounds={x:-460,y:20,w:140,h:130};
  const clipped=await capture();assert.deepEqual(pixel(clipped,0,0),blue);assert.deepEqual(pixel(clipped,40,35),grey);
  assert.equal(s.shots[1].cropX,60);assert.equal(s.shots[1].cropY,60);
  for(const region of [{x:300,y:50,w:30,h:30},{x:-1,y:1,w:10,h:10},{x:0,y:0,w:401,h:20},{x:NaN,y:0,w:3,h:10}])assert.equal(await capture(region,pic),pic);
  assert.equal(s.shots.length,2);
});

test('Keep the ordinary image, errors and preview semantics when there is no matching full-display mask',async()=>{
  const {state:s,handle,capture,bitmap}=fixture();
  const data=bitmap(s.pic),index=4*(200*60+75);
  data[index]=80;assert.equal(await capture(),s.pic);data[index]=30;
  assert.equal(await capture(null,s.pic,101),s.pic);
  for(const patch of [{base64:'invalid'},{width:210},{displayWidth:240},{originX:0},{captureError:'source error'},{width:0},{height:NaN}]){
    const bad={...s.pic,...patch};assert.equal(await capture(null,bad),bad);
  }
  s.rects.shift();assert.equal(await capture(),s.pic);
  await assert.rejects(handle(s.ids,7,null,async()=>{throw Error('underlying error');}),/underlying error/);
  assert.equal(s.probes,0);assert.equal(s.shots.length,0);
});

test('Recover a validated black mask while leaving an ordinary black image untouched',async()=>{
  const {state:s,capture,picture,pixel}=fixture();
  const blackPic={...picture(200,120,black),displayId:7,displayWidth:400,displayHeight:240,originX:-400,originY:80,frameWidth:320,frameHeight:192};
  s.pic=blackPic;s.color=blue;
  const out=await capture(null,blackPic);
  assert.notEqual(out.base64,blackPic.base64);assert.deepEqual(pixel(out,65,36),blue);
  s.rects.shift();
  const ordinary={...picture(200,120,black),displayId:7,displayWidth:400,displayHeight:240,originX:-400,originY:80,frameWidth:320,frameHeight:192};
  assert.equal(await capture(null,ordinary),ordinary);assert.equal(s.shots.length,1);
});

test('Accept an explicit launcher grant for the generated local 3P host only',async()=>{
  const root='d:\\apps\\local-3p';
  const generated=root+'\\claude-3p-19.39161.4-local-0123456789abcdef\\claude-3p.exe';
  const launcher=root+'\\claude-3p.exe';
  const {state:s,capture,pixel}=fixture({appId:generated,hostId:generated});
  s.ids=[launcher];
  const out=await capture();
  assert.notEqual(out.base64,s.pic.base64);
  assert.deepEqual(pixel(out,65,36),blue);

  const denied=fixture({appId:generated,hostId:generated});
  denied.state.ids=['d:\\other\\claude-3p.exe'];
  assert.equal(await denied.capture(),denied.state.pic);
  assert.equal(denied.state.shots.length,0);
});

test('Per-window browser visibility remains native, including empty app selections and mid-capture restrictions',async()=>{
  for(const shown of [{[app]:[]},{other:[5]},null,[],undefined,42,new Map(),Object.create(null)]){
    const {state:s,capture}=fixture({windowScoped:true});s.shown=shown;
    assert.equal(await capture(),s.pic);assert.equal(s.originalMask.browserWindowsShown,shown);
    assert.equal(s.shots.length,0);assert.equal(s.probes,0);
  }
  const {state:s,binding,capture}=fixture({windowScoped:true});
  delete s.shown;assert.equal(await capture(),s.pic);assert.equal(s.shots.length,0);
  s.shown={};const calls=[];
  binding.cuMaskedWindowRects=(...args)=>{calls.push(args);return s.rects;};
  assert.notEqual(await capture(),s.pic);assert(calls.length>0);
  for(const args of calls)assert.deepEqual(args,[[app,host],false,{}]);
  s.during=()=>{s.shown={[app]:[]};};
  assert.equal(await capture(),s.pic);assert.equal(s.shots.length,2);
});

test('Deny absent, host-only or changed grants and every unsafe session, window and owner state',async()=>{
  const cases=[s=>s.ids=[],s=>s.ids=[host],s=>{s.ids=[host];s.front=host;},s=>s.front='other',s=>s.local=false,s=>s.mode='legacy-denylist',
    s=>s.live=false,s=>s.remote=true,s=>s.owner.pid=0,s=>s.owner.bundleId='other',s=>s.hit.pid=21,s=>s.hit.bundleId='other',
    s=>s.windows.push({...s.windows[0],windowId:6}),s=>s.windows=[],s=>s.rects=null,s=>s.rects[0].x=NaN];
  for(const [key,value] of Object.entries(fixture().state.guard))cases.push(s=>s.guard[key]=!value);
  for(const [key,value] of Object.entries(fixture().state.caps))cases.push(s=>s.caps[key]=!value);
  for(const [key,value] of Object.entries({isMain:false,isMinimized:true,isOffSpace:true,isElevated:true,isHung:true,ownerWindowId:44,modalDialogWindowId:2,windowId:0,bounds:null}))cases.push(s=>s.windows[0][key]=value);
  for(const change of cases){
    const {state:s,capture}=fixture();change(s);assert.equal(await capture(),s.pic,String(change));assert.equal(s.shots.length,0,String(change));
  }
});

test('Check every overlapping foreground target and reject missing native functions or exceptions',async()=>{
  for(const missing of Object.keys(fixture().binding)){
    const {state:s,binding,capture}=fixture();delete binding[missing];assert.equal(await capture(),s.pic,missing);
  }
  const {state:s,binding,capture}=fixture();
  s.rects.push({x:-245,y:170,width:20,height:10});
  binding.cuAppUnderPoint=(x,y)=>x===-235&&y===175?{bundleId:'overlay',pid:44}:s.hit;
  assert.equal(await capture(),s.pic);assert.equal(s.shots.length,0);
  s.rects.pop();binding.cuAppCaptureWindow=async()=>{throw Error('capture_unavailable');};assert.equal(await capture(),s.pic);
});

test('Discard WGC results after a foreground, permission, display, window, session or owner change',async()=>{
  for(const mutate of [s=>s.front='other',s=>s.local=false,s=>s.mode='legacy-denylist',s=>s.ids.pop(),s=>s.owner.pid++,s=>s.windows[0].windowId++,
    s=>s.windows[0].bounds.x++,s=>s.windows[0].isMinimized=true,s=>s.windows[0].isElevated=true,s=>s.guard.screenLocked=true,s=>s.guard.secureInputActive=true,
    s=>s.hit.bundleId='other',s=>s.live=false,s=>s.remote=true,s=>s.rects=[],s=>s.display.scaleFactor=2,s=>s.display.originX++]){
    const {state:s,capture}=fixture();s.during=()=>mutate(s);assert.equal(await capture(),s.pic,String(mutate));assert.equal(s.shots.length,1);
  }
});

test('Discard stale, foreign, degraded, restored, corrupted or incorrectly positioned images',async()=>{
  for(const patch of [{resolvedWindowId:6},{windowBounds:{x:0,y:0,w:100,h:100}},{captureBackend:'printwindow'},{degraded:true},
    {frameStale:true},{frameStaleReason:'session_locked'},{frameAgeMs:-1},{foreignPanelPresent:true},{restoredFromMinimized:true},{width:0},{height:1},{base64:'bad'}]){
    const {state:s,capture}=fixture();s.during=shot=>Object.assign(shot,patch);assert.equal(await capture(),s.pic,JSON.stringify(patch));
  }
});

test('A pending or timed out window call never replaces another request or its original mask',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {state:s,capture}=fixture();let entered,finish;
  const start=new Promise(resolve=>{entered=resolve;});s.during=()=>new Promise(resolve=>{finish=resolve;entered();});
  const first=capture();await start;assert.equal(await capture(),s.pic);
  t.mock.timers.tick(2100);assert.equal(await first,s.pic);finish();
  await new Promise(resolve=>setImmediate(resolve));s.during=null;assert.notEqual(await capture(),s.pic);assert.equal(s.shots.length,2);
});

test('A zero-area transition gets one fresh mask check before WGC, never a second desktop capture',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const edge of [{width:0,height:40},{width:32,height:0}]){
    const {state:s,binding,handle,pixel}=fixture({windowScoped:true});
    let scans=0,originals=0;
    binding.cuMaskedWindowRects=(_ids,_hide,scope)=>{
      assert.equal(scope,s.shown);
      return ++scans===1?[...s.rects,{x:0,y:0,...edge}]:s.rects;
    };
    const result=handle(s.ids,7,null,async()=>{originals++;return s.pic;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(scans,1);assert.equal(s.shots.length,0);
    t.mock.timers.tick(150);
    assert.deepEqual(pixel(await result,60,40),blue);assert.equal(originals,1);
    assert.equal(s.shots.length,1);assert.deepEqual(s.notes,[]);
  }
});

test('Mask recheck is bounded and cannot outlive a change of foreground, grant, scope or display',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const change of [null,s=>s.front='other',s=>s.ids.length=0,s=>s.shown={[app]:[]},s=>s.display.originX++,
    s=>s.display.scaleFactor=2,s=>s.local=false,s=>s.remote=true,s=>s.guard.secureInputUnknown=true,s=>s.rects.shift()]){
    const {state:s,binding,capture}=fixture({windowScoped:true});let scans=0;
    binding.cuMaskedWindowRects=()=>{
      scans++;
      return scans===1||!s.settled?[...s.rects,{x:25,y:5,width:0,height:20}]:s.rects;
    };
    const result=capture();await new Promise(resolve=>setImmediate(resolve));
    s.settled=!!change;change?.(s);t.mock.timers.tick(150);
    assert.equal(await result,s.pic);assert(scans<=2);assert.equal(s.shots.length,0);
  }
});

test('A normal partial occlusion stays native. Invalid geometry and unknown security state stay masked',async()=>{
  const {state:s,capture,bitmap}=fixture();
  s.rects.shift();bitmap(s.pic)[(100*200+70)*4]=130;
  assert.equal(await capture(),s.pic);assert.deepEqual(s.notes,[]);assert.equal(s.shots.length,0);
  for(const field of [{width:-1},{height:NaN},{x:Infinity},{x:0.5},{width:undefined}]){
    const {state:s,capture,binding}=fixture();let calls=0;
    binding.cuMaskedWindowRects=()=>{calls++;return [...s.rects,{...s.rects[0],...field}];};
    assert.equal(await capture(),s.pic);assert.equal(s.shots.length,0);assert.equal(calls,1);
    assert.match(s.notes[0],/遮罩范围/);
  }
  const guarded=fixture();guarded.state.guard.secureInputUnknown=true;
  assert.equal(await guarded.capture(),guarded.state.pic);assert.equal(guarded.state.probes,0);
  assert.match(guarded.state.notes[0],/安全状态/);
});

test('An unavailable WGC probe is not cached for the lifetime of the executor',async()=>{
  const {state:s,binding,capture,pixel}=fixture();
  binding.cuAppProbeCapabilities=async()=>({...s.caps,wgcSupported:++s.probes>1});
  assert.equal(await capture(),s.pic);assert.equal(s.shots.length,0);assert.match(s.notes[0],/窗口捕获/);
  assert.deepEqual(pixel(await capture(),60,40),blue);assert.deepEqual(pixel(await capture(),60,40),blue);
  assert.equal(s.probes,2);assert.equal(s.notes.length,1);
});

test('Only constant, request-scoped diagnostics are returned, never titles, identifiers or native errors',async()=>{
  const {state:s,binding,capture,options}=fixture({appId:'private-id'});
  s.windows[0].rawTitle='private-title';s.hit.pid++;
  assert.equal(await capture(),s.pic);assert.match(s.notes[0],/前台/);
  s.hit.pid--;binding.cuAppCaptureWindow=async()=>{throw Error('private-detail');};
  assert.equal(await capture(),s.pic);assert.equal(s.notes.length,2);
  assert(!s.notes.join('').includes('private-'));
  const broken=magpieForegroundCapture({...options,note(){throw Error('broken');}});
  assert.equal(await broken(s.ids,7,null,async()=>s.pic),s.pic);
});

test('Drop only the adapted launch chunk caches in both indexes and reject unknown layouts',()=>{
  const base='index.chunk-demo.js',path='.vite/build/'+base,root='compile-cache/launch-chunks/';
  const files={[base+'.x64.jsc']:{},[base+'.arm64.jsc']:{},'index.other.js.x64.jsc':{}};
  const view={entries:new Map([[path,{}],...Object.entries(files).map(([name,e])=>[root+name,{e}])]),header:{files:{'compile-cache':{files:{'launch-chunks':{files}}}}}};
  dropChunkCache(view,path,true);assert.deepEqual([...view.entries.keys()],[path,root+'index.other.js.x64.jsc']);assert.deepEqual(Object.keys(files),['index.other.js.x64.jsc']);
  view.entries.set('compile-cache/'+base+'.x64.jsc',{});assert.throws(()=>dropChunkCache(view,path,true),/缓存布局/);
  assert.throws(()=>windowsCaptureModule({entries:new Map()},path),/截图执行器/);
});

test('Packaged Windows executor runs the three capture methods and leaves preview and original failures intact',
  {skip:!existsSync(built)&&'local edition not built'},async()=>{
    const {resources}=await native('--resources');
    const [orig,edited]=await Promise.all([readFile(join(resources,'app.asar')),readFile(built)]);
    const stock=archiveView(orig,{allowUnpacked:true}),out=archiveView(edited,{allowUnpacked:true});
    const main=desktopChunk(stock),[path,expected]=windowsCaptureModule(stock,main);
    assert.equal(sha(stock.read(path)),executorHash);
    const text=out.read(path);assert(text===expected);assert(![...out.entries.keys()].some(k=>k.endsWith(path.split('/').pop()+'.x64.jsc')));
    assert.throws(()=>windowsCaptureModule(out,main),/截图依赖/);
    const factory=windowScoped?'Mt':'tn';
    const start=text.indexOf(`function ${factory}(e){`),end=text.indexOf(windowScoped?'var Nt=2500':'var nn=2500',start);assert(start>0&&end>start);
    const {state:s,options,binding,picture}=fixture();let trial,preview=0,shown,received,notes;
    const t={magpieLocalCapture:options.local,...windowScoped?
      {zSn:()=>binding,pvt:options.hideToasts,Pbt:()=>({}),d_t:()=>{},dT:{getStore:()=>shown===undefined&&!notes?undefined:{windowsShown:()=>shown,notes}}}:
      {DSn:()=>binding,cyt:options.hideToasts,Sxt:()=>({}),nvt:()=>{}}};
    const screen={n:(_id,mask,_scale,opts)=>{received=mask;trial=opts?.mayTrialNativeCapture;return s.pic;},o:options.displays,t:()=>{preview++;return s.pic;},r:()=>picture(80,50,grey)};
    const electron={nativeImage:options.images},imports=windowScoped?{Pe:[],r:screen,i:electron}:{it:[],n:screen,r:electron};
    const code=`${text.slice(start,end)};${factory}({hostBundleId:'test-host',getMaskFailClosedEnabled:()=>true,getHideBeforeActionEnabled:()=>false})`;
    // The stub throws in the host realm. Match the executor's instanceof Error check.
    const executor=new Script(code).runInNewContext({process:{platform:'win32'},Error,Buffer,clearTimeout,setTimeout,t,...imports},{timeout:1500});
    const args={displayId:7,allowedBundleIds:[app]};
    assert.equal(await executor.screenshot({...args,isForPreview:true}),s.pic);assert.equal(preview,1);assert.equal(s.shots.length,0);
    assert.notEqual((await executor.screenshot(args)).base64,s.pic.base64);
    const result=await executor.resolvePrepareCapture({preferredDisplayId:7,allowedBundleIds:[app]});
    assert.equal(result.hidden.length,0);assert.equal(result.activated,null);assert.equal(trial,true);
    await executor.zoom({x:120,y:80,w:80,h:50},[app],7,1);assert.equal(s.shots.length,3);
    if(windowScoped){
      notes=new Set();shown={[app]:[]};assert.equal(await executor.screenshot(args),s.pic);
      assert.equal(received.browserWindowsShown,shown);assert.equal(s.shots.length,3);shown=undefined;
      assert.equal(notes.size,0);
      s.guard.secureInputUnknown=true;
      assert.equal(await executor.screenshot({...args,isForPreview:true}),s.pic);assert.equal(notes.size,0);
      assert.equal(await executor.screenshot(args),s.pic);assert.equal(notes.size,1);
      assert.match([...notes][0],/安全状态/);s.guard.secureInputUnknown=false;
      notes=new Set();assert.notEqual((await executor.screenshot(args)).base64,s.pic.base64);assert.equal(notes.size,0);
    }
    screen.n=()=>{throw Error('native failure');};await assert.rejects(executor.screenshot(args),/native failure/);
    assert.equal((await executor.resolvePrepareCapture(args)).captureError,'native failure');
  });
