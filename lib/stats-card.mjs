import assert from 'node:assert/strict';
import {once} from './edition.mjs';
import {magpieCodeModel} from './effort-menu.mjs';

// Both the panel and the Code start controls run the native new-session check.
// The panel knows about restores; the controls know the *selected* backend.
export function magpieWelcomeStore(panel,fresh,phase){
  const {sessionType='local',session,initialSessionId,isSpawnPending,scopeStore}=panel;
  return fresh===true&&phase==='draft'&&sessionType==='local'&&!initialSessionId&&
    !session?.id&&!isSpawnPending?scopeStore:null;
}
export function magpieLocalDraft(fresh,phase,draft){
  // SSH and WSL can also use a 'local' startIntent. A saved SSH pick, on the
  // other hand, is not by itself a remote target after switching back to local.
  return fresh===true&&phase==='draft'&&draft?.envType==='local'&&
    draft.startIntent?.kind==='local'&&draft.startIntent.remote==null&&draft.draftRemote==null;
}

// Mirror the existing landingEl ref lifecycle without reusing that element:
// for a quiet start landingEl is *below* the composer, not below the greeting.
export function magpieWelcomeRef(store,el,heading=null){
  if(!el||!store)return;
  store.setState({mpWelcomeEl:el,mpWelcomeHeading:heading});
  return ()=>{
    if(store.getState().mpWelcomeEl===el)store.setState({mpWelcomeEl:null,mpWelcomeHeading:null});
  };
}
function MagpieWelcomeSlot({quiet}){
  // X4 already has a greeting. Uw only has the environment picker, so pass
  // the native greeting to the portal there, after the local-backend gate.
  const store=_T(mpWelcomeScope),ref=mpCallback(el=>magpieWelcomeRef(store,el,quiet?null:B7),[store,quiet]);
  if(!store)return null;
  return gl('div',{ref,'data-mp-welcome-slot':quiet?'quiet':'usual'});
}
function mpWelcomeTarget(s){return s.mpWelcomeEl??null;}
function mpWelcomeHeading(s){return s.mpWelcomeHeading??null;}
function MagpieWelcomePortal({store}){
  const el=mpUseStore(store,mpWelcomeTarget),Heading=mpUseStore(store,mpWelcomeHeading);
  if(!el)return null;
  const query=YcP(MagpieWelcomeQuery,{slot:el});
  return Ka8(Heading?VC(hx,An(YcP(Heading,{}),query)):query,el);
}
function MagpieWelcomeNotice({loading}){
  const intl=pT();
  const tw=/Hant|TW|HK|MO/i.test(intl.locale);
  const text=/^zh/i.test(intl.locale)?
    (loading?(tw?'載入中…':'加载中…'):(tw?'無法載入用量統計':'无法加载用量统计')):
    intl.formatMessage(loading?{id:'T4VxQNSBvZ',defaultMessage:'Loading…'}:
      {id:'MhkNpqS9lF',defaultMessage:'Couldn’t load usage stats'});
  return YcP('div',{role:'status',className:'text-footnote text-secondary',
    style:{textAlign:'center',paddingTop:12},children:text});
}
function MagpieWelcomeQuery({slot}){
  const stats=gjF(); // Existing, schema-checked Code query and its native cache.
  const loading=YcP(MagpieWelcomeNotice,{loading:true});
  if(!stats)return stats===null?loading:YcP(MagpieWelcomeNotice,{});
  return YcP(mpSuspense,{fallback:loading,children:YcP(MpWelcomeCard,{stats,slot,notice:MagpieWelcomeNotice})});
}

// xR doesn't return its filtered dailyActivity. Match the same calendar keys,
// including its day validator, rather than counting chartDays (token samples).
export function magpieActivity(stats,range,today){
  if(!['all','30d','7d'].includes(range))return null;
  try{
    const result=xR(stats,range,today),width=IE[range];
    const start=width===null?null:eA(Ue(today)-(width-1));
    const messages=start===null?stats.totalMessages:stats.dailyActivity.reduce((n,day)=>
      mpValidDay(day.date)!==null&&day.date>=start?n+day.messageCount:n,0);
    const count=n=>Number.isSafeInteger(n)&&n>=0;
    if(![result.totalTokens,result.totalSessions,result.activeDays,messages].every(count)||
       !result.modelTotals.every(row=>typeof row.model==='string'&&count(row.tokens)&&row.tokens<=result.totalTokens))return null;
    return {...result,messages};
  }catch{return null;}
}

