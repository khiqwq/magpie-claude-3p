"""Exercise the shipped picker, local save, startup and Computer use section in isolation.
No account or real profile. The 3P /api/account_profile persistence endpoint is a
memory fixture. All modules and catalogs are read from the built edition, never online.
"""
import hashlib, json, pathlib, re, struct, subprocess, sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parents[1]
assert json.loads(subprocess.check_output([str(root/'Claude-3P.exe'),'--verify-edition']))['ok']
folder=json.loads(subprocess.check_output([str(root/'Claude-3P.exe'),'--probe']))['editionFolder']
assert re.fullmatch(r'Claude-3P-19\.28495\.1-local-[0-9a-f]{16}',folder)
archive = open(root/folder/'resources'/'ion-dist.asar', 'rb')
_, header, _, size = struct.unpack('<4I',archive.read(16))
assert 0 < size < 16000000
files = json.loads(archive.read(size))

def load(name):
    e=files
    for part in name.split('/'): e=e['files'][part]
    assert 0 <= e['size'] < 16000000 and not e.get('unpacked')
    archive.seek(8+header+int(e['offset']))
    data=archive.read(e['size'])
    assert hashlib.sha256(data).hexdigest()==e['integrity']['hash']
    return data

index=load('index.html').decode()
meta=re.search(r'<meta name="i18n-catalogs"[^>]+>',index)[0]
html=re.search(r'<html [^>]+>',index)[0]
css=''.join(re.findall(r'<link rel="stylesheet"[^>]+>',index))
first_paint=next(t for t in re.findall(r'<script\b[^>]*>([\s\S]*?)</script>',index) if 'spa:locale' in t)
assert 'zh-Hans:' in meta and 'zh-Hant:' in meta
fixture='<!doctype html>'+html+'<head><meta charset="utf-8">'+meta+css+'<script>'+first_paint+'''</script></head>
<body style="padding:24px;background:#f2f2f0;color:#272724;font:15px system-ui">
<main style="margin:auto;width:760px;max-width:100%;border-radius:14px;background:white;padding:24px">
<p style="font-size:13px;color:#666;margin-bottom:16px">Claude 3P · 19.28495.1 ｜ 原语言选择器离线测试 · 非当前主窗口</p>
<div id="panel"></div></main></body></html>'''
app='''async (report) => {
    const features=report?.appFeatures;
    if(features){
        window.preferenceWrites=[];
        window['claude.settings']={
            DesktopInfo:{getSystemInfo:async()=>({platform:'win32'})},
            AppFeatures:{getSupportedFeatures:async()=>features},
            AppPreferences:{getPreferences:async()=>({chicagoEnabled:false}),setPreference:async(...args)=>preferenceWrites.push(args)}
        };
    }
    const {gl,yq,Zt:useState}=await import('/assets/v1/vendor-frame-Btj-JfZn.js');
    const {HY:Configuration,oW,iq,os:Provider,eP,cz:useDesignLabels}=await import('/assets/v1/shared-160-BIH73t7n.js');
    const {zL:Labels}=await import('/assets/v1/shared-frame-Bs0uwzRs.js');
    const {Vi:QueryProvider,wu:QueryClient}=await import('/assets/v1/vendor-query-CabmaSTv.js');
    const {rE:Kg,Xc,Fe,sD,UT}=await import('/assets/v1/shared-0-CqueWY91.js');
    const {dQ,uL,JM}=await import('/assets/v1/shared-3-VXq7CjKe.js');
    const {Ci,loadCatalog:to,Te,ka}=await import('/assets/v1/shared-32-CLCvoFlx.js');
    const {pT,ws}=await import('/assets/v1/vendor-all-0-DFMKGCIN.js');
    const {LanguagePickerLazyBody:Picker}=await import('/assets/v1/c49da61a8-8LXsBi1P.js');
    const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
    if (!eP.includes('zh-Hans') || Fe('zh-Hans')!=='zh-Hans' || sD('zh-Hans')!=='zh-Hans' || uL('zh-Hans')!=='zh-Hans') throw Error('catalog not selectable');
    const profile=await (await fetch('/api/account_profile')).json();
    Te(profile,dQ);
    const data=async (locale)=>{
        const publicData=ka(locale)??await to(locale);
        const merged=JM({publicData,bootstrapData:{},isPublicError:false,isBootstrapFetching:false,bootstrapIsLive:true,fetchLocale:locale,targetLocale:locale,bootstrapErrored:false,liveMessagesLocale:Kg.getState().messagesLocale,liveMessages:Kg.getState().messages});
        Kg.getState().setGatedMessages(merged.messages,merged.gates,merged.locale);
    };
    await data(Kg.getState().localeOverride??dQ);
    Kg.subscribe((s,old)=>{if(s.localeOverride && old.localeOverride!==s.localeOverride)data(s.localeOverride)});
    window.testLocale=()=>[dQ,Kg.getState().localeChoice,Kg.getState().messagesLocale,localStorage.getItem('spa:locale'),document.documentElement.lang,window.__FIRST_PAINT_LOCALE__];
    function Words(){
        const intl=pT();const label=(id,defaultMessage)=>intl.formatMessage({id,defaultMessage});
        return gl('section',{children:[gl('h2',{style:{fontSize:'21px',fontWeight:600},children:label('qapewxNreP','Choose your language')},'heading'),gl('p',{id:'sample',style:{margin:'10px 0 22px',color:'#666'},children:[label('jqhhMImrPt','Settings'),label('HIc5BpkJZP','New session'),label('NO0ntvw8Y2','Search sessions')].join(' · ')},'words'),gl(Picker,{onClose:()=>{}},'picker'),gl(Ci,{},'save')]});
    }
    let Panel=Words;
    if(features){
        const {ve,yT}=await import('/assets/v1/ca537d078-Y6BcrYQr.js');
        const {zY}=await import('/assets/v1/c73ae8bdc-l-vfe2XD.js');
        const {JJ:gO}=await import('/assets/v1/shared-8-GEyX1HjV.js');
        UT();
        const prefs=await window['claude.settings'].AppPreferences.getPreferences();
        const {MagpieVoiceSetting}=await import('/assets/v1/c71860c77-Badpl_bk.js');
        const {listSettings}=await import('/assets/v1/c1f5082e6-CGOyZLwQ.js');
        const {GG}=await import('/assets/v1/ca70367aa-BHXRLE-A.js');
        const intl={locale:profile.locale,messages:{},formatMessage:m=>m?.defaultMessage??m?.id??''};
        const index=listSettings(intl,{listed:new Set(['desktop']),questionsOff:new Set(),remoteControl:[],coworkRows:[],desktop:true,platform:'win32',features,local:true});
        window.voiceEntries=index.filter(item=>item.id==='magpie-local-voice');
        Panel=function DesktopSettings(){
            const ready=gO(), W=ve(), G=zY('capabilities')!==undefined;
            return gl('section',{'data-resolved':ready?.rolloutStatus,children:[
              gl(GG,{id:'general-desktop',title:'桌面应用',children:gl(MagpieVoiceSetting,{})},'local-voice'),
              W.show&&prefs&&!G?gl(yT,{appPreferences:prefs,unavailableReason:W.unavailableReason},'controls'):null]});
        };
    }
    if(report?.composer){
        const {tQ:Selector}=await import('/assets/v1/shared-19-Bb6vv9rz.js');
        const {EditorView,makeEditor}=await import('/assets/v1/shared-21-BS57fuCx.js');
        const editors={chat:makeEditor(),code:makeEditor()};
        window.draft=kind=>editors[kind].state.doc.text;
        const levels=['low','medium','high','xhigh','max'].map((id,i)=>({id,name:['低','中','高','超高','最高'][i],
            description:['快速回答简单问题','轻量日常任务','适合日常工作的平衡选择','复杂、细致的工作','处理最难的问题，耗时最长'][i],
            ...(id==='high'&&{recommended:true,badge:{message:'推荐',variant:'neutral'}})}));
        const catalog={models:Array.from({length:66},(_,index)=>({id:'mythos-magpie-'+String(index).padStart(10,'0')+'[1m]',
            name:index===0?'Astra · 离线示例':`模型 ${index}`,section:'main',thinking:index===2?undefined:{
              description:'提高思考强度可获得更详尽的回答，但耗时更长，消耗的令牌也更多。',effort_options:index===1?levels.slice(0,3):levels}}))};
        window.picks=[];window.submits=0;
        function Composer(){
            const [state,set]=useState({id:'code',model:catalog.models[0].id,thinking:{type:'effort',effort:'high'}});
            const [toggle,setToggle]=useState(false);
            const box=kind=>gl('div',{className:kind==='code'?'epitaxy-prompt':'','data-cds':kind==='chat'?'ChatComposer':undefined,
                style:{border:'1px solid #ccc',borderRadius:16,marginBlock:12,padding:'12px 14px'},children:[
                    gl(EditorView,{editor:editors[kind],'data-testid':kind==='chat'?'chat-input':'code-prompt-input',role:'textbox','aria-label':kind,style:{minHeight:40,outline:'none'}},'editor'),
                    gl('div',{style:{display:'flex',alignItems:'center',gap:8},children:[gl('span',{style:{marginRight:'auto',color:'#666'},children:kind==='chat'?'Chat':'Code'},'tag'),
                      window.makeMicSlot(gl,kind),gl('button',{'aria-label':'发送',style:{background:'#c96545',color:'white',borderRadius:9,width:32,height:32,fontSize:22},onClick:()=>submits++,children:'↑'},'send')]},'controls')]},kind);
            return gl('section',{children:[box('chat'),box('code'),gl(Selector,{catalog,state,onStateChange:(value,change)=>{picks.push(change);set(value)},
                effortToggle:{label:'Ultracode',description:'大型编程任务',checked:toggle,onCheckedChange:setToggle},
                config:{mpCodeEffort:true,shortcuts:true,overflowStyle:'inline',overflowSearch:true},triggerVariant:'pill',side:'top',align:'start','data-testid':'effort-trigger'},'model')]});
        }
        Panel=()=>gl(Labels.Provider,{value:useDesignLabels(),children:gl(Composer,{})});
    }
    function Scope(){
        const locale=Kg(s=>s.messagesLocale),messages=Kg(s=>s.messages),target=Kg(s=>s.localeOverride);
        return gl(iq,{value:{ready:locale,target},children:gl(oW,{value:messages,children:gl(Provider,{locale,children:gl(Panel,{})})})});
    }
    const errors={addError:(msg,details)=>console.error('picker error',msg?.id,details?.error?.message)};
    let body=gl(Xc,{value:errors,children:gl(Scope,{})});
    if(features){
        const growthbook={getFeatures:()=>report.web,getForcedFeatures:()=>new Map(),evalFeature:key=>{
            const value=report.web[key]?.defaultValue??null;
            return {value,on:!!value,off:!value,source:key in report.web?'defaultValue':'unknownFeature'};
        }};
        body=gl(ws.Provider,{value:{growthbook},children:body});
    }
    yq(document.querySelector('#panel')).render(gl(Configuration,{config:{applicationType:'claude-dot'},children:gl(QueryProvider,{client,children:body})}));
    return eP;
}'''
profile={'locale':'en-US'}
saves=[]
loaded=set()
# Re-export internal bindings only in this offline, memory-only route.
# The real application bundles and native search implementation stay intact.
voice_panel='assets/v1/c71860c77-Badpl_bk.js'
voice_index='assets/v1/c1f5082e6-CGOyZLwQ.js'
def route(req):
    u=urlsplit(req.request.url);p=u.path[1:];method=req.request.method
    if u.scheme!='https' or u.netloc!='localhost':return req.abort()
    if p=='api/account_profile':
        if method=='PUT':
            changes=req.request.post_data_json
            assert set(changes)=={'locale'} and changes['locale'] in ('en-US','zh-Hans','zh-Hant','fr-FR'),changes
            saves.append(changes['locale']);profile.update(changes)
        else:assert method=='GET'
        return req.fulfill(json=profile)
    if method!='GET':return req.abort()
    if not p:return req.fulfill(content_type='text/html; charset=utf-8',body=fixture)
    if re.fullmatch(r'assets/v1/[a-zA-Z0-9_$-]+\.(js|css|woff2)',p) or re.fullmatch(r'i18n/(dynamic/)?(zh-Hans|zh-Hant|fr-FR|en-US)\.json',p):
        try:b=load(p)
        except KeyError:return req.abort()
        if p=='assets/v1/shared-32-CLCvoFlx.js':b+=b'\nexport {oC as loadCatalog};'
        if p=='assets/v1/shared-21-BS57fuCx.js':b+=b'\nexport {lY as EditorView};export function makeEditor(){return new gf(JX([]),au())}'
        if p==voice_panel:b+=b'\nexport {MagpieVoiceSetting};'
        if p==voice_index:b+=b'\nexport {bF as listSettings};'
        if p.startswith('i18n/') and u.query:assert u.query=='v='+hashlib.sha256(b).hexdigest()[:12]
        loaded.add(p);return req.fulfill(content_type={'js':'text/javascript','css':'text/css','woff2':'font/woff2','json':'application/json'}[p.split('.')[-1]],body=b)
    return req.abort()

