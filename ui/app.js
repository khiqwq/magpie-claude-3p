const $=id=>document.getElementById(id);
const meta=document.querySelector('meta[name="page-key"]');
const token=meta.content;meta.remove();
const params=new URLSearchParams(location.search);
const theme=params.get('theme');
const detachedPage=params.get('detached')==='1';
document.documentElement.dataset.theme=theme || (matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
document.documentElement.dataset.detached=detachedPage?'1':'0';
let state, busy=false, panel='', messageTimer, previousFocus, poll, lastError='', pendingPanel, detachedHeartbeat, mirrorDetached=false;
const time=(n,day=false)=>new Date(n).toLocaleTimeString('zh-CN',{hourCycle:'h23',hour:'2-digit',minute:'2-digit',...(day?{month:'2-digit',day:'2-digit'}:{})});
function el(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function icon(id){const ns='http://www.w3.org/2000/svg',n=document.createElementNS(ns,'svg'),u=document.createElementNS(ns,'use');u.setAttribute('href','#i-'+id);n.append(u);n.setAttribute('aria-hidden','true');return n;}
function showMessage(text){
  clearTimeout(messageTimer);const target=$('dialog').open?$('dialogMessage'):$('notice');
  if(!target)return;target.textContent=text;target.hidden=false;
  messageTimer=setTimeout(()=>{target.hidden=true;},4500);
}
function fillRows(target,logs,full=false){
  target.replaceChildren();
  for(const r of logs){
    const row=el('tr'),result=el('td'),mark=icon(r.ok?'check':'x');
    if(!r.ok)mark.classList.add('error');result.setAttribute('aria-label',r.ok?'成功':'未完成');result.append(mark);
    const stamp=el('td',time(r.time,full));stamp.title=new Date(r.time).toLocaleString('zh-CN');
    row.append(stamp,el('td',r.action),result,el('td',r.detail));target.append(row);
  }
}
const canLaunchEdition=s=>s.canOpen&&s.editionReady&&(s.platform==='darwin'||s.editionTools)&&!s.readOnly&&!s.issue&&!s.waiting.length&&!s.otherEditionRunning&&!s.officialRunning&&!(s.job?.active&&s.job.kind==='build');
function renderDetached(){
  const active=!detachedPage&&!mirrorDetached&&state?.detached==='ready';
  const compact=$('window').classList.contains('compact');
  $('detachedNotice').hidden=!active;
  $('content').hidden=active||compact;
  $('expand').hidden=active||!compact;
  $('window').classList.toggle('detached',active);
  const label=detachedPage?'返回嵌入页':state?.detached==='launching'?'正在打开独立窗口':'移到独立窗口';
  $('zoom').setAttribute('aria-label',label);$('zoom').title=label;
}
function downloadSize(n){
  if(n<1024)return `${n} B`;
  return n<1024**2?`${(n/1024).toFixed(1)} KiB`:`${(n/1024**2).toFixed(1)} MiB`;
}
const renderJob=(()=>{
  const job=$('job'),line=el('div',undefined,'jobLine'),message=el('span'),stage=el('span',undefined,'jobStage');
  const stop=el('button','停止补译'),meter=el('div'),bar=el('progress'),stats=el('div',undefined,'jobStats');
  const amount=el('span'),percent=el('strong'),success=icon('ok');
  stop.onclick=()=>request('stopTranslation');
  // Keep the progress element mounted and announce step changes, not every byte update.
  job.setAttribute('aria-atomic','false');meter.setAttribute('aria-live','off');
  line.append(success,message,stage,stop);stats.append(amount,percent);meter.append(bar,stats);job.append(line,meter);
  return (task,lock)=>{
    const lockOnly=!task&&lock?.present;
    const synthetic=lockOnly?{
      kind:'translate',active:lock.state==='active',
      detail:lock.state==='active'?(lock.owner==='other'?'另一个插件进程正在补译…':'正在补译…'):
        lock.state==='stale'?'翻译进程已退出，检测到残留锁。':'发现无法确认归属的翻译锁，未自动删除。'
    }:task;
    job.hidden=!synthetic;if(!synthetic)return;
    const {kind,active,detail,ok,progress:p}=synthetic,build=kind==='build';
    job.classList.toggle('failed',ok===false||lockOnly&&lock.state!=='active');
    success.toggleAttribute('hidden',!(build&&ok===true));
    const canClear=lockOnly&&(lock.state==='stale'||lock.state==='unknown');
    stop.textContent=lockOnly?(lock.state==='stale'?'清理残留锁':'确认清理旧锁'):'停止补译';
    stop.onclick=()=>{
      if(!lockOnly)return request('stopTranslation');
      // The button itself is the explicit confirmation. A sandboxed Magpie
      // page cannot rely on window.confirm(), which may be unavailable.
      return request('clearTranslationLock',lock.state==='unknown'?'confirm':true);
    };
    stop.hidden=lockOnly?!canClear:!(active&&kind==='translate');
    const label=build&&ok===false?'构建失败：'+detail:detail;
    const step=build&&p&&ok!==true?`第 ${p.index} / ${p.count} 步`:'';
    if(message.textContent!==label)message.textContent=label;
    if(stage.textContent!==step)stage.textContent=step;
    stage.hidden=!step;meter.hidden=!(build&&active);
    const bytes=!meter.hidden&&Number.isSafeInteger(p?.received)&&p.received>=0;
    const known=bytes&&Number.isSafeInteger(p.total)&&p.total>0&&p.received<=p.total;
    bar.setAttribute('aria-label',bytes?'发行包下载进度':'本机构建进度');
    if(known){bar.max=p.total;bar.value=p.received;}
    else{bar.removeAttribute('value');bar.removeAttribute('max');}
    stats.hidden=!bytes;
    amount.textContent=bytes?'已下载 '+downloadSize(p.received)+(known?' / '+downloadSize(p.total):''):'';
    percent.textContent=known?`${Math.floor(100*p.received/p.total)}%`:'';
    if(bytes)bar.setAttribute('aria-valuetext',[percent.textContent,amount.textContent].filter(Boolean).join('，'));
    else bar.removeAttribute('aria-valuetext');
  };
})();
let imageBuild;
function agentSummary(a){
  if(!a?.connected)return a?.issue?'配置异常':'未配置';
  return {stopped:'下次启动读取',changed:'配置有更新',other:'旧构建运行中',beforeStart:'配置已保存'}[a.load]??'加载未确认';
}
function render(){
  const s=state, v=s.version||'未安装', mac=s.platform==='darwin';
  const revision=s.history.find(row=>row.action==='本机构建'&&row.ok)?.time;
  if(revision&&imageBuild!==revision){
    imageBuild=revision;
    for(const image of document.querySelectorAll('.summary img'))image.src=image.src.split('?')[0]+'?v='+revision;
  }
  $('subtitle').textContent=s.installed?(s.waiting.length?'等待退出':s.active?'沿用原版数据':'未启用 3P')+' · '+v:'未检测到 Desktop';
  $('official').replaceChildren(el('span',v));
  if(s.latest && s.latest!==s.version)$('official').append(el('em',` · 官网 ${s.latest}`,'extended'));
  const editionStatus=s.otherEditionRunning?'其他版本运行中':s.editionRunning?'3P Claude Desktop 运行中':(mac||s.editionTools)?'3P Claude Desktop 已就绪':'旧版';
  const versionChanged=s.installed&&!s.editionReady&&s.editionVersion&&s.editionVersion!==s.version;
  const notReady=versionChanged?`${s.editionVersion} · 需重新构建`:s.editionVersion?'未通过校验':mac?'未就绪':'尚未构建';
  $('edition').replaceChildren(el('span',s.editionReady?editionStatus:notReady));
  $('agent').textContent=(s.agent?.connected?`${s.agent.count} 个模型 · `:'')+agentSummary(s.agent);
  $('agent').title=s.agent?.issue||s.agent?.detail||'在 Magpie → Agent → 3P Claude Desktop 中选择模型。';
  if(s.editionReady) $('edition').append(el('span',' · '+v,'extended'));
  if(s.officialRunning)$('official').append(el('span',' · 运行中','extended'));
  const uiLanguage=s.editionReady?(s.traditionalMatched?'简体中文 / 繁體中文':'简体中文'):s.webChinese===true?'原版内置中文':'构建后可选简繁中文';
  $('zh').replaceChildren(el('span',s.waiting.includes('language')?'等待退出':uiLanguage));
  if(s.hints) $('zh').append(el('span',' · 悬停提示已开启','extended'));
  $('refresh').classList.toggle('ready',!!s.canOpen && !s.issue);
  $('refresh').replaceChildren(icon(s.canOpen && !s.issue && !busy?'ok':'refresh'));
  $('auto').hidden=$('next').hidden=mac;
  $('auto').textContent=s.auto?'自动检查 · 每 4 小时':'自动检查 · 已关闭';
  $('next').textContent=s.next?'下次 '+time(s.next):s.checked?'上次检查 '+time(s.checked):'仅手动检查';
  const mustExit=s.otherEditionRunning||s.officialRunning;
  const exitHint=mac?'请先用 ⌘Q 完全退出当前桌面版，再打开 3P Claude Desktop。':s.otherEditionRunning?'检测到旧构建仍在运行。选择「文件 → 退出」后，重新打开 3P Claude Desktop。':'请先在官方原版选择 File → Exit，再打开 3P Claude Desktop。';
  const mismatch=versionChanged?`原版已变为 ${v}，现有启动器对应 ${s.editionVersion}。重新构建后才能打开 3P Claude Desktop，原有 3P 数据不变。`:'';
  const lockNotice=s.translationLock?.state==='active'?'已有翻译任务正在运行。可点击下方「停止补译」请求收尾。':s.translationLock?.state==='stale'?'翻译进程已退出，检测到残留锁。可点击下方「清理残留锁」。':s.translationLock?.state==='unknown'?'发现无法确认归属的翻译锁，未自动删除。':'';
  $('warning').textContent=s.issue || s.toolsIssue || s.editionIssue || lockNotice || (!s.compatible?'当前原版版本或架构未适配，未修改任何文件。':s.waiting.length?'等待你正常退出 Claude，保持 Magpie 运行。可在对应设置中取消。':mustExit&&s.editionReady?exitHint:mismatch);
  $('warning').hidden=!$('warning').textContent;
  fillRows($('rows'),s.history.slice(0,6));$('empty').hidden=!!s.history.length;$('clear').disabled=!s.history.length;
  document.querySelector('[data-action="open"]').disabled=!canLaunchEdition(s);
  $('desktopTools').setAttribute('aria-checked',String(!!s.toolsEnabled));
  $('desktopTools').disabled=s.readOnly||!s.canToggleTools||!!s.job?.active;
  $('desktopTools').title=s.canToggleTools?'控制3P Claude Desktop的两项功能入口，不代替应用授权。重启 3P Claude Desktop后生效。':'请先完成兼容构建，检查原版配置和设备策略。';
  $('updates').textContent=mac?'版本信息':'检查更新';
  document.querySelector('[data-action="data"]').disabled=!s.canOpen||s.readOnly;
  $('startEdition').hidden=!s.editionReady;
  $('startEdition').textContent=s.editionRunning?'返回3P Claude Desktop':'打开 3P Claude Desktop';
  $('startEdition').disabled=!canLaunchEdition(s);
  $('build').classList.toggle('primary',!s.editionReady);
  const building=s.job?.active&&s.job.kind==='build';
  $('build').disabled=!!building;
  $('build').textContent=building?'构建中…':s.editionReady||s.editionVersion?'重新构建':'从原版构建';
  renderJob(s.job,s.translationLock);
  if(panel==='translate')translationPanel.update();
  else if(panel && $('dialog').open&&!management.has(panel)) details(panel);
  renderDetached();
  clearTimeout(poll);
  const waiting=s.job?.active || s.translationLock?.state==='active' || s.translationLock?.state==='unknown' || s.waiting.length || (mustExit && s.editionReady && !s.readOnly);
  const syncView=panel==='pair'&&s.sessions?.available;
  const detachedPending=!detachedPage&&s.detached&&s.detached!=='embedded';
  const delay=building?1000:s.job?.active?2000:waiting||syncView||detachedPending?4500:60000;
  if(waiting || s.auto || s.autoBuild || s.hints || syncView || detachedPending)poll=setTimeout(()=>{if(!document.hidden&&!busy)request();},delay);
}
async function request(name,value){
  if(busy)return false;busy=true;lastError='';$('window').classList.add('busy');$('refresh').replaceChildren(icon('refresh'));
  const headers={'X-3P-Page':token},options={headers,signal:AbortSignal.timeout(['versionApply','restoreBackup','backup'].includes(name)?180000:26000)};
  if(name){options.method='POST';headers['Content-Type']='application/json';options.body=JSON.stringify({name,value});}
  try {
    const response=await fetch(name?'api/action':'api/status',options);
    const body=await response.json();
    if(!response.ok){lastError=body.error||'操作未完成。';throw new Error();}
    state=body;return true;
  }catch{lastError ||= '本机服务未响应，请重新打开此插件。';return false;}
  finally{
    busy=false;$('window').classList.remove('busy');
    if(state)render();else {$('subtitle').textContent='未连接';$('warning').hidden=false;$('warning').textContent=lastError;}
    if(pendingPanel){const key=pendingPanel;pendingPanel=undefined;if(state)openPanel(key);}
    if(lastError){showMessage(lastError);if(state?.job?.active||state?.waiting.length){clearTimeout(poll);poll=setTimeout(()=>request(),5000);}}
  }
}
const panelTitles={...management.titles,build:'从本机原版构建',translate:'汉化管理',pair:'确认本机配对',language:'中文支持',version:'版本与更新',schedule:'自动检查',log:'全部日志',clear:'清除操作记录？'};
function dismiss(){management.cancel();translationPanel.cancel();panel='';$('dialog').close();previousFocus?.focus();}
function openPanel(key){
  if(!state){pendingPanel=key;if(!busy)request('refresh');return;}
  if(!$('dialog').open)previousFocus=document.activeElement;
  translationPanel.cancel();panel=key;
  if(management.has(key)){
    management.open(key);
    if(!$('dialog').open)$('dialog').showModal();
    return;
  }
  management.cancel();
  if(key==='translate')translationPanel.open();else details(key);
  if(!$('dialog').open)$('dialog').showModal();
  if(key==='pair'&&state.sessions?.available)request();
}
function details(key){
  const d=$('details'),s=state,mac=s.platform==='darwin';
  $('dialogTitle').textContent=panelTitles[key];$('dialog').classList.toggle('logs',key==='log');
  const last=d.contains(document.activeElement)?document.activeElement?.dataset.key:null;
  d.replaceChildren();const buttons=el('div',undefined,'actions');
  function paragraph(text,cls){d.append(el('p',text,cls));}
  function button(text,fn,cls='',blocked=false){const b=el('button',text,cls);b.disabled=blocked;b.dataset.key=text;b.onclick=fn;buttons.append(b);return b;}
  function option(text,hint,result){
    const line=el('div',undefined,'option'), label=el('span',text);if(hint)label.append(el('small',hint));
    line.append(label,typeof result==='string'?el('strong',result):result);d.append(line);
  }
  function toggle(name,label,hint,on,allow,value=!on){
    const b=el('button',undefined,'switch');b.setAttribute('role','switch');b.setAttribute('aria-checked',String(on));b.setAttribute('aria-label',label);b.dataset.key=name;b.disabled=!allow;
    b.onclick=()=>request(name,value);option(label,hint,b);
  }
  function pending(kind){
    if(!s.waiting.includes(kind))return false;
    paragraph('将在 Claude 正常退出后保存。等待最多 30 分钟，关闭 Magpie 会取消。','pending');
    button('取消等待',()=>request('cancel',kind));return true;
  }
  function editionButton(){
    if(s.otherEditionRunning||s.officialRunning)paragraph($('warning').textContent,'pending');
    button(s.editionRunning?'返回3P Claude Desktop':'打开 3P Claude Desktop',async()=>{if(await request('open'))dismiss();},'primary',!canLaunchEdition(s));
  }
  if(key==='build'){
    option('官方 Claude Desktop 安装',mac?'macOS · 本地签名副本':`Windows 11 · ${s.arch||'MSIX'}`,s.version||'未检测到');
    paragraph('下载的插件只有源码。构建将只读使用这台电脑上的官方资源，在新目录生成非官方副本。不会卸载原版或覆盖已有副本。');
    paragraph(mac?'需要 Node.js 24+、npm、系统签名工具和可用的官方安装。系统可能要求为独立副本重新授权。':'需要 Node.js 24+、npm、.NET Framework 和至少 2 GiB 可用空间。构建时下载经校验的 Electron 与依赖。');
    paragraph('构建会检查签名和实际接口。检查失败时保留先前构建，不会强退正在运行的应用。新副本沿用 3P 数据，请只在获许可的设备上构建，勿分发生成的应用。','hint');
    if(s.agent?.connected)paragraph(`已保留 3P Agent 的 ${s.agent.count} 个模型。构建不会改变接入开关；请勿停用插件来刷新页面。`,'hint');
    if(!s.canBuild||s.readOnly)paragraph(s.readOnly?'只读预览，不会开始构建。':s.job?.active?s.job.detail:$('warning').textContent||'请先完成 3P 配置。','pending');
    button('取消',dismiss);
    button('开始本机构建',async()=>{if(await request('build',true))dismiss();},'primary',!s.canBuild||s.readOnly);
  }else if(key==='pair'){
    const a=s.agent,t=s.sessions;
    if(!a?.requested||!t?.available||s.readOnly||s.issue){
      paragraph(s.issue||'请先在 Magpie → Agent → 3P Claude Desktop 开启本机 Code 会话同步。','pending');
      button('关闭',dismiss);return d.append(buttons);
    }
    paragraph('仅在官方账号登录版和共用 3P 库之间补全本机 Code 入口，不含云端聊天。预览会在本机核对会话归属，仅显示数量。');
    paragraph('两个入口指向同一份历史。请勿同时编辑同一会话。关闭 Agent 开关可停止自动补全，已有入口不会删除。','hint');
    if(t.kind&&!t.issue){
      option(t.kind==='preview'?'待补全':'本次已补全',time(t.at,true),`登录版 ${t.toLogin} · 3P 库 ${t.toApi}`);
      paragraph(`已检查登录版 ${t.loginCount} 个、3P 库 ${t.apiCount} 个入口，跳过 ${t.skipped} 个正在使用、已归档或无法核实的会话。`,'hint');
    }
    if(t.issue)paragraph(t.issue,'pending');
    if(t.busy)paragraph('正在核对本机 Code 入口…');
    if(!t.preview)paragraph('预览后 5 分钟内确认配对才会写入。','hint');
    button('预览配对',()=>request('previewSessions'),'',t.busy);
    if(t.preview){
      button('仅共用现有历史',()=>request('shareExisting',t.preview),'',t.busy);
      if(!t.enabled)button('确认开启双向同步',()=>request('alwaysSync',t.preview),'primary',t.busy);
      else button('立即同步一次',()=>request('syncOnce',t.preview),'primary',t.busy);
    }
  }else if(key==='language'){
    if(s.editionReady){
      option('简体中文','主界面已匹配',`${s.editionMatched.toLocaleString('zh-CN')} 条`);
      option('繁體中文','原版词条优先，其余本地转换',s.traditionalMatched?`${s.traditionalMatched.toLocaleString('zh-CN')} 条`:'需要重建');
      paragraph('在3P Claude Desktop的 Language → Choose your language 中选择简体中文或繁體中文。缺少译文时显示英文。');
      button('查看译文与补译',()=>openPanel('translate'));
      if(!s.traditionalMatched)button('重新构建',()=>openPanel('build'));
      editionButton();
    }else if(s.webChinese===true && s.chinese){
      paragraph('检测到原版已有中文资源。请在原版的 Language 中选择语言。');
    }else{
      paragraph('从本机官方版构建后，可在原有语言菜单中选择简体中文和繁體中文。');
      button('从原版构建',()=>openPanel('build'),'primary');
    }
    if(!pending('language') && s.canUndo.language)button('还原旧版语言偏好',()=>request('language','restore'),'',!!s.issue||s.readOnly);
  }else if(key==='version'){
    option('官方 Claude Desktop',s.officialRunning?'运行中':'当前安装',s.version||'未安装');option('3P Claude Desktop','本地构建 · 非官方',s.editionReady?s.version:s.editionVersion?`${s.editionVersion} · 需检查或重建`:'未就绪');
    option('3P Claude Desktop Agent',$('agent').title,agentSummary(s.agent));
    if(s.voiceAvailable)option('语音输入与朗读',mac?'用系统听写快捷键输入。选中文字后右键朗读。':'右键输入框 → 本机语音听写，确认后插入草稿。选中文字后右键朗读。','本机');
    if(s.editionReady)option('Computer Use 与内置浏览器','控制本地版入口，不代替应用授权',s.toolsEnabled?'已启用':s.editionTools?'已关闭':'沿用原版');
    if(!pending('browser')&&s.canUndo.browser)button('还原旧版浏览器配置',()=>request('browser','restore'),'',!!s.issue||s.readOnly);
    if(!mac)option('官网版本',s.checked?'上次检查 '+time(s.checked,true):'只请求版本号',s.latest||'尚未检查');
    paragraph('两版沿用同一份 3P 数据。更新请使用官方原版，更新后点「从原版构建」即可尝试重建。接口不兼容时保留上一次构建。');
    button('版本管理',()=>openPanel('versions'));
    button('数据目录',()=>request('data'),'',!s.canOpen||s.readOnly);if(!mac)button('检查更新',()=>request('check'),'primary',!s.installed);
  }else if(key==='schedule'){
    toggle('auto','每 4 小时检查一次',s.next?'下次 '+time(s.next):'默认关闭',s.auto,!s.readOnly);
    paragraph('仅查询官网版本，不下载或安装原版。自动重建是另一项设置。');
    button('管理自动重建',()=>openPanel('versions'));
  }else if(key==='log'){
    if(!s.history.length)paragraph('还没有日志。');else{const table=document.querySelector('#journal table').cloneNode(true);const rows=table.querySelector('tbody');rows.removeAttribute('id');fillRows(rows,s.history,true);const area=el('div',undefined,'tableWrap');area.append(table);d.append(area);}
  }else if(key==='clear'){
    paragraph('只清除本插件的操作记录，保留语言和浏览器还原信息，不影响 Claude 会话。');button('取消',dismiss);button('清除',async()=>{if(await request('clear'))dismiss();},'danger');
  }
  const status=el('p',undefined,'pending');status.hidden=true;status.id='dialogMessage';status.setAttribute('role','status');d.append(status);
  if(buttons.childElementCount)d.append(buttons);
  if(last)Array.from(d.querySelectorAll('button')).find(b=>b.dataset.key===last)?.focus();
}
function menu(on){$('menu').hidden=!on;$('more').setAttribute('aria-expanded',String(on));}
$('desktopTools').onclick=async()=>{
  if(busy||!state)return;
  const wanted=!state.toolsEnabled;
  if(await request('tools',wanted))showMessage((wanted?'功能入口已启用':'功能入口已关闭')+(state.running?'，重启 3P Claude Desktop后生效。':'，下次启动生效。'));
};
$('reloadPage').onclick=()=>{if(!busy){menu(false);location.reload();}};
$('more').onclick=()=>menu($('menu').hidden);
$('more').onkeydown=e=>{if(e.key==='ArrowDown'){e.preventDefault();menu(true);$('menu').querySelector('button:enabled')?.focus();}};
$('menu').onkeydown=e=>{
  const items=Array.from($('menu').querySelectorAll('button:enabled'));
  if(e.key==='Escape'){menu(false);$('more').focus();return;}
  if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();const i=items.indexOf(document.activeElement);items[(i+(e.key==='ArrowUp'?-1:1)+items.length)%items.length].focus();}
};
document.addEventListener('pointerdown',e=>{if(!$('menu').contains(e.target)&&!$('more').contains(e.target))menu(false);});
document.addEventListener('keydown',e=>{if(e.key==='Escape')menu(false);});
for(const b of document.querySelectorAll('[data-open]'))b.onclick=()=>{if(!$('menu').hidden)$('more').focus();menu(false);openPanel(b.dataset.open);if(b.id==='updates'&&state?.platform==='win32'&&state.installed)request('check');};
for(const b of document.querySelectorAll('[data-action]'))b.onclick=async()=>{menu(false);if(await request(b.dataset.action))showMessage({open:'已启动3P Claude Desktop',data:'已请求打开原版 3P 数据目录'}[b.dataset.action]);};
$('dialog').addEventListener('cancel',e=>{e.preventDefault();dismiss();});
$('dialog').addEventListener('click',e=>{if(e.target===$('dialog')){const b=e.target.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dismiss();}});
$('startEdition').onclick=async()=>{if(await request('open'))showMessage('已启动3P Claude Desktop');};
$('clear').onclick=()=>openPanel('clear');$('close').onclick=dismiss;
$('refresh').onclick=()=>request('refresh');$('fold').onclick=()=>$('journal').hidden=!$('journal').hidden;
$('expand').onclick=$('compact').onclick=()=>{$('window').classList.toggle('compact');renderDetached();};
$('returnEmbedded').onclick=()=>{mirrorDetached=true;renderDetached();};
function stopDetachedHeartbeat(){clearInterval(detachedHeartbeat);detachedHeartbeat=undefined;}
function startDetachedHeartbeat(){stopDetachedHeartbeat();detachedHeartbeat=setInterval(()=>{if(!document.hidden)request('detachedHeartbeat');},4000);}
async function closeDetachedPage(){
  stopDetachedHeartbeat();await request('detachedClosed');window.close();
  setTimeout(()=>{if(!window.closed)showMessage('已通知嵌入页恢复。请使用系统窗口按钮关闭此窗口。');},350);
}
$('zoom').onclick=async()=>{
  if(detachedPage){await closeDetachedPage();return;}
  mirrorDetached=false;
  if(state?.detached==='ready'){renderDetached();return;}
  if(await request('detach',true))showMessage('正在打开独立窗口…');
};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)request();});
(async()=>{
  if(!await request('refresh')||!detachedPage)return;
  if(await request('detachedReady')&&state?.detached==='ready')startDetachedHeartbeat();
})();