// Resolve labels only, never combine two distinct gateway keys with the same name.
export function magpieStatsName(id,catalog,format){
  if(!magpieCodeModel({id}))return format(id);
  const rows=Array.isArray(catalog)&&catalog.find(c=>c?.id==='code')?.models;
  const base=id.replace(/\[1m\]$/i,'');
  if(!Array.isArray(rows))return id;
  const row=rows.find(r=>r?.id===id)??rows.find(r=>r?.id===base)??
    rows.find(r=>r?.id===base+'[1m]');
  return typeof row?.name==='string'&&row.name.trim()?row.name:id;
}

function mpWelcomeLabels(intl){
  if(/^zh/i.test(intl.locale)){
    const tw=/Hant|TW|HK|MO/i.test(intl.locale);
    return {overview:tw?'用量概覽':'用量概览',overviewTab:tw?'概覽':'概览',models:'模型',range:tw?'日期範圍':'日期范围',
      scope:tw?'只統計儲存在這台電腦上的 Code 工作階段':'仅统计保存在这台电脑上的 Code 会话',
      all:'全部','30d':'30 天','7d':'7 天',empty:tw?'這段期間沒有模型用量':'这段时间没有模型用量',
      messages:tw?'訊息數':'消息数',sessions:tw?'工作階段數':'会话数',tokens:tw?'Token 總量':'Token 总量',
      active:tw?'活躍天數':'活跃天数',favorite:'最常用模型',
      peak:tw?'高峰時段':'高峰时段',day:tw?'最活躍的一天':'最活跃的一天'};
  }
  const msg=m=>intl.formatMessage(m);
  return {overview:msg(GO.overview),models:msg(GO.models),scope:msg(Wn.scope),
    range:msg({id:'tygEJXQ5Kc',defaultMessage:'Date range'}),
    all:msg(mpRanges.all),'30d':msg(mpRanges['30d']),'7d':msg(mpRanges['7d']),
    empty:msg(Wn.noModelUsage),
    messages:msg({id:'1RjkvwEJSN',defaultMessage:'Messages'}),sessions:msg(Wn.sessions),
    tokens:msg(Wn.totalTokens),active:msg(Wn.activeDays),favorite:msg(Wn.favoriteModel),
    peak:msg({id:'mgECBwDpQX',defaultMessage:'peak hour'}),day:msg(Wn.mostActiveDay)};
}

// TX is the native Sunday-to-Saturday calendar. Preserve every slot in the
// current week, but a future date is neither a measured zero nor an active day.
export function magpieCalendar(weeks,windowDays){
  const calendar=windowDays===null;
  const days=calendar?weeks.flat():weeks.flat().filter(d=>!d.future).slice(-windowDays);
  const peak=Math.max(1,...days.map(d=>d.future?0:d.count));
  return {rows:calendar?7:1,columns:calendar?weeks.length:days.length,
    cells:days.map(({date,count,future})=>({date,count:future?null:count,
      intensity:!future&&count>0?Math.round(20+80*count/peak):0}))};
}

function MagpieActivityGrid({daily,today,range,label}){
  const weeks=mpMemo(()=>TX(daily,today).weeks,[daily,today]);
  const {rows,columns,cells}=mpMemo(()=>magpieCalendar(weeks,IE[range]),[weeks,range]);
  const scroll=rows===7&&columns>26;
  // A right-origin viewport opens at the latest week without reversing the
  // calendar itself. Two 26-week panes share one gap and one intensity scale.
  return gl('div',{className:'mp-usage-calendar',role:'img','aria-label':label,
    dir:scroll?'rtl':'ltr',tabIndex:scroll?0:undefined,
    style:{maxWidth:range==='7d'?'10rem':undefined},
    children:gl('div',{dir:'ltr',style:{width:scroll?'calc(200% + var(--mp-gap))':'100%',
      gridTemplateRows:'repeat('+rows+',auto)',gridTemplateColumns:'repeat('+columns+',minmax(0,1fr))'},
      children:cells.map(({date,count,intensity})=>gl('span',{
        title:count===null?'':date+' · '+label+': '+count,'aria-hidden':count===null||undefined,
        style:intensity?{'--mp-heat':intensity+'%'}:undefined},date))})});
}

