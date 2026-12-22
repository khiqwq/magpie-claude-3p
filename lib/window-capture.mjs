import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {once} from './edition.mjs';

// Embedded in the Windows executor. The ordinary masked capture always runs
// first. The only other image source is WGC for one granted foreground window.
export function magpieForegroundCapture({native,images,host,displays,local,maskFor,hideToasts,windowScoped=false,note}){
  const policy={askThePage:false,restoreMinimized:false,wakeCoveredChromium:false};
  // Fixed, per-call hints only. Never include native errors, titles, window
  // identifiers, permission lists or image data in the tool result.
  const reasons={
    mask:'遮罩范围不完整或发生变化',
    session:'无法确认本机安全状态',
    capability:'窗口捕获能力暂不可用',
    front:'无法确认已授权的窗口在前台且未被遮挡',
    frame:'未取得可验证的窗口画面',
    timeout:'窗口检查超时'
  };
  const grey=Buffer.from([30,30,30,255]);
  // Some Windows capture paths emit a pure-black mask instead of the normal
  // dark-gray sentinel. Accept only these two fixed, low-chroma colors.
  const maskLevels=[0,30];
  const valid=(...v)=>v.every(Number.isSafeInteger);
  const equalId=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
  // Computer-use grants the stable launcher path, while Windows reports the
  // exact generated edition executable for the running local build.
  function localHostAlias(bundleId,owner,ids){
    if(!equalId(bundleId,owner)||!Array.isArray(ids))return false;
    const path=owner.toLowerCase();
    const match=/^(.*)[\\/]claude-3p-\d+\.\d+\.\d+-local-[0-9a-f]{16}[\\/]claude-3p\.exe$/.exec(path);
    return !!match&&ids.some(id=>equalId(id,match[1]+'\\claude-3p.exe'));
  }
  const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h;
  const pixels=(pic,width,height)=>{
    if(pic.width!==width||pic.height!==height||typeof pic.base64!=='string'||!pic.base64.startsWith('/9j/'))return;
    const jpeg=Buffer.from(pic.base64,'base64');
    if(jpeg.at(-2)!==255||jpeg.at(-1)!==217)return;
    const image=images.createFromBuffer(jpeg),size=image.getSize();
    if(size.width!==width||size.height!==height)return;
    const bytes=image.toBitmap();
    if(bytes.length===width*height*4)return bytes;
  };
  function isMask(pic){
    const {width:w,height:h}=pic;
    if(!valid(w,h)||w<1||h<1||w*h>16000000)return false;
    const data=pixels(pic,w,h);
    if(!data)return false;
    // Rounding DIP bounds can leave a physical pixel outside the mask.
    // JPEG encoding can spread that pixel into the outermost block.
    const edge=Math.min(16,Math.floor(Math.min(w,h)/8));
    for(let y=edge;y<h-edge;y++)for(let x=edge;x<w-edge;x++){
      const i=(y*w+x)*4;
      if(!maskLevels.some(level=>Math.abs(data[i]-level)<=2&&Math.abs(data[i+1]-level)<=2&&Math.abs(data[i+2]-level)<=2))return false;
    }
    return true;
  }
  function display(id){
    const matches=displays().filter(d=>id===undefined?d.isPrimary:d.displayId===id);
    if(matches.length!==1)return;
    const {originX:x,originY:y,width:w,height:h,displayId,scaleFactor}=matches[0];
    if(valid(x,y,w,h,displayId)&&w>0&&h>0&&Number.isFinite(scaleFactor)&&scaleFactor>0&&scaleFactor<=5)
      return {x,y,w,h,displayId,scaleFactor};
  }
  // Only the native executor can enforce a per-browser-window selection.
  // An empty selection for a named app still restricts it; never flatten it
  // into an app-wide grant. A missing map on the new interface is unknown.
  function unrestricted(filter){
    if(filter?.mode!=='allowlist'||!Array.isArray(filter.allowedBundleIds))return false;
    if(!Object.hasOwn(filter,'browserWindowsShown'))return !windowScoped;
    const shown=filter.browserWindowsShown;
    return !!shown&&typeof shown==='object'&&Object.getPrototypeOf(shown)===Object.prototype&&Reflect.ownKeys(shown).length===0;
  }
  function masks(filter,d){
    const rects=windowScoped?native.cuMaskedWindowRects(filter.allowedBundleIds,hideToasts(),filter.browserWindowsShown):
      native.cuMaskedWindowRects(filter.allowedBundleIds,hideToasts());
    if(!Array.isArray(rects)||!rects.every(r=>r&&valid(r.x,r.y,r.width,r.height,r.x+r.width,r.y+r.height)&&r.width>=0&&r.height>=0))return {invalid:true};
    const tolerance=Math.ceil(d.scaleFactor);
    const full=r=>r.width>0&&r.height>0&&r.x<=d.x+tolerance&&r.y<=d.y+tolerance&&
      r.x+r.width>=d.x+d.w-tolerance&&r.y+r.height>=d.y+d.h-tolerance;
    if(!rects.some(full))return;
    // Do not silently discard a collapsed rectangle. Only a new, complete
    // snapshot can permit recovery, and only before the first window capture.
    if(rects.some(r=>!r.width||!r.height))return {transition:true};
    return {rects:rects.filter(r=>!full(r))};
  }
  function area(d,region){
    if(!region)return d;
    const {x,y,w,h}=region;
    if(![x,y,w,h].every(Number.isFinite)||x<0||y<0||w<=0||h<=0||x+w>d.w+1e-6||y+h>d.h+1e-6)return;
    return {x:d.x+Math.round(x),y:d.y+Math.round(y),w:Math.max(1,Math.round(w)),h:Math.max(1,Math.round(h))};
  }
  function placement(view,b,pic){
    const x=Math.max(b.x,view.x),y=Math.max(b.y,view.y);
    const right=Math.min(b.x+b.w,view.x+view.w),bottom=Math.min(b.y+b.h,view.y+view.h);
    if(x>=right||y>=bottom)return;
    const sx=pic.width/view.w,sy=pic.height/view.h;
    const left=Math.round((x-view.x)*sx),top=Math.round((y-view.y)*sy);
    const targetWidth=Math.round((right-view.x)*sx)-left,targetHeight=Math.round((bottom-view.y)*sy)-top;
    if(targetWidth<=0||targetHeight<=0)return;
    return {left,top,x,y,right,bottom,
      request:{cropX:x-b.x,cropY:y-b.y,cropWidth:right-x,cropHeight:bottom-y,targetWidth,targetHeight}};
  }
  // The desktop mask list also includes windows behind the foreground app.
  // Verify the hit target of overlapping rectangles before and after capture.
  // These checks only veto WGC. They never unmask any desktop pixels.
  function foreground(pos,rects,owner){
    const {x,y,right,bottom}=pos;
    const points=new Map();
    function add(a,b){points.set(Math.floor(a)+','+Math.floor(b),[Math.floor(a),Math.floor(b)]);}
    add((x+right)/2,(y+bottom)/2);
    const dx=Math.min(16,(right-x)/4),dy=Math.min(16,(bottom-y)/4);
    for(const px of [x+dx,right-dx])for(const py of [y+dy,bottom-dy])add(px,py);
    for(const r of rects){
      const l=Math.max(x,r.x),t=Math.max(y,r.y),u=Math.min(right,r.x+r.width),v=Math.min(bottom,r.y+r.height);
      if(l<u&&t<v)add((l+u)/2,(t+v)/2);
    }
    if(points.size>64)return false;
    for(const [px,py] of points.values()){
      const hit=native.cuAppUnderPoint(px,py);
      if(hit?.bundleId!==owner.bundleId||hit.pid!==owner.pid)return false;
    }
    return true;
  }
  function compose(pic,pos,bytes){
    const {width,height}=pic,{targetWidth:w,targetHeight:h}=pos.request;
    const dest=Buffer.alloc(width*height*4,grey);
    for(let y=0;y<h;y++)bytes.copy(dest,((pos.top+y)*width+pos.left)*4,y*w*4,(y+1)*w*4);
    const jpeg=images.createFromBitmap(dest,{width,height}).toJPEG(85);
    if(jpeg.length<4||jpeg.readUInt16BE(0)!==0xffd8||jpeg.readUInt16BE(jpeg.length-2)!==0xffd9)return pic;
    return {...pic,base64:jpeg.toString('base64')};
  }
  let capabilities,busy=false;
  async function recover(pic,ids,filter,id,region,attempt){
    if(local()!==true)return pic;
    const bundleId=native.getFrontmostAppInfo()?.bundleId;
    const localHost=localHostAlias(bundleId,host,ids);
    if(!bundleId||!host||(!ids.includes(bundleId)&&!localHost))return pic;
    const allowed=()=>{
      if(attempt.expired||local()!==true||!unrestricted(filter))return false;
      const current=maskFor(ids);
      return unrestricted(current)&&(ids.includes(bundleId)||localHostAlias(bundleId,host,ids))&&
        filter.allowedBundleIds.includes(bundleId)&&current.allowedBundleIds.includes(bundleId)&&
        native.cuIsRemoteSession()===false&&native.getFrontmostAppInfo()?.bundleId===bundleId;
    };
    const d=display(id??pic.displayId);
    if(!d||!allowed()||(!region&&(pic.displayId!==d.displayId||pic.originX!==d.x||pic.originY!==d.y||pic.displayWidth!==d.w||pic.displayHeight!==d.h)))return pic;
    const view=area(d,region);
    if(!view)return pic;
    const first=masks(filter,d);
    if(!first||!isMask(pic))return pic;
    attempt.reason='mask';
    if(first.invalid)return pic;
    const sameDisplay=()=>{
      const current=display(d.displayId);
      return current&&same(current,d)&&current.scaleFactor===d.scaleFactor;
    };
    async function safeSession(){
      attempt.reason='session';
      const guard=await native.cuAppSessionGuardState(policy);
      return guard.screenLocked===false&&guard.inputDesktopReadable===true&&guard.secureInputActive===false&&
        guard.secureInputUnknown===false&&guard.foregroundElevated===false&&allowed();
    }
    if(!await safeSession())return pic;
    if(first.transition){
      // Allow a single compositor transition to settle, not a permission,
      // foreground, secure-input or ownership failure. Never reshoot the desktop.
      attempt.reason='mask';
      await new Promise(resolve=>setTimeout(resolve,100));
      if(!allowed()||!sameDisplay()||!masks(filter,d)?.rects||!await safeSession())return pic;
    }
    // A failed first probe must not disable all later requests in this executor.
    attempt.reason='capability';
    const caps=capabilities??await native.cuAppProbeCapabilities();
    if(caps.wgcSupported!==true||caps.dpiAwarenessPmv2!==true||caps.runningElevated!==false||caps.testAllowElevatedSelf!==false||
      caps.ownIntegrityReadable!==true||caps.ownUiAccess!==false||caps.virtualDesktopApi!==true||!allowed())return pic;
    capabilities=caps;
    async function target(){
      attempt.reason='front';
      const windows=await native.cuAppListWindows(bundleId,policy);
      if(windows.length!==1)return;
      const w=windows[0],b=w.bounds;
      if(w.isMain!==true||w.isMinimized!==false||w.isOffSpace!==false||w.isElevated!==false||w.isHung!==false||
        w.modalDialogWindowId!=null||w.ownerWindowId!=null||!valid(w.windowId,b.x,b.y,b.w,b.h)||w.windowId<=0||b.w<=0||b.h<=0)return;
      const pos=placement(view,b,pic);
      if(!pos||!allowed())return;
      const owner=await native.cuAppWindowOwner(w.windowId);
      if(owner?.bundleId!==bundleId||!valid(owner.pid)||owner.pid<=0||await native.cuAppIsWindowLive(bundleId,w.windowId)!==true)return;
      if(!await safeSession())return;
      attempt.reason='mask';
      const rects=masks(filter,d)?.rects;
      if(!rects)return;
      attempt.reason='front';
      if(foreground(pos,rects,owner))return {windowId:w.windowId,pid:owner.pid,bounds:b,pos};
    }
    const start=await target();
    if(!start||!allowed()||!sameDisplay())return pic;
    const {windowId,pos,bounds}=start;
    attempt.reason='frame';
    const shot=await native.cuAppCaptureWindow({bundleId,windowId,...pos.request,includeSummary:false,policy});
    // WGC keeps the last frame when the window is idle. Age alone cannot
    // distinguish an unchanged image from a native stale-frame warning.
    if(shot.resolvedWindowId!==windowId||!same(bounds,shot.windowBounds)||shot.captureBackend!=='wgc'||shot.degraded!==false||
      shot.restoredFromMinimized!==false||shot.foreignPanelPresent!==false||shot.frameStale!==false||shot.frameStaleReason!=null||
      !valid(shot.frameAgeMs)||shot.frameAgeMs<0||!allowed())return pic;
    const data=pixels(shot,pos.request.targetWidth,pos.request.targetHeight);
    if(!data)return pic;
    const end=await target();
    if(end?.windowId!==windowId||end.pid!==start.pid||!same(end.bounds,bounds)||!sameDisplay())return pic;
    attempt.reason='frame';
    return allowed()?compose(pic,pos,data):pic;
  }
  return async function capture(ids,id,region,original){
    const filter=maskFor(ids),pic=await original(filter);
    if(busy||!native||filter.mode!=='allowlist'||!Array.isArray(ids)||!ids.length||!pic?.base64||pic.captureError)return pic;
    let timer,result=pic;
    const attempt={expired:false,reason:null};
    busy=true;
    try{
      const work=recover(pic,ids,filter,id,region,attempt).finally(()=>{busy=false;});
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>{attempt.expired=true;resolve(pic);},2000);});
      result=await Promise.race([work,timeout]);
    }catch{/* A failed fallback must leave the original capture untouched. */}
    finally{clearTimeout(timer);}
    if(result===pic&&attempt.reason){
      const reason=reasons[attempt.expired?'timeout':attempt.reason];
      try{note?.(`3P 截图保留原遮罩：${reason}。请确认已授权窗口在前台且未被遮挡。`);}catch{/* Notes are optional. */}
    }
    return result;
  };
}

