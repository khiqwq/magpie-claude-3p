import { createServer } from 'node:http';
import { timingSafeEqual, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { displayError } from './manager.mjs';
import { Notice } from './desktop.mjs';
import {pageIcon} from './app-icons.mjs';
import {detachedPageUrl,launchDetachedPage} from './detached-page.mjs';

const files = new Map([
  ['/',['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/manage.js',['manage.js','text/javascript']], ['/translation.js',['translation.js','text/javascript']],
  ['/style.css',['style.css','text/css']], ['/icon.svg',['icon.svg','image/svg+xml']]
]);
function json(res,status,value) {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));}
export const serviceName='magpie-claude-3p';
export async function listen(model,port,{openDetached=launchDetachedPage,now=Date.now}={}) {
  const token=randomBytes(32).toString('hex');
  const detached={state:'embedded',openedAt:0,lastSeen:0};
  const staleAfter=15000;
  function detachedState(){
    if(detached.state!=='embedded'&&now()-detached.lastSeen>staleAfter&&now()-detached.openedAt>staleAfter){
      detached.state='embedded';detached.openedAt=detached.lastSeen=0;
    }
    return detached.state;
  }
  async function status(){return {...await model.status(),detached:detachedState()};}
  async function detachedAction(name,value,self){
    const current=detachedState();
    if(name==='detach'){
      if(value!==true)throw new Notice('独立窗口请求无效。');
      if(current!=='embedded')return status();
      const health=await fetch(self+'/health',{signal:AbortSignal.timeout(1000)}).catch(()=>null);
      if(!health?.ok)throw new Notice('本机页面服务尚未就绪，请稍后重试。');
      detached.state='launching';detached.openedAt=now();detached.lastSeen=now();
      try{await openDetached(detachedPageUrl(server.address().port));}
      catch(e){detached.state='embedded';detached.openedAt=detached.lastSeen=0;throw new Notice(e?.message||'无法打开独立窗口。');}
      return status();
    }
    if(name==='detachedReady'){
      if(current==='launching'||current==='ready'){
        detached.state='ready';detached.lastSeen=now();
      }
      return status();
    }
    if(name==='detachedHeartbeat'){
      if(current==='ready')detached.lastSeen=now();
      return status();
    }
    if(name==='detachedClosed'){
      detached.state='embedded';detached.openedAt=detached.lastSeen=0;
      return status();
    }
    return null;
  }
  const server=createServer(async(req,res)=>{
    const address=`127.0.0.1:${server.address()?.port}`;
    const host=req.headers.host, origin=req.headers.origin, self=`http://${address}`;
    res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    try {
      if(host!==address && host!==`localhost:${server.address()?.port}`) return json(res,403,{});
      const path=req.url.split('?')[0];
      if(path==='/health') return json(res,200,{service:serviceName});
      if(path.startsWith('/api/')) {
        if(origin && !['null',self,`http://localhost:${server.address().port}`].includes(origin))return json(res,403,{});
        if(origin) {res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');}
        if(req.method==='OPTIONS') {
          res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'X-3P-Page, Content-Type'});return res.end();
        }
        const supplied=Buffer.from(req.headers['x-3p-page']||'');
        if(supplied.length!==token.length || !timingSafeEqual(supplied,Buffer.from(token))) return json(res,403,{error:'页面已过期，请重新打开。'});
        if(path==='/api/status' && req.method==='GET')return json(res,200,await status());
        if(path==='/api/models' && req.method==='GET')return json(res,200,await model.models());
        const section=/^\/api\/(versions|backups|diagnostics|extensions)$/.exec(path)?.[1];
        if(section&&req.method==='GET')return json(res,200,await model.inspect(section));
        if(!['/api/action','/api/prepare','/api/translations'].includes(path)||req.method!=='POST'||req.headers['content-type']!=='application/json')return json(res,400,{});
        const parts=[];let size=0;
        for await(const part of req){size+=part.length;if(size>4096)return json(res,413,{});parts.push(part);}
        let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));}catch{return json(res,400,{});}
        if(path==='/api/translations'){
          // Read-only local search. Never put a search term in a URL or action history.
          if(!body||Array.isArray(body)||Object.keys(body).some(k=>!['locale','filter','query','page'].includes(k))||
            !['zh-Hans','zh-Hant'].includes(body.locale)||body.filter!==undefined&&!['all','translated','missing','other','official','shell','manual','model','converted','preserved','mismatch','eligible','excluded','recent'].includes(body.filter)||
            (body.page!==undefined&&(!Number.isSafeInteger(body.page)||body.page<1||body.page>100000))||
            (body.query!==undefined&&(typeof body.query!=='string'||body.query.length>100||/\p{Cc}/u.test(body.query))))return json(res,400,{});
          return json(res,200,await model.translations(body));
        }
        if(!body||typeof body.name!=='string'||Object.keys(body).some(k=>!['name','value'].includes(k)))return json(res,400,{});
        if(path==='/api/prepare'){
          if(typeof body.value!=='string'||body.value.length>100)return json(res,400,{});
          return json(res,200,await model.prepare(body.name,body.value));
        }
        if(path==='/api/action'&&['detach','detachedReady','detachedHeartbeat','detachedClosed'].includes(body.name)){
          if(body.name==='detach'?body.value!==true:body.value!==undefined)return json(res,400,{});
          return json(res,200,await detachedAction(body.name,body.value,self));
        }
        const allowed=body.name==='translate'?['model','locale','limit','scope','keys','concurrency','confirm','revision']:null;
        if(allowed?(!body.value||typeof body.value!=='object'||Array.isArray(body.value)||Object.keys(body.value).some(k=>!allowed.includes(k))):
          !['undefined','boolean','string'].includes(typeof body.value))return json(res,400,{});
        return json(res,200,{...await model.action(body.name,body.value),detached:detachedState()});
      }
      const image=/^\/(official|edition)-icon\.png$/.exec(path);
      if(image&&req.method==='GET'){
        const png=await pageIcon(image[1]);
        res.writeHead(200,{'Content-Type':png?'image/png':'image/svg+xml','Content-Security-Policy':"default-src 'none'; sandbox"});
        return res.end(png??await readFile(new URL('../ui/'+(image[1]==='edition'?'icon.svg':'desktop.svg'),import.meta.url)));
      }
      if(!files.has(path)||req.method!=='GET')return json(res,404,{});
      const [file,mime]=files.get(path);
      let body=await readFile(new URL('../ui/'+file,import.meta.url),'utf8');
      if(path==='/') body=body.replace('__PAGE_KEY__',token);
      const sources=`'self' ${self} http://localhost:${server.address().port}`;
      res.writeHead(200,{'Content-Type':mime+'; charset=utf-8', 'Content-Security-Policy':`default-src 'none'; script-src ${sources}; style-src ${sources}; img-src ${sources}; connect-src ${sources}; base-uri 'none'; form-action 'none'; object-src 'none'`});res.end(body);
    } catch(e){json(res,e instanceof Notice?409:500,{error:displayError(e)});}
  });
  server.requestTimeout=12000;server.headersTimeout=10000;
  server.once('close',model.close);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return server;
}
