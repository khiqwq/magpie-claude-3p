// Generate only on the end user's computer. The publisher supplies no logo.
import {execFileSync} from 'node:child_process';
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {join,basename} from 'node:path';

// Decode the warm tile and pale star as two ink layers. Preserve edge alpha
// and antialiasing; crop the MSIX's transparent sizing margin, not the mark.
export function reverseIcon({data,width,height},keepOriginal=false){
  if(width!==height||width<16||width>4096)throw Error('不支持的图标尺寸');
  let x0=width,y0=height,x1=0,y1=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(data[(y*width+x)*4+3]>48){
    x0=Math.min(x,x0);x1=Math.max(x,x1);y0=Math.min(y,y0);y1=Math.max(y,y1);
  }
  const size=Math.min(x1-x0+1,y1-y0+1);
  if(size<16||Math.abs(x1-x0-y1+y0)>4)throw Error('图标边界异常');
  const pixels=Buffer.alloc(size*size*4);let tile=0,star=0;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const a=((y+y0)*width+x+x0)*4,b=(y*size+x)*4;
    const mix=Math.min(1,Math.max(0,(data[a+2]-90)/155));
    if(data[a+3]>220){if(mix<.15)tile++;if(mix>.9)star++;}
    const orange=[217+2*y/size,119-15*y/size,86-18*y/size];
    for(let c=0;c<3;c++)pixels[b+c]=keepOriginal?data[a+c]:Math.round(255+(orange[c]-255)*mix);
    pixels[b+3]=data[a+3];
  }
  if(star<size*size*.04||tile<size*size*.35)throw Error('未识别到原版橙白图标');
  return {size,pixels};
}

// Area sampling in premultiplied alpha keeps the 16 px icon legible.
function thumbnail({size,pixels},n,PNG){
  const image=new PNG({width:n,height:n}),scale=size/n;
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const left=x*scale,right=(x+1)*scale,top=y*scale,bottom=(y+1)*scale;
    let r=0,g=0,b=0,a=0;
    for(let j=Math.floor(top);j<Math.min(size,bottom);j++)for(let i=Math.floor(left);i<Math.min(size,right);i++){
      const at=(j*size+i)*4,w=(Math.min(i+1,right)-Math.max(i,left))*(Math.min(j+1,bottom)-Math.max(j,top))*pixels[at+3];
      r+=pixels[at]*w;g+=pixels[at+1]*w;b+=pixels[at+2]*w;a+=w;
    }
    if(a)image.data.set([Math.round(r/a),Math.round(g/a),Math.round(b/a),Math.round(a/(scale*scale))],(y*n+x)*4);
  }
  return PNG.sync.write(image);
}
function ico(render){
  const sizes=[16,20,24,32,40,48,64,128,256],header=Buffer.alloc(6+sizes.length*16),chunks=[];
  header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);let offset=header.length;
  for(const [i,size] of sizes.entries()){
    const p=6+16*i,bytes=render(size);header[p]=header[p+1]=size%256;
    header.writeUInt16LE(1,p+4);header.writeUInt16LE(32,p+6);header.writeUInt32LE(bytes.length,p+8);header.writeUInt32LE(offset,p+12);
    offset+=bytes.length;chunks.push(bytes);
  }
  return Buffer.concat([header,...chunks]);
}
function icns(render){
  const header=Buffer.from('icns0000'),chunks=[header];
  for(const [id,n] of Object.entries({icp4:16,icp5:32,icp6:64,ic07:128,ic08:256,ic09:512,ic10:1024})){
    const bytes=render(n),part=Buffer.from(id+'0000');part.writeUInt32BE(bytes.length+8,4);chunks.push(part,bytes);
  }
  const result=Buffer.concat(chunks);result.writeUInt32BE(result.length,4);return result;
}
export async function createIcon({source,temp,PNG,platform=process.platform}){
  const mac=platform==='darwin';let file;
  if(mac){
    const name=execFileSync('/usr/bin/plutil',['-extract','CFBundleIconFile','raw','-o','-',join(source,'..','Info.plist')],{encoding:'utf8'}).trim();
    if(!name||name!==basename(name)||name.startsWith('.'))throw Error('无效的应用图标名称');
    file=join(temp,'original.png');
    execFileSync('/usr/bin/sips',['-s','format','png',join(source,name.endsWith('.icns')?name:name+'.icns'),'--out',file]);
  }else file=join(source,'..','..','assets','Square310x310Logo.scale-400.png');
  const st=await lstat(file);if(!st.isFile()||st.size>12000000)throw Error('原版图标不可用');
  const raw=await readFile(file);
  if(raw.length<24||raw.readUInt32BE(16)>4096||raw.readUInt32BE(20)>4096)throw Error('图标过大');
  const decoded=PNG.sync.read(raw),reversed=reverseIcon(decoded);
  const render=n=>thumbnail(reversed,n,PNG);
  const output=join(temp,mac?'launcher.icns':'launcher.ico');
  await writeFile(output,mac?icns(render):ico(render),{flag:'wx'});
  return {icon:output,previews:{official:thumbnail(reverseIcon(decoded,true),96,PNG),edition:render(96)}};
}