// Recognize the executor by its calls and imports. Never patch a similarly
// named chunk from another platform or an unknown mask implementation.
export function windowsCaptureModule(view,main){
  const hits=[];
  for(const [path,entry] of view.entries){
    if(/^\.vite\/build\/index\.chunk-[\w-]+\.js$/.test(path)&&entry.bytes.includes('createWin32Executor called on ')&&entry.bytes.includes('async resolvePrepareCapture('))hits.push(path);
  }
  assert.equal(hits.length,1,'不支持的 Windows 截图执行器');
  const path=hits[0],source=view.read(path);
  const scoped=source.includes('browserWindowsShown');
  const imports=scoped?
    /,t=require\("\.\/(index\.chunk-[\w-]+\.js)"\),n=require\("\.\/index\.chunk-[\w-]+\.js"\),r=require\("\.\/(index\.chunk-[\w-]+\.js)"\);let i=require\("electron"\)/:
    /,t=require\("\.\/(index\.chunk-[\w-]+\.js)"\),n=require\("\.\/(index\.chunk-[\w-]+\.js)"\);let r=require\("electron"\)/;
  const refs=[...source.matchAll(new RegExp(imports,'g'))];
  assert(refs.length===1&&'.vite/build/'+refs[0][1]===main&&!source.includes('magpieForegroundCapture'),'不支持的 Windows 截图依赖');
  const screen=view.read('.vite/build/'+refs[0][2]);
  const masks=scoped?['.cuMaskedWindowRects(e.allowedBundleIds,t.pvt(),e.browserWindowsShown)','exports.n=K,exports.o=M,exports.r=Y',
    '.cuCaptureJpeg(e,i,d,a,t.pvt(),n)','{allowedBundleIds:e,browserWindowsShown:n}']:
    ['.cuMaskedWindowRects(e.allowedBundleIds,t.cyt())','exports.n=U,exports.o=j,exports.r=K'];
  for(const key of ['Buffer.from([30,30,30,255])','originX:n.x,originY:n.y','displayWidth:f.width,displayHeight:f.height',...masks])
    assert(screen.includes(key),'不支持的 Windows 遮罩接口');
  const policy=scoped?['p=e=>{let n=t.dT.getStore()?.windowsShown()??{};return o()||Object.keys(n).length>0?{mode:"allowlist",allowedBundleIds:[...e,c],browserWindowsShown:n}',
    'm=t.zSn(),b=!!m','t.Bbt().getFrontmostAppInfo()']:['p=e=>o()?{mode:"allowlist",allowedBundleIds:[...e,c]}','h=t.DSn(),g=!!h'];
  for(const key of ['getMaskFailClosedEnabled:o','hostBundleId:c','cuAppCaptureWindow','cuAppWindowOwner','cuAppIsWindowLive','cuAppSessionGuardState','cuAppProbeCapabilities',...policy])
    assert(source.includes(key),'不支持的 Windows 窗口接口');
  const [api,id,images,binding,hide,anchor]=scoped?
    ['r','n','i','m','pvt','return l?.()===!0&&!b&&t.jwn.warn("[app-cu-win] native binary lacks']:
    ['n','r','r','h','cyt','return l?.()===!0&&!g&&t.gwn.warn("[app-cu-win] native binary lacks'];
  // The newer executor has a per-tool-call note set. Keep the legacy layout
  // independent of that API; neither branch writes a persistent diagnostic log.
  const note=scoped?',note:message=>t.dT.getStore()?.notes?.add(message)':'';
  const setup=`const mpCapture=magpieForegroundCapture({native:${binding},images:${images}.nativeImage,host:c,displays:${api}.o,local:t.magpieLocalCapture,maskFor:p,hideToasts:t.${hide},windowScoped:${scoped}${note}});`;
  let text=once(source,anchor,`\n${magpieForegroundCapture.toString()}\n${setup}${anchor}`);
  const screenshot=`async screenshot(e){return e.isForPreview?${api}.t(e.displayId,p(e.allowedBundleIds)):`;
  text=once(text,screenshot+`${api}.n(e.displayId,p(e.allowedBundleIds),e.scale)}`,screenshot+`mpCapture(e.allowedBundleIds,e.displayId,null,m=>${api}.n(e.displayId,m,e.scale))}`);
  text=once(text,`...await ${api}.n(${id},p(e.allowedBundleIds),e.scale,{mayTrialNativeCapture:!0}),hidden:t,activated:null`,
    `...await mpCapture(e.allowedBundleIds,${id},null,m=>${api}.n(${id},m,e.scale,{mayTrialNativeCapture:!0})),hidden:t,activated:null`);
  text=once(text,`async zoom(e,t,${id},i){return ${api}.r(e,${id},p(t),i)}`,`async zoom(e,t,${id},i){return mpCapture(t,${id},e,m=>${api}.r(e,${id},m,i))}`);
  new Script(text,{filename:path});
  return [path,text];
}
