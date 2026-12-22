import { createHash } from 'node:crypto';
import { open, readFile, writeFile, lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Notice, native } from './desktop.mjs';

const here=dirname(fileURLToPath(import.meta.url));
export const target='19.9903.1';
const runtime='assets/v1/shared-1-BGr9x_so.js';
const runtimeHash='d9cd3e5675dfa502c6a3affd343672ba5e423b56555371499bc636d4c850616a';
const englishHash='b990b8bbbd8caf1f04c9a3b82cd7155d0d4071e8ec9de438a161414777b048f4';
const indexHash='e2807005d7e2bcb8eb2c7a043ddd41a444ba1c483005bea73b6bc9ec2d81b988';
const cachedHash='4b12526cc592dc11befb6dad96d498bff6b6f07287f54c00c589626fd13d799e';
const cacheFile='a679f92a45c70b124cc2f7fc5d49313f58a8375449b38db92045c53df0cc1495.json';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const mismatch=()=>new Notice('本机界面版本或资源校验不匹配，未生成中文文件。');

// Only read the named data files. Keep both printed paths and profile data out of the UI/API.
async function readExact(fd,offset,len) {
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(len)||len<1||len>16000000)throw mismatch();
  const data=Buffer.alloc(len);let pos=0;
  while(pos<len){const {bytesRead}=await fd.read(data,pos,len-pos,offset+pos);if(!bytesRead)throw mismatch();pos+=bytesRead;}
  return data;
}
export async function resources(path,entries) {
  const fd=await open(path,'r');
  try {
    const prefix=await readExact(fd,0,16), headerLength=prefix.readUInt32LE(4), size=prefix.readUInt32LE(12);
    if(prefix.readUInt32LE(0)!==4 || headerLength<size+8 || headerLength>size+11)throw mismatch();
    const header=JSON.parse((await readExact(fd,16,size)).toString('utf8'));
    const files=[];
    for(const [name,expected] of entries){
      let e=header;
      for(const k of name.split('/')) e=e?.files?.[k];
      if(!e || !/^\d+$/.test(e.offset) || e.unpacked || e.link || !Number.isSafeInteger(e.size))throw mismatch();
      const bytes=await readExact(fd,8+headerLength+Number(e.offset),e.size);
      const hash=digest(bytes);
      if(e.integrity?.hash!==hash || (expected&&expected!==hash))throw mismatch();
      files.push(bytes.toString('utf8'));
    }
    return files;
  } finally { await fd.close(); }
}

