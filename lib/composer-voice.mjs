import assert from 'node:assert/strict';
import {once} from './edition.mjs';

// The renderer owns the layout, not microphone access. These empty slots are
// siblings of the send control, never children of its submit/tooltip handlers.
function magpieMicSlot(jsx,kind){
  return jsx('span',{'data-mp-mic':kind,className:'contents',ref:node=>{
    if(node)node.dispatchEvent(new Event('mp:mic-mounted',{bubbles:true}));
  }},'mp-local-dictation');
}
export function composerSlots(view,files){
  function target(marker){
    const hits=[...view.entries].filter(([key,item])=>/^assets\/v\d+\/[\w.-]+\.js$/.test(key)&&item.bytes.includes(marker));
    assert.equal(hits.length,1,'无法唯一识别输入栏：'+marker);
    const name=hits[0][0],text=files.get(name)??view.read(name);
    assert(!text.includes('magpieMicSlot'),'不能重复接入语音按钮');
    return [name,text];
  }
  const [chat,src]=target('"data-testid":"chat-input"');
  const [code,codeSrc]=target('"data-testid":"code-prompt-send"');
  assert(chat!==code&&codeSrc.includes('"data-testid":"code-prompt-input"')&&codeSrc.includes('"epitaxy-prompt"'));
  // Legacy toolbar and the newer ChatComposer both have a sibling immediately
  // before the send/idle seat. Do not patch the shared, inert send slot itself.
  const parts=[
    ...src.matchAll(/([\w$]+)\([\w$]+,\{gap:[\w$]+,leading:[\w$]+,trailing:[\w$]+,send:[\w$]+,idle:[\w$]+\}\)/g),
    ...src.matchAll(/([\w$]+)\([\w$]+,\{\.\.\.[\w$]+,placement:[\w$]+,disabled:[\w$]+,rows:[\w$]+,roomy:[\w$]+,busy:([\w$]+)\.busy,(?:waveform:[\w$]+,)?keepsSend:\2\.keepsSend,onSubmit:[\w$]+,start:[\w$]+,end:[\w$]+,send:[\w$]+,idle:[\w$]+,chin:[\w$]+\},[\w$]+\)/g)
  ];
  assert.equal(parts.length,1,'无法唯一识别 Chat 发送栏');
  const [[part,jsx]]=parts,legacy=part.includes(',trailing:');
  // With the waveform layout the Send component moved to an imported chunk.
  // Verify the actual import, not just the presence of a send button somewhere.
  let sendInScope=src.includes('"data-testid":"chat-input-send"');
  if(part.includes(',waveform:')){
    const [send]=target('"data-testid":"chat-input-send"');
    const deps=[...src.matchAll(/import\{[^{}]+\}from"\.\/(shared-\d+-[\w-]+\.js)"/g)];
    sendInScope=deps.some(([,file])=>chat.slice(0,chat.lastIndexOf('/')+1)+file===send)&&src.includes('[data-testid="chat-input-send"]');
  }
  assert(src.includes('import{')&&src.includes(',An,')&&(legacy?src.includes('hubDictationActions:'):
    src.includes('"data-cds":"ChatComposer"')&&sendInScope&&src.includes('hubControlsInCard:')),'无法识别 Chat 发送栏');
  const chatText=once(src,part,part.replace(/,(trailing|end):([\w$]+),send:/,(_,key,end)=>
    `,${key}:An(${end},magpieMicSlot(${jsx},"chat")),send:`));
  // Bind the Code JSX alias and verify both branches share the same fragment
  // and children helper even when the bundle's local names change.
  function unique(pattern){
    const hits=[...codeSrc.matchAll(pattern)];
    assert.equal(hits.length,1,'无法唯一识别 Code 发送栏');return hits[0];
  }
  const [,codeJsx]=unique(/(?:^|[, ])([\w$]+)=gl,/g);
  const cards=[
    ...codeSrc.matchAll(/"data-testid":"code-prompt-trailing-controls",className:"group\/card-trailing flex items-center gap-2",children:([\w$]+)\(([\w$]+),([\w$]+)\([\w$]+,[\w$]+,[\w$]+\)\)/g),
    // The new card memoizes its children before constructing the trailing div.
    // Match the same child variable, the same stop indicator and the send seat.
    ...codeSrc.matchAll(/([\w$]+)\(([\w$]+),([\w$]+)\([\w$]+,[\w$]+,[\w$]+\?null:[\w$]+\)\)(?=\);return N2\(\$,\d+,([\w$]+),([\w$]+),0\)\|\|\(\$\[\d+\]=[\w$]+\("div",\{ref:[\w$]+,"data-testid":"code-prompt-trailing-controls","data-card-trailing":"","data-mic-is-stop":\4,className:"group\/card-trailing flex items-center gap-2",children:\5\}\)\))/g)
  ];
  assert.equal(cards.length,1,'无法唯一识别 Code 卡片发送栏');
  const [[card,fragment,group,join]]=cards;
  const [compact,frag2,group2,join2]=unique(/"flex items-center gap-xs",([\w$]+)\(([\w$]+),([\w$]+)\([\w$]+,[\w$]+\)\)/g);
  assert(codeSrc.includes('"data-testid":"code-prompt-send-cell"')&&codeSrc.includes(`,${join}=An,`)&&
    fragment===frag2&&group===group2&&join===join2,'无法识别 Code 发送栏');
  const slot=part=>part.replace(/\([\w$]+,(?=[\w$]+[,\)])/,lead=>`${lead}magpieMicSlot(${codeJsx},"code"),`);
  const text=once(once(codeSrc,card,slot(card)),compact,slot(compact));
  const helper='\n'+magpieMicSlot.toString()+'\n';
  files.set(chat,chatText+helper);files.set(code,text+helper);
  return {chat,code};
}

