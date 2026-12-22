"""Offline 19.39161.4 welcome regression. Pass an isolated buildWeb ion-dist.asar.
Uses the shipped renderer with synthetic panel state and a memory-only stats bridge.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import sys
import tempfile
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

archive = open(sys.argv[1], 'rb')
_, header, _, size = struct.unpack('<4I', archive.read(16))
assert 0 < size < 16_000_000
files = json.loads(archive.read(size))


def load(name):
    entry = files
    for part in name.split('/'):
        entry = entry['files'][part]
    assert 0 <= entry['size'] < 16_000_000 and not entry.get('unpacked')
    archive.seek(8 + header + int(entry['offset']))
    data = archive.read(entry['size'])
    assert hashlib.sha256(data).hexdigest() == entry['integrity']['hash']
    return data


index = load('index.html').decode()
html = '<!doctype html>' + re.search(r'<html [^>]+>', index)[0] + '<head><meta charset="utf-8">'
html += re.search(r'<meta name="i18n-catalogs"[^>]+>', index)[0]
html += ''.join(re.findall(r'<link rel="stylesheet"[^>]+>', index))
html += '</head><body><main></main></body></html>'
panel = 'c93e87569-CoqmEriF.js'
code = 'cce09bf6c-ZeEB1rY4.js'
stats = 'cda1cd14c-DUbrT1FO.js'
exports = {panel: 'Uw, X4, cr, mpWelcomeScope, magpieWelcomeStore',
           code: 'MagpieWelcomePortal, magpieLocalDraft'}


def route(req):
    u = urlsplit(req.request.url)
    if u.scheme != 'https' or u.netloc != 'localhost' or req.request.method != 'GET':
        return req.abort()
    if u.path == '/':
        return req.fulfill(content_type='text/html; charset=utf-8', body=html)
    if not re.fullmatch(r'/assets/v1/[\w$.-]+\.(js|css|woff2)', u.path):
        return req.abort()
    name = u.path.split('/')[-1]
    if name == stats and fail_chunk:
        return req.abort()
    try:
        data = load(u.path[1:])
    except KeyError:
        return req.abort()
    if name in exports:
        data += ('\nexport {' + exports[name] + '};').encode()
    mime = {'js': 'text/javascript', 'css': 'text/css', 'woff2': 'font/woff2'}
    req.fulfill(content_type=mime[name.split('.')[-1]], body=data)


app = """async mode => {
    const alias='mythos-magpie-0000000001', other='mythos-magpie-0000000002';
    const date=new Intl.DateTimeFormat('sv-SE').format(new Date());
    const usage=inputTokens=>({inputTokens,outputTokens:0,cacheCreationInputTokens:0,cacheReadInputTokens:0});
    const data={totalSessions:7,totalMessages:100,activeDays:3,firstSessionDate:date,lastSessionDate:date,
        peakActivityHour:20,streaks:{currentStreak:1,longestStreak:1},
        dailyActivity:[{date,messageCount:4,sessionCount:1,toolCallCount:0}],
        dailyModelTokens:[{date,tokensByModel:{[alias]:30}}],
        modelUsage:{[alias]:usage(75000),[other]:usage(25000)}};
    window.calls=0;
    window['claude.web']={LocalSessions:mode==='absent'?{}:{getCodeStats:async()=>{
        calls++;
        if(mode==='pending')return new Promise(resolve=>window.finish=()=>resolve(data));
        if(mode==='invalid')return {};
        if(mode==='pattern'){
            // Four sparse calendar weeks ending Friday, 21 active days. Only
            // the offline test bridge knows this pattern, not the renderer.
            const counts=[10,650,1240,260,280,990,20,30,20,10,15,255,45,10,15,0,0,0,0,0,12,25,20,0,240,705,73];
            const dailyActivity=counts.flatMap((messageCount,i)=>messageCount?[{
                date:new Date(Date.UTC(2026,10,22+i)).toISOString().slice(0,10),
                messageCount,sessionCount:1,toolCallCount:0}]:[]);
            const totalMessages=counts.reduce((n,v)=>n+v,0),total=1400000000;
            return {...data,totalMessages,totalSessions:dailyActivity.length,activeDays:dailyActivity.length,
                dailyActivity,firstSessionDate:dailyActivity[0].date,lastSessionDate:dailyActivity.at(-1).date,
                modelUsage:{[alias]:usage(total)},dailyModelTokens:dailyActivity.map((d,i)=>({date:d.date,
                    tokensByModel:{[alias]:Math.floor(total/dailyActivity.length)+Number(i<total%dailyActivity.length)}}))};
        }
        if(mode==='empty')return {...data,modelUsage:{}};
        if(mode==='single')return {...data,modelUsage:{[alias]:{...usage(23000),cacheReadInputTokens:1000000}}};
        if(mode==='year')return {...data,dailyActivity:[...data.dailyActivity,
            {...data.dailyActivity[0],date:new Date(Date.now()-245*86400000).toISOString().slice(0,10)}]};
        return data;
    }}};
    const mod=name=>import('/assets/v1/'+name+'.js');
    const {gl,yq}=await mod('vendor-frame-DSLTofAv');
    const {HY,os,iq,cS}=await mod('shared-160-lT6iMCu4');
    const {Vi,wu}=await mod('vendor-query-_8-xvFaQ');
    const {QK}=await mod('shared-3-C8_nET--');
    const {El}=await mod('shared-31-BBejC9bT');
    const {F0,Zc,og}=await mod('shared-18-Cwrj9P3_');
    const {Uw,X4,cr:StartScroller,mpWelcomeScope,magpieWelcomeStore}=await mod('c93e87569-CoqmEriF');
    const {MagpieWelcomePortal,magpieLocalDraft,Dy}=await mod('cce09bf6c-ZeEB1rY4');
    window.catalog=(name='Astra')=>{
        QK.current={modelSelectorConfig:[{id:'code',models:[{id:alias+'[1m]',name},{id:other,name}]}]};
        QK.notify();
    };
    const client=new wu({defaultOptions:{queries:{retry:false}}});
    window.resetStats=next=>{client.clear();mode=next;};
    const root=yq(document.querySelector('main'));
    function store(){
        let state={};const listeners=new Set();
        return {subscribe:f=>{listeners.add(f);return ()=>listeners.delete(f)},
            getState:()=>state,setState:v=>{state={...state,...v};listeners.forEach(f=>f())}};
    }
    const scopes=[store(),store()];
    window.attached=()=>scopes.map(s=>!!s.getState().mpWelcomeEl);
    function Pane({opts,idx}){
        const {phase='draft',session,entry=false,quiet=false,special=false}=opts;
        const scopeStore=scopes[idx];
        const fresh=Dy({sessionId:session?.id,phase,hasDraftEntry:entry});
        const value=magpieWelcomeStore({...opts,scopeStore},fresh,phase);
        const draft={envType:'local',startIntent:{kind:'local'},...opts.draft};
        // Match pa's flex siblings and column gutters, not an artificial fixed
        // offset for the textarea: its position is part of the regression.
        const slotRef=el=>{if(el)el.innerText='本地 · 示例项目'};
        const seat=gl(mpWelcomeScope.Provider,{value,children:fresh&&!special&&
            (quiet?gl(X4,{}):gl(StartScroller,{children:gl(Uw,{slotRef})}))});
        const head=gl('div',{className:quiet?El:'relative flex min-h-0 flex-1 flex-col',children:
            gl('div',{className:'epitaxy-chat-panel-body flex-1 min-h-0 relative w-full '+F0,children:
              gl('div',{'data-epitaxy-transcript-region':'',className:'h-full isolate',children:seat})})},'head');
        const box=gl('div',{'data-epitaxy-chat-column':'',className:Zc+' flex flex-col',children:
            gl('div',{'data-code-composer-column':fresh?'landing':'',className:og,children:[
                gl('textarea',{'aria-label':'Code',placeholder:'描述任务或提出问题',className:'epitaxy-prompt',
                    style:{height:88,width:'100%',resize:'none',borderRadius:14,padding:14,
                        background:'var(--cds-surface-2)',border:'1px solid var(--cds-border-subtle)'}},'input'),
                gl('div',{className:'text-secondary',style:{padding:'0 8px 14px',fontSize:12},children:'本地  ·  离线布局测试（模拟数据）'},'tools')
            ]})},'composer');
        const foot=quiet&&gl('div',{className:'relative min-h-0 w-full grow basis-0 overflow-y-clip [container:code-foot_/_size]',
            children:gl('div',{className:'peer w-full '+F0,children:gl('div',{className:'flex flex-col pt-7',
              children:gl('div',{'data-quiet-rows':'',className:'text-secondary px-2',children:'从头开始'})})})},'foot');
        const layout=gl('div',{className:'relative flex min-h-0 flex-1 flex-col',children:
            [head,box,foot,magpieLocalDraft(fresh,phase,draft)&&gl(MagpieWelcomePortal,{store:scopeStore},'portal')]});
        return gl('div',{className:'epitaxy-chat-panel flex flex-col min-h-0',
            style:{flex:1,minWidth:0,'--chat-column-measure':quiet?'41rem':undefined},children:layout});
    }
    window.draw=(panes,locale='zh-Hans')=>{
        // Optional outside chrome only. No fixture styles position the inner column.
        const style={display:'flex',height:'100vh',boxSizing:'border-box',padding:panes[0]?.frame?'42px 8px 8px 235px':0};
        const children=gl('div',{style,children:panes.map((opts,idx)=>gl(Pane,{opts,idx},idx))});
        root.render(gl(HY,{config:{applicationType:'claude-dot'},children:gl(Vi,{client,children:
            gl(iq,{value:{ready:locale,target:locale},children:gl(os,{locale,messages:locale==='zh-Hans'?
                {'W8pMCdh9hq':'接下来做什么？','PwaN2oE2pC':'欢迎'}:undefined,
                children:gl(cS,{value:{account:null},children})})})})}));
    };
}"""
card = '[data-testid="mp-code-welcome-usage"]'
with tempfile.TemporaryDirectory(prefix='mp-welcome-') as temp, sync_playwright() as pw:
    env = {**os.environ, **dict.fromkeys(['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR'], temp)}
    channel = None if os.getenv('PLAYWRIGHT_BROWSERS_PATH') else 'msedge'
    browser = pw.chromium.launch(channel=channel, headless=True, env=env, args=[
        '--disk-cache-dir='+str(Path(temp) / 'cache'), '--crash-dumps-dir='+str(Path(temp) / 'crashes'),
        '--disable-background-networking', '--disable-breakpad', '--disable-crash-reporter',
        '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=127.0.0.1:1'])
    fail_chunk = False
    ctx = browser.new_context(offline=True, service_workers='block', viewport={'width': 820, 'height': 640})
    ctx.route('**/*', route)
    page = ctx.new_page()
    page.set_default_timeout(4500)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def draw(*panes, locale='zh-Hans'):
        page.evaluate('([panes,locale])=>draw(panes,locale)', [panes, locale])
        page.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))')
        assert not errors, errors

    def check_layout():
        assert page.evaluate("""selector=>[...document.querySelectorAll(selector)].every(el=>{
            const slot=el.closest('[data-mp-welcome-slot]');
            const box=el.closest('.epitaxy-chat-panel').querySelector('textarea').getBoundingClientRect();
            const rect=slot.getBoundingClientRect();
            const head=el.closest('.epitaxy-chat-panel-body');
            const tiles=[...el.querySelectorAll('[role=img] span')].map(s=>s.getBoundingClientRect());
            return Math.abs(el.getBoundingClientRect().left-box.left)<1 &&
                rect.height>0 && head.getBoundingClientRect().bottom<=box.top+1 &&
                rect.bottom<=box.top+1 && box.bottom<=innerHeight+1 &&
                tiles.every(s=>Math.abs(s.width-s.height)<1) &&
                el.scrollWidth<=el.clientWidth+1 && document.body.scrollWidth<=innerWidth;
        })""", card)

    page.goto('https://localhost/')
    page.evaluate(app, 'pending')
    for opts in [{'session': {'id': 'existing'}}, {'entry': True}, {'phase': 'running'},
                 {'initialSessionId': 'restore'}, {'sessionType': 'remote'}, {'isSpawnPending': True},
                 {'special': True}, {'draft': {'envType': 'cloud'}}, {'draft': {'envType': 'ssh'}},
                 {'draft': {'draftRemote': {'kind': 'wsl'}}},
                 {'draft': {'startIntent': {'kind': 'local', 'remote': {'kind': 'ssh'}}}}]:
        draw(opts)
        assert not page.locator(card).count() and page.evaluate('calls') == 0, opts
    draw({})
    page.get_by_text('加载中…').wait_for()
    page.evaluate('finish()')
    usage = page.locator(card)
    usage.wait_for()
    assert usage.locator('dd').count() == 6
    assert usage.locator('dd').nth(4).inner_text() == '下午 8 点'
    assert usage.locator('dd').nth(2).inner_text() == '100K'
    assert usage.locator('dd').nth(2).get_attribute('title') == '100,000'
    assert '小王子' in usage.inner_text() and usage.locator('[role=img] span').count() == 182
    assert 'mythos-magpie-' in usage.inner_text()
    page.evaluate('catalog()')
    usage.get_by_text('Astra').wait_for()
    check_layout()
    fact = usage.locator('button.mp-usage-fact')
    assert '4 本《小王子》' in fact.inner_text()
    totals = usage.locator('dd').all_inner_texts()
    fact.click()
    assert '2 本《老人与海》' in fact.inner_text()
    fact.press('Enter')
    assert '2 本《圣诞颂歌》' in fact.inner_text()
    fact.press('Space')
    assert '2 本《动物农场》' in fact.inner_text()
    for _ in range(5):
        fact.click()
    assert '麦田里的守望者' in fact.inner_text()
    fact.click()
    assert '小王子' in fact.inner_text()
    assert totals == usage.locator('dd').all_inner_texts() and page.evaluate('calls') == 1
    print('PASS native book estimates, mouse, keyboard and full cycle without refetch')
    usage.get_by_text('模型', exact=True).click()
    assert usage.get_by_text('Astra').count() == 2
    assert '75%' in usage.inner_text() and '25%' in usage.inner_text()
    usage.get_by_text('7 天', exact=True).click()
    assert '100%' in usage.inner_text() and usage.get_by_text('Astra').count() == 1
    usage.get_by_role('button', name='概览', exact=True).click()
    assert usage.locator('dd').all_inner_texts()[:4] == ['1', '4', '30', '1']
    assert usage.locator('[role=img] span').count() == 7 and fact.count() == 0
    check_layout()
    usage.get_by_text('30 天', exact=True).click()
    assert usage.locator('dd').all_inner_texts()[:4] == ['1', '4', '30', '1']
    assert usage.locator('[role=img] span').count() == 30
    check_layout()
    # Reference chrome: 235 px sidebar and 8 px right inset. Both code paths
    # must start at the prompt's LEFT edge, even with a native scroll gutter.
    page.set_viewport_size({'width': 1451, 'height': 955})
    for quiet in (False, True):
        draw({'quiet': quiet, 'frame': True})
        usage.get_by_text('全部', exact=True).click()
        title = page.locator('[data-greeting-line]')
        title.wait_for()
        rect, box, line = usage.bounding_box(), page.locator('textarea').bounding_box(), title.bounding_box()
        print('quiet', quiet, 'greeting', line, 'card', rect, 'composer', box)
        check_layout()
        assert abs(rect['x']-401) <= 2 and abs(rect['y']-97) <= 3
        assert abs(rect['width']-438) <= 2 and abs(rect['height']-288) <= 4
        assert abs(line['x']-box['x']) < 1 and 8 <= rect['y']-line['y']-line['height'] <= 12
        assert abs(rect['width']*2-box['width']) < 1 and box['y'] > 800
        if quiet:
            row = page.locator('[data-quiet-rows]').bounding_box()
            assert rect['y']+rect['height'] < row['y'] < box['y']-row['height']
        page.set_viewport_size({'width': 1060, 'height': 760})
        draw({'quiet': quiet})
        check_layout()
        assert abs(usage.bounding_box()['x']-rect['x']) > 100
        page.set_viewport_size({'width': 1451, 'height': 955})
    draw({'quiet':True,'draft':{'envType':'ssh'}})
    assert not usage.count() and page.locator('textarea').bounding_box()['y'] < 600
    page.set_viewport_size({'width': 820, 'height': 640})
    draw({})
    page.locator('textarea').fill('draft')
    draw({'phase': 'spawning'})
    assert not usage.count() and page.evaluate('attached()') == [False, False]
    assert page.locator('textarea').input_value() == 'draft'
    draw({'session': {'id': 'started'}})
    assert not usage.count()
    draw({'quiet': True}, {}, locale='zh-Hant')
    assert usage.count() == 2 and usage.first.get_attribute('aria-label') == '用量概覽'
    assert usage.first.get_by_role('button', name='概覽', exact=True).count() == 1
    usage.first.get_by_title('換一本書').click()
    assert '老人與海' in usage.first.inner_text() and '小王子' in usage.last.inner_text()
    usage.first.get_by_text('7 天').click()
    assert usage.last.locator('dd').nth(1).inner_text() == '100'
    check_layout()
    draw({'session': {'id': 'started'}}, {}, locale='en-US')
    assert usage.count() == 1 and 'Overview' in usage.inner_text()
    assert page.evaluate('attached()') == [False, True]
    page.set_viewport_size({'width': 335, 'height': 370})
    for quiet in (False, True):
        page.evaluate("document.documentElement.dataset.mode='dark'")
        draw({'quiet': quiet})
        assert usage.count() == 1
        check_layout()
        usage.locator('summary').click()
        assert usage.locator('details').evaluate('e=>e.open')
        usage.get_by_text('模型', exact=True).click()
        usage.get_by_text('25%', exact=True).scroll_into_view_if_needed()
    assert page.evaluate('calls') == 1
    print('PASS native query, loading, range, labels, session gates, draft cleanup, split, quiet and compact layouts')
    page.set_viewport_size({'width': 820, 'height': 640})
    draw({'phase': 'running'})
    page.evaluate("resetStats('single')")
    draw({'quiet':True})
    usage.get_by_text('输入和输出约相当于 1 本《小王子》。', exact=True).wait_for()
    assert not fact.count()  # No inert shuffle button, cache reads don't buy more books.
    draw({'phase': 'running'})
    page.evaluate("resetStats('year')")
    draw({'quiet':True})
    usage.wait_for()
    calendar = usage.locator('[role=img]')
    assert calendar.locator('span').count() == 364
    check_layout()
    # A year scrolls within the same footprint, starting at the latest week.
    def visible_weeks():
        return calendar.evaluate('''el=>{
            const clip=el.getBoundingClientRect();
            return [...el.querySelectorAll('span')].flatMap((s,i)=>{
                const rect=s.getBoundingClientRect();
                return i%7===0&&rect.left>=clip.left-1&&rect.right<=clip.right+1?[i/7]:[];
            });
        }''')
    assert visible_weeks() == list(range(26,52))
    calendar.locator('span').first.scroll_into_view_if_needed()
    assert visible_weeks() == list(range(26))
    print('PASS 52 weeks, single comparison and cache exclusion')
    for mode in ['empty', 'invalid']:
        draw({'phase': 'running'})
        page.evaluate('next=>resetStats(next)', mode)
        draw({})
        page.get_by_text('这段时间没有模型用量' if mode == 'empty' else '无法加载用量统计').wait_for()
    for mode in ['absent', 'chunk']:
        fail_chunk = mode == 'chunk'
        page.reload()
        page.evaluate(app, mode)
        draw({})
        page.get_by_text('无法加载用量统计').wait_for()
        assert page.evaluate('calls') == int(fail_chunk)
    assert not errors, errors
    print('PASS empty result, malformed data, unavailable bridge and chunk errors')

    fail_chunk = False
    page.clock.set_fixed_time('2026-12-18T10:00:00Z')
    page.reload()
    page.evaluate(app, 'pattern')
    page.evaluate("catalog('Astra · 示例')")
    page.set_viewport_size({'width': 1208, 'height': 905})
    draw({'quiet': True})
    usage.wait_for()
    assert usage.locator('dd').all_inner_texts()[:4] == ['21', '4,925', '1.4B', '21']
    assert calendar.locator('span').count() == 182
    for theme in ('light', 'dark'):
        page.evaluate('mode=>document.documentElement.dataset.mode=mode', theme)
        tiles = calendar.locator('span').evaluate_all('''items=>items.map(el=>{
            const {x,y,width,height}=el.getBoundingClientRect();
            return {x,y,width,height,title:el.title,color:getComputedStyle(el).backgroundColor};
        })''')
        base = tiles[0]['color']
        assert base not in ('transparent', 'rgba(0, 0, 0, 0)')
        assert len({round(t['x']) for t in tiles}) == 26 and len({round(t['y']) for t in tiles}) == 7
        assert all(abs(t['width']-t['height']) < 1 and t['width'] > 12 for t in tiles)
        assert [sum(t['color'] != base for t in tiles[i:i+7]) for i in range(0,182,7)] == [0]*22+[7,7,2,5]
        assert tiles[-2]['title'] == '2026-12-18 · 消息数: 73'
        assert tiles[-1]['title'] == '' and tiles[-1]['color'] == base
        assert len({tiles[i]['color'] for i in (0,-28,-27,-26)}) == 4
        check_layout()
    assert not errors, errors
    print('PASS full 26 x 7 grid, Friday cutoff, 7/7/2/5 active days, light and dark themes')
    browser.close()
