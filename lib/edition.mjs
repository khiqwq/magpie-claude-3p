// Build-time only. The local 3P web app supplies the picker, switch, and persistence.
// The locale adapter does not modify the preload, account or background tasks.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { buildCatalog } from './locale.mjs';

export const sha=b=>createHash('sha256').update(b).digest('hex');
const blockSize=4*1024*1024;
const stop=reason=>{throw Error('3P 资源不匹配：'+reason);};

export function once(text,match,replacement){
  const start=text.indexOf(match);
  if(start<0 || text.lastIndexOf(match)!==start)stop('匹配位置不是唯一的');
  return text.slice(0,start)+replacement+text.slice(start+match.length);
}

// Preserve the exact key set and the original English ICU string on every miss.
// Desktop uses full IDs for this build; its public and frame catalogs differ in size.
export function fullCatalog(en,zh,extra){
  const {messages,matched,total}=buildCatalog(en,zh,extra);
  const values=Object.fromEntries(Object.entries(en).map(([id,text])=>[id,messages[id]??text]));
  return {values,matched,total};
}
export function translations({read,entries},pair){
  const index=read('index.html'),shell=read('frame-shell.html');
  const shipped=/data-shipped="([A-Za-z0-9,-]+)"/.exec(shell)?.[1];
  const mainMeta=/data-i18n-catalogs="([^"]+)"/.exec(index)?.[1];
  const frameMeta=/data-catalogs="([^"]+)"/.exec(shell)?.[1];
  if(!shipped?.startsWith('en-US,')||!mainMeta||!frameMeta||/zh-Han[st]/.test(shipped+mainMeta+frameMeta))stop('语言索引');
  const langs=JSON.stringify(shipped.split(','));
  const label='"en-US":{name:"English (United States)",localName:"English (United States)"}';
  function moduleWith(needle,accept=()=>true){
    const marker=Buffer.from(needle),hits=[];
    for(const [name,item] of entries){
      if(!/^assets\/v\d+\/[\w.-]+\.js$/.test(name)||!item.bytes.includes(marker))continue;
      if(accept(read(name)))hits.push(name);
    }
    if(hits.length!==1)stop('语言模块不唯一');return hits[0];
  }
  // Several chunks contain the same array. Only the picker checks membership;
  // the locale fallback resolver constructs a Map and must remain untouched.
  const base=moduleWith('='+langs+';function ',text=>{
    const at=text.indexOf('='+langs+';function ');
    const variable=/\bvar ([\w$]+)$/.exec(text.slice(0,at))?.[1];
    const check=/^;function [\w$]+\(([\w$]+)\)\{return ([\w$]+)\.includes\(\1\)\}/.exec(text.slice(at+1+langs.length));
    return !!variable&&variable===check?.[2];
  });
  const names=moduleWith('={'+label+',');
  const en=JSON.parse(read('i18n/en-US.json')),dyn=JSON.parse(read('i18n/dynamic/en-US.json'));
  const frameKeys=Object.keys(JSON.parse(read('i18n/frame-shell/fr-FR.json')));
  if(!frameKeys.length||frameKeys.some(k=>!Object.hasOwn(en,k)))stop('词表结构');
  const primary=pair(en,'base').map(zh=>fullCatalog(en,zh,{}));
  const dynamic=pair(dyn,'dynamic').map(zh=>fullCatalog(dyn,zh,{}));
  for(const [source,cn,tw] of [['Settings','设置','設定'],['Choose your language','选择语言','選擇語言']]){
    if(!Object.keys(en).some(id=>en[id]===source&&primary[0].values[id]===cn&&primary[1].values[id]===tw))stop('关键译文');
  }
  const files=new Map(),locales=['zh-Hans','zh-Hant'];let main=mainMeta,frames=frameMeta;
  for(const [i,lang] of locales.entries()){
    const a=JSON.stringify(primary[i].values,null,2),b=JSON.stringify(dynamic[i].values,null,2);
    const f=JSON.stringify(Object.fromEntries(frameKeys.map(k=>[k,primary[i].values[k]])));
    for(const [path,text] of [['',a],['dynamic/',b],['frame-shell/',f]]){
      const key='i18n/'+path+lang+'.json';if(entries.has(key))stop('原版已有中文资源');files.set(key,text);
    }
    main+=`,${lang}:${sha(a).slice(0,12)}.${sha(b).slice(0,12)}`;frames+=`,${lang}:${sha(f).slice(0,8)}`;
  }
  // Preserve CSP-covered startup scripts and the application's own picker.
  files.set('index.html',once(index,mainMeta,main));
  files.set('frame-shell.html',once(once(shell,`data-shipped="${shipped}"`,`data-shipped="${shipped},${locales}"`),frameMeta,frames));
  files.set(base,once(read(base),'='+langs+';function ','='+JSON.stringify([...shipped.split(','),...locales])+';function '));
  const added='"zh-Hans":{name:"Chinese (Simplified)",localName:"简体中文"},"zh-Hant":{name:"Chinese (Traditional)",localName:"繁體中文"}';
  files.set(names,once(files.get(names)??read(names),'={'+label+',','={'+label+','+added+','));
  return {files,matched:primary[0].matched,total:primary[0].total,dynamic:dynamic[0].matched,traditional:primary[1].matched,traditionalDynamic:dynamic[1].matched};
}

