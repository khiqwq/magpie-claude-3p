import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {Notice} from './desktop.mjs';
import {gateway,translateMissing,translationConcurrency,requestTranslationStop,clearStaleTranslationLock} from './translation.mjs';

const script=fileURLToPath(new URL('../build.mjs',import.meta.url));
const prefix='3P-PROGRESS: ',maxBytes=512*1024**2;
function parseProgress(text){
  let data;
  try{data=JSON.parse(text);}catch{return;}
  if(!data||typeof data!=='object'||Array.isArray(data)||
    Object.keys(data).some(k=>!['index','count','received','total'].includes(k)))return;
  const {index,count,received,total}=data;
  if(!Number.isSafeInteger(index)||!Number.isSafeInteger(count)||index<1||index>count||count>100)return;
  if(received!==undefined&&(!Number.isSafeInteger(received)||received<0||received>maxBytes))return;
  if(total!==undefined&&(!Number.isSafeInteger(total)||total<1||total>maxBytes||received===undefined||received>total))return;
  return Object.freeze(data);
}
export async function runBuild(progress){
  const dir=dirname(script);
  const child=spawn(process.platform==='win32'?'node.exe':'node',[script],{
    cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe'],shell:false,
    env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir,NODE_DISABLE_COMPILE_CACHE:'1'}
  });
  return observeBuild(child,progress);
}
export function observeBuild(child,progress){
  return new Promise((resolve,reject)=>{
    let text='',step='启动本地构建';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',s=>{
      const lines=(text+s).split(/\r?\n/);
      // Keep an overlong line invalid across chunks; never parse its tail as a new frame.
      text=lines.pop().slice(0,258);
      for(const line of lines){
        if(line.length>256)continue;
        if(line.startsWith(prefix)){
          const data=parseProgress(line.slice(prefix.length));
          if(data)progress(step,data);
        }else if(line.startsWith('3P: ')&&line.length<=120){
          const msg=line.slice(4);
          // Fixed Chinese labels only. The platform label is the one legitimate slash.
          if(!/\p{Script=Han}/u.test(msg)||!/^(?:x64\/ARM64|[\p{Script=Han}A-Za-z0-9 +.，。；、：（）「」！？…·-])+$/u.test(msg))continue;
          step=msg;progress(step);
        }
      }
    });
    // Never forward stack traces, filesystem paths, URLs or command output to the page.
    child.stderr.resume();
    child.once('error',()=>reject(new Notice('无法启动 Node.js，请安装 Node.js 24+，再重启 Magpie。')));
    child.once('close',code=>code===0?resolve('构建已完成。请完整退出旧版后打开 3P Claude Desktop。'):reject(new Notice(step.endsWith('。')?step:`「${step}」未完成。请检查原版、网络、磁盘和构建环境。`)));
  });
}

// One in-flight task per plugin. The long-running process never holds up
// status requests, cancellation or the manager's serial configuration lock.
export function workers({gatewayPort,build=runBuild,translate=translateMissing,client=gateway(gatewayPort),finished,cachePath,onSaved,run}){
  let current=null,controller,closed=false;
  function start(kind,value){
    if(closed||current?.active)throw new Notice('已有任务正在执行。');
    if(kind==='build'&&value!==true)throw new Notice('请确认本机构建。');
    if(kind==='translate'&&(!value||value.confirm!==true||!['zh-Hans','zh-Hant'].includes(value.locale)||
      ![10,50,200,'all'].includes(value.limit)||!['all','mismatch'].includes(value.scope??'all')||typeof value.model!=='string'||!value.model.trim()||value.model.length>400||
      (value.keys!==undefined&&(!Array.isArray(value.keys)||value.keys.length>200||value.keys.some(key=>typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))))||
      (value.limit==='all'||value.revision!==undefined)&&(typeof value.revision!=='string'||!/^[a-f0-9]{64}$/.test(value.revision))))throw new Notice('请确认模型、语言及翻译范围。');
    // Parse before creating the active job. Older callers omit the option and
    // retain serial execution; only an explicitly confirmed form opts in.
    const concurrency=kind==='translate'?translationConcurrency(value.concurrency):undefined;
    const task=current={kind,active:true,detail:kind==='translate'?'读取本机词表':'准备构建'};
    if(kind==='translate')Object.assign(task,{locale:value.locale,concurrency,saved:0,flagged:0});
    controller=new AbortController();const signal=controller.signal;
    const progress=(msg,data)=>{
      if(!task.active)return;
      task.detail=msg;
      if(kind==='build'&&data)task.progress=data;
    };
    const done=(detail,ok)=>{
      Object.assign(task,{active:false,detail,ok});
      if(!closed)finished(kind,detail,ok).catch(()=>{});
    };
    const saved=(keys,flagged=0)=>{
      task.saved+=keys.length;
      task.flagged+=flagged;
      onSaved?.(keys);
    };
    Promise.resolve().then(()=>kind==='build'?build(progress):translate({client,signal,progress,
      model:value.model,locale:value.locale,limit:value.limit,concurrency,scope:value.scope??'all',keys:value.keys,path:cachePath,revision:value.revision,onSaved:saved,run})).then(msg=>done(msg,true),e=>done(e instanceof Notice?e.message:'任务未完成，请检查本机权限和原版资源。',false));
  }
  async function cancel(){
    if(current?.active&&current.kind==='translate'){
      current.detail='正在停止补译，保留已完成的批次…';
      controller.abort();
      return current.detail;
    }
    return requestTranslationStop(cachePath);
  }
  async function clearLock(allowUnknown=false){
    if(current?.active)throw new Notice('当前补译仍在执行，请使用停止补译。');
    return clearStaleTranslationLock(cachePath,{allowUnknown});
  }
  return {start,cancel,clearLock,models:()=>client.models(),status:()=>current?{...current}:null,close(){closed=true;controller?.abort();}};
}
