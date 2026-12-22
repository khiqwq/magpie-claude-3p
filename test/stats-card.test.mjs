import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {sha} from '../lib/edition.mjs';
import {resources} from '../lib/locale.mjs';
import {magpieActivity,magpieCalendar,magpieLocalDraft,magpieStatsName,magpieWelcomeRef,magpieWelcomeStore,statsCard} from '../lib/stats-card.mjs';

test('Welcome requires a fresh local draft on both the panel and start controls',()=>{
  const scopeStore={},panel={scopeStore},draft={envType:'local',startIntent:{kind:'local'}};
  assert.equal(magpieWelcomeStore(panel,true,'draft'),scopeStore);
  assert.equal(magpieLocalDraft(true,'draft',{...draft,currentSshConfig:{host:'saved'}}),true);
  for(const [fresh,phase] of [[false,'draft'],[1,'draft'],[true,'spawning'],[true,'running']]){
    assert.equal(magpieWelcomeStore(panel,fresh,phase),null);
    assert.equal(magpieLocalDraft(fresh,phase,draft),false);
  }
  for(const patch of [{sessionType:'remote'},{session:{id:'open'}},{initialSessionId:'restore'},{isSpawnPending:true}]){
    assert.equal(magpieWelcomeStore({...panel,...patch},true,'draft'),null);
  }
  for(const patch of [{envType:'ssh'},{envType:'wsl'},{startIntent:null},{startIntent:{kind:'remote'}},
    {startIntent:{kind:'local',remote:{host:'ssh'}}},{draftRemote:{kind:'wsl'}}]){
    assert.equal(magpieLocalDraft(true,'draft',{...draft,...patch}),false);
  }
  assert.equal(magpieLocalDraft(true,'draft',null),false);
});

test('A stale welcome ref cannot clear its replacement or change the composer landing element',()=>{
  const landingEl={},state={landingEl},store={getState:()=>state,setState:patch=>Object.assign(state,patch)};
  const quiet={},usual={};
  assert.equal(magpieWelcomeRef(null,quiet),undefined);
  const cleanQuiet=magpieWelcomeRef(store,quiet);
  assert.equal(state.mpWelcomeEl,quiet);
  const heading=()=>null;
  const cleanUsual=magpieWelcomeRef(store,usual,heading);
  cleanQuiet();
  assert.equal(state.mpWelcomeEl,usual);
  assert.equal(state.mpWelcomeHeading,heading);
  cleanUsual();
  assert.equal(state.mpWelcomeEl,null);
  assert.equal(state.mpWelcomeHeading,null);
  assert.equal(state.landingEl,landingEl);
});

const a='mythos-magpie-1111111111',b='magpie-2222222222.anthropic.claude-test';
const catalog=[{id:'chat',models:[{id:a,name:'Chat'}]},
  {id:'code',models:[{id:a,name:'Twin'},{id:b+'[1m]',name:'Twin'}]}];
const label=id=>magpieStatsName(id,catalog,assert.fail);

test('Code labels prefer exact IDs, fall back across window suffixes and leave unknown aliases intact',()=>{
  assert.equal(label(a),'Twin');
  assert.equal(label(a+'[1M]'),'Twin');
  assert.equal(label(b),'Twin');
  const id=a+'[1m]';
  const named=name=>[{id:'code',models:[{id:a,name:'Base'},{id,name}]}];
  assert.equal(magpieStatsName(id,named('Long'),assert.fail),'Long');
  assert.equal(magpieStatsName(id,named('  '),assert.fail),id);
  assert.equal(magpieStatsName(id,null,assert.fail),id);
  assert.equal(label('anthropic/magpie-3333333333'),'anthropic/magpie-3333333333');
  assert.equal(magpieStatsName('claude-test',catalog,key=>'native:'+key),'native:claude-test');
});

const today='2024-03-06';
const day=(date,messageCount,sessionCount)=>({date,messageCount,sessionCount});
const usage=(inputTokens,outputTokens=0,cacheReadInputTokens=0,cacheCreationInputTokens=0)=>
  ({inputTokens,outputTokens,cacheReadInputTokens,cacheCreationInputTokens});
