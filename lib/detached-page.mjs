import {access} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn} from 'node:child_process';

const localHostnames=new Set(['127.0.0.1','localhost','[::1]']);

export function detachedPageUrl(port){
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('插件端口无效。');
  return `http://127.0.0.1:${port}/?detached=1`;
}

function windowsBrowsers(env=process.env){
  const roots=[env.LOCALAPPDATA,env.PROGRAMFILES,env['PROGRAMFILES(X86)']].filter(Boolean);
  const paths=[];
  for(const root of roots){
    paths.push(join(root,'Microsoft','Edge','Application','msedge.exe'));
    paths.push(join(root,'Google','Chrome','Application','chrome.exe'));
  }
  return paths;
}

function macBrowsers(){
  return [
    {command:'/usr/bin/open',args:['-a','Google Chrome','--args']},
    {command:'/usr/bin/open',args:['-a','Microsoft Edge','--args']}
  ];
}

function validateUrl(value){
  let url;
  try{url=new URL(value);}catch{throw new Error('独立窗口地址无效。');}
  if(url.protocol!=='http:'||!localHostnames.has(url.hostname)||url.username||url.password||url.pathname!=='/'||url.searchParams.get('detached')!=='1'){
    throw new Error('独立窗口只能打开本机插件页面。');
  }
  const port=Number(url.port);
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('独立窗口端口无效。');
  return url.href;
}

async function firstExisting(paths,accessFile){
  for(const file of paths){
    try{await accessFile(file);return file;}catch{}
  }
  return null;
}

function start(command,args){
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{detached:true,stdio:'ignore',windowsHide:true});
    let settled=false;
    const fail=e=>{if(!settled){settled=true;reject(e);}};
    child.once('error',fail);
    child.once('spawn',()=>{if(!settled){settled=true;resolve();}});
  });
}

export async function launchDetachedPage(url,{platform=process.platform,env=process.env,accessFile=access,startProcess=start}={}){
  const safeUrl=validateUrl(url);
  if(platform==='win32'){
    const browser=await firstExisting(windowsBrowsers(env),accessFile);
    if(!browser)throw new Error('未找到 Microsoft Edge 或 Google Chrome，无法打开独立窗口。');
    await startProcess(browser,['--window-size=820,900',`--app=${safeUrl}`,'--new-window']);
    return {browser};
  }
  if(platform==='darwin'){
    let lastError;
    for(const candidate of macBrowsers()){
      try{await startProcess(candidate.command,[...candidate.args,safeUrl]);return {browser:candidate.args[1]};}catch(e){lastError=e;}
    }
    throw new Error(lastError?.message||'未找到可用的浏览器，无法打开独立窗口。');
  }
  throw new Error('当前系统不支持独立窗口。');
}
