"""Offline Code menu smoke test for 19.39161.4.

Set MP_TEST_ION_ASAR to the original ion-dist.asar and run python -B test/menu_browser.py.
Uses local Playwright Chromium via PLAYWRIGHT_BROWSERS_PATH, otherwise installed Edge.
No application process, profile, remote page, account or inference is required.
"""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = 'https://menu.invalid'
MIME = {'.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2'}

MOUNT = """async code => {
    const {gl, yq, Zt: useState} = await import('/assets/v1/vendor-frame-DSLTofAv.js');
    const {HY: Config, os: IntlProvider} = await import('/assets/v1/shared-160-lT6iMCu4.js');
    const {Cn: CodeMenu} = await import('/' + code);
    const root = yq(document.querySelector('main'));
    window.mount = (count, placement) => {
        const levels = ['low','medium','high','xhigh','max'].map(id => ({
            id, name: id, description: 'Test ' + id, recommended: id === 'high'
        }));
        const models = Array.from({length: count}, (_, i) => ({
            id: 'mythos-magpie-' + String(i).padStart(10,'0') + '[1m]',
            name: 'Model ' + String(i+1).padStart(2,'0'), section: 'main',
            thinking: i===2 ? undefined : {description:'Test effort',
                effort_options: i===1 ? levels.slice(0,3) : levels}
        }));
        window.picks = [];
        window.fixture = {
            catalog: ({contextModel}) => ({cdsCatalog:{models}, resolvedModel:contextModel,
                entryFor:id=>models.find(m=>m.id===id)}),
            state: props => ({
                words:{}, loading:false, modelId:props.contextModel,
                data:{catalog:props.shapedCatalog, config:props.config,
                    state:{id:'code', model:props.contextModel,
                        thinking:{type:'effort', effort:props.effortOverride}},
                    onStateChange:(next, change)=>{
                        picks.push(change);
                        if(change.kind==='effort') props.onEffortPicked(change.effort);
                        if(change.kind==='model') props.onModelPick(change.modelId);
                    }}
            })
        };
        function Fixture() {
            const [open,setOpen] = useState(false), [model,setModel] = useState(models[0].id);
            const [effort,setEffort] = useState('high');
            return gl(CodeMenu,{placement, open, onOpenChange:setOpen, contextModel:model,
                onModelPick:setModel, onEffortPicked:setEffort, effortOverride:effort,
                showEffortSection:true});
        }
        root.render(gl(Config,{config:{applicationType:'claude-dot'},
            children:gl(IntlProvider,{locale:'en-US', children:gl(Fixture,{},count+placement)})}));
    };
}"""