function sample(){
  // Lifetime counters include history outside the daily samples. Token samples
  // deliberately omit an active day and include a day without messages.
  return {totalMessages:123,totalSessions:45,activeDays:35,
    dailyActivity:[day('2024-02-05',1,1),day('2024-02-06',2,1),day('2024-02-28',4,2),
      day('2024-02-29',8,3),day('2024-02-30',999,99),day(today,16,4)],
    dailyModelTokens:[
      {date:'2024-02-05',tokensByModel:{[a]:500}},
      {date:'2024-02-06',tokensByModel:{[b]:200}},
      {date:'2024-02-28',tokensByModel:{[a]:10}},
      {date:'2024-02-29',tokensByModel:{[a]:40,[b]:20}},
      {date:'2024-02-30',tokensByModel:{[b]:999}},
      {date:'2024-03-01',tokensByModel:{[a]:60}}],
    modelUsage:{[a]:usage(1000,200,300,500),[b]:usage(3000),tiny:usage(1)}};
}

// Supply the same free bindings as the renderer without importing its runtime.
function activity(helpers){
  const script=new Script(helpers+'\n('+magpieActivity.toString()+')(stats,range,today)');
  return (stats,range,bindings={})=>structuredClone(script.runInNewContext({stats,range,today,...bindings},{timeout:1000}));
}

const isolated=activity(`
  const IE={all:null,'7d':7,'30d':30},Ue=date=>Date.parse(date)/86400000,
    eA=n=>new Date(n*86400000).toISOString().slice(0,10),
    mpValidDay=date=>eA(Ue(date))===date?Ue(date):null;
`);
const valid={totalTokens:100,totalSessions:2,activeDays:1,modelTotals:[{model:a,tokens:100}]};

test('Message totals use inclusive calendar windows, valid activity dates and lifetime counters',()=>{
  const stats=sample();
  for(const [range,messages] of [['7d',24],['30d',30],['all',123]]){
    assert.deepEqual(isolated(stats,range,{xR:()=>valid}),{...valid,messages});
  }
});

test('Unknown ranges, helper failures and invalid counts never yield partial usage',()=>{
  const stats=sample();
  let calls=0;
  assert.equal(isolated(stats,'90d',{xR:()=>{calls++;return valid;}}),null);
  assert.equal(calls,0);
  assert.equal(isolated(stats,'all',{xR:()=>{throw Error('unavailable');}}),null);
  for(const patch of [{totalTokens:NaN},{totalSessions:-1},{activeDays:1.5},{modelTotals:null},
    {modelTotals:[{model:null,tokens:10}]},{modelTotals:[{model:a,tokens:101}]},{modelTotals:[{model:a,tokens:-1}]}]){
    assert.equal(isolated(stats,'all',{xR:()=>({...valid,...patch})}),null);
  }
  assert.equal(isolated({...stats,totalMessages:2**53},'all',{xR:()=>valid}),null);
  assert.equal(isolated({...stats,dailyActivity:[day(today,-1,1)]},'7d',{xR:()=>valid}),null);
});

test('Calendar keeps all seven slots and never attributes activity to a future date',()=>{
  const weeks=Array.from({length:26},(_,w)=>Array.from({length:7},(_,d)=>({
    date:new Date(Date.UTC(2024,0,7+w*7+d)).toISOString().slice(0,10),count:0,future:w===25&&d>2
  })));
  weeks[23][6].count=100;
  weeks[24][0].count=10;
  weeks[25][2].count=50;
  weeks[25][5].count=999;
  const {cells,columns,rows}=magpieCalendar(weeks,null);
  assert.deepEqual([columns,rows,cells.length],[26,7,182]);
  assert.deepEqual(cells.slice(-4).map(c=>[c.count,c.intensity]),Array(4).fill([null,0]));
  assert.equal(cells[0].count,0);
  assert.equal(cells[0].intensity,0);
  assert.equal(cells[23*7+6].intensity,100);
  assert(cells[24*7].intensity>0&&cells[24*7].intensity<cells.at(-5).intensity);
  for(const length of [7,30]){
    const strip=magpieCalendar(weeks,length);
    assert.deepEqual([strip.columns,strip.rows,strip.cells.length],[length,1,length]);
    assert.equal(strip.cells.at(-1).date,weeks[25][2].date);
    assert.deepEqual(strip.cells.map(c=>c.date),cells.slice(-4-length,-4).map(c=>c.date));
  }
  assert.equal(magpieCalendar(weeks,7).cells.at(-1).intensity,100);
});