with sync_playwright() as pw:
    def launch(storage=None):
        browser=pw.chromium.launch(channel='msedge',headless=True)
        ctx=browser.new_context(locale='en-US',storage_state=storage,service_workers='block',viewport={'width':868,'height':650},device_scale_factor=1.25)
        ctx.route('**/*',route)
        return browser,ctx
    def render(ctx):
        page=ctx.new_page();page.set_default_timeout(8000)
        page.on('pageerror',lambda e:print('React:',str(e)[:240], e.stack[:500] if e.stack else ''))
        page.on('console',lambda c:print('Console:',c.text[:190]) if c.type=='error' and 'Failed to load resource' not in c.text else None)
        page.goto('https://localhost/');languages=page.evaluate(app)
        assert len(languages)==len(set(languages))==13
        page.wait_for_selector('button[role="radio"][lang="zh-Hans"]')
        assert page.get_by_role('radio').count()==13
        return page
    def selected(page,lang):
        page.wait_for_function('s=>document.querySelector(`button[role=radio][lang="${s}"]`)?.getAttribute("aria-checked")==="true"',arg=lang)
        assert page.locator('[role=radio][aria-checked=true]').count()==1
        assert page.evaluate('testLocale()')[2]==lang
        print('Selected',lang,page.locator('#sample').inner_text(),page.evaluate('testLocale()'))
    def switch(page,lang):
        page.locator(f'button[role=radio][lang="{lang}"]').click()
        page.wait_for_function('s=>testLocale().slice(1,5).every(v=>v===s)',arg=lang)
        selected(page,lang);assert profile['locale']==lang
    browser,ctx=launch();page=render(ctx);selected(page,'en-US')
    assert '简体中文' in page.locator('[lang="zh-Hans"][role=radio]').inner_text()
    switch(page,'zh-Hans');assert page.locator('#sample').inner_text()=='设置 · 新建会话 · 搜索会话'
    assert {'i18n/zh-Hans.json','i18n/dynamic/zh-Hans.json'}<=loaded
    storage=ctx.storage_state();browser.close()
    browser,ctx=launch(storage);page=render(ctx);selected(page,'zh-Hans')
    assert page.locator('h2').inner_text()=='选择语言'
    assert page.evaluate('testLocale()')[0::5]==['zh-Hans','zh-Hans']
    if len(sys.argv)>1:
        out=pathlib.Path(sys.argv[1]);assert not out.exists();page.locator('main').screenshot(path=out)
    assert '繁體中文' in page.locator('[lang="zh-Hant"][role=radio]').inner_text()
    switch(page,'zh-Hant');assert page.locator('h2').inner_text()=='選擇語言'
    assert {'i18n/zh-Hant.json','i18n/dynamic/zh-Hant.json'}<=loaded
    tw=ctx.storage_state();browser.close()
    browser,ctx=launch(tw);page=render(ctx);selected(page,'zh-Hant')
    assert page.evaluate('testLocale()')[0::5]==['zh-Hant','zh-Hant']
    if len(sys.argv)>3:
        out=pathlib.Path(sys.argv[3]);assert not out.exists();page.locator('main').screenshot(path=out)
    switch(page,'fr-FR');switch(page,'en-US');assert page.locator('h2').inner_text()=='Choose your language'
    page.close();page=render(ctx);selected(page,'en-US');assert saves==['zh-Hans','zh-Hant','fr-FR','en-US']
    print('Original picker OK, locale-only writes:',saves,'offline modules:',len(loaded));browser.close()

    # Compare native reports, not just platform support or search results.
    desktop=load('assets/v1/c71860c77-Badpl_bk.js')
    assert b'N=ve(),P=zY("capabilities")!==void 0' in desktop
    assert b'N.show&&l&&!P?gl(yT,{appPreferences:l,unavailableReason:N.unavailableReason}):null' in desktop
    cases=json.loads(subprocess.check_output(['node','--input-type=module','-e','''
        import {desktopFixture} from './test/desktop-fixture.mjs';
        const old=await desktopFixture(false), edition=await desktopFixture();
        console.log(JSON.stringify({legacy:old(),enhanced:edition(),disabled:edition({},{},{toolsOff:true}),blocked:edition({},{},{deviceBlocked:true})}));
    '''],cwd=root))
    profile['locale']='zh-Hans'
    browser,ctx=launch(storage)
    for name,report in cases.items():
        features=report['appFeatures']
        page=ctx.new_page();page.set_default_timeout(4000)
        page.on('pageerror',lambda e:print('React:',str(e)[:240],e.stack[:500] if e.stack else ''))
        page.goto('https://localhost/');page.evaluate(app,report)
        page.locator('#panel [data-resolved]').wait_for(state='attached')
        entries=page.evaluate('window.voiceEntries')
        assert len(entries)==1 and entries[0]['section']=='desktop' and entries[0]['label']=='本机语音',entries
        assert {'语音','听写','朗读','語音','voice'} <= set(entries[0]['searchPhrases'])
        voice=page.get_by_role('switch',name=entries[0]['label'],exact=True)
        voice.wait_for(state='visible')
        allowed=report['web'].get('3925021282',{}).get('defaultValue') is True
        assert voice.is_enabled()==allowed and voice.get_attribute('aria-checked')==str(allowed).lower()
        if allowed:
            voice.click();assert page.evaluate("localStorage.getItem('magpie.3p.voice.menu')")== 'off'
            assert voice.get_attribute('aria-checked')=='false'
            page.reload();page.evaluate(app,report);voice.wait_for(state='visible')
            assert voice.get_attribute('aria-checked')=='false'
            voice.click();assert page.evaluate("localStorage.getItem('magpie.3p.voice.menu')")== 'on'
            assert voice.get_attribute('aria-checked')=='true'
        if name=='enhanced' and len(sys.argv)>4:
            out=pathlib.Path(sys.argv[4]);assert not out.exists()
            page.locator('main p').first.evaluate('(p)=>p.textContent="3P Claude · 1.6.0 ｜ 桌面应用设置 · 离线组件验证"')
            page.locator('main').screenshot(path=out)
        print(name,'voice search →',entries[0]['label'],'switch enabled:',allowed)
        control=page.get_by_role('switch',name='启用电脑操作')
        if name=='enhanced':
            control.wait_for(state='visible')
            assert control.is_enabled() and control.get_attribute('aria-checked')=='false'
            if len(sys.argv)>2:
                out=pathlib.Path(sys.argv[2]);assert not out.exists()
                page.locator('main p').first.evaluate('(p)=>p.textContent="Claude 3P · 19.28495.1 ｜ 增强版设置组件离线测试 · 非当前主窗口"')
                page.locator('main').screenshot(path=out)
        else:assert control.count()==0
        assert page.evaluate('preferenceWrites')==[]
        print(name,features['computerUseRollout']['status'],'visible controls:',control.count())
        page.close()
    # Composer checks: use the shipped selector and slot, synthetic models and a
    # mock transport. This is not a microphone test and cannot send messages.
    page=ctx.new_page();page.set_default_timeout(5000)
    page.on('pageerror',lambda e:print('React:',str(e)[:240],e.stack[:400] if e.stack else ''))
    page.goto('https://localhost/')
    code=load('assets/v1/c33aef3f6-CH4zXcYy.js').decode()
    chat=load('assets/v1/shared-21-BS57fuCx.js').decode()
    assert code.count('magpieMicSlot(It,"code")')==2 and chat.count('magpieMicSlot(gl,"chat")')==1
    slot=code[code.rindex('function magpieMicSlot'):].strip();assert chat.endswith(slot+'\n')
    helper=subprocess.check_output(['node','--input-type=module','-e',"import {magpieMicUI} from './lib/composer-voice.mjs';console.log(magpieMicUI.toString())"],cwd=root).decode()
    page.evaluate('''()=>{
      const location={href:'app://localhost/code'};
      window.makeMicSlot='''+slot+''';window.commands=[];
      let request;
      const ipc={on:(k,fn)=>window.reply=(status,text,id=request)=>fn(null,status,text,id),send:(k,cmd,id)=>{commands.push(cmd);if(cmd==='start'){request=id;reply('listening')}}};
      ('''+helper+''')(ipc);reply('available');
    }''')
    page.evaluate(app,{'composer':True})
    page.locator('main p').first.evaluate('(p)=>p.textContent="3P Claude · 1.6.0 ｜ 原生编辑器和模型菜单 · 离线示例"')
    buttons=page.locator('[data-testid=mp-local-dictation]');buttons.last.wait_for(state='visible')
    assert buttons.count()==2
    buttons.first.evaluate('(b)=>b.click()');assert page.evaluate('commands')==[]
    for index,kind in enumerate(['chat','code']):
        field=page.get_by_role('textbox',name=kind,exact=True);field.fill('草稿：');field.press('End')
        mic=buttons.nth(index);mic.click();assert mic.get_attribute('aria-pressed')=='true'
        assert page.evaluate('commands.at(-1)')=='start'
        mic.click();assert page.evaluate('commands.slice(-2)')==['start','stop']
        page.evaluate("reply('result','今天天气很好')")
        page.wait_for_function("k=>draft(k)==='草稿：今天天气很好'",arg=kind)
        assert field.inner_text()=='草稿：今天天气很好',field.inner_text()
        mic.click();page.keyboard.press('Escape');assert page.evaluate('commands.at(-1)')=='cancel'
        page.evaluate("reply('result','late')");assert field.inner_text()=='草稿：今天天气很好'
        assert mic.bounding_box()['x']<page.get_by_role('button',name='发送').nth(index).bounding_box()['x']
    buttons.first.click();page.evaluate("reply('result','stale',1)")
    assert buttons.first.get_attribute('aria-pressed')=='true'
    page.get_by_role('textbox',name='code',exact=True).click()
    assert page.evaluate('commands.at(-1)')=='cancel'
    buttons.first.click();buttons.first.click();page.evaluate("reply('result','。')")
    assert page.get_by_role('textbox',name='chat',exact=True).inner_text()=='草稿：今天天气很好。'
    for value,count in [('off',0),('on',2)]:
        page.evaluate("v=>{localStorage.setItem('magpie.3p.voice.menu',v);dispatchEvent(new Event('mp:voice-pref'))}",value)
        assert buttons.count()==count
    assert page.evaluate('submits')==0
    print('Chat and Code: click, stop, cancel, focus loss and draft verified')
    trigger=page.locator('[data-testid=effort-trigger]');trigger.click()
    entry=page.get_by_role('menuitem',name=re.compile('^(Effort|思考强度)'))
    search=page.get_by_placeholder(re.compile('^(Search models|搜索模型)$'))
    entry.wait_for(state='visible')
    assert entry.count()==1 and not page.locator('[data-mp-effort],[data-mp-level]').count()
    assert search.get_attribute('placeholder')=='搜索模型' and '思考强度' in entry.inner_text()
    def check_layout():
        scroll=page.locator('[data-cds-sheet-scroll]').first
        before,body,after=[el.bounding_box() for el in [search,scroll,entry]]
        assert before['y']+before['height']<=body['y']+1 and body['y']+body['height']<=after['y']+1
        assert not scroll.locator('[role=menuitem][aria-haspopup]').count()
    check_layout()
    page.get_by_text('模型 65',exact=True).first.scroll_into_view_if_needed();check_layout()
    search.fill('模型 65');page.get_by_text('模型 65',exact=True).first.wait_for(state='visible')
    assert entry.is_visible() and entry.count()==1
    search.fill('无匹配的模型');assert entry.is_visible() and not page.get_by_role('menuitemradio').count()
    search.fill('');check_layout()
    options=page.locator('[data-effort-id]')
    def open_effort(count):
        entry.hover();options.first.wait_for(state='visible');assert options.count()==count
    current='high'
    for level in ['low','medium','high','max','xhigh']:
        open_effort(5)
        assert page.locator('[data-effort-id][aria-checked=true]').get_attribute('data-effort-id')==current
        if level=='low':
            toggle=page.get_by_role('menuitemcheckbox',name=re.compile('Ultracode'))
            assert toggle.is_visible() and page.get_by_text('推荐',exact=True).is_visible()
            assert page.get_by_text('快速回答简单问题',exact=True).is_visible()
            if len(sys.argv)>5:
                out=pathlib.Path(sys.argv[5]);assert not out.exists()
                page.locator('body > [role=status]').wait_for(state='detached');page.screenshot(path=out)
            for checked in ['true','false']:
                toggle.click();page.locator('[role=menuitemcheckbox][aria-checked='+checked+']').wait_for(state='visible')
            assert page.evaluate('picks.length')==0
        page.locator('[data-effort-id='+level+']').click()
        page.wait_for_function('v=>picks.at(-1)?.kind==="effort"&&picks.at(-1).effort===v',arg=level)
        current=level;search.wait_for(state='hidden');trigger.click()
    assert page.evaluate('picks.length')==5
    print('5 effort changes received by the native submenu, no model switch')
    entry.focus();page.keyboard.press('ArrowRight');options.first.wait_for(state='visible')
    page.keyboard.press('Escape');options.first.wait_for(state='hidden')
    search.fill('模型 1');page.get_by_text('模型 1',exact=True).first.click();search.wait_for(state='hidden');trigger.click()
    open_effort(3);page.keyboard.press('Escape');options.first.wait_for(state='hidden')
    search.fill('模型 2');page.get_by_text('模型 2',exact=True).first.click();search.wait_for(state='hidden');trigger.click()
    search.wait_for(state='visible');assert not entry.is_visible()
    print('Shorter effort list and no-effort model verified')
    browser.close()
archive.close()
