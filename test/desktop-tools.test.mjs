import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {desktopFixture,effortFixture,built} from './desktop-fixture.mjs';

test('Native Code listing and validation agree on gateway levels, including 1M variants',
  {skip:!existsSync(built)&&'local edition not built'},async()=>{
    const resolve=await effortFixture(),all=['low','medium','high','xhigh','max'];
    for(const level of all){
      const r=resolve(level,all);assert.equal(r.written,level);assert.equal(r.ok,true);
      assert.deepEqual(Array.from(r.offered,options=>Array.from(options)),[all,all]);
      assert.deepEqual(Array.from(r.windows),[200000,1048576]);
    }
    const limited=resolve('medium',['low','high','max'],'high');
    assert.equal(limited.reason,'thinking_not_representable');
    assert.deepEqual(Array.from(limited.offered[0]),['low','high']);
    assert.equal(resolve('max',all,'high').ok,false);
    assert.equal(resolve('high',[]).ok,false);
  });
import {buildDesktopArchive,desktopDefaults} from '../lib/desktop-tools.mjs';

test('Reject unknown versions, truncated files and already adapted main modules',async()=>{
  assert.throws(()=>desktopDefaults('function magpie3PDefaults(){}'),/不支持/);
  await assert.rejects(buildDesktopArchive(Buffer.alloc(16)),/app.asar/);
});

test('Built 3P main and renderer tables expose local tools but preserve explicit settings and permission checks',
  {skip:!existsSync(built)&&'local edition not built'},async()=>{
  const run=await desktopFixture();
  const legacy=(await desktopFixture(false))();
  assert.equal(legacy.appFeatures.computerUse.status,'supported');
  assert.equal(legacy.appFeatures.computerUseRollout.status,'unsupported');
  const defaults=run();
  assert(defaults.browser&&defaults.webBrowser&&defaults.computer&&defaults.webComputer&&defaults.bridge);
  assert(defaults.voice&&!legacy.voice);
  assert(!run({dictationEnabled:false}).voice&&!run({voiceModeEnabled:false}).voice);
  assert(!run({},{pendingServed:new Set(['dictationEnabled'])}).voice);
  assert(run({},{},{toolsOff:true}).voice);
  assert.equal(defaults.config.dispatchCuGrantTtlMs,1800000);assert.equal(defaults.config.coordinateMode,'pixels');
  assert.equal(defaults.enabled,false);assert.equal(run({},{},{chicagoEnabled:true}).enabled,true);
  assert.equal(run({},{},{chicagoEnabled:true,deviceBlocked:true}).enabled,false);
  for(const prefs of [{siteBlocked:true},{coworkBrowserToolsEnabled:false}])assert.equal(run({},{},prefs).browser,false);
  const off=run({builtinBrowserEnabled:false});assert(!off.browser&&!off.webBrowser&&off.computer);
  const disabled=run({builtinBrowserEnabled:true},{},{toolsOff:true,chicagoEnabled:true});
  assert(!disabled.browser&&!disabled.webBrowser&&!disabled.computer&&!disabled.webComputer&&!disabled.enabled);
  const noCu=run({computerUseEnabled:false});assert(!noCu.computer&&!noCu.webComputer&&noCu.browser);
  assert.equal(run({builtinBrowserEnabled:true},{pendingServed:new Set(['builtinBrowserEnabled'])}).browser,false);
  assert.equal(run({},{pendingServed:new Set(['computerUseEnabled'])}).computer,false);
  for(const extra of [{source:{type:'managed'}},{source:{type:'local',remote:true}},{managedOverlay:{}},
    {managedTierErrors:[{}]},{managedConfigUnreadable:true},{pointerInDoubt:true},{sessionHost:{}},{awaitingFirstServedBody:true}]){
    const result=run({},extra);assert(!result.browser&&!result.webBrowser&&!result.computer&&!result.webComputer&&!result.bridge&&!result.voice);
  }
  const managed=run({builtinBrowserEnabled:true},{source:{type:'managed'}});
  assert(managed.browser&&managed.webBrowser&&!managed.computer);
});