test('Ambiguous welcome modules fail before writing any edits',()=>{
  const bytes=Buffer.from('function Dy({sessionId QE as gjF');
  const entries=new Map(['first','second'].map(name=>['assets/v1/'+name+'.js',{bytes}]));
  const files=new Map();
  assert.throws(()=>statsCard({entries},files),/无法唯一定位/);
  assert.equal(files.size,0);
});

// Opt in with an offline ion-dist.asar. Pin only the 19.39161.4 helper block
// so both original and adapted chunks work. Never probe an installed client.
const archive=process.env.MP_TEST_ION_ASAR;
test('Native calendar maps sparse dates down each week, with no activity from next Saturday',
  {skip:!archive&&'Set MP_TEST_ION_ASAR to an offline ion-dist.asar'},async()=>{
    const [body]=await resources(archive,[['assets/v1/cda1cd14c-DUbrT1FO.js']]);
    const start=body.indexOf('var IE={all:null'),xt=body.indexOf('function XT(',start),end=body.indexOf('var rU=',xt);
    assert(start>=0&&xt>start&&end>xt);
    assert.equal(sha(body.slice(start,xt)),'2ff494e1fe300519c1fdabb99a1dbc475f361356dda5390bfb5604a9ad4af578');
    assert.equal(sha(body.slice(xt,end)),'5e74410920a53c1b119810c8eb12ce2e8e45694fcc74fb2f74858232172d4fa0');
    const calendar=new Script(body.slice(start,end)+';TX(daily,today).weeks');
    const daily=[day('2024-02-30',1000,1),day('2024-02-29',5,1),day('2024-03-02',9,1),
      day('2024-03-03',7,1),day(today,1,1),day('2024-03-09',1500,1)];
    const weeks=structuredClone(calendar.runInNewContext({daily,today},{timeout:1000}));
    const {cells}=magpieCalendar(weeks,null);
    assert.equal(cells.length,182);
    assert.deepEqual(cells.slice(-14).map(c=>c.count),[0,0,0,0,5,0,9,7,0,0,1,null,null,null]);
    assert.equal(cells.at(-8).intensity,100);
    assert.deepEqual(magpieCalendar(weeks,7).cells.map(c=>c.count),[5,0,9,7,0,0,1]);
  });

test('Pinned native xR aggregates synthetic Code usage without merging equal display names',
  {skip:!archive&&'Set MP_TEST_ION_ASAR to an offline ion-dist.asar'},async()=>{
    const [body]=await resources(archive,[['assets/v1/cda1cd14c-DUbrT1FO.js']]);
    const start=body.indexOf('var IE={all:null'),end=body.indexOf('function XT(',start);
    assert(start>=0&&end>start);
    const helpers=body.slice(start,end);
    assert.equal(sha(helpers),'2ff494e1fe300519c1fdabb99a1dbc475f361356dda5390bfb5604a9ad4af578');
    const run=activity(helpers+'\nconst mpValidDay=As;');
    const stats=sample();
    function summary(range){
      const {totalSessions,messages,activeDays,totalTokens,modelTotals}=run(stats,range);
      return {totalSessions,messages,activeDays,totalTokens,
        rows:modelTotals.map(({model,tokens})=>[model,label(model),tokens])};
    }
    assert.deepEqual(summary('7d'),{totalSessions:7,messages:24,activeDays:2,totalTokens:120,
      rows:[[a,'Twin',100],[b,'Twin',20]]});
    assert.deepEqual(summary('30d'),{totalSessions:10,messages:30,activeDays:4,totalTokens:330,
      rows:[[b,'Twin',220],[a,'Twin',110]]});
    // xR counts cache tokens and keeps sub-threshold models in the denominator.
    assert.deepEqual(summary('all'),{totalSessions:45,messages:123,activeDays:35,totalTokens:5001,
      rows:[[b,'Twin',3000],[a,'Twin',2000]]});
    const empty=run(stats,'7d',{today:'2024-04-01'});
    assert.deepEqual([empty.totalSessions,empty.messages,empty.activeDays,empty.totalTokens,empty.modelTotals],[0,0,0,0,[]]);
    assert.equal(run(stats,'7d',{today:'2024-02-30'}),null);
    assert.equal(run({...stats,dailyModelTokens:null},'30d'),null);
    assert.equal(run({...stats,modelUsage:{[a]:{inputTokens:1}}},'all'),null);
    assert.deepEqual(stats,sample());
  });
