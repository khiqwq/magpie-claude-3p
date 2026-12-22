import {createHash} from 'node:crypto';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {native,Notice} from './desktop.mjs';
import {resources,sourceAllowed,usableTranslation} from './locale.mjs';
import {loadTranslations,localCatalogs,resolveTranslations} from './translation.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const pageSize=20;
const languages=['zh-Hans','zh-Hant'];
const fields=['official','shell','manual','model','converted','preserved','mismatch','eligible','excluded'];
const validId=/^[a-zA-Z0-9+/]{10}$/;
const missing=item=>item.source==='mismatch'||item.source==='eligible'||item.source==='excluded';

// The plugin never reads an account, an HTTP cache, or a conversation here.
// For Traditional Chinese only, an already verified local edition may supply
// the exact output of OpenCC, which is intentionally a build-only dependency.
async function convertedCatalogs(run,version){
  try{
    const a=await run('--probe');
    if(!a.editionReady||a.version!==version||!/^Claude-3P-\d+\.\d+\.\d+-local-[a-f0-9]{16}$/.test(a.editionFolder)||
       !a.editionFolder.startsWith('Claude-3P-'+version+'-local-')||!(await run('--verify-edition')).ok)return;
    const data=await resources(join(root,a.editionFolder,'resources','ion-dist.asar'),
      ['', 'dynamic/'].flatMap(path=>languages.map(lang=>['i18n/'+path+lang+'.json'])));
    if((await run('--probe')).editionFolder!==a.editionFolder)return;
    const [baseCN,baseTW,dynCN,dynTW]=data.map(t=>JSON.parse(t));
    return {base:[baseCN,baseTW],dynamic:[dynCN,dynTW]};
  }catch{return undefined;}
}

// Cost confirmation is tied to the actual ordered candidate set and direction.
export function queueRevision(locale,rows){
  const hash=createHash('sha256').update(locale+'\0');
  for(const row of rows)hash.update((row.source??'eligible')+'\0'+row.key+'\0');
  return hash.digest('hex');
}

export function indexCatalog({locale,version,main,dynamic,frame,local,built}){
  if(!languages.includes(locale))throw new Notice('请选择简体中文或繁體中文。');
  const rows=[],queue=[],seen=new Set(),counts=Object.fromEntries(fields.map(k=>[k,0]));
  let pendingConversion=0;
  function add(id,text,kind){
    if(typeof text!=='string')throw new Notice('原版词表格式不匹配。');
    const {key,cn,tw,preserve}=resolveTranslations(id,text,kind,local);
    if(seen.has(key))return;seen.add(key);
    const resolved=validId.test(id)&&(locale==='zh-Hans'?cn:tw);
    let translation=resolved?.translation??'',source=resolved?.source;
    // Decide before consulting legacy mismatch flags. The original value is
    // the fallback in both built language catalogs, not a generated translation.
    if(!source&&preserve)source='preserved';
    if(source==='converted'){
      const [simplified,traditional]=built?.[kind]??[];
      if(simplified?.[id]===cn.translation&&usableTranslation(text,traditional?.[id]))translation=traditional[id];
      else pendingConversion++;
    }
    if(!source){
      // Re-check eligibility even for previously marked entries. A cache flag
      // must never put excluded text or a now-resolved label in a paid request.
      const eligible=validId.test(id)&&sourceAllowed(text)&&text.length<=500&&/[A-Za-z]{2}/.test(text)&&
        !/(?:https?:\/\/|\p{Cf}|bearer\s|(?:sk|ghp)[_-][\w-]{8})/iu.test(text);
      source=!eligible?'excluded':local.saved?.issues?.[locale]?.[key]?'mismatch':'eligible';
    }
    if(source==='mismatch'||source==='eligible')queue.push({key,text,source});
    counts[source]++;
    rows.push({key,id,kind,text,source,translation});
  }
  // Frame labels are a subset of main. Same ID + same text is one item;
  // the same ID with different English in a different catalog is not.
  for(const id of Object.keys(frame))if(Object.hasOwn(main,id))add(id,main[id],'base');
  for(const [id,text] of Object.entries(dynamic))if(main[id]!==text)add(id,text,'dynamic');
  for(const [id,text] of Object.entries(main))add(id,text,'base');
  const total=rows.length,untranslated=counts.mismatch+counts.eligible+counts.excluded;
  const summary={version,locale,counts,total,translated:total-untranslated-counts.preserved,missing:untranslated,preserved:counts.preserved,
    mismatch:counts.mismatch,eligible:counts.eligible,official:counts.official,
    other:counts.shell+counts.manual+counts.converted,model:counts.model,pendingConversion,revision:queueRevision(locale,queue)};
  return {rows,summary,queue};
}

export async function readIndex({locale,run=native,cachePath,saved,preview=false}){
  const source=await run('--resources');
  if(!source?.resources||!isAbsolute(source.resources)||!/^\d+\.\d+\.\d+$/.test(source.version))throw new Notice('请检查原版资源。');
  const [texts,local,built]=await Promise.all([
    resources(join(source.resources,'ion-dist.asar'),[['i18n/en-US.json'],['i18n/dynamic/en-US.json'],['i18n/frame-shell/fr-FR.json']]),
    localCatalogs(source.resources,saved??loadTranslations(cachePath)),
    preview&&locale==='zh-Hant'?convertedCatalogs(run,source.version):undefined
  ]);
  const [main,dynamic,frame]=texts.map(t=>JSON.parse(t));
  return indexCatalog({locale,version:source.version,main,dynamic,frame,local,built});
}

export function createTranslationReport({run=native,cachePath,load=readIndex}={}){
  // One in-memory index shared by page turns; never persist search terms.
  let cached;
  async function report({locale,query='',page=1,filter='all'},recent=new Set()){
    if(!languages.includes(locale)||!['all','translated','missing','other','recent',...fields].includes(filter)||
       typeof query!=='string'||query.length>100||!Number.isSafeInteger(page)||page<1)throw new Notice('汉化筛选条件无效。');
    if(!cached||cached.locale!==locale||cached.until<=Date.now()){
      const promise=load({locale,run,cachePath,preview:true});
      cached={locale,until:Date.now()+60000,promise};
      promise.catch(()=>{if(cached?.promise===promise)cached=undefined;});
    }
    const {rows,summary}=await cached.promise;
    const term=query.trim().toLowerCase();
    const matches=rows.filter(row=>{
      if(filter==='recent'){
        if(!recent.has(row.key)||row.source!=='model')return false;
      }else if(filter==='missing'||filter==='translated'){
        if(row.source==='preserved'||missing(row)!==(filter==='missing'))return false;
      }else if(filter==='other'){
        if(!['shell','manual','converted'].includes(row.source))return false;
      }else if(filter!=='all'&&row.source!==filter)return false;
      return !term||[row.id,row.text,row.translation].some(s=>s.toLowerCase().includes(term));
    });
    const matched=matches.length,pages=Math.ceil(matched/pageSize);
    page=Math.min(page,pages||1);
    return {...summary,page,pages,matched,rows:matches.slice((page-1)*pageSize,page*pageSize).map(({key,...row})=>row)};
  }
  report.invalidate=()=>{cached=undefined;};return report;
}