// The native estimates use input + output, not the cache-inclusive token total.
// Translate by title, not by index: the list depends on the selected range.
function mpBookComparison(intl,book){
  if(!/^zh/i.test(intl.locale))return jK(intl,book);
  const tw=/Hant|TW|HK|MO/i.test(intl.locale);
  const names={
    'The Little Prince':'小王子','The Old Man and the Sea':tw?'老人與海':'老人与海',
    'A Christmas Carol':tw?'聖誕頌歌':'圣诞颂歌','Animal Farm':tw?'動物農莊':'动物农场',
    'Fahrenheit 451':tw?'華氏451度':'华氏451度','The Great Gatsby':tw?'大亨小傳':'了不起的盖茨比',
    'Slaughterhouse-Five':tw?'第五號屠宰場':'第五号屠宰场','Brave New World':tw?'美麗新世界':'美丽新世界',
    'The Catcher in the Rye':tw?'麥田捕手':'麦田里的守望者',
    'Harry Potter and the Philosopher’s Stone':tw?'哈利波特：神秘的魔法石':'哈利·波特与魔法石',
    'The Hobbit':tw?'哈比人':'霍比特人','1984':'1984','To Kill a Mockingbird':tw?'梅岡城故事':'杀死一只知更鸟',
    'Pride and Prejudice':tw?'傲慢與偏見':'傲慢与偏见',Dune:'沙丘','Moby-Dick':tw?'白鯨記':'白鲸',
    'Crime and Punishment':tw?'罪與罰':'罪与罚','A Game of Thrones':tw?'權力遊戲':'权力的游戏',
    'Anna Karenina':'安娜·卡列尼娜','Don Quixote':tw?'唐吉訶德':'堂吉诃德',
    'The Lord of the Rings':tw?'魔戒':'指环王','The Count of Monte Cristo':tw?'基督山恩仇記':'基督山伯爵',
    'Les Misérables':tw?'悲慘世界':'悲惨世界','War and Peace':tw?'戰爭與和平':'战争与和平'
  };
  const title=names[book.book]??book.book;
  const prefix=tw?'輸入和輸出約相當於':'输入和输出约相当于';
  return prefix+' '+intl.formatNumber(book.times)+' 本《'+title+'》。';
}

function MagpieComparison({intl,usage,empty}){
  const [index,setIndex]=Zt(0);
  const books=mpMemo(()=>yF(usage).filter(item=>item.kind==='book'),[usage]);
  const text=books.length?mpBookComparison(intl,books[index%books.length]):empty;
  if(!text)return null;
  if(books.length<2)return gl('div',{className:'mp-usage-fact',children:text});
  const title=/^zh/i.test(intl.locale)?(/Hant|TW|HK|MO/i.test(intl.locale)?'換一本書':'换一本书'):
    intl.formatMessage({id:'/FHbTgA8p3',defaultMessage:'Next'});
  return gl('button',{type:'button',className:'mp-usage-fact',title,'aria-live':'polite',
    onKeyDown:e=>{if(e.key==='Enter'||e.key===' ')e.stopPropagation();},
    onClick:e=>{e.stopPropagation();setIndex(n=>(n+1)%books.length);},
    children:[gl('span',{children:text},'text'),gl('span',{'aria-hidden':true,children:'↻'},'next')]});
}

// Observe the allocated head, never the card. A split pane can be short even
// in a tall window. Opening the details must not change the breakpoint.
function mpWelcomeSize(slot){
  const head=slot.closest('.epitaxy-chat-panel-body')??slot.parentElement;
  return {
    subscribe(notify){
      const observer=new ResizeObserver(notify);
      observer.observe(head);
      return ()=>observer.disconnect();
    },
    compact:()=>head.clientHeight<350||head.ownerDocument.defaultView.innerHeight<=540
  };
}