export function nativeStatus(schema,active,managed) {
  // Policy metadata is not an entitlement. Even if 3P is added later, do not
  // report that a tool works until the current Code session offers it.
  if(!active || managed) return 'unknown';
  const keys=Array.from(schema.matchAll(/flatKey:\s*"computerUseEnabled"\s*,\s*support:\s*\{\s*enabled:\s*\{\s*scopes:\s*\[([^\]]*)\]/g));
  return keys.length===1 && keys[0][1].trim()==='"1p"' ? 'first-party-only' : 'unknown';
}
let descriptor;
export async function capability(sys){
  if(!sys.installed || !sys.active || sys.managed)return 'unknown';
  if(descriptor?.version===sys.version)return descriptor.result;
  try {
    const source=await native('--resources');
    if(source.version!==sys.version)return 'unknown';
    const [schema]=await resources(join(source.resources,'app.asar'),[['.vite/build/managedConfigSchemas.js']]);
    const result=nativeStatus(schema,sys.active,sys.managed);
    descriptor={version:source.version,result};return result;
  } catch {return 'unknown';}
}

function plain(v) {return typeof v==='string' && v.length>0 && v.length<=3000 && !/[<>\p{Cc}‪-‮⁦-⁩]/u.test(v);}
// Only use literal messages or simple ICU parameters. Complex plurals, markup,
// unsupported metadata and ambiguous shorthand keys stay in the original language.
function slots(v){
  const pattern=/\{[\w.]+\}/g;
  if(/[{}]/.test(v.replace(pattern,'')))return null;
  return (v.match(pattern)||[]).sort().join('|');
}
export function sourceAllowed(text){return plain(text)&&slots(text)!==null;}
export function usableTranslation(source,value){
  return sourceAllowed(source)&&plain(value)&&/[㐀-鿿]/.test(value)&&source!==value&&slots(value)===slots(source);
}
export function buildCatalog(en,zh,extra){
  const messages=Object.create(null),prefixes=new Map(),stats={total:Object.keys(en).length,cached:0,manual:0,aliases:0};
  for(const k of Object.keys(en)){
    if(!/^[A-Za-z0-9+/]{10}$/.test(k))continue;
    const prefix=k.slice(0,6);prefixes.set(prefix,prefixes.has(prefix)?null:k);
    const source=en[k];if(!plain(source))continue;
    const fixed=Object.hasOwn(extra,source), value=fixed?extra[source]:zh[k];
    if(!usableTranslation(source,value))continue;
    messages[k]=value;stats[fixed?'manual':'cached']++;
  }
  for(const [short,full] of prefixes)if(full&&messages[full]&&!Object.hasOwn(en,short)){
    messages[short]=messages[full];stats.aliases++;
  }
  return {messages, ...stats,matched:stats.manual+stats.cached};
}
export async function cache(kind='base'){
  const dynamic=kind==='dynamic';
  const file=dynamic?'d63d052b24166fddb72f4d6fbcc613b7cf3c386a6baa25b42fb4496c9e05f02e.json':cacheFile;
  const expected=dynamic?'90e305b5ffa931f6ac5d8c2401c661d81927b43c4c9cd8260893f19169c326ce':cachedHash;
  if(!process.env.LOCALAPPDATA)return {};
  const path=join(process.env.LOCALAPPDATA,'claude-desktop-3p-zh','catalogs','zh-Hans',dynamic?'dynamic':'base',file);
  try {
    const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.size>5000000)return {};
    const bytes=await readFile(path);if(digest(bytes)!==expected)return {};
    return JSON.parse(bytes.toString('utf8'));
  }catch{return {};}
}
export async function prepareCatalog(){
  const source=await native('--resources');
  if(source.version!==target)throw mismatch();
  const [english]=await resources(join(source.resources,'ion-dist.asar'),[
    ['i18n/en-US.json',englishHash],[runtime,runtimeHash],['index.html',indexHash]
  ]);
  const extra=JSON.parse(await readFile(join(here,'zh-CN.json'),'utf8'));
  const pack=buildCatalog(JSON.parse(english),await cache(),extra);
  if(pack.messages.jqhhMImrPt!=='设置'||pack.messages.qapewxNreP!=='选择语言') throw mismatch();
  return pack;
}
async function saveNew(path,body){
  try{await writeFile(path,body,{flag:'wx',mode:0o600});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    const stat=await lstat(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==Buffer.byteLength(body)||digest(await readFile(path))!==digest(body))throw new Notice('同名语言文件已变更。请移走旧文件后再生成。');
  }
}
export async function exportCatalog(dir=dirname(here)){
  const {messages,...stats}=await prepareCatalog();
  const json=JSON.stringify(messages),sha=digest(json);
  const js=await readFile(join(here,'code-zh.js'),'utf8');
  const stem='Code-zh-Hans-'+target+'-'+digest(sha+js).slice(0,10);
  if(!js.includes('export async function codeChinese(pack)'))throw mismatch();
  // Keep code separate from translation data; the selected JSON is never executed.
  const snippet=js.replace('export async function codeChinese(pack)','async function codeChinese(pack)')+`
;(async () => {
  if (location.protocol !== 'app:' || location.host !== 'localhost' || window !== window.top) throw Error('请在本机 3P 主窗口中使用。');
  if (globalThis[Symbol.for('magpie.code.public-labels.1')]) return codeChinese();
  const file = await new Promise(resolve => {
    const picker = document.createElement('input');
    picker.type='file'; picker.accept='.json';
    picker.onchange=()=>resolve(picker.files[0]); picker.oncancel=()=>resolve(null); picker.click();
  });
  if (!file) return '已取消';
  if (file.size!==${Buffer.byteLength(json)}) throw Error('请选择 ${stem}.json');
  const bytes = await file.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  if (digest !== '${sha}') throw Error('语言文件校验失败。');
  return codeChinese(JSON.parse(new TextDecoder().decode(bytes)));
})().then(console.info,console.error);
`;
  await saveNew(join(dir,stem+'.json'),json);
  await saveNew(join(dir,stem+'.js'),snippet);
  return {...stats,stem};
}
