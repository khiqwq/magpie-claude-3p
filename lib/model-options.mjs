import {lstat,readFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {magpie3PModels,readAgent} from './agent.mjs';
import {atomic,Notice} from './desktop.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
export const optionsFile=file=>join(dirname(file),'preferences.json');
const levels=['low','medium','high','xhigh','max'];
const key=/^[0-9a-f]{64}$/;
const safeText=t=>typeof t==='string'&&t.length<=64&&!/[\p{Cc}\p{Cf}<>]/u.test(t)&&!/(?:https?:|bearer\s|(?:sk|ghp)[_-][a-z0-9]{8})/i.test(t);
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const validLevel=v=>v===''||levels.includes(v);
const check=v=>{if(!v)throw new Notice('模型偏好格式不正确，已保留原文件。');};
export function defaults(){return {allowExtensions:false,primary:'',defaultEffort:'',overrides:{}};}
export function checkPreferences(data){
  check(plain(data)&&Object.keys(data).every(k=>Object.hasOwn(defaults(),k))&&typeof data.allowExtensions==='boolean'&&
    (data.primary===''||typeof data.primary==='string'&&key.test(data.primary))&&validLevel(data.defaultEffort)&&plain(data.overrides));
  check(Object.keys(data.overrides).length<=200);
  for(const [token,p] of Object.entries(data.overrides)){
    check(key.test(token)&&plain(p)&&Object.keys(p).every(k=>['label','context','effort'].includes(k))&&safeText(p.label)&&['inherit','standard','long','both'].includes(p.context)&&validLevel(p.effort));
  }
  return data;
}
export async function readOptions(file){
  if(!file)throw new Notice('请先在 Magpie 加载 3P Agent。');
  try{
    const path=optionsFile(file);check((await lstat(dirname(file))).isDirectory());
    const stat=await lstat(path);check(stat.isFile()&&stat.nlink===1&&stat.size<=262144);
    const raw=await readFile(path,'utf8');return {raw,data:checkPreferences(JSON.parse(raw))};
  }catch(e){if(e.code==='ENOENT')return {raw:null,data:defaults()};throw new Notice('本机模型偏好无法读取，请检查文件权限或内容。');}
}
export async function writeOptions(file,raw,data){
  checkPreferences(data);
  await atomic(optionsFile(file),JSON.stringify(data),async()=>{
    if((await readOptions(file)).raw!==raw)throw new Notice('偏好已变化，请刷新后重试。');
  });
}
async function inspect(file,profile){
  if(!file)throw new Notice('请先从 Magpie 加载插件并接入 3P Agent。');
  const {value,raw:config}=await readAgent(file),{data,raw}=await readOptions(file);
  // A disconnected Agent can still hold unrelated settings. It is not a broken profile.
  if(!Object.hasOwn(value,'localGateway')&&!Object.hasOwn(value,'catalog'))return {rows:[],value};
  const resolved=magpie3PModels(profile,value,defaults());
  if(resolved===profile)throw new Notice('请在 Magpie 的 3P Claude Desktop 选择模型，并确认原版 3P 使用相同的本机网关。');
  // With no primary override the resolved list preserves catalogue order.
  const rows=value.catalog.map((m,index)=>{
    const model=resolved.inferenceModels[index],long=model.supports1m===true;
    const contextTokens=magpie3PModels.windows.byModel.get(model.name+(long?'[1m]':''))??0;
    const id=hash(m.id),p=data.overrides[id];
    const efforts=levels.filter(v=>m.reasoning&&Array.isArray(m.efforts)&&m.efforts.includes(v));
    return {id,name:m.name||m.id,source:m.id,contextTokens,long,efforts,
      primary:data.primary===id,label:p?.label||'',context:long?p?.context||'inherit':'inherit',
      effort:efforts.includes(p?.effort)?p.effort:'',defaultEffort:data.primary===id&&efforts.includes(data.defaultEffort)?data.defaultEffort:''};
  });
  return {config,data,raw,rows,value,revision:hash(JSON.stringify([config,raw]))};
}
export async function modelOptions(file,profile){
  const {rows,revision,value}=await inspect(file,profile);
  return {rows,revision,preferLong:value.preferLongContext===true};
}
export async function updateModel(file,profile,input){
  const {config,data,raw,rows,value,revision}=await inspect(file,profile);
  const row=rows.find(r=>r.id===input?.id);
  if(!row||revision!==input.revision)throw new Notice('模型目录发生变化，请重新打开模型管理。');
  const {label,context,effort,primary,defaultEffort}=input;
  check(typeof primary==='boolean'&&safeText(label)&&['inherit','standard','long','both'].includes(context)&&
    (row.long||context==='inherit')&&(!effort||row.efforts.includes(effort))&&validLevel(effort)&&validLevel(defaultEffort)&&
    (!defaultEffort||primary&&row.efforts.includes(defaultEffort)));
  if(defaultEffort&&effort&&levels.indexOf(defaultEffort)>levels.indexOf(effort))throw new Notice('默认推理强度不能高于此模型的上限。');
  if(primary||row.primary){data.primary=primary?row.id:'';data.defaultEffort=primary?defaultEffort:'';}
  if(label.trim()||effort||context!=='inherit')data.overrides[row.id]={label:label.trim(),context,effort};
  else delete data.overrides[row.id];
  if(magpie3PModels(profile,value,{...data,allowExtensions:false},hash)===profile)throw new Notice('无法应用模型列表，请检查名称和网关。');
  if((await readAgent(file)).raw!==config)throw new Notice('模型目录刚刚变化，请刷新。');
  await writeOptions(file,raw,data);
}
