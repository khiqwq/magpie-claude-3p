// Serve only the packaged UI to menu_browser.py over stdio, with no HTTP server.
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {archiveView,once,sha} from '../lib/edition.mjs';
import {effortMenu} from '../lib/effort-menu.mjs';

const archive=readFileSync(process.argv[2]);
const digest=sha(archive);
if(digest!=='b981fb8307164f2746fe6c01f583daafd56f23fbf7835451f1c9072b6ab92930'){
  throw Error('Expected 19.39161.4 ion-dist.asar, received SHA-256 '+digest);
}
const view=archiveView(archive), files=new Map();
const {code,popup}=effortMenu(view,files);
// Keep the native Code host (including its 25-model threshold and placement
// logic). Substitute only the environment, catalog and saved-state hooks.
let host=files.get(code);
for(const [call,value] of [
  ['VI()?.account','undefined'],['dX()','"code"'],['wO("code")','{}'],
  ['X0(ne)','window.fixture.catalog(ne)'],['tD(e)','window.fixture.state(e)']
]) host=once(host,call,value);
files.set(code,host);
console.log(JSON.stringify({digest,code,popup}));
for await(const path of createInterface({input:process.stdin})){
  if((path!=='index.html'&&!/^assets\/v1\/[\w.-]+\.(js|css|woff2)$/.test(path)) || !view.entries.has(path)){
    console.log('-');
    continue;
  }
  const bytes=path.endsWith('.woff2')?view.entries.get(path).bytes:Buffer.from(files.get(path)??view.read(path));
  console.log(bytes.toString('base64'));
}
