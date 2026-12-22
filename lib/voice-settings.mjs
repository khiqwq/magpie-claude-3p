import assert from 'node:assert/strict';
import {once} from './edition.mjs';

// Shared by the actual settings row and the settings search index. These are
// local strings, not replacements for the product's hosted voice mode.
export function magpieVoiceWords(locale){
  const lang=locale||document.documentElement.lang;
  const mac=typeof navigator!=='undefined'&&/^Mac/.test(navigator.platform);
  if(/^zh/i.test(lang))return /Hant|TW|HK|MO/i.test(lang)?{
    title:'本機語音',
    body:mac?'使用系統聽寫快速鍵，或選取文字後按右鍵朗讀。':'在 Chat 或 Code 的傳送鍵旁按一下麥克風，用 Windows 預設輸入裝置在本機聽寫。再按一下插入草稿，不會自動傳送。按 Esc 或移開焦點可取消。選取文字後可按右鍵朗讀。',
    blocked:'目前的設定或裝置原則不允許使用本機語音。',
    error:'無法儲存語音偏好，請檢查本機儲存空間。'
  }:{
    title:'本机语音',
    body:mac?'使用系统听写快捷键，或选中文字后右键朗读。':'点击 Chat 或 Code 发送键旁的麦克风，使用 Windows 默认输入设备在本机听写。再点一次插入草稿，不会自动发送。按 Esc 或移开焦点可取消。选中文字后可右键朗读。',
    blocked:'当前配置或设备策略不允许使用本机语音。',
    error:'无法保存语音偏好，请检查本机存储空间。'
  };
  return {title:'Local voice',body:mac?'Use system dictation or right-click selected text to read aloud.':'Click the microphone next to Send in Chat or Code to dictate locally with the default Windows input. Click again to insert without sending. Press Esc or leave the field to cancel. Right-click selected text to read aloud.',
    blocked:'Local voice is unavailable under the current profile or device policy.',error:'Could not save your local voice preference. Check local storage.'};
}
export function magpieVoiceIndex(intl,desktop){
  return desktop?[{section:'desktop',id:'magpie-local-voice',label:magpieVoiceWords(intl.locale).title,
    searchPhrases:['语音','語音','听写','聽寫','语音输入','語音輸入','朗读','朗讀','麦克风','麥克風','voice','dictation','dictate','read aloud','speech','microphone']}]:[];
}

// The switch is scoped to the local renderer origin. Its notification carries
// no command, never starts the microphone, and does not sync account settings.
export function magpieVoiceRow(jsx,Row,Switch,useState,useIntl,useFlag,useEffect){
  const words=magpieVoiceWords(useIntl().locale);
  const available=useFlag('magpie_3p_local_voice');
  const key='magpie.3p.voice.menu';
  function read(){
    try{const value=localStorage.getItem(key);return value===null||value==='on';}catch{return null;}
  }
  const [enabled,setEnabled]=useState(read),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const update=e=>{if(e.key===key||e.key===null){setEnabled(read());setFailed(false);}};
    window.addEventListener('storage',update);
    return ()=>window.removeEventListener('storage',update);
  },[]);
  const change=on=>{
    if(!available||typeof on!=='boolean'||enabled===null)return;
    try{
      localStorage.setItem(key,on?'on':'off');
      if(read()!==on)throw Error();
      setEnabled(on);setFailed(false);
      if(typeof window!=='undefined')window.dispatchEvent(new Event('mp:voice-pref'));
    }catch{setFailed(true);}
  };
  return jsx(Row,{label:words.title,description:!available?words.blocked:failed||enabled===null?words.error:words.body,
    control:ids=>jsx(Switch,{'aria-labelledby':ids.labelId,'aria-describedby':ids.descriptionId,
      checked:available&&enabled===true,disabled:!available||enabled===null,onCheckedChange:change})});
}