// A separate component in the native statistics chunk. No changes to /stats,
// its copy action, charts, keyboard handling or range state.
function MagpieWelcome({stats,notice,slot}){
  const intl=rc(),today=rz(),[view,setView]=Zt('overview'),[range,setRange]=Zt('all');
  const catalog=mpSnapshot(mpModelStore.subscribe,mpCatalog);
  const size=mpMemo(()=>mpWelcomeSize(slot),[slot]);
  const compact=mpSnapshot(size.subscribe,size.compact);
  const r=mpMemo(()=>magpieActivity(stats,range,today),[stats,range,today]);
  if(!r)return gl(notice,{});
  const labels=mpWelcomeLabels(intl);
  const muted='var(--cds-text-secondary, inherit)',ink='var(--cds-text-primary, inherit)';
  const rule='1px solid var(--cds-border-subtle, color-mix(in srgb, currentColor 14%, transparent))';
  const clip={minWidth:0,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'};
  const group=(title,keys,value,select)=>gl('div',{role:'group','aria-label':title,
    style:{display:'flex',gap:2,flexWrap:'wrap'},children:keys.map(id=>gl('button',{
      type:'button','aria-pressed':id===value,onClick:()=>select(id),
      className:'hover:bg-fill-ghost-hover',style:{cursor:'pointer',borderRadius:5,padding:'2px 7px',
        fontWeight:id===value?550:400,color:id===value?ink:muted,
        backgroundColor:id===value?'var(--cds-fill-ghost-selected, color-mix(in srgb,currentColor 8%,transparent))':undefined},
      children:id==='overview'?labels.overviewTab??labels.overview:labels[id]},id))},title);
  const zh=/^zh/i.test(intl.locale);
  const full=n=>intl.formatNumber(n),short=zh?new Intl.NumberFormat('en-US',Zd).format:n=>intl.formatNumber(n,Zd);
  const name=id=>magpieStatsName(id,catalog,Yu);
  const share=n=>intl.formatNumber(n/r.totalTokens,{style:'percent',maximumFractionDigits:1});
  const rows=r.totalTokens>0?r.modelTotals:[];
  const hour=stats.peakActivityHour;
  const peak=!Number.isInteger(hour)||hour<0||hour>=24?'—':zh?
    `${hour<12?'上午':hour===12?'中午':'下午'} ${hour%12||12} ${/Hant|TW|HK|MO/i.test(intl.locale)?'點':'点'}`:
    intl.formatTime(new Date(Date.UTC(2000,0,1,hour)),{hour:'numeric',timeZone:'UTC'});
  const summary=gl('dl',{style:{display:'grid',gap:'3px 4px',margin:'10px 0 0'},children:[
    ['sessions',full(r.totalSessions)],['messages',full(r.messages)],['tokens',short(r.totalTokens),full(r.totalTokens)],
    ['active',full(r.activeDays)],range==='all'?['peak',peak]:['day',r.mostActiveDay?Cd(intl,r.mostActiveDay):'—'],
    ['favorite',rows.length?name(rows[0].model):'—']
  ].map(([key,value,title])=>gl('div',{style:{minWidth:0,borderRadius:6,padding:'5px 8px',
    background:'color-mix(in srgb,currentColor 10%,transparent)'},children:[
    gl('dt',{style:{...clip,color:muted},title:labels[key],children:labels[key]},'label'),
    gl('dd',{style:{...clip,margin:'1px 0 0',color:ink,fontWeight:600,fontSize:13,lineHeight:'17px'},
      title:title??value,children:value},'value')]},key))},'totals');
  const breakdown=view==='models'&&gl('div',{style:{overflowY:'auto',maxHeight:213,
    marginTop:7,borderTop:rule},children:!rows.length?
    gl('div',{style:{paddingTop:8,color:muted,textAlign:'center'},children:labels.empty}):
    rows.map(({model,tokens})=>{
      const label=name(model);
      return gl('div',{style:{display:'flex',alignItems:'baseline',gap:8,padding:'7px 3px 2px',color:muted},children:[
        gl('span',{dir:'auto',style:{...clip,flex:1,color:ink},title:label,children:label},'name'),
        gl('span',{style:clip,title:full(tokens)+' Token',children:short(tokens)+' Token'},'tokens'),
        gl('span',{style:{minWidth:'4em',textAlign:'end'},children:share(tokens)},'share')
      ]},model);
    })},'breakdown');
  const body=[
    gl('div',{style:{display:'flex',justifyContent:'space-between',gap:4,flexWrap:'wrap'},children:[
      group(labels.scope,['overview','models'],view,setView),group(labels.range,['all','30d','7d'],range,setRange)
    ]},'header'),view==='overview'&&summary,breakdown,
    view==='overview'&&gl(MagpieActivityGrid,{daily:stats.dailyActivity,today,range,label:labels.messages},'calendar'),
    view==='overview'&&gl(MagpieComparison,{intl,usage:r,empty:!rows.length&&labels.empty},range)
  ];
  return gl('section',{'data-testid':'mp-code-welcome-usage','aria-label':labels.overview,title:labels.scope,
    className:'tabular-nums',style:{boxSizing:'border-box',width:'100%',
      borderRadius:11,padding:11,textAlign:'start',fontSize:12,lineHeight:'16px',color:ink,
      background:'color-mix(in srgb,var(--cds-surface-2,transparent) 95%,currentColor)'},
    children:compact?gl('details',{children:[
      gl('summary',{style:{cursor:'pointer'},children:labels.overview+' · '+labels[range]+' · '+short(r.totalTokens)+' Token'},'summary'),
      gl('div',{style:{marginTop:8},children:body},'body')
    ]}):body});
}

// These selectors require a populated portal. An SSH draft can still have a
// local panel and an empty seat; its native layout must not move. Keep the
// composer, Clawd and suggestion elements mounted, including their refs.
const quietSeat='[data-mp-welcome-slot="quiet"]:not(:empty)';
const usualSeat='[data-mp-welcome-slot="usual"]:not(:empty)';
const head=`.flex:has(> .epitaxy-chat-panel-body ${quietSeat})`;
const greeting=`.flex:has(> ${quietSeat})`;
const stack=`:is(${greeting},${usualSeat})`;
const welcomeStyles=`
[data-mp-welcome-slot]:empty { display:none }
[data-mp-welcome-slot] { min-width:0; flex:none; container:mp-usage / inline-size; -webkit-app-region:no-drag }
/* Let the native header, suggestions and composer share one centered column.
   The card starts on its left edge, never at a window or sidebar offset. */
.flex:has(> .flex > .epitaxy-chat-panel-body [data-mp-welcome-slot]:not(:empty)):has(> [data-epitaxy-chat-column] [data-code-composer-column="landing"]) {
  --chat-column-measure:54.75rem;
}
[data-epitaxy-transcript-region] > .overflow-y-auto:has(${usualSeat}) { scrollbar-gutter:auto }
${usualSeat} { order:-1; align-self:flex-start }
${head} { flex:1 1 0%; min-height:0 }
${head} + [data-epitaxy-chat-column] { order:1 }
${head} + [data-epitaxy-chat-column] + [class*="container:code-foot_"] {
  flex:0 1 clamp(4.25rem,100% - 33rem,11rem);
}
${stack} {
  display:flex; flex-direction:column; justify-content:flex-start; margin:0 auto 0 0;
  width:min(100%,clamp(22rem,50%,27.5rem)); padding:clamp(12px,2.4vh,24px) 0 12px; gap:10px;
}
${greeting} { overflow-y:auto }
${greeting} > :first-child { flex:none; justify-content:flex-start }
${greeting} .mx-24 { margin-inline:0 }
${stack} :is([data-greeting-seat],[data-greeting-line]) {
  min-height:0 !important; flex-basis:auto !important; justify-content:flex-start; text-align:start;
}
${stack} [data-greeting-line] {
  font-size:1.125rem !important; line-height:1.375rem !important; font-weight:550;
  white-space:normal; overflow-wrap:anywhere; letter-spacing:-.02em;
}
@container code-head (height < 7rem) {
  ${greeting} { padding-block:4px }
  ${greeting} > :first-child { display:none }
}
[data-testid="mp-code-welcome-usage"] dl { grid-template-columns:repeat(3,minmax(0,1fr)) }
@container mp-usage (width < 21rem) {
  [data-testid="mp-code-welcome-usage"] dl { grid-template-columns:repeat(2,minmax(0,1fr)) }
}
.mp-usage-calendar {
  --mp-gap:3px; --mp-empty:light-dark(#e2e5ec,#41444d); --mp-full:light-dark(#2059b6,#3c6dd4);
  margin-top:10px; overflow-x:auto; overscroll-behavior-x:contain; scrollbar-width:thin;
}
.mp-usage-calendar > div { display:grid; grid-auto-flow:column; gap:var(--mp-gap) }
.mp-usage-calendar span {
  width:100%; aspect-ratio:1; border-radius:3px; background:var(--mp-empty);
  background:color-mix(in srgb,var(--mp-full) var(--mp-heat,0%),var(--mp-empty));
}
.mp-usage-calendar span[title]:not([aria-hidden]):hover { outline:1px solid currentColor; outline-offset:-1px }
.mp-usage-fact { margin-top:9px; color:var(--cds-text-secondary,inherit); text-align:start; overflow-wrap:anywhere }
button.mp-usage-fact { display:flex; align-items:center; gap:4px; cursor:pointer; width:100%; border-radius:4px }
button.mp-usage-fact > :last-child { margin-inline-start:auto; font-size:15px; opacity:.65 }
button.mp-usage-fact:is(:hover,:focus-visible) { color:var(--cds-text-primary,inherit) }
`;

const layouts=[
  {panel:403,phase:'In',fresh:'qo',draft:'me',store:'or',use:'bQ',start:'uh',controls:'wp',
    blank:'Ue',panelPhase:'R',end:402,quiet:'jW("div","flex min-h-0 flex-wrap content-start justify-center gap-y-9 after:content-[\'\']",Jl("div",{ref:s,className:c,...l,children:u}))'},
  {panel:410,phase:'Ln',fresh:'Qo',draft:'me',store:'cr',use:'bQ',start:'xh',controls:'kp',
    blank:'qe',panelPhase:'z',end:409,quiet:'It(r?nw:B7,{})'},
  {panel:446,phase:'Nn',fresh:'Wo',draft:'le',store:'rr',use:'jpV',start:'sh',controls:'wp',
    blank:'Ge',panelPhase:'z',end:445,quiet:'e',legacy:true}
];
const basename=key=>key.split('/').at(-1);
const declarations=(...fns)=>fns.map(fn=>fn.toString()).join('\n')+'\n';

export function statsCard(view,files){
  function locate(...markers){
    const hits=[...view.entries].filter(([k,v])=>/^assets\/v\d+\/[\w.-]+\.js$/.test(k)&&markers.every(m=>v.bytes.includes(m)));
    assert.equal(hits.length,1,'无法唯一定位 Code 欢迎页模块：'+markers[0]);
    const key=hits[0][0],body=files.get(key)??view.read(key);
    assert(!body.includes('MagpieWelcome'),'无法重复适配 Code 欢迎页');
    return [key,body];
  }
  const [code,root]=locate('function Dy({sessionId','QE as gjF');
  const [panel,head]=locate('"data-quiet-greeting"','"data-code-composer-column"');
  const [stats,body]=locate('"epitaxy-stats-card"','"epitaxy_stats_charts"');
  const [query,hook]=locate('getCodeStats','function QE(');
  const [catalog,models]=locate('function gG(){return QK.current?.modelSelectorConfig}');
  const frame=root.match(/import\{[^}]*FJ as Ka8,[^}]*gl as YcP,[^}]*\}from"\.\/(vendor-frame-[\w-]+\.js)"/)?.[1];
  assert(frame&&[panel,stats,query,catalog].every(k=>k.split('/')[1]===code.split('/')[1]),'不支持的 Code 欢迎页依赖');
  const react=view.read(code.slice(0,code.lastIndexOf('/')+1)+frame);
  const layout=layouts.find(x=>head.includes(`function pa(e){var $=J9(${x.panel}),`));
  assert(layout,'不支持的 Code 欢迎页面板');
  const {phase,fresh,draft,store,use,start,controls,blank,panelPhase,end,quiet,legacy}=layout;
  const queryImport=root.match(/import\{[^}]*\bQE as gjF\b[^}]*\}from"\.\/([\w.-]+)"/)?.[1];
  assert(['pd','SI','Kw','GW','FP','_T','eK'].every(n=>new RegExp(`export\\{[^}]*\\b${n}[,}]`).test(react))&&
    [head,body].every(text=>text.includes(`from"./${frame}"`))&&head.includes('It=gl')&&
    root.includes('function Dy({sessionId:e,hasDraftEntry:t,phase:n}){return!e&&!t&&n!=="spawning"}')&&
    /import\{[^}]*Ki as AvJ,[^}]*,pT,[^}]*\}from"\.\/vendor-all-/.test(root)&&root.includes(`${use}=AvJ` )&&
    queryImport===basename(query)&&hook.includes('queryKey:["epitaxy","code-stats"]')&&
    hook.includes('HV.safeParse(')&&hook.includes('getCodeStats===void 0||i&&!r))return r??null')&&
    /export\{[^}]*\bQE[,}]/.test(hook)&&/export\{[^}]*\bgG[,}]/.test(models)&&
    /export\{[^}]*\bQK[,}]/.test(models)&&/\{subscribe:\w+,notify:\w+\}=QK/.test(models)&&
    body.includes(`${legacy?'import':'from'}"./${basename(catalog)}"`),'不支持的 Code 用量数据接口');
  const check=(text,key,p)=>new RegExp(`\\b${key}=J3\\([^)]*\\)\\?K3\\([^)]*Dy\\(\\{sessionId:\\w+,hasDraftEntry:\\w+,phase:${p}\\}\\)\\)`).test(text);
  assert(check(head,blank,panelPhase)&&check(root,fresh,phase)&&root.includes(`${use}(${store},FiB)`)&&
    root.includes(`scopeStore:${store},`)&&root.includes(`draft:${draft},`)&&root.includes(`draftStartIntent:${draft}.startIntent` )&&
    root.includes(`envType:${draft}.envType,currentSshConfig:${draft}.currentSshConfig,draftRemote:${draft}.draftRemote`)&&
    head.includes('initialSessionId:i,sessionType:a="local"')&&head.includes('isSpawnPending:')&&
    head.includes('&&It(X4,')&&head.includes('children:It(Uw,{slotRef:')&&
    /function B7\(e?\)\{var \$=J9\(/.test(head)&&head.includes('W8pMCdh9hq')&&
    head.includes('[scrollbar-gutter:stable_both-edges]')&&head.includes('--chat-column-measure:41rem'),
    '不支持的 Code 空白会话判断');
  const valid=legacy?'Wo':'As';
  assert(['IE={all:null,"7d":7,"30d":30}',`function xR(e,t,n){var r=IE[t],i=r===null?null:eA(Ue(n)-(r-1)),a=e=>${valid}(e)!==null&&(i===null||e>=i),o=e.dailyActivity.filter(e=>a(e.date))`,
    'modelTotals:m,chartDays:s','xR(t,s,l)','rc=pT','Zd=Ln','Yu(t.model)','Zt("all")','l=rz()',
    'function TX(e,t)','function Cd(e,t)','function jK(e,t)','function yF(e)','kind:"book"','{weeks:u,monthLabels:',
    'GO=M7(',legacy?'W_=M7(':'sb=M7(','MhkNpqS9lF','wZhK55uN+b','z2/BwrFUvx'].every(x=>body.includes(x)),
    '不支持的 Code 统计聚合');

  // The provider wraps the *result* of pa, outside the compiled memo cache.
  // X4 and Uw only add a stable child; refs and greeting handlers stay native.
  const result=head.match(/return G2\(\$,\d+,aC\(VI,\{remote:\w+,engineOnHost:\w+,isShared:\w+,sessionId:\w+,snapSessionToBottom:\w+,children:\w+\([\w,]+\)\}\)\)/)?.[0];
  assert(result?.startsWith(`return G2($,${end},`),'无法定位 Code 面板返回值');
  let greeting=once(head,result,`return gl(mpWelcomeScope.Provider,{value:magpieWelcomeStore(e,${blank},${panelPhase}),children:${result.slice(7)}})`);
  const prefix='[@container_code-head_(max-height:6.4rem)]:hidden",';
  greeting=once(greeting,prefix+quiet+')',prefix+`An(${quiet},It(MagpieWelcomeSlot,{quiet:!0})))`);
  // Uw's measuring ref destructures its first two children as spacer and
  // environment picker. Only change the visual order, never those indices.
  const usual=legacy?'Tx(a,o)':'o8(r,i)';
  greeting=once(greeting,'flex min-h-full w-full flex-col pb-6",'+usual,
    'flex min-h-full w-full flex-col pb-6",'+usual.slice(0,-1)+',It(MagpieWelcomeSlot,{}))');
  greeting+=`\nimport{pd as mpCallback}from"./${frame}";\nconst mpWelcomeScope=eK(null);\n`+
    declarations(magpieWelcomeStore,magpieWelcomeRef,MagpieWelcomeSlot);

  // Keep wp/kp mounted in the same position through draft -> spawning. The
  // native parent already tracks this exact expression in its dependency list.
  const startAt=`${start}=(${phase}==="draft"||${phase}==="spawning")&&`;
  let content=once(root,startAt+controls+',',startAt+`VC(hx,[${controls},magpieLocalDraft(${fresh},${phase},${draft})&&YcP(MagpieWelcomePortal,{store:${store}})]),`);
  content+=`\nimport{FP as mpLazy,GW as mpSuspense}from"./${frame}";\nconst mpUseStore=${use};\n`+
    `const MpWelcomeCard=mpLazy(()=>import("./${basename(stats)}").then(m=>({default:m.MagpieWelcome}),()=>({default:MagpieWelcomeNotice})));\n`+
    declarations(magpieLocalDraft,mpWelcomeTarget,mpWelcomeHeading,MagpieWelcomePortal,MagpieWelcomeNotice,MagpieWelcomeQuery);
  const ranges=legacy?'{...W_,all:Wn.rangeAll}':'sb';
  const extra=`\nimport{gG as mpCatalog,QK as mpModelStore}from"./${basename(catalog)}";\nimport{SI as mpMemo,Kw as mpSnapshot}from"./${frame}";\n`+
    `const mpValidDay=${valid},mpRanges=${ranges};\n`+
    declarations(magpieCodeModel,magpieStatsName,magpieActivity,mpWelcomeLabels,magpieCalendar,MagpieActivityGrid,
      mpBookComparison,MagpieComparison,mpWelcomeSize,MagpieWelcome)+'export{MagpieWelcome};\n';
  // Patch only the existing linked Code stylesheet, never a global user style.
  const index=files.get('index.html')??view.read('index.html');
  const sheets=[...index.matchAll(/<link rel="stylesheet"[^>]+href="\/(assets\/v\d+\/[\w.-]+\.css)"/g)]
    .map(([,key])=>key).filter(key=>view.entries.get(key)?.bytes.includes('@container code-head'));
  assert.equal(sheets.length,1,'无法唯一定位 Code 欢迎页样式');
  const [style]=sheets,css=files.get(style)??view.read(style);
  assert(css.includes('container:code-head/size')&&!css.includes('data-mp-welcome-slot')&&
    ['epitaxy-chat-panel-body','container:code-foot_','"data-epitaxy-chat-column"'].every(x=>head.includes(x)),
    '不支持的 Code 欢迎页布局');
  files.set(panel,greeting);files.set(code,content);files.set(stats,body+extra);files.set(style,css+welcomeStyles);
  return {panel,code,stats,query,catalog,style};
}