// Electron seals just the unpadded JSON header, not the whole ASAR file.
export function archiveHeaderBytes(buf){
  if(buf.length<16 || buf.readUInt32LE(0)!==4)stop('封包前缀');
  const h=buf.readUInt32LE(4),n=buf.readUInt32LE(12);
  if(n<2||n>16000000||h!==8+Math.ceil(n/4)*4||h!==buf.readUInt32LE(8)+4||8+h>buf.length)stop('封包长度');
  return buf.subarray(16,16+n);
}

export function archiveView(buf,{allowUnpacked=false}={}){
  const header=JSON.parse(archiveHeaderBytes(buf).toString('utf8')),entries=new Map(),start=8+buf.readUInt32LE(4);
  function visit(dir,prefix){
    for(const [key,e] of Object.entries(dir.files)){
      if(!key || /[\\/]|^\.{1,2}$/.test(key))stop('路径');
      if(e.files){visit(e,prefix+key+'/');continue;}
      // Native modules live beside app.asar. Preserve their metadata, never
      // read them from the payload or assign offsets to them when repacking.
      if(e.link||!Number.isSafeInteger(e.size)||e.size<0)stop('文件边界');
      if(allowUnpacked&&e.unpacked===true&&e.offset===undefined)continue;
      const off=Number(e.offset);
      if(!Number.isSafeInteger(off)||off<0||off+e.size>buf.length-start||e.unpacked)stop('文件边界');
      entries.set(prefix+key,{e,bytes:buf.subarray(start+off,start+off+e.size)});
    }
  }
  visit(header,'');
  function read(name){
    const item=entries.get(name);
    if(!item || sha(item.bytes)!==item.e.integrity?.hash)stop(name);
    return item.bytes.toString('utf8');
  }
  return {header,entries,read};
}

export function integrity(bytes){
  const hash=sha(bytes),blocks=[];
  for(let i=0;i<bytes.length;i+=blockSize)blocks.push(sha(bytes.subarray(i,i+blockSize)));
  return {algorithm:'SHA256',hash,blockSize,blocks};
}

// Write a new Electron archive, never edit an installed file in place. All
// unmodified entries (including any gated content) retain their original bytes.
export async function emitArchive(view,files,out){
  const {header,entries}=view;
  for(const [name,text] of files){
    const bytes=Buffer.from(text),parts=name.split('/'),leaf=parts.pop();let parent=header;
    for(const p of parts){if(!Object.hasOwn(parent.files,p)||!parent.files[p]?.files)stop('语言文件目录');parent=parent.files[p];}
    if(!entries.has(name) && !/^i18n\/(dynamic\/|frame-shell\/)?zh-Han[st]\.json$/.test(name))stop('语言文件名');
    const e={size:bytes.length,offset:'0',integrity:integrity(bytes)};
    parent.files[leaf]=e;entries.set(name,{e,bytes});
  }
  let offset=0;
  for(const {e,bytes} of entries.values()){e.offset=String(offset);offset+=bytes.length;}
  const text=Buffer.from(JSON.stringify(header)),h=8+Math.ceil(text.length/4)*4,prefix=Buffer.alloc(8+h);
  prefix.writeUInt32LE(4,0);prefix.writeUInt32LE(h,4);prefix.writeUInt32LE(h-4,8);prefix.writeUInt32LE(text.length,12);text.copy(prefix,16);
  const fd=await open(out,'wx',0o600);
  try {
    await fd.writeFile(prefix);
    let batch=[],length=0;
    for(const {bytes} of entries.values()){
      batch.push(bytes);length+=bytes.length;
      if(length>=blockSize){await fd.writeFile(Buffer.concat(batch));batch=[];length=0;}
    }
    if(length)await fd.writeFile(Buffer.concat(batch));
    await fd.sync();if((await fd.stat()).size!==prefix.length+offset)stop('写入长度');
  } finally {await fd.close();}
  return sha(text);
}
