import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {lstat} from 'node:fs/promises';

export async function buildVoice(stage){
  const fw=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319');
  const output=join(stage,'Magpie-Voice.exe');
  try{await lstat(output);throw Error('语音组件文件已存在');}catch(e){if(e.code!=='ENOENT')throw e;}
  execFileSync(join(fw,'csc.exe'),['/nologo','/target:exe','/platform:anycpu','/optimize+','/utf8output','/codepage:65001',
    '/r:System.Drawing.dll','/r:System.Windows.Forms.dll','/r:'+join(fw,'WPF','System.Speech.dll'),'/out:'+output,
    fileURLToPath(new URL('Voice.cs',import.meta.url))],{windowsHide:true,stdio:'pipe'});
}

// Only delay a menu that could show voice actions. A missing response falls
// back to the normal menu without voice. Never send a page value to Node as
// a command, or open a stale menu after navigation or another right-click.
export function magpieVoiceGate(params,contents,open,closed){
  try{
    const pending=magpieVoiceGate.pending??=new WeakMap();
    pending.delete(contents);
    const url=contents.getURL(),frame=contents.mainFrame;
    if(!/^app:\/\/localhost(?:[/?#]|$)/.test(url)||!frame||params.frame&&params.frame!==frame||
      params.frameURL&&params.frameURL!==url||params.formControlType==='input-password'||
      !params.isEditable&&!(params.selectionText&&params.editFlags?.canCopy))return false;
    const ticket={};pending.set(contents,ticket);
    let settled=false;
    const finish=enabled=>{
      if(settled)return;settled=true;clearTimeout(timer);
      try{
        if(pending.get(contents)!==ticket||contents.isDestroyed()||contents.mainFrame!==frame||contents.getURL()!==url)return closed();
        pending.delete(contents);
        if(!open(enabled===true))closed();
      }catch{closed();}
    };
    const timer=setTimeout(()=>finish(false),400);
    try{frame.executeJavaScript(`(()=>{try{const v=localStorage.getItem('magpie.3p.voice.menu');return v===null||v==='on'}catch{return false}})()`)
      .then(finish,()=>finish(false));}catch{finish(false);}
    return true;
  }catch{return false;}
}

// Included only in the native context-menu handler. There is no renderer IPC,
// remote transcription service, auto-send, clipboard or global shortcut.
export function magpie3PVoice(electron,params,contents,window){
  const items=[];
  try{
    const mac=process.platform==='darwin';
    const frame=contents.mainFrame, url=contents.getURL();
    const allowed=()=>!contents.isDestroyed()&&window&&!window.isDestroyed()&&contents.mainFrame===frame&&
      /^app:\/\/localhost(?:[/?#]|$)/.test(url)&&contents.getURL()===url&&
      (!params.frame||params.frame===frame)&&(!params.frameURL||params.frameURL===url);
    if(!allowed()||params.formControlType==='input-password'||(!mac&&process.platform!=='win32'))return items;
    const show=message=>{if(allowed())electron.dialog.showMessageBox(window,{type:'info',message,buttons:['知道了']}).catch(()=>{});};
    // The native helper is a separate process. Remember the actual composing
    // element through a WeakRef, not its text. Never paste into a different field.
    const checkEditor=async remember=>{
      const script=remember?
        `(()=>{const e=document.activeElement;if(!e?.closest('[data-testid="chat-input"],[data-testid="code-prompt-input"]')||!e.isContentEditable&&e.tagName!=='TEXTAREA')return false;globalThis[Symbol.for('mp3p.draft')]=new WeakRef(e);return true})()`:
        `(()=>{const k=Symbol.for('mp3p.draft'),e=globalThis[k]?.deref();delete globalThis[k];return !!e&&e===document.activeElement&&e.isConnected&&(e.isContentEditable||e.tagName==='TEXTAREA')})()`;
      try{return await frame.executeJavaScript(script)===true;}catch{return false;}
    };
    const run=async(mode,input='')=>{
      if(!allowed()||magpie3PVoice.active)return;
      if(mode==='dictate'&&!await checkEditor(true)){show('请先点进 Chat 或 Code 输入框，再右键听写。');return;}
      if(!allowed()||magpie3PVoice.active)return;
      const file=require('node:path').join(process.resourcesPath,'..','Magpie-Voice.exe');
      const child=require('node:child_process').execFile(file,[mode],{windowsHide:true,shell:false,timeout:300000,encoding:'utf8',maxBuffer:32768},async(error,output)=>{
        if(magpie3PVoice.active!==child)return;
        magpie3PVoice.active=null;
        try{
          if(!allowed())return;
          if(error){show(mode==='speak'?'朗读未完成，请检查系统语音包。':'听写未完成，请检查系统语音包，或在输入框按 Win + H。');return;}
          if(mode!=='dictate'||!output.trim()||output.length>4000)return;
          // Never redirect to another window, frame or a new session.
          if(!await checkEditor(false)||!allowed()||!window.isFocused()||contents.focusedFrame!==frame){show('输入焦点已变化，没有插入文字。');return;}
          await contents.insertText(output.trim());
        }catch{/* The original window closed. */}
      });
      magpie3PVoice.active=child;
      child.stdin.on('error',()=>{});child.stdin.end(input,'utf8');
      const stop=()=>{if(magpie3PVoice.active===child){magpie3PVoice.active=null;child.kill();}};
      contents.once('destroyed',stop);contents.once('did-start-navigation',stop);
      child.once('close',()=>{contents.removeListener('destroyed',stop);contents.removeListener('did-start-navigation',stop);});
    };
    const selected=typeof params.selectionText==='string'?params.selectionText.trim():'';
    if(params.isEditable&&['none','text-area','input-text'].includes(params.formControlType)){
      if(mac)items.push({label:'系统听写…',click:()=>show('将光标放在输入框，按听写快捷键（通常为麦克风键或连按两次 Fn）。可在「系统设置 → 键盘 → 听写」中开启或更改。')});
      else items.push({label:'本机语音听写…',enabled:!magpie3PVoice.active,click:()=>run('dictate')});
    }
    if(selected&&params.editFlags?.canCopy&&selected.length<=12000){
      items.push(mac?{label:'朗读所选文字',role:'startSpeaking'}:{label:'朗读所选文字',enabled:!magpie3PVoice.active,click:()=>run('speak',selected)});
      if(mac)items.push({label:'停止朗读',role:'stopSpeaking'});
    }
    if(!mac&&magpie3PVoice.active){
      const child=magpie3PVoice.active;
      items.push({label:'停止本机语音',click:()=>{if(magpie3PVoice.active===child){magpie3PVoice.active=null;child.kill();}}});
    }
  }catch{return [];}
  return items;
}