// Runs only in Electron's isolated main-view preload. Never expose ipcRenderer
// or a start function to the page. A mount event may draw, but cannot record.
export function magpieMicUI(ipc){
  if(window!==window.top||!/^app:\/\/localhost(?:[/?#]|$)/.test(location.href))return;
  const channel='mp:composer-dictation',slot='span[data-mp-mic]',key='magpie.3p.voice.menu';
  const buttons=new WeakMap();
  let available=false,active=null,hint,hide,sequence=0;
  function enabled(){
    try{const v=localStorage.getItem(key);return available&&(v===null||v==='on');}catch{return false;}
  }
  const messages={
    0:['开始听写','開始聽寫','Start dictation'],
    1:['正在启动…','正在啟動…','Starting…'],
    2:['停止听写','停止聽寫','Stop dictation'],
    3:['正在识别…','正在辨識…','Recognizing…'],
    listening:['正在听写 · 再点一次停止 · Esc 取消','正在聽寫 · 再按一次停止 · Esc 取消','Listening · Click to stop · Esc to cancel'],
    empty:['没有听清，请检查默认麦克风和听写语言后重试','沒有聽清，請檢查預設麥克風和聽寫語言後重試','No speech detected. Check the default microphone and speech language.'],
    editor:['请先点击可编辑的消息输入框','請先點選可編輯的訊息輸入框','Click an editable message field first.'],
    insert:['未能插入草稿，请点击输入框后重试','未能插入草稿，請點選輸入框後重試','Could not insert the draft. Click the message field and retry.'],
    cancelled:['听写已取消','聽寫已取消','Dictation cancelled'],
    focus:['输入焦点已变化，听写已取消','輸入焦點已變更，聽寫已取消','Focus changed. Dictation cancelled.'],
    busy:['本机语音使用中','本機語音使用中','Local voice is busy'],
    helper:['无法启动本机语音组件，请检查 3P Claude Desktop 安装','無法啟動本機語音元件，請檢查 3P Claude Desktop 安裝','Could not start the local voice helper. Check your installation.'],
    recognizer:['缺少可用的识别语言，请安装 Windows 语音包','缺少可用的辨識語言，請安裝 Windows 語音套件','No local recognizer. Install a Windows speech language pack.'],
    microphone:['无法使用默认麦克风，请检查 Windows 输入设备和桌面应用麦克风权限','無法使用預設麥克風，請檢查 Windows 輸入裝置和桌面應用程式麥克風權限','Check your default Windows input device and microphone access for desktop apps.'],
    timeout:['听写超时，请分段重试','聽寫逾時，請分段重試','Dictation timed out. Try a shorter phrase.'],
    limit:['听写超过 4000 字，请分段重试','聽寫超過 4000 字，請分段重試','Dictation exceeded 4,000 characters. Try a shorter phrase.'],
    error:['本机识别失败，请检查 Windows 语音包和麦克风','本機辨識失敗，請檢查 Windows 語音套件和麥克風','Local recognition failed. Check Windows speech packs and microphone access.']
  };
  function words(key){
    const lang=document.documentElement.lang;
    return (Object.hasOwn(messages,key)?messages[key]:messages.error)[!/^zh/i.test(lang)?2:/Hant|TW|HK|MO/i.test(lang)?1:0];
  }
  function notify(button,index,persistent=false){
    clearTimeout(hide);hint?.remove();hint=null;
    if(index==null||!button.isConnected||!document.body)return;
    const box=button.getBoundingClientRect();
    hint=document.createElement('span');hint.setAttribute('role','status');hint.textContent=words(index);
    hint.style.cssText='position:fixed;z-index:2147483646;pointer-events:none;background:#292927;color:#fff;font:13px/1.5 system-ui;padding:6px 10px;border-radius:8px;box-shadow:0 2px 9px #0002;max-width:calc(100vw - 24px)';
    hint.style.right=Math.max(12,innerWidth-box.right)+'px';
    hint.style.bottom=Math.max(12,innerHeight-box.top+8)+'px';
    document.body.append(hint);
    if(!persistent)hide=setTimeout(()=>{hint?.remove();hint=null;},3200);
  }
  function paint(btn,state){
    btn.title=words(state);btn.setAttribute('aria-label',btn.title);
    btn.setAttribute('aria-pressed',state?'true':'false');
    btn.style.color=state?'white':'inherit';
    btn.style.background=state?'#bc4031':btn.matches(':hover')?'color-mix(in srgb,currentColor 9%,transparent)':'transparent';
    btn.querySelector('path').setAttribute('d',state?'M7 7h10v10H7z':'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4M9 22h6');
    btn.querySelector('path').setAttribute('fill',state?'currentColor':'none');
  }
  function editorFor(node){
    const code=node.dataset.mpMic==='code';
    const scope=code?'.epitaxy-prompt':'[data-cds="ChatComposer"], [data-chat-input-container]';
    const root=node.closest(scope);
    if(!root||node.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"]'))return;
    const fields=root.querySelectorAll(code?'[data-testid="code-prompt-input"]':'[data-testid="chat-input"]');
    if(fields.length!==1)return;
    let field=fields[0];
    // Some layouts tag the editor wrapper. Never fall back to an arbitrary
    // contenteditable, sibling field, or a second composer elsewhere on screen.
    if(!field.isContentEditable&&field.tagName!=='TEXTAREA'){
      const editors=field.querySelectorAll('[data-text-editor="contenteditable"],textarea');
      if(editors.length!==1)return;
      field=editors[0];
    }
    if((field.isContentEditable||field.tagName==='TEXTAREA')&&field.closest(scope)===root&&
      !field.closest(':disabled,[readonly],[data-read-only],[aria-readonly="true"],[aria-disabled="true"],[inert],[hidden],[aria-hidden="true"]')&&
      field.getClientRects().length)return field;
  }
  function valid(a){
    return enabled()&&a.btn.isConnected&&a.btn.parentElement===a.node&&buttons.get(a.node)===a.btn&&
      document.hasFocus()&&!document.hidden&&location.href===a.url&&
      editorFor(a.node)===a.editor&&document.activeElement===a.editor&&a.btn.getClientRects().length>0&&
      a.session===a.editor.closest('[data-session-id]')?.dataset.sessionId;
  }
  function reset(msg){
    const a=active;if(!a)return;
    active=null;clearInterval(a.timer);a.cancel.abort();paint(a.btn,0);notify(a.btn,msg);
  }
  function cancel(message='cancelled'){if(active){const id=active.id;reset(message);ipc.send(channel,'cancel',id);}}
  function click(event,node,btn){
    event.preventDefault();event.stopPropagation();
    if(!event.isTrusted||event.button!==0||!enabled()||buttons.get(node)!==btn||!btn.isConnected)return;
    if(active){
      if(active.btn!==btn||!valid(active)){cancel('focus');return;}
      if(!active.stopping){active.stopping=true;paint(btn,3);notify(btn,3,true);ipc.send(channel,'stop',active.id);}
      return;
    }
    const editor=editorFor(node);
    if(!editor||!document.hasFocus()||document.hidden){notify(btn,'editor');return;}
    if(document.activeElement!==editor){
      editor.focus({preventScroll:true});
      if(document.activeElement!==editor){notify(btn,'editor');return;}
      // Focus from the model picker or another pane must not replace a stale
      // selection. Preserve a deliberate cursor in an already focused draft.
      if(editor.tagName==='TEXTAREA')editor.setSelectionRange(editor.value.length,editor.value.length);
      else{
        const range=document.createRange();range.selectNodeContents(editor);range.collapse(false);
        const selection=document.getSelection();selection.removeAllRanges();selection.addRange(range);
      }
    }
    const a={id:++sequence,node,btn,editor,url:location.href,session:editor.closest('[data-session-id]')?.dataset.sessionId,cancel:new AbortController()};
    if(!valid(a)){notify(btn,'editor');return;}
    active=a;paint(btn,1);notify(btn,1,true);
    const opts={capture:true,signal:a.cancel.signal},lostFocus=()=>cancel('focus');
    editor.addEventListener('blur',lostFocus,opts);
    for(const type of ['input','compositionstart'])editor.addEventListener(type,()=>cancel(),opts);
    for(const type of ['blur','pagehide'])window.addEventListener(type,lostFocus,{signal:a.cancel.signal});
    document.addEventListener('visibilitychange',lostFocus,opts);
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();cancel();}
      else if(e.key==='Enter')cancel();
    },opts);
    const end=Date.now()+74000;
    a.timer=setInterval(()=>{if(!valid(a))cancel('focus');else if(Date.now()>end)cancel('timeout');},250);
    ipc.send(channel,'start',a.id);
  }
  function mount(node){
    if(!node.matches(slot)||!['chat','code'].includes(node.dataset.mpMic))return;
    const existing=buttons.get(node);
    if(!enabled()){existing?.remove();buttons.delete(node);return;}
    if(existing?.isConnected)return;
    const btn=document.createElement('button');btn.type='button';btn.dataset.testid='mp-local-dictation';
    btn.style.cssText='display:inline-flex;align-items:center;justify-content:center;flex:none;border:0;border-radius:9px;width:var(--cds-h-control,32px);height:var(--cds-h-control,32px);padding:0;cursor:pointer;pointer-events:auto;-webkit-app-region:no-drag';
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:19,height:19,stroke:'currentColor','stroke-width':1.85,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true}))svg.setAttribute(k,v);
    svg.append(document.createElementNS(svg.namespaceURI,'path'));btn.append(svg);paint(btn,0);
    for(const name of ['pointerenter','pointerleave'])btn.addEventListener(name,()=>{if(active?.btn!==btn)paint(btn,0);});
    // Keep the second press from transferring focus to a toolbar control and
    // cancelling recording before click can send the stop line.
    for(const type of ['pointerdown','mousedown'])btn.addEventListener(type,event=>{
      if(event.button===0){event.preventDefault();event.stopPropagation();}
    });
    btn.addEventListener('click',event=>click(event,node,btn));
    buttons.set(node,btn);node.append(btn);
  }
  function sync(){if(!enabled())cancel();document.querySelectorAll(slot).forEach(mount);}
  ipc.on(channel,(_event,status,text,id)=>{
    if(status==='available'||status==='disabled'){available=status==='available';sync();return;}
    const a=active;if(!a||id!==a.id)return;
    if(status==='listening'){if(!a.stopping){paint(a.btn,2);notify(a.btn,'listening',true);}return;}
    if(status!=='result'){reset(status);return;}
    if(!valid(a)){reset('focus');return;}
    if(typeof text!=='string'||!text.trim()||text.length>4000){reset('empty');return;}
    if(a.editor.isContentEditable){
      const s=document.getSelection();
      if(s?.rangeCount!==1||!a.editor.contains(s.anchorNode)||!a.editor.contains(s.focusNode)){reset('focus');return;}
    }
    // Synchronous native editing keeps undo, selection, and the editor's input
    // events. No clipboard, keystroke simulation, HTML or submit action.
    reset();
    try{if(document.execCommand('insertText',false,text.trim()))return;}catch{/* editing was rejected */}
    notify(a.btn,'insert');
  });
  document.addEventListener('mp:mic-mounted',e=>{if(e.target instanceof Element)mount(e.target);},true);
  window.addEventListener('storage',e=>{if(e.key===key||e.key===null)sync();});
  window.addEventListener('mp:voice-pref',sync);
  window.addEventListener('DOMContentLoaded',()=>ipc.send(channel,'query'),{once:true});
}

