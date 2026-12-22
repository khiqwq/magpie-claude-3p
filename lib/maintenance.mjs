import {randomUUID} from 'node:crypto';
import {Notice} from './desktop.mjs';

const interval=10*60_000;
const releaseKey=sys=>[sys.platform||'win32',sys.arch,sys.version].join(':');
export function compatible(sys){
  return !!(sys.installed&&['arm64','x64'].includes(sys.arch)&&/^\d+\.\d+\.\d+$/.test(sys.version)&&
    (sys.platform==='darwin'?sys.supported===true:(!sys.platform||sys.platform==='win32')&&sys.supported!==false&&sys.win11));
}
export async function localVersions(sys){
  if(sys.platform==='darwin')return (await import('./mac.mjs')).macVersions();
  return (await import('./versions.mjs')).listVersions(sys);
}
async function switchVersion(action,id,{probe,sys}){
  if(sys.platform==='darwin')return (await import('./mac.mjs')).macChangeVersion(action,id);
  return (await import('./versions.mjs')).changeVersion(action,id,{probe});
}

// An opt-in follows changes to the installed release, never the remote
// /latest redirect. Persist the attempt before a child process can launch.
export function maintenance({state,save,probe,jobs,blocked,readOnly,now=Date.now,versions=localVersions,changeVersion=switchVersion}){
  let next=state.rebuild?.enabled===true?now():null, confirmation=null, held='';
  function status(){
    return {autoBuild:state.rebuild?.enabled===true,nextBuildCheck:next,
      rebuildNote:held||state.rebuild?.note||''};
  }
  async function toggle(on,info){
    if(typeof on!=='boolean'||readOnly)throw new Notice('无效的自动重建设置。');
    const previous=state.rebuild;
    if(on){
      if(!compatible(info.sys)||info.sys.managed||info.issue||!info.c||!info.sys.editionReady||blocked())throw new Notice('请先完成一次手动构建并确认当前配置可用。');
      state.rebuild={enabled:true,baseline:releaseKey(info.sys),ref:info.c.ref};
    }else delete state.rebuild;
    // Keep the existing schedule intact until its replacement is durable.
    try{await save();}catch(e){state.rebuild=previous;throw e;}
    held='';next=on?now()+interval:null;
  }
  function due(){return !readOnly&&next!==null&&now()>=next;}
  async function check(info){
    if(!due())return false;
    next=now()+interval;
    const r=state.rebuild,{sys,c,issue}=info;
    if(!r?.enabled)return false;
    const key=releaseKey(sys);held='';
    if(issue||!c||sys.managed||!compatible(sys)||r.ref!==c.ref||typeof r.baseline!=='string'||
      !/^(win32|darwin):(x64|arm64):\d+\.\d+\.\d+$/.test(r.baseline)){
      held='配置或设备状态已变化，暂停重建。';return false;
    }
    if(sys.editionReady){r.baseline=key;delete r.attempt;delete r.note;return false;}
    if(key===r.baseline){held='当前版本未变化，请手动构建或检查文件。';return false;}
    if(key===r.attempt){held='该版本已尝试自动重建，请查看记录并手动重试。';return false;}
    if(sys.running!==false||sys.officialRunning||sys.editionRunning||sys.otherEditionRunning||blocked()){
      held='检测到原版更新。等待退出所有桌面版并完成当前任务。';return false;
    }
    state.rebuild={...r,attempt:key,note:'已提交自动重建：'+sys.version};
    try{await save();}catch(e){
      state.rebuild=r;held='无法保存重建记录，未启动构建。请检查磁盘和目录权限。';throw e;
    }
    jobs.start('build',true);
    return true;
  }
  async function finished(ok){
    const r=state.rebuild;
    if(!r?.enabled)return;
    held='';
    if(ok){
      const sys=await probe().catch(()=>null);
      if(sys?.editionReady){r.baseline=releaseKey(sys);delete r.attempt;delete r.note;}
    }else if(r.attempt)r.note='自动重建未完成，同一版本不再自动重试。';
  }
  async function list(sys){
    const rows=await versions(sys);
    return rows.map(({id,version,arch,created,size,current,canRestore,canRemove,reason})=>({
      id,version,arch,created,size,current:!!current,canRestore:!!canRestore,canRemove:!!canRemove,reason:reason||''
    }));
  }
  const eligible=(row,action)=>row&&!row.current&&(action==='rollback'?row.canRestore:row.canRemove);
  function guard(info){
    const {sys,c,issue}=info;
    if(readOnly||issue||!c||!compatible(sys)||sys.managed||blocked()||sys.running!==false||sys.officialRunning||sys.editionRunning||sys.otherEditionRunning)
      throw new Notice(issue||'请先退出所有桌面版，并等待当前任务完成。');
  }
  async function selection(sys,action,id){
    const rows=await list(sys),active=rows.filter(r=>r.current),row=rows.find(r=>r.id===id);
    if(active.length!==1||!active[0].id||!eligible(row,action))throw new Notice('此构建不可操作，请刷新版本列表。');
    return {row,activeId:active[0].id};
  }
  async function prepare(action,id,info){
    guard(info);confirmation=null;
    if(!['rollback','remove'].includes(action)||typeof id!=='string'||!id||id.length>100)throw new Notice('版本操作无效。');
    const {row,activeId}=await selection(info.sys,action,id);
    const ticket=randomUUID();
    confirmation={ticket,action,id,activeId,ref:info.c.ref,release:releaseKey(info.sys),expires:now()+60000};
    return {ticket,action,version:row.version,size:row.size,created:row.created};
  }
  async function apply(ticket,info){
    const current=confirmation;confirmation=null;guard(info);
    if(!current||ticket!==current.ticket||current.expires<=now()||current.ref!==info.c.ref||current.release!==releaseKey(info.sys))throw new Notice('确认已失效，请重新选择版本。');
    const {action,id}=current;
    const {activeId}=await selection(info.sys,action,id);
    if(activeId!==current.activeId||current.expires<=now())throw new Notice('版本已变化或确认已过期，请刷新后重试。');
    try{return await changeVersion(action,id,{probe,sys:info.sys});}
    catch(e){throw e instanceof Notice?e:new Notice('版本校验或切换未完成，请检查进程、文件完整性和权限。');}
  }
  return {toggle,status,due,check,finished,list,prepare,apply};
}
