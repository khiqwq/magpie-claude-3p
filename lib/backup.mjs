// Local snapshots, not a copy of Magpie or Claude settings. Never read session
// stores. Only a scalar from the Agent connection can enter a snapshot.
import {mkdir,readdir,lstat,readFile,open,unlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Notice,atomic,replaceSetting} from './desktop.mjs';
import {readTools,preferencePath} from './preferences.mjs';
import {readAgent} from './agent.mjs';
import {optionsFile,readOptions,checkPreferences} from './model-options.mjs';
import {loadTranslations,translationPath} from './translation.mjs';

const signature=s=>createHash('sha256').update(s).digest('hex');
const limit=32*1024**2,issueReasons=new Set(['invalid-json','count-mismatch','invalid-translation','truncated']);
const idPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function requireValid(ok){if(!ok)throw new Notice('备份内容或完整性校验不通过，未恢复。');}
function fields(o,keys){return !!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));}
async function optional(path,max){
  try{
    const stat=await lstat(path);requireValid(stat.isFile()&&stat.nlink===1&&stat.size<=max);
    return await readFile(path,'utf8');
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function validate(snapshot){
  requireValid(fields(snapshot,['version','id','created','tools','auto','long','preferences','translations'])&&snapshot.version===1&&
    typeof snapshot.id==='string'&&idPattern.test(snapshot.id)&&Number.isSafeInteger(snapshot.created)&&snapshot.created>0&&
    [snapshot.tools,snapshot.auto,snapshot.long].every(v=>typeof v==='boolean'));
  checkPreferences(snapshot.preferences);
  const dict=snapshot.translations;
  requireValid(snapshot.preferences.allowExtensions===false&&dict&&typeof dict==='object'&&!Array.isArray(dict)&&Buffer.byteLength(JSON.stringify(dict))<=limit);
  let words=0;
  for(const [lang,entries] of Object.entries(dict)){
    if(lang==='issues'){
      requireValid(entries&&typeof entries==='object'&&!Array.isArray(entries));
      for(const [locale,marks] of Object.entries(entries)){
        requireValid(['zh-Hans','zh-Hant'].includes(locale)&&marks&&typeof marks==='object'&&!Array.isArray(marks));
        for(const [id,reason] of Object.entries(marks))requireValid(/^[a-f0-9]{64}$/.test(id)&&issueReasons.has(reason));
      }
      continue;
    }
    requireValid(['zh-Hans','zh-Hant'].includes(lang)&&entries&&typeof entries==='object'&&!Array.isArray(entries));
    for(const [id,text] of Object.entries(entries)){
      requireValid(/^[a-f0-9]{64}$/.test(id)&&typeof text==='string'&&text.length<=3000&&/[㐀-鿿]/.test(text)&&
        !/[<>\p{Cc}\p{Cf}]/u.test(text)&&!/(?:https?:\/\/|bearer\s|(?:sk|ghp)[_-][\w-]{8})/i.test(text));
      words++;
    }
  }
  return {id:snapshot.id,created:snapshot.created,words,models:Object.keys(snapshot.preferences.overrides).length};
}

export function backups({directory,agentFile,toolsPath=preferencePath(),cachePath=translationPath,state,save,readOnly,blocked,now=Date.now}){
  const dir=join(directory,'claude-3p-backups');let pending;
  const guard=()=>{if(readOnly||blocked()||!agentFile)throw new Notice('备份操作不可用，请检查任务和 Agent 设置。');};
  async function folder(create=false){
    requireValid((await lstat(directory)).isDirectory());
    if(create)await mkdir(dir,{recursive:true,mode:0o700});
    try{requireValid((await lstat(dir)).isDirectory());return true;}
    catch(e){if(e.code==='ENOENT')return false;throw e;}
  }
  async function snapshot(id){
    requireValid(typeof id==='string'&&idPattern.test(id)&&await folder());
    const raw=await optional(join(dir,id+'.json'),limit+524288);
    if(!raw)throw new Notice('备份已不存在。');
    try{
      const pack=JSON.parse(raw);
      requireValid(fields(pack,['data','sha256'])&&pack.data.id===id&&signature(JSON.stringify(pack.data))===pack.sha256);
      return {summary:{...validate(pack.data),size:Buffer.byteLength(raw)},...pack};
    }catch{throw new Notice('备份损坏或版本不兼容，未恢复。');}
  }
  async function list(){
    const rows=[];let rejected=0;
    if(await folder())for(const name of await readdir(dir)){
      if(!name.endsWith('.json')||!idPattern.test(name.slice(0,-5)))continue;
      try{rows.push((await snapshot(name.slice(0,-5))).summary);}catch{rejected++;}
    }
    return {rows:rows.sort((a,b)=>b.created-a.created),rejected};
  }
  async function capture(){
    const [prefs,agent,tools,translations]=await Promise.all([readOptions(agentFile),readAgent(agentFile),readTools(toolsPath),loadTranslations(cachePath)]);
    return {version:1,id:randomUUID(),created:now(),tools,auto:state.auto===true,long:agent.value.preferLongContext===true,
      preferences:{...prefs.data,allowExtensions:false},translations};
  }
  async function store(data){
    const summary=validate(data);await folder(true);
    const path=join(dir,data.id+'.json'),text=JSON.stringify({data,sha256:signature(JSON.stringify(data))});
    const f=await open(path,'wx',0o600);
    try{await f.writeFile(text);await f.sync();}finally{await f.close();}
    await snapshot(data.id);return summary;
  }
  async function create(){guard();return store(await capture());}
  async function prepare(id,ref){
    guard();pending=null;
    const {summary,sha256}=await snapshot(id);
    pending={ticket:randomUUID(),ref,id,sha256,end:now()+60000};
    return {...summary,ticket:pending.ticket,action:'restoreBackup'};
  }
  async function restore(ticket,ref){
    guard();const p=pending;pending=null;
    if(!p||ticket!==p.ticket||p.end<=now()||p.ref!==ref)throw new Notice('请重新确认要恢复的备份。');
    const {data,sha256}=await snapshot(p.id);requireValid(sha256===p.sha256);
    let lock;
    try{lock=await open(cachePath+'.lock','wx',0o600);}catch{throw new Notice('请等待补译结束后再恢复。');}
    const written=[];const oldAuto=state.auto;
    try{
      const paths=[[optionsFile(agentFile),262144],[agentFile,524288],[toolsPath,100],[cachePath,limit]];
      const old=await Promise.all(paths.map(([file,max])=>optional(file,max)));
      const before=await capture();await store(before); // durable recovery point before replacing anything
      const {data:current}=await readOptions(agentFile);
      const updated=[JSON.stringify({...data.preferences,allowExtensions:current.allowExtensions}),
        replaceSetting(old[1]??'{}','preferLongContext',data.long),JSON.stringify({enabled:data.tools}),JSON.stringify(data.translations)];
      for(const [i,[file,max]] of paths.entries()){
        if(updated[i]===old[i])continue;
        if(old[i]===null&&((i===1&&!data.long)||(i===2&&data.tools)||(i===3&&!Object.keys(data.translations).length)))continue;
        requireValid((await lstat(dirname(file))).isDirectory());
        await atomic(file,updated[i],async()=>{if(await optional(file,max)!==old[i])throw new Notice('设置刚刚变化，请刷新后再试。');});
        written.push({file,max,old:old[i],text:updated[i]});
      }
      state.auto=process.platform!=='darwin'&&data.auto;
      await save();
    }catch(e){
      state.auto=oldAuto;let conflict=false;
      for(const row of written.reverse())try{
        const check=async()=>requireValid(await optional(row.file,row.max)===row.text);
        if(row.old===null){await check();await unlink(row.file);}else await atomic(row.file,row.old,check);
      }catch{conflict=true;}
      if(conflict)throw new Notice('恢复时检测到其他程序写入，无法全部回滚。已保留恢复前备份。');
      throw e instanceof Notice?e:new Notice('恢复失败，已撤回本次写入。');
    }finally{await lock.close();await unlink(cachePath+'.lock');}
    return '已恢复。旧设置已另存，模型偏好重启后生效，补译需重建。';
  }
  return {list,create,prepare,restore};
}
