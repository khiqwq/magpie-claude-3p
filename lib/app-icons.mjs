import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {atomic} from './desktop.mjs';

// Magpie's Agent sandbox imports a literal; the page service reads the same
// data *without* loading a generated module. Releases always ship empty values.
const project=fileURLToPath(new URL('../',import.meta.url));
const prefix='export const localIcons=';
const asModule=icons=>prefix+JSON.stringify(icons)+';\n';
export const emptyIconModule=asModule({official:'',edition:''});
const dataPrefix='data:image/png;base64,';
const check=value=>{if(!value)throw Error('本地图标数据无效');};
export function iconBytes(value){
  check(typeof value==='string'&&value.startsWith(dataPrefix)&&value.length<=65536);
  const png=Buffer.from(value.slice(dataPrefix.length),'base64');
  check(dataPrefix+png.toString('base64')===value&&png.length>=45&&png.subarray(0,16).toString('hex')==='89504e470d0a1a0a0000000d49484452'&&
    png.readUInt32BE(16)===96&&png.readUInt32BE(20)===96&&png.subarray(-12).toString('hex')==='0000000049454e44ae426082');
  return png;
}
function parse(text){
  const data=JSON.parse(text.slice(prefix.length,-2));
  check(asModule({official:data.official,edition:data.edition})===text);
  if(text!==emptyIconModule){iconBytes(data.official);iconBytes(data.edition);}
  return data;
}
async function moduleText(file){
  const stat=await lstat(file);
  check(stat.isFile()&&stat.nlink===1&&stat.size<140000);
  return (await readFile(file,'utf8')).replaceAll('\r\n','\n');
}
export async function pageIcon(kind,root=project){
  if(!['official','edition'].includes(kind))return null;
  try{
    check((await lstat(join(root,'ui'))).isDirectory());
    const icons=parse(await moduleText(join(root,'ui','local-icons.js')));
    return icons[kind]?iconBytes(icons[kind]):null;
  }catch{return null;}
}
export async function publishIcons({official,edition},root=project){
  const file=join(root,'ui','local-icons.js');
  check((await lstat(join(root,'ui'))).isDirectory());
  const old=await moduleText(file);parse(old);
  const data=asModule({official:dataPrefix+official.toString('base64'),edition:dataPrefix+edition.toString('base64')});
  parse(data);if(data===old)return;
  // Publish only the thumbnails. Let Magpie pick them up at its next natural
  // load instead of forcing a reload of the Agent during a rebuild.
  await atomic(file,data,async()=>check(await moduleText(file)===old));
}
