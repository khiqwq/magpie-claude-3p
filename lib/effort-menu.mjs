import assert from 'node:assert/strict';
import {once} from './edition.mjs';

// Restrict the native Code catalogue and its write validator in the same
// place. Never synthesize an effort, widen a cap or discard a mode setting.
export function magpieOfferedEffort(surface,id,thinking,levels){
  if(surface!=='code'||!thinking?.effort_options?.length||!levels)return thinking;
  const options=levels.get(id.replace(/\[1m\]$/i,''));
  if(!options)return thinking;
  const kept=thinking.effort_options.filter(o=>options.includes(o.id));
  if(kept.length===thinking.effort_options.length)return thinking;
  if(!kept.length)return;
  return {...thinking,effort_options:kept};
}
export function wireEffortCatalog(text){
  // This resolver is shared by model listing, persisted thinking validation
  // and per-session defaults, after the application's own model restrictions.
  const hits=[...text.matchAll(/function ([\w$]+)\(e,t,n\)\{return ([\w$]+\(([\w$]+)\(e,t,n\),[\w$]+\(t,n\)\))\}function \3\(e,t,n\)\{let r=[\w$]+\(t\),i=[\w$]+\(e,r,n\)\?\?[\w$]+\(e,r,n\);return e===[\w$]+\?[\w$]+\(i\):i\}/g)];
  assert.equal(hits.length,1,'无法唯一识别 Code 思考强度接口');
  const [match,fn,call]=hits[0];
  assert(text.includes(`=${fn}(t,a.id,e),v={id:a.id,name:p,description:g,thinking:`)&&text.includes(`=${fn}(t,e,r),a=`),'强度列表和校验器不匹配');
  return once(text,match,magpieOfferedEffort.toString()+'\n'+match.replace(call,()=>`magpieOfferedEffort(e,t,${call},magpie3PModels.levels)`));
}

// Identify local gateway aliases when resolving labels in Code usage stats.
export function magpieCodeModel(model){
  return /^(?:mythos-magpie-\d{10}|magpie-\d{10}\.anthropic\.claude-[\w-]+|(?:anthropic\/)?magpie-\d{10})(?:\[1m\])?$/i.test(model?.id??'');
}

// Use each native popup's own footer. Never split a mobile inline
// list, a preset, or a layout that already has its own separate effort trigger.
export function magpiePinEffort(config,model){
  return !!config?.mpCodeEffort&&!config.effortPreset&&!['inline','separate'].includes(config.thinkingStyle)&&!model?.disabled&&
    /^(?:mythos-magpie-\d{10}|magpie-\d{10}\.anthropic\.claude-[\w-]+)(?:\[1m\])?$/i.test(model?.id??'')&&
    model.thinking?.effort_options?.filter(o=>!o.disabled&&!o.disabled_reason).length>1;
}

// Bound to the renderer's own context, JSX helpers and components below.
// The native search field, scroll area, host rows and any existing footer are
// preserved. Split only this popup's own row, not a nested/standalone selector.
function magpieEffortPopup({mpRef,mpPlain,...props}){
  const root=pt('Popup'),{config,model}=root.data??root;
  const Popup=mpPlain?fe:fH;
  if(!magpiePinEffort(config,model))return gl(Popup,{...props,ref:mpRef});
  const footer=oq(mpEffortSlot.Provider,{model,footer:true},gl(ro,{}));
  const body=children=>oq(mpEffortSlot.Provider,{model,footer:false},children);
  return gl(Popup,{...props,ref:mpRef,footer:An(props.footer,footer),
    children:mpPlain?body(props.children):(...args)=>body(props.children(...args))});
}

