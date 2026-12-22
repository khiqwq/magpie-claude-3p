import {randomUUID} from 'node:crypto';
import {agentStatus,setAlways} from './agent.mjs';
import {previewSessions,syncSessions} from './sessions.mjs';
import {Notice} from './desktop.mjs';

// The Agent toggle indicates intent. Only a UI-confirmed, profile-bound pair
// may be written, even if the toggle was set before the first plugin start.
export function sessionControl({file,options={},state,read,save,readOnly,stillCurrent=async()=>true,preview=previewSessions,sync=syncSessions,now=Date.now}){
  let ticket, result, operation, stopped=false, next=0, choosing=false;
  const available=!!file&&!readOnly;
  const usable=({c,issue})=>!!c&&!issue;
  const paired=info=>usable(info)&&state.pair?.ref===info.c.ref&&/^[a-f0-9]{64}$/.test(state.pair.binding);
  async function status(info){
    const agent=await agentStatus(file,info.issue?undefined:info.c?.profile.obj,info.sys);
    const pending=ticket?.ref===info.c?.ref&&ticket?.end>now()?ticket.id:null;
    const confirmed=paired(info),enabled=!!(available&&confirmed&&agent.requested);
    const shared=usable(info)&&state.shared?.ref===info.c.ref&&/^[a-f0-9]{64}$/.test(state.shared.binding);
    return {agent,sessions:{available,enabled,confirmed,mode:enabled?'both':shared?'history':'off',
      preview:pending,busy:!!operation,...(result?.ref===info.c?.ref?result?.counts:{})}};
  }
  function publish(r,ref,kind){
    const {loginCount,apiCount,toLogin,toApi,skipped,created,issue}=r;
    result={ref,counts:{loginCount,apiCount,toLogin,toApi,skipped,created,issue,kind,at:now()}};
  }
  async function act(name,value,info){
    if(!available||stopped||choosing)throw new Notice('当前无法同步。');
    choosing=true;
    try{return await apply(name,value,info);}finally{choosing=false;}
  }
  async function apply(name,value,info){
    if(name==='alwaysSync'&&value===false){
      operation?.abort();ticket=undefined;
      await setAlways(file,false);
      if(state.pair){state.shared=state.pair;delete state.pair;await save();}
      return '已停止双向补全。已建立的入口仍共用原有历史，未删除文件。';
    }
    if(operation)throw new Notice('正在处理会话，请稍候。');
    if(!usable(info))throw new Notice(info.issue||'请先配置本机 3P。');
    const ref=info.c.ref;
    if(name==='previewSessions'&&value===undefined){
      ticket=undefined;
      const r=await preview(options);publish(r,ref,'preview');
      if(!r.ready)throw new Notice(r.issue||'无法确认会话配对。');
      ticket={id:randomUUID(),binding:r.binding,ref,end:now()+300000};
      return `预览：登录版待补 ${r.toLogin}，共用 3P 库待补 ${r.toApi}，跳过 ${r.skipped}`;
    }
    if(!ticket||value!==ticket.id||ticket.ref!==ref||ticket.end<=now())throw new Notice('请先预览当前配对，确认后再同步。');
    const binding=ticket.binding;ticket=undefined;
    if(name==='alwaysSync'||name==='shareExisting'){
      const check=await preview({...options,binding});
      if(!check.ready||check.binding!==binding||stopped||!await stillCurrent(info))throw new Notice('会话配对已变化，请重新预览。');
      if(name==='alwaysSync'&&!(await agentStatus(file)).requested)throw new Notice('请先在 Magpie 的 Agent 中打开同步开关。');
      if(name==='shareExisting'){
        // Install missing native pointers once. Both pointers resolve the SAME
        // verified JSONL. No profile alias, directory link or future scan.
        if((await agentStatus(file)).requested)await setAlways(file,false);
        delete state.pair;await save();
        const summary=await run(binding,ref,false);
        state.shared={binding,ref};await save();
        return `仅共用已有历史，不自动同步。${summary}`;
      }
      const before=state.pair,shared=state.shared;
      // Only the Agent owns the switch. A late confirmation cannot turn it
      // back on if the user has since disabled it in Magpie.
      try{state.pair={binding,ref};delete state.shared;await save();}
      catch(e){state.pair=before;state.shared=shared;await save();throw e;}
      next=0;result=undefined;
      return '已开启登录版与共用 3P 库双向同步，Magpie 运行时每分钟补全一次';
    }
    if(name!=='syncOnce')throw new Notice('未知同步操作。');
    return run(binding,ref,false);
  }
  async function run(binding,ref,automatic){
    const ctrl=operation=new AbortController();
    try{
      const current=await read();
      const authorized=async()=>!stopped&&!ctrl.signal.aborted&&(!automatic||(await agentStatus(file)).requested)&&await stillCurrent(current);
      if(!usable(current)||current.c.ref!==ref||!await authorized())throw new Notice('配对或设置已变动，未执行同步。');
      const r=await sync({...options,binding,signal:ctrl.signal,authorized});
      publish(r,ref,'sync');
      if(!r.ready)throw new Notice(r.issue||'同步未完成。');
      return `补全 ${r.created} 个 Code 入口，跳过 ${r.skipped}`;
    }finally{operation=undefined;next=now()+60000;}
  }
  async function tick(){
    if(!available||stopped||choosing||operation||!state.pair||now()<next)return;
    next=now()+10000;
    const pair=state.pair,{binding,ref}=pair;
    if(!/^[a-f0-9]{64}$/.test(binding)||!(await agentStatus(file)).requested||stopped||choosing||operation||pair!==state.pair)return;
    try{await run(binding,ref,true);}
    catch(e){publish({issue:e instanceof Notice?e.message:'无法安全同步，请重新预览。'},ref,'sync');}
  }
  return {status,act,tick,close(){stopped=true;operation?.abort();}};
}