def run(folder):
    if not os.getenv('MP_TEST_ION_ASAR'):
        raise SystemExit('Set MP_TEST_ION_ASAR to the local 19.39161.4 ion-dist.asar')
    archive = Path(os.environ['MP_TEST_ION_ASAR']).resolve(strict=True)
    for key in ('TEMP', 'TMP', 'TMPDIR'):
        os.environ[key] = str(folder)
    env = dict(os.environ)
    for key in ('USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'):
        env[key] = str(folder)
    with subprocess.Popen(['node', 'test/menu_browser.mjs', archive], cwd=ROOT, env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as assets, sync_playwright() as pw:
        ready = assets.stdout.readline()
        if not ready:
            raise RuntimeError('Archive verification or patch failed')
        chunks = json.loads(ready)
        errors = []
        print(chunks)

        def read(path):
            assets.stdin.write((path+'\n').encode())
            assets.stdin.flush()
            line = assets.stdout.readline().strip()
            if not line or line == b'-':
                raise ValueError(path)
            return base64.b64decode(line)

        index = read('index.html').decode()
        html = ('<!doctype html>' + re.search(r'<html [^>]+>', index)[0] +
                '<head><meta charset="utf-8">' + ''.join(re.findall(r'<link rel="stylesheet"[^>]+>', index)) +
                '</head><body><main style="position:fixed;bottom:30px;left:45%"></main></body></html>')

        def serve(route):
            url = route.request.url
            if url == ORIGIN + '/':
                return route.fulfill(body=html, content_type='text/html')
            if url.startswith(ORIGIN + '/assets/v1/') and Path(url).suffix in MIME:
                return route.fulfill(body=read(url[len(ORIGIN)+1:]), content_type=MIME[Path(url).suffix])
            errors.append('Blocked request ' + url[:120])
            route.abort()

        channel = None if os.getenv('PLAYWRIGHT_BROWSERS_PATH') else 'msedge'
        browser = pw.chromium.launch(channel=channel, headless=True, env=env, args=[
            '--disable-background-networking','--disable-breakpad','--disable-crash-reporter',
            '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=127.0.0.1:1',
            f'--disk-cache-dir={folder / "cache"}', f'--crash-dumps-dir={folder / "crashes"}'])
        ctx = browser.new_context(offline=True, service_workers='block', locale='en-US',
                                  viewport={'width':1000, 'height':720})
        ctx.route('**/*', serve)
        page = ctx.new_page()
        page.set_default_timeout(3000)
        page.on('pageerror', lambda error: errors.append(error.stack or str(error)))
        page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
        try:
            page.goto(ORIGIN)
            page.evaluate(MOUNT, chunks['code'])
            for mode in ('row', 'composer'):
                for count in (6, 25, 26, 69):
                    check_menu(page, count, mode)
                    if errors:
                        raise AssertionError(errors)
        finally:
            browser.close()


def check_menu(page, count, mode):
    page.evaluate('([n,m])=>mount(n,m)', [count,mode])
    trigger = page.get_by_test_id('epitaxy-cds-model-selector')
    rows = page.get_by_role('menuitemradio')
    search = page.get_by_placeholder('Search models')
    entry = page.get_by_role('menuitem', name=re.compile('^Effort'))
    separate = page.get_by_role('button', name=re.compile('^Effort:'))
    options = page.locator('[data-effort-id]')
    trigger.click()
    expect(rows).to_have_count(count)
    expect(search).to_have_count(int(count > 25))
    last = page.get_by_text(f'Model {count:02}', exact=True)
    if mode == 'row':
        expect(entry).to_have_count(1)
        expect(separate).to_have_count(0)
        expect(entry).to_be_visible()
        # Inspect before hover, since Playwright scrolls clipped items automatically.
        visible = entry.evaluate("""e=>{
            const r=e.getBoundingClientRect();
            return e.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
        }""")
        access = 'submenu'
        assert visible, 'Effort hidden at menu open'
        expect(entry).to_be_in_viewport(ratio=1)
        if count > 25:
            scroll = page.locator('[data-cds-sheet-scroll]').first
            expect(scroll.get_by_role('menuitem')).to_have_count(0)
            expect(search).to_be_visible()
            last.scroll_into_view_if_needed()
            assert scroll.evaluate('el=>el.scrollTop') > 0
            before, body, after = [el.bounding_box() for el in (search, scroll, entry)]
            assert before['y'] + before['height'] <= body['y'] + 1
            assert body['y'] + body['height'] <= after['y'] + 1
            expect(entry).to_be_in_viewport(ratio=1)
            search.fill(f'Model {count:02}')
            expect(rows).to_have_count(1)
            expect(last).to_be_visible()
            search.fill('missing')
            expect(rows).to_have_count(0)
            expect(entry).to_be_in_viewport(ratio=1)
            search.fill('')
            expect(rows).to_have_count(count)
        entry.scroll_into_view_if_needed()
        expect(entry).to_be_in_viewport(ratio=1)
        entry.hover()
        expect(options).to_have_count(5)
        expect(options.first).to_be_visible()
        assert options.evaluate_all('es=>es.map(e=>e.dataset.effortId)') == [
            'low', 'medium', 'high', 'xhigh', 'max']
        checked = page.locator('[data-effort-id][aria-checked=true]')
        expect(checked).to_have_attribute('data-effort-id', 'high')
        page.locator('[data-effort-id=low]').click()
        expect(options).to_have_count(0)
    else:
        access = 'separate slider'
        expect(entry).to_have_count(0)
        page.keyboard.press('Escape')
        expect(rows).to_have_count(0)
        expect(separate).to_have_count(1)
        separate.click()
        dialog = page.get_by_role('dialog', name='Effort')
        expect(dialog).to_be_visible()
        slider = dialog.get_by_role('slider', name='Effort')
        expect(slider).to_have_attribute('aria-valuetext', 'high')
        expect(slider).to_have_attribute('max', '4')
        slider.press('Home')
        expect(slider).to_have_attribute('aria-valuetext', 'low')
        page.keyboard.press('Escape')
        expect(dialog).to_be_hidden()

    effort = {'kind': 'effort', 'effort': 'low'}
    assert page.evaluate('picks') == [effort]
    trigger.click()
    expect(rows).to_have_count(count)
    last.click()
    expect(rows).to_have_count(0)
    expect(trigger).to_contain_text(f'Model {count:02}')
    model = {'kind': 'model', 'modelId': f'mythos-magpie-{count-1:010}[1m]'}
    assert page.evaluate('picks') == [effort, model]
    if mode == 'row' and count == 69:
        trigger.click()
        page.get_by_text('Model 02', exact=True).click()
        expect(rows).to_have_count(0)
        trigger.click()
        entry.focus()
        page.keyboard.press('ArrowRight')
        expect(options).to_have_count(3)
        expect(options.first).to_be_visible()
        page.keyboard.press('Escape')
        expect(options).to_have_count(0)
        page.get_by_text('Model 03', exact=True).click()
        expect(rows).to_have_count(0)
        trigger.click()
        expect(rows).to_have_count(count)
        expect(entry).to_have_count(0)
        page.keyboard.press('Escape')
        expect(rows).to_have_count(0)
    print(f'PASS {mode} {count}: {access}, high -> low, selected Model {count:02}')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='menu-') as work:
        run(Path(work))
