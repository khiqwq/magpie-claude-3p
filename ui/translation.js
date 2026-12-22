// Loaded before app.js. Query the local index only when this panel is open.
// A report, search term or displayed translation is never part of a model request.
const translationPanel=(()=>{
  const labels={all:'全部词条',translated:'已匹配',missing:'未汉化',official:'官方登录缓存',shell:'安装包译文',manual:'内置词表',
    model:'模型补译',converted:'简转繁',preserved:'无需翻译',mismatch:'模型不匹配',other:'其他译文',eligible:'可补译',excluded:'暂不处理',recent:'本次补译'};
  const num=n=>n.toLocaleString('zh-CN');
  const ratio=(n,total)=>total?`${(100*n/total).toFixed(1)}%`:'—';
  let locale='zh-Hans',tab,filter,query,page,requestId=0,loading,delay,active;
  let syncJob,preferredConcurrency=4;
  function cancel(){
    ++requestId;loading?.abort();clearTimeout(delay);syncJob=null;
    $('dialog').classList.remove('translation');$('details').classList.remove('translationPane');
  }
  function button(label,action,cls=''){
    const b=el('button',label,cls);b.type='button';b.onclick=action;return b;
  }
  function select(label,values,selected){
    const input=el('select');input.setAttribute('aria-label',label);
    for(const [key,text] of values){const option=el('option',text);option.value=key;input.append(option);}
    input.value=selected;return input;
  }
  function open(){
    $('dialog').classList.remove('logs');$('dialog').classList.add('translation');
    $('details').classList.add('translationPane');$('dialogTitle').textContent='汉化管理';
    active=state.job?.active&&state.job.kind==='translate';
    go('overview');
  }
  function go(next,source='all',selection){
    clearTimeout(delay);loading?.abort();++requestId;tab=next;filter=source;query='';page=1;syncJob=null;
    const d=$('details');d.replaceChildren();$('dialog').scrollTop=0;
    const top=el('div',undefined,'translationTop'),tabs=el('div',undefined,'translationTabs');
    for(const [id,label] of [['overview','覆盖情况'],['list','译文明细'],['run','模型补译']]){
      const node=button(label,()=>go(id));node.setAttribute('aria-pressed',String(next===id||next==='all'&&id==='run'));tabs.append(node);
    }
    const language=select('目标语言',[['zh-Hans','简体中文'],['zh-Hant','繁體中文']],locale);
    language.onchange=()=>{locale=language.value;go(tab,filter);};top.append(tabs,language);d.append(top);
    const message=el('p','','pending');message.id='dialogMessage';message.setAttribute('role','status');message.hidden=true;
    const content=el('div',undefined,'translationBody'),job=el('div',undefined,'translationJob');job.id='translationJob';job.hidden=true;job.setAttribute('role','status');
    d.append(job,message,content);update();
    if(next==='list')browse(content);else load(content,next==='overview'?overview:(box,r)=>setup(box,r,selection));
  }
  function update(){
    const job=$('translationJob');if(!job||panel!=='translate')return;
    const task=state.job?.kind==='translate'?state.job:state.translationLock?.present?{
      kind:'translate',active:state.translationLock.state==='active',
      detail:state.translationLock.state==='active'?(state.translationLock.owner==='other'?'另一个插件进程正在补译…':'正在补译…'):
        state.translationLock.state==='stale'?'翻译进程已退出，检测到残留锁。':'发现无法确认归属的翻译锁，未自动删除。'
    }:null;
    job.hidden=!task;
    if(task){
      const failed=task.ok===false||state.translationLock?.present&&state.translationLock.state!=='active';
      job.classList.toggle('failed',failed);
      job.replaceChildren(el('span',(failed?'补译未完成：':'')+task.detail));
      function results(source){locale=task.locale||locale;go('list',source);}
      if(task.active)job.append(button('停止补译',()=>request('stopTranslation'),'textAction'));
      else if(state.translationLock?.state==='stale')job.append(button('清理残留锁',()=>request('clearTranslationLock',true),'textAction'));
      else if(state.translationLock?.state==='unknown')job.append(button(
        '确认清理旧锁',
        // The button itself is the explicit confirmation. window.confirm()
        // is unavailable in Magpie's sandboxed plugin page.
        ()=>request('clearTranslationLock','confirm'),
        'textAction'
      ));
      else{
        if(task.saved>0)job.append(button(`查看本次结果 · ${num(task.saved)}`,()=>results('recent'),'textAction'));
        if(task.flagged>0)job.append(button(`查看不匹配项 · ${num(task.flagged)}`,()=>results('mismatch'),'textAction'));
      }
    }
    const finished=active&&!task?.active;active=!!task?.active;
    // A completed HTTP action only means the worker accepted the job. Stay
    // on the selected tab and never replace an error with an empty list.
    syncJob?.(finished&&task?.kind==='translate');
  }
  async function load(box,draw){
    const id=++requestId;loading?.abort();loading=new AbortController();
    box.setAttribute('aria-busy','true');box.replaceChildren(el('p','正在核对本机界面词表…','hint'));
    try{
      const res=await fetch('api/translations',{method:'POST',headers:{'Content-Type':'application/json','X-3P-Page':token},
        body:JSON.stringify({locale,filter,query,page}),signal:AbortSignal.any([loading.signal,AbortSignal.timeout(60000)])});
      const data=await res.json();if(requestId!==id)return;
      if(!res.ok)throw Error(data?.error||'无法读取词表。');
      box.replaceChildren();draw(box,data);
    }catch(e){
      if(requestId!==id)return;
      box.replaceChildren(el('p',e.name==='Error'?e.message:'无法读取本机汉化统计，请检查官方安装或重载插件。','pending'),button('重试',()=>load(box,draw),'textAction'));
    }finally{if(requestId===id)box.removeAttribute('aria-busy');}
  }
  function overview(box,r){
    const stats=el('div',undefined,'translationStats');
    for(const [label,value,note,key] of [['官方登录缓存',r.official,`占全部 ${ratio(r.official,r.total)}`,'official'],['其他译文',r.other,`占全部 ${ratio(r.other,r.total)}`,'other'],['模型补译',r.model,`占全部 ${ratio(r.model,r.total)}`,'model'],['未汉化',r.missing,`可补译 ${num(r.eligible)} 条`,'missing'],['模型不匹配',r.mismatch,`占全部 ${ratio(r.mismatch,r.total)}`,'mismatch']]){
      const b=button('',()=>go('list',key));b.append(el('span',label),el('strong',num(value)),el('small',note));stats.append(b);
    }
    box.append(stats);
    const text=el('p',`当前词表匹配 ${num(r.translated)} 条（${ratio(r.translated,r.total)}）。${r.counts.preserved?`另有 ${num(r.counts.preserved)} 条无需翻译，保留原文。`:''}${r.pendingConversion?'其中 '+num(r.pendingConversion)+' 条待构建时转换。':''}点击来源查看原文和译文。`,'hint');box.append(text);
    const table=el('table',undefined,'sourceTable'),head=table.createTHead().insertRow();
    for(const col of ['词条来源','条数','占全部'])head.append(el('th',col));
    const body=table.createTBody();
    for(const key of ['official','shell','manual','model','converted','preserved','mismatch','eligible','excluded']){
      const count=r.counts[key];if(count===undefined||!count&&key==='converted'&&locale==='zh-Hans')continue;
      const row=body.insertRow(),link=button(labels[key],()=>go('list',key),'textAction');
      row.insertCell().append(link);row.insertCell().textContent=num(count);row.insertCell().textContent=ratio(count,r.total);
    }
    box.append(table,el('p','官方中文缓存只计本机已校验且本版实际采用的缓存词条，不含安装包、模型补译或简转繁。无法仅凭缓存确认登录来源。主词表和动态词表去重统计。','hint'));
    const actions=el('div',undefined,'actions');
    actions.append(button('查看补译结果',()=>go('list','model')));
    if(r.mismatch)actions.append(button(`重新生成不匹配项 · ${num(r.mismatch)}`,()=>go('run','mismatch'),'primary'));
    actions.append(button('全部汉化',()=>go('all'),'primary'));
    actions.lastChild.disabled=!r.eligible||state.readOnly||!!state.job?.active;box.append(actions);
  }
  function browse(box){
    const tools=el('div',undefined,'translationSearch'),input=el('input'),output=el('div');
    const type=select('筛选词条',Object.entries(labels),filter);
    input.type='search';input.placeholder='搜索原文、译文或 ID';input.maxLength=100;input.setAttribute('aria-label',input.placeholder);
    const reload=()=>{clearTimeout(delay);query=input.value.trim();filter=type.value;page=1;load(output,rows);};
    input.oninput=()=>{clearTimeout(delay);delay=setTimeout(reload,260);};
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)reload();};type.onchange=reload;
    tools.append(type,input);box.append(tools,output);load(output,rows);
  }
  function rows(box,r){
    const pager=el('div',undefined,'translationPager'),list=el('div',undefined,'wordList');
    const move=n=>{page=n;load(box,rows);};
    const prev=button('上一页',()=>move(r.page-1)),next=button('下一页',()=>move(r.page+1));
    prev.disabled=r.page<=1;next.disabled=r.page>=r.pages;
    const status=el('span',`${num(r.matched)} 条 · ${r.pages?r.page:0} / ${r.pages} 页`);status.setAttribute('role','status');
    pager.append(status,prev,next);box.append(pager,list);
    if(!r.rows.length){list.append(el('p',filter==='recent'&&!query?'当前插件运行期间，这个语言还没有本次补译记录。历史结果可在「模型补译」筛选中查看。':'没有符合条件的词条。','hint'));return;}
    for(const item of r.rows){
      const row=el('article'),meta=el('div',undefined,'wordMeta');
      meta.append(el('span',item.source==='mismatch'?'模型不匹配':labels[item.source],item.source==='mismatch'?'mismatch':''),el('span',item.kind==='dynamic'?'动态词表':'主词表'),el('code',item.id));
      const source=el('div',item.text,'wordOriginal'),target=el('div',item.translation||({preserved:'保留原文 · 不发送给模型',converted:'构建后可查看转换结果',mismatch:'待重新生成 · 模型输出未通过校验',eligible:'待补译',excluded:'保留原文 · 暂不适合自动补译'}[item.source]||'暂无译文'),'wordResult');
      source.dir=target.dir='auto';row.append(meta,source,target);list.append(row);
    }
  }
  function setup(box,r,selection){
    const mismatchMode=filter==='mismatch';
    const picker=select('供应商模型',[['','选择已启用的对话模型']],'');
    const available=mismatchMode?r.mismatch:r.eligible;
    const limit=select('补译范围',[['10','10 条 · 先试一批'],['50','50 条'],['200','200 条'],['all',`${mismatchMode?'全部不匹配项':'全部汉化'} · ${num(available)} 条`]],selection?.limit??(tab==='all'||mismatchMode?'all':'10'));
    // An older service may still be finishing a paid task. Do not submit a
    // field it cannot validate, and never try to restart it from the page.
    const max=state.maxTranslationConcurrency;
    const supported=Number.isInteger(max)&&max>=1&&max<=8;
    const requested=state.job?.kind==='translate'&&state.job.active?state.job.concurrency:preferredConcurrency;
    const parallel=select('并发数',Array.from({length:supported?max:1},(_,i)=>[String(i+1),i===0?'1 批 · 串行':`${i+1} 批并发`]),String(supported?Math.min(requested??1,max):1));
    function field(name,control){const row=el('label',undefined,'field');row.append(el('span',name),control);return row;}
    const notice=el('p','','hint'),summary=el('p','','hint'),label=el('label',undefined,'consent'),agree=el('input');
    agree.type='checkbox';label.append(agree,el('span','我同意将上述界面词条发给所选模型供应商，可能产生费用。不发送会话、密钥或个人文件。'));
    const options=el('div',undefined,'translationOptions');
    options.append(field('补译范围',limit),field('并发数',parallel));
    box.append(field('供应商模型',picker),options,notice,summary,label);
    const actions=el('div',undefined,'actions');let sending=false;
    const submit=button('开始补译',async()=>{
      if(submit.disabled||busy||!agree.checked)return;
      const value={model:picker.value,locale,limit:limit.value==='all'?'all':Number(limit.value),scope:mismatchMode?'mismatch':'all',confirm:true,revision:r.revision};
      if(supported)value.concurrency=Number(parallel.value);
      sending=true;agree.checked=false;sync();
      const ok=await request('translate',value);sending=false;
      if(!box.isConnected)return;
      sync(ok&&state.job?.kind==='translate'&&!state.job.active);
    },'primary');
    const refresh=button('刷新模型',()=>models(picker.value));
    actions.append(refresh,button(mismatchMode?'查看不匹配词条':'查看可补译词条',()=>go('list',mismatchMode?'mismatch':'eligible')),submit);box.append(actions);
    function sync(finished=false){
      if(finished){
        // The index may have changed, even after a partial failure. Preserve
        // the choice, but never carry over the user's billing confirmation.
        go(tab,filter,{model:picker.value,limit:limit.value});return;
      }
      const count=limit.value==='all'?available:Math.min(available,Number(limit.value));
      const blocked=state.readOnly||!!state.job?.active||!!state.translationLock?.present||!state.canBuild||!count||sending;
      if(blocked)agree.checked=false;
      const batches=Math.ceil(count/10),width=Math.min(batches,Number(parallel.value));
      limit.disabled=blocked;
      parallel.disabled=blocked||!supported;
      picker.disabled=blocked||refresh.disabled||picker.length<2;
      const mode=!supported?'当前服务仅支持串行。任务结束后重载插件可启用并发。':
        batches===1?'仅 1 批，实际只发 1 个请求。':`最多同时发送 ${width} 批。${width>1?'遇到限流请降低并发数。':''}`;
      summary.textContent=count?`共 ${num(count)} 条，分 ${num(batches)} 批，每批最多 10 条。${mode}${mismatchMode?'只处理已标记的不匹配项。':'无需翻译的词条不会发送。'}每批保存，可随时停止。`:'';
      submit.textContent=sending?'正在提交…':state.job?.active&&state.job.kind==='translate'?'补译中…':mismatchMode?(limit.value==='all'?'确认重新生成全部不匹配项':'重新生成不匹配项'):(limit.value==='all'?'确认全部汉化':'开始补译');
      agree.disabled=blocked||!picker.value;submit.disabled=agree.disabled||!agree.checked;
    }
    syncJob=sync;agree.onchange=()=>sync();picker.onchange=limit.onchange=()=>{agree.checked=false;sync();};
    parallel.onchange=()=>{preferredConcurrency=Number(parallel.value);agree.checked=false;sync();};
    async function models(preferred){
      agree.checked=false;picker.value='';picker.disabled=refresh.disabled=true;sync();
      if(!available||state.readOnly||!state.canBuild){notice.textContent=!available?(mismatchMode?'没有可重新生成的模型不匹配词条。':'没有可补译的安全词条。'):state.readOnly?'只读预览，不调用模型。':state.job?.detail||'请先完成本机 3P 配置。';return;}
      notice.textContent='读取本机模型列表…';
      try{
        const res=await fetch('api/models',{headers:{'X-3P-Page':token},signal:AbortSignal.any([loading.signal,AbortSignal.timeout(15000)])});
        const data=await res.json();if(!box.isConnected)return;
        if(!res.ok||!Array.isArray(data))throw Error(data?.error||'无法读取模型列表。');
        picker.length=1;for(const m of data){const o=el('option',m.name===m.id?m.id:`${m.name} · ${m.id}`);o.value=m.id;picker.append(o);}
        if(preferred&&data.some(m=>m.id===preferred))picker.value=preferred;
        notice.textContent=data.length?'':'未找到模型，请在 Magpie 中启用对话模型。';
      }catch(e){notice.textContent=e.name==='Error'?e.message:'模型列表读取失败，请检查网关。';}
      finally{refresh.disabled=false;sync();}
    }
    models(selection?.model);
  }
  return {open,update,cancel};
})();