// A WebContents-scoped channel only for the registered local main view. A
// page cannot pass paths, arguments, audio, model IDs or an editor selector.
export function magpieMicMain(contents,allowed,voice){
  const channel='mp:composer-dictation';
  let current;
  function local(){return !contents.isDestroyed()&&/^app:\/\/localhost(?:[/?#]|$)/.test(contents.getURL());}
  function enabled(){try{return allowed()===true;}catch{return false;}}
  function send(frame,state,text,id){
    try{if(local()&&contents.mainFrame===frame)frame.send(channel,state,text,id);}catch{/* frame already gone */}
  }
  function refresh(){if(local())send(contents.mainFrame,enabled()?'available':'disabled');}
  function cancel(){
    if(!current)return;
    const {child,frame,id}=current;current=null;
    if(voice.active===child)voice.active=null;
    child.kill();send(frame,'cancelled',undefined,id);
  }
  contents.on('dom-ready',refresh);
  contents.on('did-start-navigation',e=>{if(e.isMainFrame!==false)cancel();});
  contents.on('blur',cancel);contents.on('render-process-gone',cancel);contents.once('destroyed',cancel);
  contents.ipc.on(channel,(event,command,id)=>{
    const frame=event.senderFrame;
    if(event.sender!==contents||!frame||!local()||contents.mainFrame!==frame)return;
    if(command==='query'){refresh();return;}
    if(!Number.isSafeInteger(id)||id<1)return;
    if(command==='cancel'){if(current?.id===id)cancel();return;}
    const reply=(state,text)=>send(frame,state,text,id);
    const focused=()=>local()&&contents.mainFrame===frame&&contents.focusedFrame===frame&&contents.isFocused()&&enabled();
    if(!focused()){cancel();reply('cancelled');return;}
    if(command==='stop'){
      if(current?.frame===frame&&current.id===id&&!current.child.stdin.writableEnded)current.child.stdin.end('stop\n');
      return;
    }
    if(command!=='start')return;
    if(current||voice.active){reply('busy');return;}
    const url=contents.getURL();
    try{
      const path=require('node:path').join(process.resourcesPath,'..','Magpie-Voice.exe');
      const child=require('node:child_process').execFile(path,['inline'],{windowsHide:true,shell:false,timeout:71000,encoding:'utf8',maxBuffer:32768},(err,out)=>{
        if(current?.child!==child)return;
        current=null;const owned=voice.active===child;if(owned)voice.active=null;
        if(!owned||!focused()||contents.getURL()!==url){reply('cancelled');return;}
        // Only send a small, fixed status. Neither native error details nor
        // partial transcripts from a failed process belong in the renderer.
        if(err){
          if(err.killed||err.code===6)reply('timeout');
          else if(err.code===3)reply('recognizer');
          else if(err.code===5)reply('microphone');
          else if(err.code===7)reply('limit');
          else if(['ENOENT','EACCES','EPERM'].includes(err.code))reply('helper');
          else reply('error');
          return;
        }
        if(typeof out!=='string'||!out.startsWith('ready\n')||out.length>4006){reply('error');return;}
        reply('result',out.slice(6));
      });
      if(!child.stdin||!child.stdout){child.kill();reply('helper');return;}
      child.stdin.on('error',()=>{});
      child.stdout.once('data',data=>{if(current?.child===child&&String(data).startsWith('ready\n'))reply('listening');});
      voice.active=child;current={child,frame,id};
    }catch{reply('helper');}
  });
  refresh();
}

export function wireComposerVoice(text,defaults){
  assert(!text.includes('magpieMicMain'),'不能重复接入主视图语音');
  const matches=[
    ...text.matchAll(/([\w$]+)=[\w$]+\?\?new [\w$]+\.WebContentsView\(\{webPreferences:[\w$]+\([\w$]+,[\w$]+\)\}\);let ([\w$]+)=\1\.webContents;if\(([\w$]+)\(\2\),[\w$]+\(\2,[\w$]+\.CLAUDE_AI_WEB,/g),
    ...text.matchAll(/([\w$]+)=new [\w$]+\.WebContentsView\(\{webPreferences:\{\.\.\.[\w$]+,\.\.\.[\w$]+&&\{focusOnNavigation:!1\},draggableRegions:!0,sandbox:!0,contextIsolation:!0,nodeIntegration:!1\}\}\);let ([\w$]+)=\1\.webContents;if\(([\w$]+)\(\2\),[\w$]+\(\2,[\w$]+\.CLAUDE_AI_WEB,/g),
    // 19.39161 registers the view before installing its navigation watchers.
    ...text.matchAll(/([\w$]+)=new [\w$]+\.WebContentsView\(\{webPreferences:\{\.\.\.[\w$]+,focusOnNavigation:!1,draggableRegions:!0,sandbox:!0,contextIsolation:!0,nodeIntegration:!1\}\}\);let ([\w$]+)=\1\.webContents;[\w$]+\(\2\),[\w$]+\(\2,[\w$]+\.CLAUDE_AI_WEB,\{persistWhile:([\w$]+)\.persistWhile,keepRotatingWhile:\3\.keepRotatingWhile\}\),\3\.watch\(\2\),/g)
  ];
  assert.equal(matches.length,1,'无法唯一匹配本地主视图');
  const [fragment,view,wc]=matches[0];
  const binding=`let ${wc}=${view}.webContents;`;
  const injected=once(text,fragment,fragment.replace(binding,()=>`${binding}magpieMicMain(${wc},()=>${view}?.webContents===${wc}&&${defaults}.voice,magpie3PVoice);`));
  // Stay inside the original CommonJS wrapper, alongside the menu helper.
  return once(injected,'function magpie3PVoice(',`${magpieMicMain.toString()}\nfunction magpie3PVoice(`);
}
export function voicePreload(source){
  assert(source.split('if(!process.isMainFrame)').length===2&&source.includes('connectPageToApp')&&source.includes('require("electron")')&&!source.includes('magpieMicUI'),'不支持的主视图预加载脚本');
  return source+`\nif(process.isMainFrame&&process.contextIsolated&&process.platform==='win32')(${magpieMicUI.toString()})(require('electron').ipcRenderer);\n`;
}
