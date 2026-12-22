// Public distribution is opt-in, never a recursive copy of the workspace.
import {readFile,mkdtemp,mkdir,lstat,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,dirname,isAbsolute,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {emptyIconModule} from '../lib/app-icons.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const files=[
  'LICENSE','NOTICE.md','README.md','README.en.md','CHANGELOG.md','CONTRIBUTING.md',
  'docs/guide.md','docs/troubleshooting.md',
  '.gitignore','.gitattributes','package.json','index.mjs','claude-3p.agent.js','build.mjs','build.cmd','build-edition.mjs','build-edition.ps1','edition-deps.lock.json',
  ...['Chinese.cs','Desktop.cs','Edition.cs','code-zh.js','desktop-tools.mjs','desktop.mjs','edition.mjs','locale.mjs','manager.mjs','service.mjs','zh-CN.json','mac.mjs','windows.mjs','icon.mjs','web-build.mjs','translation.mjs','jobs.mjs','preferences.mjs','agent.mjs','session-control.mjs','sessions.mjs','runtime.mjs','voice.mjs','voice-settings.mjs','Voice.cs','maintenance.mjs','versions.mjs','backup.mjs','extensions.mjs','model-options.mjs','diagnostics.mjs'].map(f=>'lib/'+f),
  'lib/detached-page.mjs','lib/context-window.mjs','test/context-window.test.mjs','test/context-engine.mjs','test/context-desktop.mjs',
  'lib/app-icons.mjs','lib/composer-voice.mjs','lib/effort-menu.mjs','lib/stats-card.mjs','test/stats-card.test.mjs','lib/window-capture.mjs','test/window-capture.test.mjs',
  ...['index.html','launch.html','style.css','app.js','manage.js','launch.js','icon.svg','desktop.svg','local-icons.js'].map(f=>'ui/'+f),
  ...['maintenance.test.mjs','preferences.test.mjs','versions.test.mjs','backup.test.mjs','agent.test.mjs','sessions.test.mjs','runtime.test.mjs','voice.test.mjs','desktop-fixture.mjs','desktop-tools.test.mjs','edition.test.mjs','locale.test.mjs','plugin.test.mjs','mac.test.mjs','build.test.mjs','edition_browser.py'].map(f=>'test/'+f),
  'test/composer.test.mjs','test/portability.test.mjs','test/menu_browser.mjs','test/menu_browser.py','test/welcome_browser.py',
  'lib/translation-report.mjs','ui/translation.js','test/translation-report.test.mjs','scripts/source-release.mjs'
];
// Optional parent lets maintainers stage on a separate volume. Never merge
// into a checkout, or append a build to an earlier release directory.
const parent=process.argv[2]??root;
assert(process.argv.length<=3&&isAbsolute(parent)&&(await lstat(parent)).isDirectory(),
  'Use an existing absolute directory for release output');
const dir=await mkdtemp(join(resolve(parent),'release-source-'));
const hashes=[];
assert.equal(new Set(files).size,files.length);
for(const name of files){
  const src=join(root,name),dest=join(dir,name),stat=await lstat(src);
  assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<250000,name);
  if(name.includes('/'))assert((await lstat(dirname(src))).isDirectory(),name);
  // The sandbox needs a literal icon module. Never copy generated thumbnails.
  const reset=name==='ui/local-icons.js';
  const text=reset?emptyIconModule:await readFile(src,'utf8');
  const content=Buffer.from(text.replace(/\r?\n/g,name.endsWith('.cmd')?'\r\n':'\n'));
  if(!name.startsWith('test/')){
    assert(!/(?:\b[A-Z]:[\\/](?!\/)|\/(?:Users|home)\/[^\s/]+\/|\.mp-(?:views|input|rev)-[A-Za-z0-9]{6})/i.test(text),
      name+' contains a machine-specific path');
    assert(!/\b(?:mythos-)?magpie-\d{10}\b/i.test(text),name+' contains a fixed model alias');
  }
  assert(!/data:image\/png;base64,[A-Za-z0-9+/=]{100,}/.test(text),name+' contains a generated image');
  assert(!content.includes(0)&&!/(?:[A-Z]:[\\/]Users[\\/]|sk-(?:ant-|proj-)|gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9]{15}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:[\w.+-]+)@(?:qq|gmail|outlook)\.com)/i.test(content.toString()),name+' failed privacy check');
  await mkdir(dirname(dest),{recursive:true});
  await writeFile(dest,content,{flag:'wx'});
  hashes.push(createHash('sha256').update(content).digest('hex')+'  '+name);
}
await writeFile(join(dir,'SOURCE.sha256'),hashes.join('\n')+'\n',{flag:'wx'});
console.log('Source directory:',dir,files.length,'files plus checksums');
