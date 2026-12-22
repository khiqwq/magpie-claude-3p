import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {archiveView,emitArchive,sha,translations} from './edition.mjs';
import {localCatalogs,resolveTranslations} from './translation.mjs';
export {localCatalogs,shellCatalog} from './translation.mjs';
import {voiceSettings} from './voice-settings.mjs';
import {composerSlots} from './composer-voice.mjs';
import {effortMenu} from './effort-menu.mjs';
import {statsCard} from './stats-card.mjs';

export function languagePair(english,kind,local,convert){
  const simplified={},traditional={};
  for(const [id,source] of Object.entries(english)){
    const {cn,tw}=resolveTranslations(id,source,kind,local,convert);
    if(cn)simplified[id]=cn.translation;
    if(tw)traditional[id]=tw.translation;
  }
  return [simplified,traditional];
}

export async function buildWeb({source,output,convert,step=()=>{}}){
  const bytes=await readFile(join(source,'ion-dist.asar'));
  const view=archiveView(bytes),local=await localCatalogs(source);
  const panels=[...view.entries].filter(([path,item])=>path.endsWith('.js')&&item.bytes.includes('"chicago_windows"')&&item.bytes.includes('"chicago"')&&item.bytes.includes('"computerUseRollout"'));
  assert.equal(panels.length,1,'无法唯一识别电脑操作设置面板');
  view.read(panels[0][0]);
  const pair=(en,kind)=>languagePair(en,kind,local,convert);
  const {files,...stats}=translations(view,pair);
  step('适配本机语音设置和输入栏','新版语音设置或输入栏结构不匹配，未替换已有版本。');
  voiceSettings(view,files);
  if(process.platform==='win32')composerSlots(view,files);
  step('核对 Code 原生模型菜单','新版 Code 模型菜单结构不匹配，未替换已有版本。');
  effortMenu(view,files);
  step('适配新建本机 Code 会话的用量概览','新版 Code 欢迎页或统计接口不匹配，未替换已有版本。');
  statsCard(view,files);
  step('写入并校验界面资源','界面资源写入或校验失败，未替换已有版本。');
  const originalCount=view.entries.size;
  const out=join(output,'ion-dist.asar'),hash=await emitArchive(view,files,out);
  const built=await readFile(out),result=archiveView(built);
  assert.equal(sha(built.subarray(16,16+built.readUInt32LE(12))),hash);
  assert.equal(result.entries.size,originalCount+6);
  for(const [name,text] of files)assert(result.read(name)===text,'译文写入失败：'+name);
  for(const [name,item] of view.entries)assert(result.entries.get(name).bytes.equals(item.bytes),'资源校验失败：'+name);
  return {...stats,hash};
}
