import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {join,win32} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {scratchPath,windowsNpmCli} from '../lib/windows.mjs';
import {config} from '../lib/desktop.mjs';
import {magpie3PModels} from '../lib/agent.mjs';
import {connect} from '../claude-3p.agent.js';
import {languagePair} from '../lib/web-build.mjs';
import {gatewayAddress} from '../lib/translation.mjs';

async function sandbox(t){
  const dir=await mkdtemp(join(tmpdir(),'plugin 移动测试 '));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  return dir;
}

test('Scratch storage follows the Windows volume, not a fixed drive-letter range',()=>{
  const systemRoot=win32.join('R:/','Windows');
  for(const letter of ['A','B','C','J','Z']){
    const dest=letter+':/临时 构建/插件/';
    assert.equal(scratchPath(dest,systemRoot),win32.normalize(dest).slice(0,-1));
  }
  for(const bad of ['r:/temp','R:/TEMP/','foo','/relative','//server/share/test','Y:/','Y:/work/../elsewhere'])
    assert.throws(()=>scratchPath(bad,systemRoot));
});

test('Use bundled npm or the separate npm installation that invoked the build, never a relative command',async t=>{
  const root=await sandbox(t),node=join(root,'node','node.exe');
  const make=async dir=>{
    const npm=join(dir,'node_modules','npm');
    await mkdir(join(npm,'bin'),{recursive:true});
    const cli=join(npm,'bin','npm-cli.js');
    await writeFile(cli,'// Not executed');
    await writeFile(join(npm,'package.json'),JSON.stringify({name:'npm',bin:{npm:'./bin/npm-cli.js'}}));
    return realpath(cli);
  };
  await assert.rejects(windowsNpmCli(node,'npm/bin/npm-cli.js'),/npm/);
  await assert.rejects(windowsNpmCli(node,join(root,'npm.cmd')),/npm/);
  const separate=await make(join(root,'package manager'));
  assert.equal(await windowsNpmCli(node,separate),separate);
  const bundled=await make(join(root,'node'));
  assert.equal(await windowsNpmCli(node,separate),bundled);
});

test('A different profile, loopback port and model capacity require no personal settings or gateway key',async t=>{
  const root=await sandbox(t),library=join(root,'configLibrary'),appliedId=randomUUID();
  await mkdir(library);
  const url=await gatewayAddress(43971);
  const original={inferenceProvider:'gateway',inferenceGatewayBaseUrl:url};
  await writeFile(join(library,'_meta.json'),JSON.stringify({appliedId}));
  await writeFile(join(library,appliedId+'.json'),JSON.stringify(original));
  await writeFile(join(root,'config.json'),'{}');
  const {profile}=await config(root,{installed:true,win11:true,active:true,managed:false});
  assert.equal(magpie3PModels(profile.obj,{}),profile.obj);
  const id=randomUUID(),name='Example',context=364000;
  const connection=connect({gateway:{url},models:[{id,name,context,efforts:['low','high']}]});
  const result=magpie3PModels(profile.obj,connection);
  assert.equal(result.inferenceGatewayBaseUrl,url+'/agent/claude-desktop-3p');
  assert.equal(magpie3PModels.windows.byModel.get(result.inferenceModels[0].name),context);
  assert.equal(magpie3PModels.windows.compactOverrides.size,0);
  assert.deepEqual(profile.obj,original);
});

test('The shipping dictionary provides the required UI labels without any user cache',async()=>{
  const extra=JSON.parse(await readFile(new URL('../lib/zh-CN.json',import.meta.url),'utf8'));
  const [cn,tw]=languagePair({a:'Settings',b:'Choose your language',c:'Unknown new title',
    d:'What’s up next, {name}?',e:'Search models',f:'Describe a task or ask a question'},'base',
    {extra,shell:[()=>null,()=>null],base:{},saved:{}},s=>s.replaceAll('name','broken').replace('搜索','搜尋'));
  assert.deepEqual(cn,{a:'设置',b:'选择语言',d:'{name}，接下来做什么？',e:'搜索模型',f:'描述任务或提出问题'});
  assert.deepEqual(tw,{a:'設定',b:'選擇語言',d:'{name}，接下来做什么？',e:'搜尋模型',f:'描述任务或提出问题'});
});
