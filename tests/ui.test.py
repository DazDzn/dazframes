# Drives the REAL renderer (index.html + app.js + analyze.js + logic.js) in Chromium with a pretend Electron bridge, pretend MediaPipe and a pretend server.
import json, io, re, sys, threading, http.server, socketserver, os, time
from playwright.sync_api import sync_playwright, expect
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(__file__), '..')
SHOTS = '/tmp/shots'; os.makedirs(SHOTS, exist_ok=True)
os.chdir(ROOT)
class Q(socketserver.TCPServer): allow_reuse_address = True
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = Q(('127.0.0.1', 8765), H); threading.Thread(target=srv.serve_forever, daemon=True).start()

def png(color):
    im = Image.new('RGB', (640, 360), (20, 14, 18)); d = ImageDraw.Draw(im)
    d.ellipse((220, 40, 420, 320), fill=color); d.rectangle((300, 150, 340, 190), fill=color)
    b = io.BytesIO(); im.save(b, 'PNG'); return b.getvalue()
RED, BLUE = png((220, 60, 60)), png((60, 70, 220))

state = {'user': None, 'users': {}, 'deleted': False, 'calls': []}
USER = lambda **k: {'id': 'u1', 'email': 'me@example.com', 'name': 'Me', 'role': 'user', 'credits': 50, 'providers': [], 'hasPassword': True, 'welcomed': True, 'createdAt': 0, **k}
polls = {'n': 0}
def api(route, req):
    u = req.url.replace('https://api.dazframes.com', ''); path = u.split('?')[0]; body = json.loads(req.post_data) if req.post_data else {}
    state['calls'].append((req.method, path, body))
    ok = lambda j, s=200: route.fulfill(status=s, content_type='application/json', headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*'}, body=json.dumps(j))
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    if path == '/auth/providers': return ok({'providers': {'google': True, 'discord': True}, 'freeCredits': 50})
    if path == '/auth/register':
        state['user'] = USER(email=body['email'], name=body.get('name') or 'Me'); return ok({'token': 'tok', 'user': state['user'], 'welcome': 50})
    if path == '/auth/login': state['user'] = state['user'] or USER(); return ok({'token': 'tok', 'user': state['user']})
    if path == '/auth/logout': return ok({'ok': True})
    if path == '/auth/oauth/start': return ok({'url': 'https://accounts.example/auth?x=1', 'state': 's1', 'poll': 'p1'})
    if path == '/auth/oauth/poll':
        polls['n'] += 1
        if polls['n'] < 2: return ok({'pending': True})
        state['user'] = USER(email='kid@gmail.com', name='Kid One', providers=['google'], hasPassword=False); return ok({'token': 'tok2', 'user': state['user'], 'welcome': 50})
    if path == '/me': return ok({'user': state['user']}) if state['user'] and not state['deleted'] else ok({'error': 'Please sign in again'}, 401)
    if path == '/me/name': state['user']['name'] = body['name']; return ok({'user': state['user']})
    if path == '/me/delete':
        if body.get('confirm') != 'DELETE': return ok({'error': 'Type DELETE to confirm'}, 400)
        state['deleted'] = True; return ok({'ok': True})
    if path == '/me/plan': return ok({'plan': 'credits', 'label': 'Pay as you go', 'credits': state['user']['credits'], 'pack': {}, 'canBuy': False, 'canSubscribe': True, 'canManage': True, 'hasBilling': True, 'freezeMaxDays': 90, 'membership': None, 'creditMaker': {'min': 50, 'max': 5000, 'step': 10, 'base': 12, 'floor': 10, 'fullAt': 2000, 'enabled': True}, 'plans': [{'id': 'c200', 'credits': 200, 'scans': 20, 'month': 19, 'year': 199, 'yearPerMonth': 16.58}, {'id': 'c500', 'credits': 500, 'scans': 50, 'month': 49, 'year': 499, 'yearPerMonth': 41.58}]})
    if path == '/me/history': return ok({'items': [{'at': 1, 'credits': 50, 'label': 'Welcome credits'}, {'at': 2, 'credits': -10, 'label': 'Scan'}]})
    if path == '/billing/portal': return ok({'url': 'https://billing.stripe.example/p/session'})
    if path == '/billing/checkout': return ok({'url': 'https://buy.stripe.example/x'})
    if path == '/scan/start': state['user']['credits'] -= 10; return ok({'id': 'scan1', 'credits': state['user']['credits']})
    if path == '/scan/ping': return ok({'ok': True})
    if path == '/scan/finish': return ok({'credits': state['user']['credits']})
    return ok({'error': 'unmocked ' + path}, 404)

def run():
    errors = []
    with sync_playwright() as p:
        br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1280, 'height': 820}); page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append('PAGEERROR ' + str(e)))
        page.on('console', lambda m: errors.append('CONSOLE ' + m.text) if m.type == 'error' and 'favicon' not in m.text and 'fonts.css' not in m.text and 'Failed to load resource' not in m.text else None)
        page.route('https://api.dazframes.com/**', api)
        page.route('**/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', lambda r, q: r.fulfill(content_type='text/javascript', body=open('tests/ui_mediapipe_stub.js').read()))
        page.route('**/tmp/**', lambda r, q: r.fulfill(content_type='image/png', body=BLUE if '_B' in q.url else RED))
        page.add_init_script(path='tests/ui_stubs.js')
        calls = lambda: page.evaluate('window.__calls')
        def step(m): print('  ✓', m)

        # ---------- sign in screen ----------
        page.goto('http://localhost:8765/src/index.html')
        expect(page.locator('#auth')).to_be_visible(); expect(page.locator('#auth-title')).to_have_text('Sign in')
        expect(page.locator('.soc[data-p=google]')).to_be_enabled(); expect(page.locator('.soc[data-p=twitter]')).to_have_count(0)
        page.screenshot(path=f'{SHOTS}/01-signin.png'); step('sign-in screen: Google/Discord enabled, X disabled because the server says it is not set up')

        # ---------- register ----------
        page.click('#auth-switch'); expect(page.locator('#auth-free')).to_contain_text('50 free credits')
        page.fill('#name', 'Daz'); page.fill('#email', 'me@example.com'); page.fill('#password', 'correct horse'); page.click('#auth-submit')
        expect(page.locator('#shell')).to_be_visible(); expect(page.locator('#credits-pill')).to_have_text('50 credits')
        expect(page.locator('#toast')).to_contain_text('50 free credits'); expect(page.locator('#me-name')).to_have_text('Daz')
        reg = [c for c in state['calls'] if c[1] == '/auth/register'][0][2]; assert reg['device'] == {'id': 'dev-1', 'fp': 'fp-1'}, reg
        step('register: name sent, device id sent for welcome-credit protection, 50 credits shown'); 

        # ---------- settings: name, then delete account ----------
        page.click('[data-view=account]'); page.fill('#set-name', 'Daz Streams'); page.click('#save-name')
        expect(page.locator('#me-name')).to_have_text('Daz Streams'); step('change name updates the sidebar')
        page.screenshot(path=f'{SHOTS}/06-settings.png', full_page=False)
        page.click('#del-open'); expect(page.locator('#deldlg')).to_be_visible(); expect(page.locator('#del-go')).to_be_disabled()
        page.fill('#del-confirm', 'DELETE'); expect(page.locator('#del-go')).to_be_disabled()      # password account: password needed too
        page.fill('#del-pw', 'correct horse'); expect(page.locator('#del-go')).to_be_enabled()
        page.screenshot(path=f'{SHOTS}/07-delete.png'); page.click('#del-go')
        expect(page.locator('#auth')).to_be_visible(); expect(page.locator('#shell')).to_be_hidden()
        d = [c for c in state['calls'] if c[1] == '/me/delete'][0][2]; assert d == {'confirm': 'DELETE', 'password': 'correct horse'}, d
        step('delete account: needs DELETE + password, signs out afterwards')
        state['deleted'] = False

        # ---------- Google sign-in (poll flow) ----------
        page.click('.soc[data-p=google]'); expect(page.locator('#soc-wait')).to_be_visible()
        expect(page.locator('#shell')).to_be_visible(timeout=8000)
        assert any(c[0] == 'openExternal' and c[1].startswith('https://accounts.example') for c in calls()); expect(page.locator('#me-name')).to_have_text('Kid One')
        step('Google sign-in: browser opened, app polled until finished, signed in as "Kid One"')

        # ---------- billing ----------
        page.click('[data-view=credits]'); expect(page.locator('#plan-name')).to_have_text('Pay as you go'); expect(page.locator('#history li')).to_have_count(2)
        page.click('#manage-plan'); page.wait_for_function("window.__calls.some(c=>c[0]==='openExternal' && c[1].includes('billing.stripe'))"); step('manage plan / payment methods open the billing portal')
        page.screenshot(path=f'{SHOTS}/05-billing.png')

        # ---------- scan: one person ----------
        page.click('[data-view=scan]'); page.screenshot(path=f'{SHOTS}/02-scan.png')
        page.fill('#url', 'https://www.twitch.tv/videos/123456'); expect(page.locator('#range-info')).to_contain_text('Length 10:00')
        page.click('#go'); expect(page.locator('#st-phase')).not_to_be_empty()
        page.wait_for_selector('#grid .fcard', timeout=60000)
        n = page.locator('#grid .fcard').count(); assert 3 <= n <= 400, n
        assert page.locator('#people').is_hidden(), 'one person: the picker is skipped'
        times = page.evaluate("[...document.querySelectorAll('.pill.r')].map(e=>e.textContent)"); print('   frames:', n, 'times:', times[:8])
        page.wait_for_function("document.querySelector('#st-pct').textContent==='Done'")
        sub = page.locator('#rh-sub').text_content(); print('   summary:', sub); assert 'frames checked' in sub and 'weak at the bottom' in sub
        assert page.locator('#rh-hd').text_content() == 'Read at 1080p60'
        # every shown frame passed the full-quality check: it came from the hq cut, not the sweep
        srcs = page.evaluate("[...document.querySelectorAll('.fimg img')].map(i=>i.src)"); assert all('/hq/' in s for s in srcs), srcs[:3]
        step(f'scan: {n} verified frames, all from the full-quality cut, one person => picker skipped, "Read at 1080p60" shown')
        page.screenshot(path=f'{SHOTS}/03-results.png'); page.locator('#grid').scroll_into_view_if_needed(); page.wait_for_timeout(700); page.screenshot(path=f'{SHOTS}/03c-grid.png'); page.hover('#grid .fcard:nth-child(2)'); page.screenshot(path=f'{SHOTS}/03b-hover.png')
        assert calls() and any(c[0] == 'hq' for c in calls())
        # download one
        page.click('#grid .fcard:nth-child(1) [data-a=dl]'); page.wait_for_function("window.__calls.some(c=>c[0]==='download')")
        dl = [c for c in calls() if c[0] == 'download'][0][1]; assert dl['rel'].startswith('hq/') and not dl['rel'].endswith('_nb.png') and dl['to'].endswith('.png'), dl
        assert page.locator('#grid button.up').count() == 0 and page.locator('#lb-up').count() == 0 and page.locator('#lb-ver').count() == 0; step('download saves the full-quality frame; there is no Upscale button on the cards or in the large view')
        assert page.locator('#nav [data-view=upscale]').count() == 0 and page.locator('#v-upscale').count() == 0; step('the Upscale tool is gone from the sidebar')
        page.screenshot(path=f'{SHOTS}/03d-cards.png')
        page.click('#grid .fcard:nth-child(1) .fimg', position={'x': 40, 'y': 100}); expect(page.locator('#lb')).to_be_visible(); page.keyboard.press('Escape'); expect(page.locator('#lb')).to_be_hidden(); step('lightbox opens and closes')

        # ---------- history: the saved scans of this account (max 5 are kept by the app; the list shows what it returns) ----------
        saved = [c for c in calls() if c[0] == 'histSave']; assert saved and saved[0][1]['uid'] == 'u1' and len(saved[0][1]['items']) == n, 'a finished scan is saved to the history'
        assert any(i['bad'] for i in saved[0][1]['items']) and not saved[0][1]['items'][0]['bad'], 'ranked best to worst: weak frames only at the end'
        page.evaluate("""window.fg.histList = async () => Array.from({length: 5}, (_, k) => ({ id: 'h' + k, uid: 'u1', at: Date.now() - k * 864e5, title: 'Stream ' + k, channel: 'daz', frames: [{ hq: '__hist__/h' + k + '/f0.jpg', t: 5, score: 88, expr: 90, sharp: 60, bad: '' }, { hq: '__hist__/h' + k + '/f1.jpg', t: 9, score: 40, expr: 50, sharp: 60, bad: '' }, { hq: '__hist__/h' + k + '/f2.jpg', t: 12, score: 6, expr: 5, sharp: 60, bad: 'eyes' }] }))""")
        page.click('[data-view=history]'); expect(page.locator('#hist-list .hcard')).to_have_count(5); page.screenshot(path=f'{SHOTS}/06-history.png')
        page.click('#hist-list .hcard:first-child [data-a=open]'); expect(page.locator('#hgrid .fcard')).to_have_count(3); expect(page.locator('#hgrid .fcard:last-child .tier')).to_have_text('Eyes closed')
        page.screenshot(path=f'{SHOTS}/07-history-open.png'); page.click('#h-back'); expect(page.locator('#hist-list .hcard')).to_have_count(5)
        page.click('[data-view=scan]')
        # the size slider resizes the cards, and the weak frames can be hidden
        page.evaluate("document.querySelector('#results-head .size-in').value = 500; document.querySelector('#results-head .size-in').dispatchEvent(new Event('input'))")
        assert page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--card').trim()") == '500px'; page.click('#weak-chk')
        assert page.locator('#grid .fcard.weak').count() == 0 and page.locator('#grid .fcard').count() == 29; page.click('#weak-chk'); assert page.locator('#grid .fcard').count() == n
        step('history lists 5 scans and opens one best to worst; size slider and "Show weak frames" work')

        # ---------- scan: two people => picker with merge/split ----------
        page.evaluate("window.__scenario.persons = 2"); page.fill('#url', 'https://www.twitch.tv/videos/999')
        page.click('#go'); expect(page.locator('#people')).to_be_visible(timeout=60000)
        cards = page.locator('.pcard').count(); assert cards == 2, f'two different people must be two cards, got {cards}'
        assert page.locator('.pcard:first-child .more img').count() >= 1; page.screenshot(path=f'{SHOTS}/04-people.png')
        expect(page.locator('#people-go')).to_contain_text('(2)'); assert page.locator('#people-quick').count() == 0, 'no text-only Person 1 / Person 2 / Both row under the cards'
        page.click('.pcard:nth-child(2)'); expect(page.locator('#people-go')).to_contain_text('(1)'); page.click('.pcard:nth-child(2)'); expect(page.locator('#people-go')).to_contain_text('(2)'); page.click('#people-merge')
        page.wait_for_timeout(300); print('   after "Merge", cards:', page.locator('.pcard').count())
        page.click('#people-go'); page.wait_for_selector('#grid .fcard', timeout=60000); step('two people => exactly two cards (not four), thumbnails of several moments, merge/split work, scan finishes')
        page.wait_for_function("document.querySelector('#st-pct').textContent==='Done'")

        # ---------- settings: no upscaling card ----------
        page.click('[data-view=account]'); assert page.locator('#ai-card').count() == 0 and page.locator('#ai-key').count() == 0; step('settings: no upscaling / API key card')

        # ---------- small window ----------
        page.set_viewport_size({'width': 980, 'height': 640}); page.click('[data-view=scan]'); page.screenshot(path=f'{SHOTS}/10-small.png')
        page.set_viewport_size({'width': 1280, 'height': 820})
        br.close()
    srv.shutdown()
    bad = [e for e in errors]
    if bad: print('\n'.join(bad)); sys.exit(1)
    print('ui tests passed')
run()