function match(text,pattern){
  const hits=[...text.matchAll(pattern)];
  assert.equal(hits.length,1,'无法唯一匹配语音设置接口');return hits[0];
}
function moduleFor(view,needles){
  const hits=[];
  for(const [name,item] of view.entries)if(/^assets\/v\d+\/[\w.-]+\.js$/.test(name)&&needles.every(k=>item.bytes.includes(k)))hits.push(name);
  assert.equal(hits.length,1,'无法唯一定位语音设置模块');return hits[0];
}
export function voiceSettings(view,files){
  const panel=moduleFor(view,['id:"general-desktop"','"Desktop app version"','quickEntryDictation']);
  const search=moduleFor(view,[' as SearchIndexSource}','"Desktop app version"','searchPhrases:']);
  assert.notEqual(panel,search);
  const source=files.get(panel)??view.read(panel),index=files.get(search)??view.read(search);
  assert(!source.includes('magpieVoiceRow')&&!index.includes('magpieVoiceIndex'),'不支持重复添加语音设置');
  // Bind the renderer's own controls via their call sites rather than chunk
  // numbers or a copy of React. Keep existing settings rows and memo slots.
  const [start,version]=match(source,/id:"general-desktop",title:[\w$]+,children:[\w$]+\(([\w$]+),/g);
  const jsx=match(source,new RegExp(`\\b${version.replaceAll('$','\\$')}=([\\w$]+)\\([\\w$]+,\\{\\}\\),[\\w$]+=\\1\\(`,'g'))[1];
  const row=match(source,/\b[\w$]+\(([\w$]+),\{label:[\w$]+,control:[\w$]+\("span","text-body text-primary tabular-nums",[\w$]+\)\}\)/g)[1];
  const switches=new Set([...source.matchAll(/\b[\w$]+\(([\w$]+),\{"aria-labelledby":([\w$]+)\.labelId,(?:"aria-describedby":\2\.descriptionId,)?(?:ref:[\w$]+,)?checked:[\w$]+,onCheckedChange:[\w$]+\}\)/g)].map(m=>m[1]));
  assert.equal(switches.size,1,'无法识别桌面设置开关');
  // The desktop panel now derives its platform branch from Darwin instead of
  // Windows. The state pair, intl hook and platform object must still agree.
  const [,state,intl]=match(source,/\{0:[\w$]+,1:[\w$]+\}=([\w$]+)\([\w$]+\?null:[\w$]+\),\{0:[\w$]+,1:[\w$]+\}=\1\(\),[\w$]+=([\w$]+)\(\),([\w$]+)=[\w$]+\(\),[\w$]+=\3\?\.platform==="(?:win32|darwin)"/g);
  const flag=match(source,/([\w$]+)\("cowork_chrome_automode_default_main"\)/g)[1];
  const effect=match(source,/import\{([^{}]*)\}from"\.\/vendor-frame-[\w-]+\.js"/g)[1].split(',').find(x=>x==='__'||x.startsWith('__ as '))?.split(' ').at(-1);
  assert(effect,'缺少设置更新接口');
  const defs=[magpieVoiceWords,magpieVoiceRow].map(fn=>fn.toString()).join('\n');
  const render=`function MagpieVoiceSetting(){return magpieVoiceRow(${jsx},${row},${[...switches][0]},${state},${intl},${flag},${effect})}`;
  const legacy=[...index.matchAll(/function [\w$]+\(\{intl:([\w$]+),\.\.\.([\w$]+)\}\)\{let ([\w$]+)=\[\](?=,[\w$]+=[\w$]+=>[\w$]+\.formatMessage\()/g)];
  const mapped=[...index.matchAll(/function [\w$]+\(([\w$]+),([\w$]+)\)\{let\{listed:([\w$]+),features:[\w$]+,trimmed:[\w$]+,notificationRows:[\w$]+\}=\2,[\w$]+=[\w$]+=>[^;{}]+\(\{id:[\w$]+,intl:\1\}\)\.trim\(\):\1\.formatMessage\([\w$]+\),([\w$]+)=new Map,/g)];
  assert.equal(legacy.length+mapped.length,1,'无法唯一识别设置搜索表');
  let patched;
  if(legacy.length){
    const [head,locale,options,rows]=legacy[0];
    assert(index.includes('desktopOnly&&!'+options+'.isClaudeApp')&&index.includes(rows+'.push({section:'),'无法识别设置搜索表');
    patched=once(index,head,head.slice(0,-2)+`magpieVoiceIndex(${locale},${options}.isClaudeApp)`);
  }else{
    // The new index maps only listed sections. Respect the same desktop gate
    // and add a local entry after the host finishes deduplicating its rows.
    const [,locale,options,listed,rows]=mapped[0];
    const result=`return[...${rows}.values(),`;
    assert(index.includes(`!${listed}.has(`)&&/listed:new Set\([\w$]+\.flatMap\([\w$]+\)\),raven:[\w$]+,hybrid:[\w$]+,desktop:[\w$]+,local:[\w$]+,features:/.test(index),'无法识别桌面搜索范围');
    patched=once(index,result,result+`...magpieVoiceIndex(${locale},${options}.desktop&&${listed}.has("desktop")),`);
  }
  files.set(panel,once(source,start,start+`${jsx}(MagpieVoiceSetting,{}),`)+`\n${defs}\n${render}\n`);
  files.set(search,patched+`\n${magpieVoiceWords.toString()}\n${magpieVoiceIndex.toString()}\n`);
  return {panel,search};
}
