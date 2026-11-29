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
    if path == '/scan/start': state['user']['credits'] -= 10; state['n'] = state.get('n', 0) + 1; return ok({'id': 'scan%d' % state['n'], 'credits': state['user']['credits']})
    if path == '/scan/ping': return ok({'ok': True})
    if path == '/scan/finish':
        if body.get('ok') is False and body['id'] not in state.setdefault('refunded', set()): state['refunded'].add(body['id']); state['user']['credits'] += 10
        return ok({'credits': state['user']['credits']})
    return ok({'error': 'unmocked ' + path}, 404)

def run():
    errors = []
    with sync_playwright() as p:
        br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1280, 'height': 820}); page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append('PAGEERROR ' + str(e)))
        page.route('https://api.dazframes.com/**', api)
        page.route('**/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', lambda r, q: r.fulfill(content_type='text/javascript', body=open('tests/ui_mediapipe_stub.js').read()))
        page.route('**/tmp/**', lambda r, q: r.fulfill(content_type='image/png', body=BLUE if '_B' in q.url else RED))
        # a link that never answers = a stuck scan; any other link behaves normally
        page.add_init_script(path='tests/ui_stubs.js')
        page.add_init_script("window.addEventListener('DOMContentLoaded',()=>{const o=window.fg.open;window.fg.open=a=>/hang/.test(a.url)?new Promise(()=>{}):o(a);window.fg.cancel=async id=>{window.__calls.push(['cancel',id]);return true;};});")
        page.clock.install()
        def step(m): print('  ✓', m)
        page.goto('http://localhost:8765/src/index.html')
        page.click('#auth-switch'); page.fill('#name', 'Daz'); page.fill('#email', 'me@example.com'); page.fill('#password', 'correct horse'); page.click('#auth-submit')
        expect(page.locator('#credits-pill')).to_have_text('50 credits'); page.click('[data-view=scan]')
        fin = lambda: [c for c in state['calls'] if c[1] == '/scan/finish']

        # 1. cancel while it is still working: refunded straight away, nothing shown
        page.fill('#url', 'https://www.twitch.tv/videos/hang1'); page.click('#go')
        expect(page.locator('#credits-pill')).to_have_text('40 credits'); expect(page.locator('#stop')).to_be_visible()
        page.click('#stop')
        expect(page.locator('#credits-pill')).to_have_text('50 credits'); expect(page.locator('#st-phase')).to_contain_text('cancelled')
        assert fin()[-1][2]['ok'] is False and page.locator('#grid .fcard').count() == 0 and page.locator('#go').is_visible()
        assert any(c[0] == 'cancel' for c in page.evaluate('window.__calls')); step('cancelling a scan that has no frames yet refunds the 10 credits at once and stops the work')

        # 2. stuck for 5 minutes: cancelled and refunded by itself (4 min is still fine)
        n = len(fin()); page.fill('#url', 'https://www.twitch.tv/videos/hang2'); page.click('#go')
        expect(page.locator('#credits-pill')).to_have_text('40 credits')
        page.clock.run_for(240000); assert len(fin()) == n and page.locator('#stop').is_visible(), 'not stopped before 5 minutes'
        page.clock.run_for(70000)
        expect(page.locator('#credits-pill')).to_have_text('50 credits'); expect(page.locator('#st-phase')).to_contain_text('stuck')
        assert fin()[-1][2]['ok'] is False and page.locator('#go').is_visible(); step('a scan frozen for 5 minutes stops by itself and refunds the credits')
        assert any(c[1] == '/scan/ping' for c in state['calls']), 'heartbeat sent'; step('the app pings the server while a scan runs')
    srv.shutdown()
    if errors: print('\n'.join(errors)); sys.exit(1)
    print('refund tests passed')
run()
