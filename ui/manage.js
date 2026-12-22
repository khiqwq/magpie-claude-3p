// Loaded before app.js. All server data is text; no paths or command strings
// are submitted by this page. Each destructive action has a one-use ticket.
const management=(()=>{
  const titles={versions:'版本管理',extensions:'桌面扩展',backups:'备份与恢复',diagnostics:'兼容性诊断'};
  const has=key=>Object.hasOwn(titles,key);
  const stamp=n=>n?new Date(n).toLocaleString('zh-CN',{hourCycle:'h23'}):'创建时间未知';
  const bytes=n=>n>=1024**3?(n/1024**3).toFixed(2)+' GiB':n>=1024**2?(n/1024**2).toFixed(1)+' MiB':Math.max(1,Math.ceil(n/1024))+' KiB';
  let run=0,loading;
  function cancel(){
    run++;loading?.abort();$('dialog').classList.remove('management');$('details').classList.remove('managePane');
  }
  function reset(title){
    $('dialog').classList.remove('logs');$('dialog').classList.add('management');$('dialogTitle').textContent=title;
    const area=$('details');area.classList.add('managePane');area.replaceChildren();$('dialog').scrollTop=0;return area;
  }
  function text(area,body,style){const n=el('p',body,style);area.append(n);return n;}
  function line(area,name,detail){
    const row=el('div',undefined,'line'),label=el('span',name);row.append(label);
    if(detail)label.append(el('small',detail));area.append(row);return row;
  }
  function footer(area){
    const msg=el('p','','pending');msg.hidden=true;msg.id='dialogMessage';msg.setAttribute('role','status');
    const box=el('div',undefined,'actions summaryBar');area.append(msg,box);return box;
  }
  function button(parent,label,fn,cls='',disabled=false){
    const b=el('button',label,cls);b.type='button';b.disabled=disabled;
    b.onclick=async()=>{
      if(b.disabled||busy)return;
      b.disabled=true;
      try{await fn();}catch(e){if(b.isConnected)showMessage(e.message||'未完成，请刷新。');}
      finally{if(b.isConnected)b.disabled=disabled;}
    };
    parent.append(b);return b;
  }
  function toggle(area,name,hint,on,fn,disabled=false){
    const row=line(area,name,hint);const b=button(row,'',()=>fn(!on),'switch',disabled);
    b.setAttribute('role','switch');b.setAttribute('aria-checked',String(on));b.setAttribute('aria-label',name);
  }
  async function api(path,body){
    const headers={'X-3P-Page':token};
    const opts={signal:AbortSignal.any([loading.signal,AbortSignal.timeout(90000)]),headers};
    if(body){opts.method='POST';headers['Content-Type']='application/json';opts.body=JSON.stringify(body);}
    const response=await fetch('api/'+path,opts);const data=await response.json();
    if(!response.ok)throw Error(data?.error||'无法读取本机状态。');return data;
  }
  const blocked=()=>state.readOnly||!!state.job?.active||!!state.waiting.length;
  async function act(name,value,success){
    const current=run,key=panel;
    if(await request(name,value)&&current===run&&key===panel)await open(key,success);
  }
  async function confirmOperation(name,id){
    const current=run,key=panel;
    const detail=await api('prepare',{name,value:id});if(current!==run)return;
    const restore=name==='restoreBackup',remove=name==='remove';
    const area=reset(restore?'恢复此备份？':remove?'清理这个旧构建？':'回退到这个构建？');
    line(area,restore?`${detail.words} 条补译 · ${detail.models} 组偏好`:`Desktop ${detail.version}`,stamp(detail.created)).append(el('b',bytes(detail.size)));
    text(area,restore?'将保存一份恢复前的备份，再替换模型偏好、补译缓存、桌面工具开关和官网检查设置。不会修改网关、扩展授权、会话配对或自动重建。':remove?'将删除所选旧构建的程序文件，不能撤销。不影响当前构建、官方安装或会话。':'将在完整校验后切换本地启动入口，保留当前构建。不会切换账号或更改官方安装。','context');
    text(area,'此确认在 60 秒内有效。','hint');
    const actions=footer(area);button(actions,'返回',()=>open(key));
    button(actions,restore?'确认恢复':remove?'确认清理':'确认回退',async()=>{
      const ok=await request(restore?'restoreBackup':'versionApply',detail.ticket);
      if(current===run)await open(key,ok?(state.history[0]?.detail||'操作已完成。'):lastError,!ok);
    },remove?'danger':'primary');
  }
  function versions(area,rows){
    toggle(area,'原版更新后自动重建','每 10 分钟检查本机安装。退出客户端后下载依赖并构建，不自动启动。',state.autoBuild,on=>act('autoBuild',on,on?'已开启本机更新检测。':'已关闭自动重建。'),state.readOnly||!state.autoBuild&&(blocked()||!state.editionReady||!!state.issue));
    const note=state.rebuildNote||(!state.editionReady?'请先手动完成一次构建。':state.autoBuild?(state.nextBuildCheck?'下次检查：'+stamp(state.nextBuildCheck):'等待下一轮检测。'):'自动重建和官网版本检查相互独立。');
    text(area,note,'context');
    if(state.running)text(area,'版本切换和清理需要先退出全部桌面版。','pending');
    if(!rows.length)text(area,'尚未找到本地构建。');
    for(const row of rows){
      const detail=[stamp(row.created),row.size?bytes(row.size):null,row.reason].filter(Boolean).join(' · ');
      const r=line(area,`${row.version} ${row.arch||''}`,detail);
      if(row.current){r.append(el('b','当前构建','ok'));continue;}
      const lock=blocked()||!!state.running||!!state.issue;
      if(row.canRestore)button(r,'回退',()=>confirmOperation('rollback',row.id),'action',lock);
      if(row.canRemove)button(r,'清理',()=>confirmOperation('remove',row.id),'action danger',lock);
      if(!row.canRestore&&!row.canRemove)r.append(el('b','只读'));
    }
    const actions=footer(area);button(actions,'刷新',()=>open('versions'));button(actions,'从原版构建',()=>openPanel('build'),'primary');
  }
  function extensions(area,data){
    toggle(area,'本机桌面扩展',data.explicit?'由原版配置指定，无法在这里覆盖。':'启用后可能运行已安装的扩展。请仅使用可信来源，重启3P Claude Desktop后生效。',data.enabled,on=>act('extensionSwitch',on,'已保存，下次启动3P Claude Desktop生效。'),blocked()||data.explicit);
    text(area,'在3P Claude Desktop主窗口右键选择「管理桌面扩展…」，可启停或卸载扩展。只有客户端策略允许时，才可通过原生选择器安装本地扩展。','context');
    if(data.signed)text(area,'原版要求扩展签名。','hint');
    if(!data.list.length)text(area,'未发现可识别的本地桌面扩展。');
    for(const ext of data.list)line(area,ext.name,ext.version).append(el('b',ext.status));
    if(data.skipped)text(area,`跳过 ${data.skipped} 个不可识别的项目。`,'context');
    const actions=footer(area);button(actions,'兼容诊断',()=>openPanel('diagnostics'));button(actions,'刷新列表',()=>open('extensions'),'primary');
  }
  function backups(area,data){
    text(area,'备份保存在本机 Magpie 设置目录。仅包含插件开关、模型偏好和补译词库，不包含供应商密钥、会话、扩展配置或客户端程序。');
    if(!data.rows.length)text(area,'还没有可恢复的备份。','context');
    for(const row of data.rows){
      const item=line(area,stamp(row.created),`${row.words} 条补译 · ${row.models} 组模型偏好 · ${bytes(row.size)}`);
      button(item,'恢复',()=>confirmOperation('restoreBackup',row.id),'action',blocked()||!!state.issue);
    }
    if(data.rejected)text(area,`已跳过 ${data.rejected} 份未通过校验的备份。`,'pending');
    const actions=footer(area);button(actions,'刷新',()=>open('backups'));button(actions,'新建备份',()=>act('backup',true,'已保存到本机。'),'primary',blocked()||!!state.issue);
  }
  function diagnostics(area,report){
    const labels={ok:'通过',warn:'注意',info:'说明',error:'异常'};
    const count=report.rows.filter(r=>['warn','error'].includes(r.state)).length;
    text(area,`${report.rows.length} 项检查，${count} 项需注意 · ${stamp(report.at)}`);
    for(const r of report.rows)line(area,r.name,r.detail).append(el('b',labels[r.state]||'未确认',r.state));
    const actions=footer(area);
    if(report.pairing)button(actions,'确认本机配对',()=>openPanel('pair'));
    button(actions,'重新检查',()=>open('diagnostics'),'primary');
  }
  const renderers={versions,extensions,backups,diagnostics};
  async function open(key,notice,failed=false){
    cancel();const current=run;loading=new AbortController();
    const area=reset(titles[key]);text(area,key==='diagnostics'?'正在核验安装和本机接口…':'正在读取…','context');
    try{
      const data=await api(key);if(current!==run)return;
      area.replaceChildren();
      if(notice)text(area,notice,failed?'pending':'notice');
      if(key==='extensions'&&!state.editionManagement)text(area,'当前构建不支持桌面扩展设置，请重新构建。','pending');
      renderers[key](area,data);
    }catch(e){
      if(current!==run)return;
      area.replaceChildren();text(area,e.name==='Error'?e.message:'无法读取，请检查本机服务。','pending');
      const actions=footer(area);button(actions,'重试',()=>open(key));button(actions,'关闭',dismiss,'primary');
    }
  }
  return {titles,has,cancel,open};
})();