export function effortMenu(view,files){
  function moduleWith(...markers){
    const hits=[...view.entries].filter(([k,item])=>/^assets\/v\d+\/[\w.-]+\.js$/.test(k)&&markers.every(m=>item.bytes.includes(m)));
    assert.equal(hits.length,1,'无法唯一识别 Code 模型菜单');
    const key=hits[0][0],src=files.get(key)??view.read(key);
    assert(!src.includes('mpCodeEffort'),'无法重复适配思考强度');
    return [key,src];
  }
  const [code,host]=moduleWith('"data-testid":"epitaxy-cds-model-selector"','onEffortPicked:','effortLocked:');
  const imports=[...host.matchAll(/import\{Lj,pm,t6(?:,zu)?\}from"\.\/(shared-\d+-[\w-]+\.js)"/g)];
  assert.equal(imports.length,1,'无法确定 Code 选择器来源');
  const popup=code.slice(0,code.lastIndexOf('/')+1)+imports[0][1];
  const src=files.get(popup)??view.read(popup);
  assert(!src.includes('mpEffortSlot')&&src.includes('"data-effort-id"')&&src.includes('pt("Popup")')&&src.includes('pt("Effort")')&&
    src.includes('beforeSearch:t,footer:i')&&src.includes('oq(Mr.Provider,')&&src.includes('function ro(e)'),'不支持的原生强度菜单');
  assert(host.includes('showEffortSection:g,')&&host.includes('effortLocked:w=!1,')&&host.includes('disabled:c,contextModel:l'),'不支持的 Code 强度限制');
  const anchors=[...host.matchAll(/disabled:c,shapedCatalog:[\w$]+,config:([\w$]+),effortSliderOverlay:/g)];
  assert.equal(anchors.length,1,'无法确定 Code 强度配置');
  const [anchor,config]=anchors[0];
  // Keep the original popup, including its header, search and host rows. The
  // footer renders the same native List with only its effort group selected.
  // Read the extra context unconditionally, before any search early return.
  let body=src;
  const patch=(needle,replacement)=>{body=once(body,needle,replacement);};
  if(src.includes('An("effort",t,o?.thinkingStyle!=="inline")')){
    assert(src.includes('var Of=ED(null),_O=ED(!1),Mr=ED("")')&&src.includes('levels:c,level:l,modes:u,model:d,size:f')&&src.includes('An(gl(Fa,{}),'));
    if(src.includes('function Pp(e){let $=J9(48),')){
      // With effort presets the native popup uses the memoized `j` group.
      // Leave the host's own preset path, inline layout and memo indices intact.
      assert(src.includes('c9 as M2,')&&src.includes('VC as Cn,')&&src.includes('D=s?.effortPreset,')&&
        src.includes('D?.renderEntry({effortRows:T?O:A,inline:T,requested:!!x})??j'),'不支持的强度预设布局');
      patch('M2(fH,{..._,ref:t,searchLabel:p,beforeSearch:i||void 0,','M2(magpieEffortPopup,{..._,mpRef:t,searchLabel:p,beforeSearch:i||void 0,');
      patch('function Pp(e){let $=J9(48),','function Pp(e){let mpPart=_T(mpEffortSlot),$=J9(48),');
      const end='M;return J5($,27,s?.settingsStyle,g,j,A,x,i,T,C,p,n,D,h,O)?';
      patch(end,'M;if(mpPart&&mpPart.model===d){if(mpPart.footer)return j&&Cn(hx,An(gl(Fa,{}),j));j=null}'+end.slice(2));
    }else{
      patch('gl(fH,{..._,ref:t,searchLabel:p,beforeSearch:i||void 0,','gl(magpieEffortPopup,{..._,mpRef:t,searchLabel:p,beforeSearch:i||void 0,');
      patch('function Pp(e){let $=J9(41),','function Pp(e){let mpPart=_T(mpEffortSlot),$=J9(41),');
      const end='A;return J5($,22,s?.settingsStyle,g,k,x,i,T,C,p,n,E,h,D)?';
      patch(end,'A;if(mpPart&&mpPart.model===d){if(mpPart.footer)return k&&VC(hx,An(gl(Fa,{}),k));k=null}'+end.slice(2));
    }
  }else{
    // 19.9903's native effort group already includes its own separator.
    assert(src.includes('var l$=ED(null),pB=ED(!1),Mr=ED(null)')&&src.includes('L=c?.thinkingStyle==="separate"?[]:um(I)')&&src.includes('r.pickEffort('));
    patch('gl(fH,{...s,ref:t,"data-cds":"ModelSelector",','gl(magpieEffortPopup,{...s,mpRef:t,"data-cds":"ModelSelector",');
    patch('function lH(e){let $=J9(70),','function lH(e){let mpPart=_T(mpEffortSlot),$=J9(70),');
    const end='return N5($,61,Ae,Ee,ke,ae,ye,se,Ce,Oe,0)';
    patch(end,'if(mpPart&&mpPart.model===I){if(mpPart.footer)return Ee;Ee=null}'+end);
  }
  // The short-list branch receives elements directly, without a search callback.
  const plain=src.includes('function lH(e){let $=J9(70),')?
    '(fe,{...s,header:i,initialFocus:a,onMouseDown:o,ref:t,"data-cds":"ModelSelector"':
    '(fe,{..._,...s&&{"data-cds-model-selector-digits":""},ref:t,header:i,children:oq(_O.Provider,s,m)';
  patch(plain,plain.replace('(fe,','(magpieEffortPopup,').replace('ref:t','mpRef:t,mpPlain:!0'));
  files.set(code,once(host,anchor,anchor.replace('config:'+config,()=>`config:{...${config},mpCodeEffort:!!g&&!w&&!c}`)));
  files.set(popup,body+'\nconst mpEffortSlot=ED(null);\n'+magpiePinEffort.toString()+'\n'+magpieEffortPopup.toString()+'\n');
  return {code,popup};
}
