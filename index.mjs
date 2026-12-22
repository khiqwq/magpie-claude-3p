import { isAbsolute } from 'node:path';
import { manager } from './lib/manager.mjs';
import { listen } from './lib/service.mjs';
import { connectionPath, prepareAgent } from './lib/agent.mjs';
import { native } from './lib/desktop.mjs';
import { translationPath } from './lib/translation.mjs';

let instance;
async function setup(directory,port,options) {
  const {gatewayPort,loginStore,apiStore}=options;
  if(!['win32','darwin'].includes(process.platform) || !directory || !isAbsolute(directory)) throw new Error('请从 Windows 或 macOS 版 Magpie 加载本插件。');
  if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('请在插件选项设置有效的 port。');
  let agentFile;
  try{
    if((await native('--probe')).installed){
      await prepareAgent();agentFile=connectionPath();
    }
  }catch{/* The page still reports installation and profile problems. */}
  const model=await manager({directory,gatewayPort,agentFile,cachePath:translationPath,sessionOptions:{loginStore:loginStore||undefined,apiStore:apiStore||undefined}});
  try {
    const server=await listen(model,port);server.unref?.();
  } catch(e) {
    model.close();
    if(e.code!=='EADDRINUSE') throw e;
    // A host being replaced can briefly own the page. Never send tool calls to a different process.
    const t=setTimeout(()=>{instance=undefined;get(directory,port,options).catch(()=>{});},4500);t.unref?.();
    return null;
  }
  return model;
}
function get(directory,port,options) {return instance??=setup(directory,port,options).catch(e=>{instance=undefined;throw e;});}

// Magpie calls every exported function, so keep the helpers in lib/.
export const Claude3P=async (input,options={})=>{
  const port=Number(options?.port??34786);
  const active=()=>get(input.directory,port,options);
  await active();
  return {tool:{
    desktop_status:{
      description:'只读查看 3P 版本、中文、内置浏览器和电脑操作入口。editionBrowser / editionComputerUse 表示本地版配置，非会话授权；nativeComputerUse 仅指原版配置范围。',
      args:{type:'object',properties:{},additionalProperties:false},
      execute:async()=>{
        const m=await active();if(!m)return '插件端口已占用，请检查 Magpie 的插件端口设置。';
        const {installed,version,active:thirdParty,language,webChinese,browser,nativeComputerUse,running,issue,
          officialRunning,editionRunning,otherEditionRunning,editionReady,editionMatched,editionBrowser,editionComputerUse,traditionalMatched,platform}=await m.status();
        return JSON.stringify({installed,version,thirdParty,language,bundledChineseUI:webChinese,browser,
          nativeComputerUse,editionBrowser,editionComputerUse,running,officialRunning,editionRunning,otherEditionRunning,editionReady,editionMatched,traditionalMatched,platform,issue});
      }
    }
  }};
};
