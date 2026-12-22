import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {userInfo} from 'node:os';
import {fileURLToPath} from 'node:url';
import {atomic,Notice} from './desktop.mjs';

// A single local preference outside both the signed program and the shared
// 3P profile. All published copies resolve it relative to their resources.
export const preferencePath=()=>process.platform==='darwin'?
  join(userInfo().homedir,'Applications','Magpie Claude 3P','.mp-desktop-tools.json'):
  fileURLToPath(new URL('../.mp-desktop-tools.json',import.meta.url));
export async function readTools(path=preferencePath()){
  try{
    const s=await lstat(path);
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>100)throw Error();
    const data=JSON.parse(await readFile(path,'utf8'));
    if(typeof data?.enabled!=='boolean')throw Error();
    return data.enabled;
  }catch(e){if(e.code==='ENOENT')return true;throw new Notice('本地功能开关文件异常，未改动。');}
}
export async function writeTools(value,path=preferencePath()){
  if(typeof value!=='boolean')throw new Notice('无效的功能开关。');
  await readTools(path);await atomic(path,JSON.stringify({enabled:value}));
}
