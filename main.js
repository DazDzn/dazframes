const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, nativeImage, protocol, powerSaveBlocker } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os'), crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const http = require('http');

const ROOT = app.getAppPath();
const UNPACK = p => p.replace('app.asar', 'app.asar.unpacked');
const FFMPEG = UNPACK(require('ffmpeg-static'));
const YTDLP = UNPACK(path.join(ROOT, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'));
const TMP = path.join(os.tmpdir(), 'dazframes');
const HIST = path.join(app.getPath('userData'), 'history');      // the 5 most recent scans per account (see "history" below)
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream' };
const CPU = os.cpus().length;
const SERVE = ['/src/', '/models/', '/node_modules/@mediapipe/'];

protocol.registerSchemesAsPrivileged([{ scheme: 'fg', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
// Keep working when the window is behind a game, minimised or on another tab/desktop: no timer, renderer or occlusion throttling.
for (const f of ['disable-renderer-backgrounding', 'disable-background-timer-throttling', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(f);
// Windows also slows a covered/minimised window on its own (native occlusion tracking and "efficiency mode" CPU throttling). Turn both off so a scan runs as fast behind other windows as in front.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess,IntensiveWakeUpThrottling');
// Default: the GPU runs the face model (faster). Light mode (opt-in, Settings > Performance): no graphics card use at all, everything on the CPU.
const PERF_FILE = () => path.join(app.getPath('userData'), 'perf.json');
const PERF = { light: false };
try { Object.assign(PERF, JSON.parse(fs.readFileSync(PERF_FILE(), 'utf8'))); } catch { }
if (PERF.light) app.disableHardwareAcceleration();
let win, keepAwake = -1;
const jobs = new Map();

// Anything that goes wrong while opening the window is written here, so a window that will not show can be explained:
// Windows: %AppData%\DazFrames\error.log
function logErr(msg) { try { fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), `${new Date().toISOString()} ${msg}\n`); } catch { } }
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 880, minWidth: 1040, minHeight: 660, title: 'DazFrames', titleBarStyle: 'hidden', titleBarOverlay: { color: '#050204', symbolColor: '#FFFFFF', height: 40 }, icon: path.join(__dirname, 'build', 'icon.png'), show: false, backgroundColor: '#050204',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));            // the app never opens other windows
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadURL('fg://app/src/index.html');
  win.once('ready-to-show', () => win.show());
  // The app must never keep running with no window on screen: if the page is slow, fails or crashes, show the window anyway.
  const showAnyway = () => { try { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); if (!win.isVisible()) win.show(); } } catch { } };
  setTimeout(showAnyway, 6000);
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain) { logErr(`page failed to load: ${code} ${desc} ${url}`); showAnyway(); } });
  win.webContents.on('render-process-gone', (_e, d) => { logErr('page crashed: ' + (d && d.reason)); showAnyway(); });
  win.on?.('unresponsive', () => logErr('window not responding'));
}

if (!app.requestSingleInstanceLock()) app.quit();
// Opening the app a second time brings the existing window forward. If the old window is already gone (the app was still shutting down
// after it was closed), make a new one instead of crashing with "Object has been destroyed".
app.on('second-instance', () => {
  try {
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    else if (app.isReady()) createWindow();
  } catch (e) { logErr('second-instance: ' + (e && e.message)); try { if (app.isReady()) createWindow(); } catch { } }
});

app.whenReady().then(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  loadYT();
  if (!process.env.DAZ_NO_UPDATE) setTimeout(updateYt, 4000);     // refresh yt-dlp in the background (silently ignored if it can't)
  // fg://app/<file> serves the app; fg://app/__tmp__/<file> serves scan frames (same origin so canvas isn't tainted)
  protocol.handle('fg', async req => {
    const rel = decodeURIComponent(new URL(req.url).pathname);
    const tmp = rel.startsWith('/__tmp__/');
    if (!tmp && !SERVE.some(p => rel.startsWith(p))) return new Response('forbidden', { status: 403 });     // only the app's own files, never server/ or anything else
    const hist = tmp && rel.slice(9).startsWith('__hist__/');       // saved history frames live in the user data folder, not the temp folder
    const base = hist ? HIST : tmp ? TMP : ROOT;
    const file = path.normalize(path.join(base, hist ? rel.slice(9 + 9) : tmp ? rel.slice(8) : rel));
    if (!file.startsWith(base)) return new Response('forbidden', { status: 403 });
    try {
      return new Response(await fs.promises.readFile(file), { headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' } });
    } catch { return new Response('not found', { status: 404 }); }
  });
  createWindow();
  try { startUpdater(); } catch (e) { logErr('updater: ' + (e && e.message)); }
});
// ---------- automatic updates (installed app only) ----------
// The installed app checks GitHub Releases shortly after it opens and every few hours. A new version downloads in the background;
// when it is ready a pop-up asks "Update now / Update later" and the sidebar shows "Restart to update". Nothing is installed unless the person presses one of them.
let updState = { status: 'idle', version: '' }, updater = null;
const sendUpd = s => { updState = s; try { if (win && !win.isDestroyed()) win.webContents.send('update:state', s); } catch { } };
ipcMain.handle('update:get', () => updState);
// manual check (Settings > App & scanning > Check for updates): says plainly what it found, or why it can't look
ipcMain.handle('update:check', async () => {
  const current = app.getVersion();
  if (!app.isPackaged) return { status: 'dev', current };
  if (!updater) return { status: 'error', current, error: 'The update checker did not start. Install the newest DazFrames-Setup from the GitHub release once.' };
  try {
    const r = await updater.checkForUpdates();
    return { status: r && r.isUpdateAvailable ? 'available' : 'current', current, latest: r && r.updateInfo && r.updateInfo.version };
  } catch (e) { logErr('update check: ' + (e && e.message)); return { status: 'error', current, error: String((e && e.message) || e).split('\n')[0].slice(0, 300) }; }
});
ipcMain.handle('update:install', () => { if (updater && updState.status === 'ready') { setImmediate(() => updater.quitAndInstall(false, true)); return true; } return false; });
function startUpdater() {
  if (!app.isPackaged || process.env.DAZ_NO_UPDATE) return;
  try { updater = require('electron-updater').autoUpdater; } catch (e) { console.error('updater missing', e && e.message); return; }
  updater.autoDownload = true; updater.autoInstallOnAppQuit = false;       // downloads quietly, but only ever installs when the person presses Update now (pop-up) or the sidebar button
  updater.on('update-available', i => sendUpd({ status: 'downloading', version: i.version }));
  updater.on('update-downloaded', i => sendUpd({ status: 'ready', version: i.version }));
  updater.on('error', e => { console.error('updater:', e && e.message); logErr('updater: ' + (e && e.message)); });
  const check = () => updater.checkForUpdates().catch(() => { });
  setTimeout(check, 8000); setInterval(check, 36e5).unref();
}
app.on('window-all-closed', () => { fs.rmSync(TMP, { recursive: true, force: true }); app.quit(); });

// while a scan runs: stop the computer from sleeping and let the window keep running behind other apps
ipcMain.handle('app:busy', (e, b) => {
  if (b && keepAwake < 0) keepAwake = powerSaveBlocker.start('prevent-app-suspension');
  if (!b && keepAwake >= 0) { powerSaveBlocker.stop(keepAwake); keepAwake = -1; }
  return true;
});
ipcMain.handle('perf:get', () => ({ light: PERF.light }));
ipcMain.handle('perf:set', (e, light) => {
  PERF.light = !!light; try { fs.writeFileSync(PERF_FILE(), JSON.stringify(PERF)); } catch { }
  app.relaunch(); app.exit(0); return true;       // the graphics setting only applies at start-up
});
ipcMain.on('win', (e, w) => {
  if (w === 'min') win.minimize();
  else if (w === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
  else win.close();
});
ipcMain.handle('open', (e, u) => /^https?:\/\//.test(u) && shell.openExternal(u));
ipcMain.on('is-dev', e => { e.returnValue = !app.isPackaged; });
ipcMain.on('app-version', e => { e.returnValue = app.getVersion(); });

const safe = rel => {
  const h = String(rel).startsWith('__hist__/'), base = h ? HIST : TMP, f = path.normalize(path.join(base, h ? rel.slice(9) : rel));
  if (!f.startsWith(base)) throw new Error('bad path');
  return f;
};
const hasFile = f => { try { return fs.statSync(f).size > 0; } catch { return false; } };
const nrm = v => Math.min(1, Math.max(0, +v || 0));
const hdr = h => (/^https?:/.test(h.url) && h.headers) ? ['-headers', Object.entries(h.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n'] : [];
// reconnect flags make a dropped connection resume instead of silently ending the scan
const net = (h, job) => /^https?:/.test(h.url)
  ? [...(job?.noReconnect ? [] : ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5']), '-rw_timeout', '20000000']   // 20s: a stalled (not dropped) read gives up on its own rather than hanging
  : [];
const BASE = ['-hide_banner', '-nostats'];
// A still-growing recording (live broadcast's VOD) whose playlist could not be frozen (see "pinned recordings"): read it from the first segment, or ffmpeg can only seek the last few seconds.
const recIn = (job, src) => job?.recording && !src?.pinned ? ['-live_start_index', '0'] : [];


// ---------- device identity ----------
// Sent to the account server so welcome credits can only be claimed once per computer, even after reinstalling the app or deleting an account.
// `id` is random and stored; `fp` is a hash of the computer itself and survives a reinstall. The server only keeps one-way hashes of them.
ipcMain.handle('device:get', () => {
  const f = path.join(app.getPath('userData'), 'device.json'); let id = '';
  try { id = JSON.parse(fs.readFileSync(f, 'utf8')).id || ''; } catch { }
  if (!id) { id = crypto.randomUUID(); try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ id })); } catch { } }
  let user = ''; try { user = os.userInfo().username; } catch { }
  const macs = [...new Set(Object.values(os.networkInterfaces()).flat().filter(n => n && !n.internal && n.mac && n.mac !== '00:00:00:00:00:00').map(n => n.mac))].sort();
  const fp = crypto.createHash('sha256').update([os.hostname(), os.platform(), os.arch(), (os.cpus()[0] || {}).model, os.cpus().length, Math.round(os.totalmem() / 2 ** 30), user, ...macs].join('|')).digest('hex');
  return { id, fp };
});

// ---------- yt-dlp: reads the link ----------
// YouTube often answers "Sign in to confirm you're not a bot". So a link is read through a ladder of attempts and the first one that
// works is remembered: (1) plain, (2) other YouTube player clients, (3) your cookies.txt, (4) cookies from an installed browser.
// Twitch and Kick never need a login, so they only ever use (1). Results are cached 5 min, and the link-box probe and the scan
// share one in-flight request, so a link is only read once.
const YT_FILE = () => path.join(app.getPath('userData'), 'youtube-access.json');
const YT = { source: 'auto', cookiesFile: '', worked: '' };      // source: auto | none | file | firefox | chrome | edge | brave ...
const loadYT = () => { try { Object.assign(YT, JSON.parse(fs.readFileSync(YT_FILE(), 'utf8'))); } catch { } };
const saveYT = () => { try { fs.writeFileSync(YT_FILE(), JSON.stringify(YT)); } catch { } };
const BROWSERS = process.platform === 'win32' ? ['firefox', 'edge', 'chrome', 'brave', 'opera', 'vivaldi']
  : process.platform === 'darwin' ? ['firefox', 'chrome', 'safari', 'brave', 'edge'] : ['firefox', 'chrome', 'chromium', 'brave', 'edge'];
const isYT = u => /^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//i.test(u);
// ELECTRON_RUN_AS_NODE lets yt-dlp use this app's own runtime as the JavaScript engine YouTube now needs, so nothing extra to install
const YT_ENV = { ...process.env, ELECTRON_RUN_AS_NODE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
const TEST_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

// ---------- server-side scan authorization (so editing src/app.js alone can't skip paying for a scan) ----------
// The renderer hands this process its account token right after sign-in. Every expensive scan step below checks, against
// the SAME account server the renderer talks to, that this exact scan id is still "running" on a real signed-in account
// before it will cut a single frame. A patched renderer that calls the local scan:* handlers directly, without ever
// calling the server's /scan/start, still gets refused here, because this check happens in the packed main process,
// not in the page that is easy to edit.
const AUTH = { token: '', api: '' };
ipcMain.handle('auth:set', (e, { token, api }) => { AUTH.token = String(token || ''); AUTH.api = String(api || '').replace(/\/+$/, ''); return true; });
const authCache = new Map();  // scanId -> { ok, at }   (re-checked every 20s so this isn't a request per frame)
async function authorizedScan(id) {
  if (!AUTH.token || !AUTH.api) throw new YtErr('Not signed in to the account server.', 'AUTH');
  const c = authCache.get(id);
  if (c && Date.now() - c.at < 20000) { if (!c.ok) throw new YtErr('This scan is not authorized by the account server.', 'AUTH'); return; }
  let ok = false;
  try {
    const r = await fetch(AUTH.api + '/scan/' + encodeURIComponent(id) + '/status', { headers: { authorization: 'Bearer ' + AUTH.token } });
    if (r.ok) ok = (await r.json()).ok === true;
  } catch { /* server unreachable: fail closed below */ }
  authCache.set(id, { ok, at: Date.now() });
  if (!ok) throw new YtErr('This scan is not authorized by the account server.', 'AUTH');
}

// ---------- build identity / integrity attestation ----------
// Reported to the account server once at launch (see docs/5-PROTECTING-YOUR-APP-GUIDE.md for what this does and does not achieve).
// This string has to match APP_ID on the server (default below), together with codeHash() below matching one of
// KNOWN_APP_HASHES there. A copy of this app that doesn't carry this exact id — a rename, a strip-and-repack, a
// "cracked" build someone passes around — gets flagged, and refused outright once you set STRICT_INTEGRITY=1 on
// the server. As the protection guide says: this can't stop someone from reading the source, only from quietly
// pointing a modified copy at YOUR server and your paying customers' credits.
const APP_ID = 'dazframes-199398';
function codeHash() {
  const files = ['main.js', 'preload.js', 'package.json'];
  try { for (const f of fs.readdirSync(path.join(ROOT, 'src'))) if (/\.(js|css|html)$/.test(f)) files.push('src/' + f); } catch { }
  const h = crypto.createHash('sha256');
  for (const f of files.sort()) { try { h.update(fs.readFileSync(path.join(ROOT, f))); } catch { } }
  return h.digest('hex');
}
async function attest(api) {
  try {
    const r = await fetch(api.replace(/\/+$/, '') + '/app/attest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: APP_ID, version: app.getVersion(), hash: codeHash() }),
    });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
ipcMain.handle('app:attest', (e, { api }) => attest(api));
class YtErr extends Error { constructor(m, code) { super(m); this.code = code; } }
const RX_BOT = /confirm you.{1,3}re not a bot|sign in to confirm|use --cookies|cookies-from-browser or --cookies/i;
const RX_COOKIE = /cookie.{0,40}(database|decrypt|copy|find|read|permission)|could not (find|copy|read).{0,40}cookie|failed to decrypt|dpapi|keyring|unsupported browser/i;
const errLine = t => { const L = String(t || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).reverse(); return (L.find(x => /^ERROR:/.test(x)) || L[0] || 'yt-dlp failed').replace(/^ERROR:\s*/, '').replace(/\uFFFD/g, "'"); };

// ---- In-app YouTube sign-in: a normal Google login inside DazFrames. Its cookies are read straight from the app's own session
// (so Chrome/Edge cookie locking never matters) and handed to yt-dlp as a cookies.txt. Re-exported fresh before every use.
const YT_PART = 'persist:youtube';
const YT_COOKIES = () => path.join(app.getPath('userData'), 'youtube-session-cookies.txt');
const isGoogleHost = d => /(^|\.)(youtube\.com|google\.com|youtube-nocookie\.com|googlevideo\.com)$/i.test(String(d || '').replace(/^\./, ''));
const toNetscape = list => ['# Netscape HTTP Cookie File', ...list.map(c => {
  const dom = c.domain || '', sub = dom.startsWith('.') ? 'TRUE' : 'FALSE';
  return [(c.httpOnly ? '#HttpOnly_' : '') + dom, sub, c.path || '/', c.secure ? 'TRUE' : 'FALSE', c.expirationDate ? Math.floor(c.expirationDate) : 0, c.name, c.value].join('\t');
})].join('\n') + '\n';
async function exportSessionCookies() {
  try {
    const { session } = require('electron');
    const all = await session.fromPartition(YT_PART).cookies.get({});
    const list = all.filter(c => isGoogleHost(c.domain));
    if (!list.some(c => /^(SAPISID|__Secure-3PSID|__Secure-1PSID|SID)$/.test(c.name))) return null;     // not signed in
    fs.writeFileSync(YT_COOKIES(), toNetscape(list), { mode: 0o600 });
    return YT_COOKIES();
  } catch { return null; }
}
let ytLoginWin = null;
function ytSignIn() {
  return new Promise(resolve => {
    if (ytLoginWin && !ytLoginWin.isDestroyed()) { ytLoginWin.focus(); return resolve({ ok: false, error: 'The sign-in window is already open.' }); }
    const { session } = require('electron');
    const ses = session.fromPartition(YT_PART);
    // Google refuses sign-in from embedded "Electron" browsers, so the window presents itself as plain Chrome.
    const plat = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
    const ua = `Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
    ses.setUserAgent(ua);
    const w = ytLoginWin = new BrowserWindow({ width: 520, height: 720, parent: win || undefined, modal: false, autoHideMenuBar: true, title: 'Sign in to YouTube', backgroundColor: '#ffffff', webPreferences: { partition: YT_PART, contextIsolation: true, nodeIntegration: false } });
    w.setMenuBarVisibility(false);
    let done = false;
    const finish = async (closing) => {
      if (done) return; const f = await exportSessionCookies(); if (!f && !closing) return;
      done = true; infoCache.clear(); YT.source = 'session'; YT.worked = ''; saveYT();
      if (!closing && !w.isDestroyed()) w.close();
      resolve(f ? { ok: true } : { ok: false, error: 'No sign-in was detected. Close the window only after you see the YouTube home page.' });
    };
    const check = (e, url) => { if (/^https:\/\/(www|m)\.youtube\.com\//i.test(url || w.webContents.getURL())) setTimeout(() => finish(false), 1500); };
    w.webContents.on('did-navigate', check); w.webContents.on('did-navigate-in-page', check);
    w.on('closed', () => { ytLoginWin = null; if (!done) finish(true); });
    w.loadURL('https://accounts.google.com/ServiceLogin?service=youtube&hl=en&continue=' + encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&next=%2F'), { userAgent: ua });
  });
}

async function plan(url) {
  const plain = { id: 'plain', extra: [] };
  if (!isYT(url)) return [plain];
  const sessFile = await exportSessionCookies();
  const sess = sessFile ? { id: 'session', extra: ['--cookies', sessFile] } : null;
  const alt = { id: 'alt', extra: ['--extractor-args', 'youtube:player_client=tv,web_safari,android_vr'] };
  const file = YT.cookiesFile && fs.existsSync(YT.cookiesFile) ? { id: 'file', extra: ['--cookies', YT.cookiesFile] } : null;
  const br = n => ({ id: 'br:' + n, extra: ['--cookies-from-browser', n] });
  let list;
  if (YT.source === 'none') list = [plain, alt];
  else if (YT.source === 'session') list = [sess, file, plain, alt].filter(Boolean);
  else if (YT.source === 'file') list = [file, plain, alt];
  else if (BROWSERS.includes(YT.source)) list = [br(YT.source), plain, alt];
  else {
    list = [sess, file, plain, alt, ...BROWSERS.map(br)].filter(Boolean);
    const w = list.find(x => x.id === YT.worked); if (w) list = [w, ...list.filter(x => x !== w)];   // start with what worked last time
  }
  return list.filter(Boolean);
}
let noJs = false;      // set if this yt-dlp is too old to know --js-runtimes
function runYt(args, timeout = 90000) {
  const go = withJs => new Promise(res => execFile(YTDLP, [...(withJs ? ['--js-runtimes', 'node:' + process.execPath] : []), ...args],
    { maxBuffer: 1 << 28, timeout, windowsHide: true, env: YT_ENV }, (e, out, err) => res({ e, out, err: String(err || '') })));
  return (async () => {
    let r = await go(!noJs);
    if (!noJs && r.e && /no such option|unrecognized arguments|unknown option/i.test(r.err)) { noJs = true; r = await go(false); }
    return r;
  })();
}
const playable = i => !!i && (!!i.url || (i.formats || []).some(f => f.url && f.vcodec !== 'none' && (f.height || f.vcodec)));
const infoCache = new Map(), inflight = new Map();
function ytdlp(url, fresh = false) {
  const c = infoCache.get(url);
  if (!fresh && c && Date.now() - c.at < 5 * 60e3) return Promise.resolve(c.info);
  if (!fresh && inflight.has(url)) return inflight.get(url);
  const p = (async () => {
    let firstErr = '', bot = false, cookieFail = false;
    for (const t of await plan(url)) {
      const r = await runYt(['-J', '--no-playlist', '--no-warnings', ...t.extra, url]);
      if (r.e && r.e.code === 'ENOENT') throw new YtErr('The video reader (yt-dlp) is missing. Run "npm run setup" once, then start the app again.', 'SETUP');
      let msg = '';
      if (!r.e) {
        let info = null; try { info = JSON.parse(r.out); } catch { }
        if (playable(info)) {
          if (isYT(url) && (YT.source === 'auto' || YT.source === 'session') && YT.worked !== t.id) { YT.worked = t.id; saveYT(); }
          info.__via = t.id; infoCache.set(url, { at: Date.now(), info });
          return info;
        }
        msg = info ? 'YouTube returned no playable video streams (the video reader may be out of date)' : 'Unreadable answer from the video reader';
      } else msg = r.e.killed ? 'Timed out reading the link' : errLine(r.err);
      if (RX_BOT.test(r.err) || RX_BOT.test(msg)) bot = true;
      if (t.id.startsWith('br:') && RX_COOKIE.test(r.err)) cookieFail = true;
      if (!firstErr) firstErr = msg;
    }
    if (bot) throw new YtErr("YouTube wants a sign-in to confirm you're not a bot." + (cookieFail ? " DazFrames couldn't read your browser's cookies (close that browser first; Chrome and Edge often block it)." : '') + ' Press "Sign in to YouTube" (Settings > YouTube access) and sign in once.', 'AUTH');
    throw new YtErr(firstErr || 'Could not read this link', 'READ');
  })();
  if (!fresh) { inflight.set(url, p); p.then(() => inflight.delete(url), () => inflight.delete(url)); }
  return p;
}
// keeps yt-dlp current (YouTube changes weekly; an old copy is the most common reason links stop working)
function updateYt() {
  return new Promise(res => execFile(YTDLP, ['-U'], { timeout: 120000, windowsHide: true, env: YT_ENV }, (e, out, err) => {
    infoCache.clear(); noJs = false;
    res({ ok: !e, msg: String(out || err || (e && e.message) || '').trim().split(/\r?\n/).filter(Boolean).pop() || '' });
  }));
}
// Video format picking. `maxH` = tallest wanted. thrifty = the lightest good stream (30fps over 60fps, cheap codec): used for the fast sweep.
// Otherwise the best quality there is. AV1 is only chosen when nothing else exists at that height (not every ffmpeg build can decode it).
const codecRank = c => /^avc|h264/i.test(c || '') ? 0 : /^vp0?9/i.test(c || '') ? 1 : /^av01|av1/i.test(c || '') ? 3 : 2;
const mkSrc = (f, info) => ({ url: f.url, headers: f.http_headers || info.http_headers, height: f.height || 0, fps: f.fps || 0, vcodec: f.vcodec || '', pinned: !!f.pinned });
function rankedFormats(info, maxH, thrifty) {
  const fm = (info.formats || []).filter(f => f.url && f.vcodec && f.vcodec !== 'none' && f.height && !f.has_drm);
  if (!fm.length) return [];
  const under = fm.filter(f => f.height <= maxH), list = under.length ? under : fm;
  const cmp = thrifty
    ? (a, b) => b.height - a.height || (a.fps || 30) - (b.fps || 30) || codecRank(a.vcodec) - codecRank(b.vcodec) || (a.tbr || 0) - (b.tbr || 0)
    : (a, b) => b.height - a.height || codecRank(a.vcodec) - codecRank(b.vcodec) || (b.fps || 30) - (a.fps || 30) || (b.tbr || 0) - (a.tbr || 0);
  return (under.length ? [...list].sort(cmp) : [...list].sort((a, b) => a.height - b.height)).map(f => mkSrc(f, info));
}
function pickH(info, maxH, thrifty) {
  const r = rankedFormats(info, maxH, thrifty);
  return r[0] || { url: info.url, headers: info.http_headers, height: 0, fps: 0, vcodec: '' };
}
const srcFor = (job, maxH, thrifty) => (job.srcs[maxH + (thrifty ? 't' : '')] ||= pickH(job.info, maxH, thrifty));
// the best streams in order, for the final full-quality cut: if the first can't be read (codec, expired link) the next one is tried
const bestList = job => (job.bestList ||= (() => {
  const seen = new Set(), out = [];
  for (const s of [...rankedFormats(job.info, 99999, false).slice(0, 4), srcFor(job, 1080, true)]) if (s.url && !seen.has(s.url)) { seen.add(s.url); out.push(s); }
  return out;
})());

// ---------- broadcasts that are still live ----------
// A VOD link (twitch.tv/videos/…, kick.com/…/videos/…) or a YouTube link of a stream that is STILL LIVE is scanned as a recording:
// the part that already exists (start → now, fixed at the moment the scan opens), never the live feed that keeps coming after.
// Only a link to the live channel itself, with nothing recorded to seek in, is captured live (the next minute).
const RX_VOD_URL = /twitch\.tv\/(?:[^/?#]+\/)?videos?\/\d|kick\.com\/(?:[^/?#]+\/)?videos?\/|kick\.com\/video\//i;
const MIN_RECORDED = 300;       // a channel / watch link needs at least this much seekable video before it counts as a recording (a bare live edge is ~1 min)
async function playlistSecs(src, depth = 0) {
  if (!src || !/^https?:/.test(src.url || '') || !/m3u8/i.test(src.url)) return 0;
  const r = await fetch(src.url, { headers: src.headers || {}, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return 0;
  const txt = await r.text();
  if (/#EXT-X-STREAM-INF/.test(txt)) {
    const next = txt.split(/\r?\n/).find(l => l.trim() && !l.startsWith('#'));
    return next && depth < 2 ? playlistSecs({ url: new URL(next.trim(), src.url).href, headers: src.headers }, depth + 1) : 0;
  }
  let sum = 0; for (const m of txt.matchAll(/#EXTINF:([\d.]+)/g)) sum += +m[1];
  return sum;
}
// ---------- pinned recordings ----------
// The playlist of a broadcast that is still live keeps changing. YouTube's SLIDES forward (only the newest ~15 minutes are listed, so "0:00" moves one
// second every second and a 3 hour stream looked like a 14 minute one); Twitch's grows. `ffmpeg -ss 600` therefore meant a different moment every time
// it ran, and a long scan cut its final frames from other moments than the ones it had judged: in Full frame mode the head crop sat in the wrong place,
// so not one frame passed. The fix is to freeze the broadcast when the scan opens:
//  1. the playlist of every video stream is read once;
//  2. YouTube still serves the older segments of a running stream (they are numbered `/sq/N/`, counted from the start of the broadcast), so the segments
//     in front of the listed ones are added back, as far as they can really be fetched (checked once, by asking for them);
//  3. the result is written as a fixed VOD playlist and handed to ffmpeg by a tiny server that only listens on this computer.
// From then on a given time is the same moment for the whole scan, and the length is the whole broadcast so far.
const PINS = new Map();      // '/p1.m3u8' -> playlist text (only what this app generated)
let pinPort = null, pinN = 0;
function pinServer() {
  return pinPort || (pinPort = new Promise((res, rej) => {
    const srv = http.createServer((q, r) => {
      const t = PINS.get(String(q.url || '').split('?')[0]);
      if (!t) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'no-store' }); r.end(t);
    });
    srv.on('error', e => { pinPort = null; rej(e); });
    srv.listen(0, '127.0.0.1', () => { srv.unref(); res(srv.address().port); });
  }));
}
const SQ_PATH = /\/sq\/(\d+)(?=\/|$)/, SQ_QUERY = /([?&]sq=)(\d+)/;
const sqOf = u => { const m = SQ_PATH.exec(u) || SQ_QUERY.exec(u); return m ? +m[m.length - 1] : null; };
const withSq = (u, n) => SQ_PATH.test(u) ? u.replace(SQ_PATH, '/sq/' + n) : u.replace(SQ_QUERY, (_, p) => p + n);
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] || 0; };
const MAX_BACK = 12 * 3600;      // YouTube keeps at most 12 hours behind the live edge

// A media playlist as { segs: [{dur, uri, disc}], head: [lines to keep], version }. null = not something that can be frozen safely (master playlist, encryption, byte ranges).
function parseMedia(txt, base) {
  const lines = String(txt).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U') || lines.some(l => /^#EXT-X-(STREAM-INF|BYTERANGE|I-FRAME)/.test(l))) return null;
  const abs = u => new URL(u, base).href, out = { segs: [], head: [], version: 3 }; let dur = 0, disc = false, map = '';
  for (const l of lines) {
    let m;
    if ((m = /^#EXT-X-VERSION:(\d+)/.exec(l))) out.version = Math.max(out.version, +m[1]);
    else if (l.startsWith('#EXT-X-KEY:')) { if (!/METHOD=NONE/i.test(l)) return null; }
    else if (l.startsWith('#EXT-X-MAP:')) { const x = l.replace(/URI="([^"]+)"/, (_, u) => `URI="${abs(u)}"`); if (map && map !== x) return null; map = x; }
    else if ((m = /^#EXTINF:([\d.]+)/.exec(l))) dur = +m[1];
    else if (l === '#EXT-X-DISCONTINUITY') disc = true;
    else if (!l.startsWith('#')) { out.segs.push({ dur, uri: abs(l), disc }); dur = 0; disc = false; }
  }
  if (map) { out.head.push(map); out.version = Math.max(out.version, 6); }
  return out.segs.length ? out : null;
}
async function fetchMedia(src) {
  if (!src || !/^https?:/.test(src.url || '') || !/m3u8/i.test(src.url)) return null;
  const r = await fetch(src.url, { headers: src.headers || {}, signal: AbortSignal.timeout(15000) });
  return r.ok ? parseMedia(await r.text(), src.url) : null;
}
async function segmentExists(uri, headers) {
  try { const r = await fetch(uri, { headers: { ...(headers || {}), Range: 'bytes=0-0' }, signal: AbortSignal.timeout(10000) }); r.body?.cancel().catch(() => { }); return r.ok; } catch { return false; }
}
const contiguousFrom = segs => { const a = sqOf(segs[0].uri); return a != null && segs.every((s, i) => sqOf(s.uri) === a + i) ? a : null; };
// the lowest segment number that can still be fetched, found by asking (older segments are either all there or gone, so a binary search is enough)
async function oldestSegment(media, headers) {
  const n0 = contiguousFrom(media.segs), dur = median(media.segs.map(s => s.dur));
  if (n0 == null || n0 < 1 || !dur) return n0;
  const floor = Math.max(0, n0 + media.segs.length - Math.ceil(MAX_BACK / dur)), at = n => segmentExists(withSq(media.segs[0].uri, n), headers);
  if (n0 <= floor || !(await at(n0 - 1))) return n0;
  let good = n0 - 1;                                   // the lowest number known to work
  if (await at(floor)) return floor;
  for (let bad = floor; good - bad > 1;) { const mid = (good + bad) >> 1; if (await at(mid)) good = mid; else bad = mid; }
  return good;
}
// one frozen VOD playlist that starts at segment number `start` (null = just the listed segments, e.g. Twitch / Kick, whose playlists start at 0:00 anyway)
function renderPin(m, start, dur) {
  let segs = m.segs, pre = 0;
  if (start != null) {
    const a = contiguousFrom(segs);
    if (a == null) return null;                        // can not be lined up with the main stream: leave it as it is
    if (a < start) segs = segs.slice(start - a); else pre = a - start;
    if (!segs.length) return null;
  }
  const L = ['#EXTM3U', `#EXT-X-VERSION:${m.version}`, `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(dur, ...segs.map(s => s.dur)))}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', ...m.head];
  const first = segs[0].uri, n0 = pre ? sqOf(first) : 0;
  for (let k = 0; k < pre; k++) L.push(`#EXTINF:${dur.toFixed(3)},`, withSq(first, n0 - pre + k));
  for (const s of segs) { if (s.disc) L.push('#EXT-X-DISCONTINUITY'); L.push(`#EXTINF:${s.dur.toFixed(3)},`, s.uri); }
  L.push('#EXT-X-ENDLIST');
  return { text: L.join('\n') + '\n', secs: pre * dur + segs.reduce((a, s) => a + s.dur, 0) };
}
// -> { secs, items: [{ f, text }] } or null. Reads the playlists and works out the frozen copies; registers nothing.
async function analyzeRecording(info) {
  const fm = (info.formats || []).filter(f => f.url && /^https?:/.test(f.url) && /m3u8/i.test(f.url) && f.vcodec && f.vcodec !== 'none' && f.height && !f.has_drm);
  if (!fm.length) return null;
  const medias = await Promise.all(fm.map(f => fetchMedia(mkSrc(f, info)).catch(() => null)));
  const main = rankedFormats(info, 99999, true)[0];
  let pi = fm.findIndex((f, i) => medias[i] && f.url === main?.url); if (pi < 0) pi = medias.findIndex(Boolean);
  if (pi < 0) return null;
  const dur = median(medias[pi].segs.map(s => s.dur)) || 5;
  const start = await oldestSegment(medias[pi], fm[pi].http_headers || info.http_headers);      // null when the stream has no segment numbers
  const items = []; let secs = 0;
  fm.forEach((f, i) => {
    const r = medias[i] && renderPin(medias[i], start, dur);
    if (r) { items.push({ f, text: r.text }); if (i === pi) secs = r.secs; }
  });
  return secs ? { secs, items } : null;
}
// makes the frozen copies available to ffmpeg and returns the stream list with them in place of the live playlists
async function registerPins(job, an, info) {
  const port = await pinServer(), by = new Map();
  for (const it of an.items) { const key = `/p${++pinN}.m3u8`; PINS.set(key, it.text); (job.pins ||= []).push(key); by.set(it.f, `http://127.0.0.1:${port}${key}`); }
  return info.formats.map(f => by.has(f) ? { ...f, url: by.get(f), pinned: true } : f);
}
// -> { live, recording, duration, partial, elapsed, formats } for one link. Also used by the free length probe (no job: nothing is registered) so the range box shows the right thing.
async function liveState(url, info, job) {
  if (!info.is_live) return { live: false, recording: false, duration: info.duration || 0 };
  let an = null, secs = 0; try { an = await analyzeRecording(info); secs = an?.secs || 0; } catch { }
  if (!secs) try { secs = await playlistSecs(rankedFormats(info, 99999, true)[0]); } catch { }
  const started = +(info.release_timestamp || info.timestamp || 0), elapsed = started ? Math.max(0, Date.now() / 1000 - started) : 0;
  const forced = RX_VOD_URL.test(url);
  if (!forced && secs < MIN_RECORDED) return { live: true, recording: false, duration: 0 };
  const total = secs || elapsed, r = { live: false, recording: true, duration: Math.max(0, Math.floor(total - 10)), elapsed: Math.floor(elapsed) };     // 10 s of margin: the newest segments may still be half written
  r.partial = elapsed > secs + 120 && elapsed > secs * 1.25;        // the site only lets this link read the newest part of a longer broadcast
  if (job && an) { try { r.formats = await registerPins(job, an, info); } catch { } }
  return r;
}

// ---------- ffmpeg runner: keeps stderr (so failures are visible) and reports the exit code ----------
// ---------- global ffmpeg limiter ----------
// Every ffmpeg start goes through here, so the whole app never has more than a fixed "weight" of them alive at once, no matter how many
// stages or chunks ask. (Before this, a scan could start 80 at the same time: each one holds 100-500 MB, which filled the RAM and pinned the disk.)
// The budget also shrinks by itself when the computer is low on free memory, so a scan slows down instead of pushing the PC into swapping.
// weight: 1 = a single-frame seek or cut (mostly waiting on the network, so many can run at once), 3 = a long decoding run (really uses a CPU core).
// Speed note: single-frame jobs used to be capped at ~2 per CPU core and the full-quality cuts counted double, so on a 4-8 core PC only 4-8 frames were ever in flight
// and the scan came out in slow waves. The budget is now ~4 per core (still never more than ~20% of the RAM / ~30% of what is free).
const FF = { used: 0, q: [] };
const ffBudget = () => Math.max(4, Math.min(CPU * 4, 40, Math.floor(os.freemem() * 0.3 / (90 * 2 ** 20)), Math.floor(os.totalmem() * 0.2 / (90 * 2 ** 20))));   // never more than ~20% of the RAM, ~30% of what is free, and ~4 per core
function ffPump() {
  while (FF.q.length) {
    const n = FF.q[0];
    if (FF.used > 0 && FF.used + n.w > ffBudget()) break;
    FF.q.shift(); FF.used += n.w; n.go();
  }
}
const ffAcquire = w => new Promise(go => { FF.q.push({ w, go }); ffPump(); });
const ffRelease = w => { FF.used = Math.max(0, FF.used - w); ffPump(); };
setInterval(ffPump, 2000).unref();       // free memory changes on its own, so a waiting run is re-checked even when nothing finished

async function runFF(args, job, onLine, timeoutMs = 0, weight = 1) {
  await ffAcquire(weight);
  if (job?.cancelled) { ffRelease(weight); return { code: -1, err: 'cancelled' }; }
  try { return await runFFNow(args, job, onLine, timeoutMs); } finally { ffRelease(weight); }
}
function runFFNow(args, job, onLine, timeoutMs = 0) {
  return new Promise(res => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    job?.procs.add(p);
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { }      // below normal: the PC, a game or a stream keeps priority, but the scan is not starved (idle priority made it crawl whenever anything else ran)
    let hardKiller = null;
    const killer = timeoutMs ? setTimeout(() => { p.kill(); hardKiller = setTimeout(() => { try { p.kill('SIGKILL'); } catch { } }, 4000); }, timeoutMs) : null;
    let buf = '', err = '';
    p.stderr.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
        if (onLine && onLine(line) === true) continue;
        if (line.trim() && !/^\s*(Stream|Input|Output|Metadata|Duration|major_brand|minor_version|compatible_brands|encoder|Press|Side data|cpb|frame=)|Opening '|for reading|showinfo|Stream mapping|handler_name|vendor_id|creation_time/.test(line)) err = (err + line + '\n').slice(-500);
      }
    });
    p.on('close', code => { clearTimeout(killer); clearTimeout(hardKiller); job?.procs.delete(p); res({ code, err: err.trim() }); });
    p.on('error', e => { clearTimeout(killer); clearTimeout(hardKiller); job?.procs.delete(p); res({ code: -1, err: e.message }); });
  });
}
// runs fn(0..count-1) with at most `n` at a time
async function pool(n, count, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, count) }, async () => { while (next < count) await fn(next++); }));
}

// ---------- scan: open the link ----------
ipcMain.handle('scan:probe', async (e, url) => {
  try { const i = await ytdlp(url), st = await liveState(url, i); return { title: i.title, duration: st.duration, live: st.live, recording: st.recording, partial: !!st.partial, elapsed: st.elapsed || 0 }; }
  catch (err) { return { error: err.message, code: err.code }; }
});
ipcMain.handle('scan:open', async (e, { id, url }) => {
  const job = { procs: new Set(), cancelled: false, info: null, live: false, srcs: {}, noReconnect: false, bestList: null, dir: path.join(TMP, id) };
  jobs.set(id, job);
  try {
    const info = await ytdlp(url);
    fs.mkdirSync(job.dir, { recursive: true });
    job.info = info;
    const st = await liveState(url, info, job); job.live = st.live; job.recording = st.recording;
    if (st.formats) { job.info = { ...info, formats: st.formats }; job.srcs = {}; job.bestList = null; }      // from now on ffmpeg reads the frozen copy
    if (st.recording && st.duration < 10) return { error: 'This broadcast only just started, so nothing is recorded to scan yet. Try again in a few minutes.' };
    const q = bestList(job)[0] || {};
    return { ok: true, title: info.title, channel: info.uploader || info.channel, thumbnail: info.thumbnail, duration: st.duration, live: job.live, recording: st.recording, partial: !!st.partial, elapsed: st.elapsed || 0, quality: q.height ? q.height + 'p' + (q.fps > 40 ? Math.round(q.fps) : '') : '' };
  } catch (err) { return { error: err.message, code: err.code }; }
});

// ---------- YouTube access settings (Settings page) ----------
ipcMain.handle('yt:get', async () => ({ source: YT.source, cookiesFile: YT.cookiesFile, worked: YT.worked, browsers: BROWSERS, signedIn: !!(await exportSessionCookies()) }));
ipcMain.handle('yt:signin', () => ytSignIn());
ipcMain.handle('yt:signout', async () => { try { const { session } = require('electron'); await session.fromPartition(YT_PART).clearStorageData(); } catch { } try { fs.unlinkSync(YT_COOKIES()); } catch { } if (YT.source === 'session') YT.source = 'auto'; YT.worked = ''; saveYT(); infoCache.clear(); return true; });
ipcMain.handle('yt:set', (e, s) => {
  if (s && typeof s.source === 'string' && (['auto', 'none', 'file', 'session'].includes(s.source) || BROWSERS.includes(s.source))) YT.source = s.source;
  if (s && typeof s.cookiesFile === 'string') YT.cookiesFile = s.cookiesFile;
  YT.worked = ''; saveYT(); infoCache.clear(); return true;
});
ipcMain.handle('yt:pickCookies', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose your YouTube cookies.txt', properties: ['openFile'], filters: [{ name: 'cookies.txt', extensions: ['txt'] }, { name: 'All files', extensions: ['*'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  let txt = ''; try { txt = fs.readFileSync(r.filePaths[0], 'utf8'); } catch { }
  return { path: r.filePaths[0], looksOk: /\t/.test(txt) && /youtube|google/i.test(txt) };
});
ipcMain.handle('yt:test', async () => {
  try { const i = await ytdlp(TEST_URL, true); return { ok: true, via: i.__via, title: i.title }; }
  catch (err) { return { error: err.message, code: err.code }; }
});
ipcMain.handle('yt:update', () => updateYt());
ipcMain.handle('scan:cancel', (e, id) => { const j = jobs.get(id); if (j) { j.cancelled = true; j.procs.forEach(p => p.kill()); } });

// ---------- scan: single full-size frames at given times (used to find where the facecam is) ----------
ipcMain.handle('scan:grab', async (e, { id, times, maxH = 1080 }) => {
  const job = jobs.get(id); if (!job?.info) return { error: 'No scan open' };
  try { await authorizedScan(id); } catch (err) { return { error: err.message }; }
  const src = srcFor(job, maxH, true), out = [];
  await pool(4, times.length, async k => {
    if (job.cancelled) return;
    const rel = `${id}/probe_${k}.jpg`, f = safe(rel);
    await runFF([...BASE, '-loglevel', 'error', ...hdr(src), ...net(src, job), ...(job.live ? [] : ['-ss', String(times[k])]), ...recIn(job, src), '-i', src.url, '-an', '-sn', '-frames:v', '1', '-vf', "scale='min(iw,1920)':-2", '-q:v', '2', '-y', f], job, null, 0, 1);
    if (hasFile(f)) out.push({ rel, t: times[k] });
  });
  return { ok: true, frames: out };
});

// ---------- scan: sample frames across one or more time ranges ----------
// key = true: decode keyframes only (about 7x faster; frames are ~2s apart on Twitch/Kick/YouTube). Real timestamps come from showinfo,
// so every frame's time is exact and can be re-grabbed later. key = false: decode everything and pick exact steps (for short zoom-ins).
// The video is cut into chunks that run in parallel; a failed chunk is retried (resuming where it stopped) and the result reports
// how much of the video was actually read, so a scan can never claim "done" on a video it only half read.
ipcMain.handle('scan:sample', async (e, { id, ranges, step, maxH = 720, width = 0, crop = null, tag = 's', key = false, workers = 0, best = false, deadline = 0 }) => {
  const job = jobs.get(id); if (!job?.info) return { error: 'No scan open' };
  try { await authorizedScan(id); } catch (err) { return { error: err.message }; }
  const send = ev => win && !win.isDestroyed() && win.webContents.send('scan:event', { id, tag, ...ev });
  const live = job.live, src = srcFor(job, maxH, !best);
  step = Math.max(0.2, +step || 2);
  const span = ranges.reduce((a, r) => a + Math.max(0, r.t1 - r.t0), 0);
  // network-bound (each chunk just waits on its own HTTP fetch), so more at once is free speed up to a point — raised
  // from the old 16-cap, which left most machines (anything with 8+ cores) idle instead of downloading.
  let limit = live ? 1 : Math.min(workers || 99, Math.max(6, Math.min(16, CPU * 2)));      // the global limiter above is the real cap; this only stops hundreds of queued runs
  const chunk = live ? span : Math.min(600, Math.max(step * 8, Math.ceil(span / (limit * 3) / step) * step));
  const tasks = []; let ti = 0;
  for (const r of ranges) for (let s = r.t0; s < r.t1 - 0.01; s += chunk) tasks.push({ start: s, end: Math.min(r.t1, s + chunk), n: ti++ });
  // Work is handed out spread across the whole video (not start to end), so if the time limit cuts the stage short the skipped part is thinly
  // spread everywhere instead of being the whole end of the video.
  if (!live && tasks.length > 3) {
    const gcd = (a, b) => b ? gcd(b, a % b) : a; let st = Math.max(1, Math.round(tasks.length * 0.618)); while (gcd(st, tasks.length) !== 1) st++;
    const orig = tasks.slice(); for (let i = 0; i < orig.length; i++) tasks[i] = orig[(i * st) % orig.length];
  }
  const late = () => deadline && Date.now() > deadline;

  const c = crop && { x: nrm(crop.x), y: nrm(crop.y), w: nrm(crop.w), h: nrm(crop.h) };
  const filters = (key ? [`select='isnan(prev_selected_t)+gte(t-prev_selected_t,${Math.max(0.1, step - 0.1).toFixed(2)})'`] : [`fps=${(1 / step).toFixed(4)}`])
    .concat(['showinfo'])
    .concat(c ? [`crop=floor(iw*${c.w.toFixed(5)}/2)*2:floor(ih*${c.h.toFixed(5)}/2)*2:floor(iw*${c.x.toFixed(5)}):floor(ih*${c.y.toFixed(5)})`] : [])
    .concat(width ? [`scale='min(iw,${width})':-2`] : []).join(',');

  let outBuf = [], sent = 0, tasksDone = 0, failedSpan = 0, lastErr = '';
  const flush = () => { if (outBuf.length) { sent += outBuf.length; send({ type: 'frames', frames: outBuf, sent, p: tasksDone / Math.max(1, tasks.length) }); outBuf = []; } };
  const timer = setInterval(flush, 250);

  async function runTask(task) {
    for (let attempt = 0; attempt < 3 && !job.cancelled; attempt++) {
      const prefix = `${tag}${task.n}x${attempt}`, len = task.end - task.start, ext = live && best ? 'png' : 'jpg';       // a live capture can never be re-read, so it is kept lossless
      if (len <= 0.05) break;
      let pend = null, lastT = null;
      const emit = f => { outBuf.push(f); lastT = f.t; };
      const r = await runFF([...BASE, '-loglevel', 'info', ...hdr(src), ...net(src, job), '-threads', '1', ...(key ? ['-skip_frame', 'nokey'] : []),
        ...(live ? [] : ['-ss', String(task.start)]), '-t', String(len), ...recIn(job, src), '-i', src.url, '-an', '-sn', '-vf', filters, '-fps_mode', 'passthrough', ...(ext === 'jpg' ? ['-q:v', best ? '1' : '4'] : []), '-y', path.join(job.dir, `${prefix}_%05d.${ext}`)],
      job, line => {
        const m = /\bn:\s*(\d+)\s.*pts_time:\s*(-?[\d.]+)/.exec(line);
        if (!m || !line.includes('showinfo')) return false;
        if (pend) emit(pend);                       // the previous frame is fully written once the next one starts
        pend = { rel: `${id}/${prefix}_${String(+m[1] + 1).padStart(5, '0')}.${ext}`, t: (live ? 0 : task.start) + Math.max(0, +m[2]) };
        return true;
      }, Math.max(45000, len * 6000), 3);   // a stuck segment no longer freezes the whole stage forever: it is killed and retried like any other failure
      if (pend && hasFile(safe(pend.rel))) emit(pend);
      if (job.cancelled) return;
      if (r.code === 0) return;
      if (/reconnect/i.test(r.err) && !job.noReconnect) { job.noReconnect = true; continue; }   // this ffmpeg build lacks the flag: retry without it
      lastErr = r.err || ('ffmpeg exited with code ' + r.code);
      if (live) break;
      limit = Math.max(2, limit - 2);                // too many parallel connections are the usual cause: slow down
      if (lastT != null) task.start = lastT + step;  // resume after the last good frame
      await new Promise(rs => setTimeout(rs, 800 * (attempt + 1)));
    }
    if (!job.cancelled) failedSpan += Math.max(0, task.end - task.start);
  }
  let next = 0, active = 0;
  await new Promise(done => {
    const pump = () => {
      while (active < limit && next < tasks.length && !late()) {
        const t = tasks[next++]; active++;
        runTask(t).catch(err => { lastErr = err.message; failedSpan += t.end - t.start; }).finally(() => { active--; tasksDone++; flush(); pump(); });
      }
      if (!active && (next >= tasks.length || late())) done();
    };
    pump();
  });
  clearInterval(timer); flush();
  if (job.cancelled) return { error: 'Cancelled' };
  return { ok: true, live, frames: sent, coverage: span ? Math.max(0, 1 - failedSpan / span) : 1, err: lastErr };
});


// ---------- scan: jump straight to each sample time and grab ONE frame ----------
// This is what makes a long scan fast. The old sweep opened the stream once per chunk and decoded keyframes, which still
// downloads every byte of the video (a 12 hour VOD = hours). Here every sample is its own tiny ffmpeg run: it seeks to the time
// (HLS and DASH let ffmpeg fetch only the segment that holds that moment), decodes one frame and exits. Total download is
// roughly (number of samples) x (one segment), no matter how long the video is. Many run at once because they're network-bound.
const PROBE = ['-probesize', '2000000', '-analyzeduration', '1000000'];   // don't read more than needed just to open the stream
const cropScale = (c, width) => [
  ...(c ? [`crop=floor(iw*${c.w.toFixed(5)}/2)*2:floor(ih*${c.h.toFixed(5)}/2)*2:floor(iw*${c.x.toFixed(5)}):floor(ih*${c.y.toFixed(5)})`] : []),
  ...(width ? [`scale='min(iw,${width})':-2`] : []),
].join(',');

ipcMain.handle('scan:points', async (e, { id, times, maxH = 720, width = 0, crop = null, tag = 's', workers = 0 }) => {
  const job = jobs.get(id); if (!job?.info) return { error: 'No scan open' };
  try { await authorizedScan(id); } catch (err) { return { error: err.message }; }
  const send = ev => win && !win.isDestroyed() && win.webContents.send('scan:event', { id, tag, ...ev });
  const src = srcFor(job, maxH, true);
  const c = crop && { x: nrm(crop.x), y: nrm(crop.y), w: nrm(crop.w), h: nrm(crop.h) };
  const vf = cropScale(c, width);
  // same network-bound reasoning as scan:sample, just with smaller/cheaper fetches (one frame each), so it can take even more concurrency.
  let limit = Math.min(workers || 99, Math.max(12, Math.min(40, CPU * 4))), active = 0, next = 0, done = 0, got = 0, failures = 0, lastErr = '';
  let outBuf = [];
  const flush = () => { if (outBuf.length) { got += outBuf.length; send({ type: 'frames', frames: outBuf, sent: got, p: done / Math.max(1, times.length) }); outBuf = []; } };
  const timer = setInterval(flush, 200);

  async function one(k) {
    const t = times[k], rel = `${id}/${tag}${k}.jpg`, f = safe(rel);
    for (let attempt = 0; attempt < 3 && !job.cancelled; attempt++) {
      const r = await runFF([...BASE, '-loglevel', 'error', ...hdr(src), ...net(src, job), ...PROBE, '-threads', '1',
        '-ss', String(t), ...recIn(job, src), '-i', src.url, '-an', '-sn', '-frames:v', '1', ...(vf ? ['-vf', vf] : []), '-q:v', '3', '-y', f], job, null, 45000, 1);
      if (hasFile(f)) { outBuf.push({ rel, t }); return true; }
      if (job.cancelled) return false;
      if (/reconnect/i.test(r.err) && !job.noReconnect) { job.noReconnect = true; continue; }
      if (r.code === 0) return false;                         // read fine but no frame there (past the end): not an error
      lastErr = r.err || ('ffmpeg exited with code ' + r.code);
      limit = Math.max(4, limit - 2);                        // connection trouble: ease off a little, then retry
      await new Promise(rs => setTimeout(rs, 600 * (attempt + 1)));
    }
    failures++; return false;
  }
  await new Promise(resolve => {
    const pump = () => {
      while (active < limit && next < times.length && !job.cancelled) {
        const k = next++; active++;
        one(k).catch(err => { lastErr = err.message; failures++; }).finally(() => { active--; done++; pump(); });
      }
      if (!active && (next >= times.length || job.cancelled)) resolve();
    };
    pump();
  });
  clearInterval(timer); flush();
  if (job.cancelled) return { error: 'Cancelled' };
  return { ok: true, live: false, frames: got, coverage: times.length ? Math.max(0, 1 - failures / times.length) : 1, err: lastErr };
});

// ---------- crops ----------
const cropVf = (b) => {
  const x = nrm(b.x), y = nrm(b.y), w = Math.min(nrm(b.w), 1 - x), h = Math.min(nrm(b.h), 1 - y);
  return `crop=floor(iw*${w.toFixed(5)}/2)*2:floor(ih*${h.toFixed(5)}/2)*2:floor(iw*${x.toFixed(5)}):floor(ih*${y.toFixed(5)})`;
};

ipcMain.handle('frame:pickSave', async (e, name) => {
  const ext = (/\.(\w+)$/.exec(String(name)) || [, 'png'])[1].toLowerCase();       // history frames are saved copies (jpg), fresh scans are lossless png
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('frame:pickDir', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- the final full-quality cut ----------
// Every frame that could be shown is re-cut from the BEST stream the site offers (1080p60 "source" on Twitch/Kick, up to 4K on YouTube),
// cropped to the head, lossless. The app then re-judges that sharp picture (eyes open? sharp? looking at the camera?) before showing it.
// A frame is never shown from the small sweep pictures. Cached by time + box. Live streams have no seek, so their frames were
// captured at full quality in the first place and are cut from that file.
// lossless PNG straight from the best stream: exact rounding and full colour resolution when the video's YUV is turned into RGB (no softening, no banding)
const PNG_OUT = ['-sws_flags', 'accurate_rnd+full_chroma_int+bitexact', '-pix_fmt', 'rgb24', '-compression_level', '1'];
const hqName = (id, t, b) => `${id}/hq_${Math.round(t * 100)}_${Math.round(nrm(b.x) * 1000)}_${Math.round(nrm(b.y) * 1000)}.png`;
async function hqGrab(j, id, it) {
  const { t, fullBox: box } = it;
  if (!j?.info || !box || !Number.isFinite(+t)) return null;
  const rel = hqName(id, t, box), f = safe(rel);
  if (hasFile(f)) return rel;
  if (j.live) {
    if (!it.rel || !it.box) return null;
    await runFF([...BASE, '-loglevel', 'error', '-i', safe(it.rel), '-vf', cropVf(it.box), '-frames:v', '1', ...PNG_OUT, '-y', f], j, null, 30000);
    return hasFile(f) ? rel : null;
  }
  // first try per quality is given a short leash — a cut that's actually going to work lands in a couple of seconds (it's a single
  // frame), so there is no reason to let a stalled connection sit for a full minute before moving on. The retry gets more time,
  // as a safety net for a genuine slow network blip rather than a dead one. Same frames get through, just without the long waits.
  for (const hq of bestList(j)) {
    for (let a = 0; a < 2 && !hasFile(f) && !j.cancelled; a++)
      await runFF([...BASE, '-loglevel', 'error', ...hdr(hq), ...net(hq, j), ...PROBE, '-threads', '1', '-ss', String(t), ...recIn(j, hq), '-i', hq.url, '-an', '-sn', '-frames:v', '1', '-vf', cropVf(box), ...PNG_OUT, '-y', f], j, null, a === 0 ? 15000 : 45000, 1);
    if (hasFile(f) || j.cancelled) break;
  }
  return hasFile(f) ? rel : null;
}
// Cuts a batch; each finished frame is announced right away so the window can verify it while the others are still being cut.
ipcMain.handle('frame:hq', async (e, { id, items, deadline = 0 }) => {
  const j = jobs.get(id); if (!j?.info) return { ok: false };
  try { await authorizedScan(id); } catch (err) { return { ok: false, error: err.message }; }
  const send = ev => win && !win.isDestroyed() && win.webContents.send('hq:ready', { id, ...ev });
  let done = 0;
  // the final verify/polish cut is almost entirely waiting on network + ffmpeg, not CPU, so it can run noticeably more of these
  // at once than a CPU-bound pass could — same per-frame check as before, just more of them in flight together.
  await pool(Math.min(32, Math.max(12, CPU * 3)), items.length, async k => {
    if (j.cancelled) return;
    if (deadline && Date.now() > deadline) { done++; send({ key: items[k].key, rel: null, skipped: true, done, total: items.length }); return; }     // time is up: the rest (lowest-ranked) are skipped
    let rel = null; try { rel = await hqGrab(j, id, items[k]); } catch { }
    done++; send({ key: items[k].key, rel, done, total: items.length });
  });
  return { ok: !j.cancelled };
});
// The whole picture (no head crop) at one moment. Same lossless PNG and best stream as the head crops, cached per moment.
// Not possible for live captures (only the cropped frames were kept, and there is no seek).
// The account server only approves a scan while it is *running*, and these cuts happen after it finished, so here we just require
// a signed-in account and a scan that is still open in this window.
const fullOk = id => { const j = jobs.get(id); if (!AUTH.token) return 'Not signed in to the account server.'; if (!j?.info) return 'That scan is no longer open. Run it again to get the full frame.'; if (j.live) return 'The full frame is not available for live captures.'; return ''; };
async function fullGrab(j, id, t) {
  if (!Number.isFinite(+t)) return null;
  const rel = `${String(id).replace(/[^\w-]/g, '')}/full_${Math.round(t * 100)}.png`, f = safe(rel);
  if (hasFile(f)) return rel;
  for (const hq of bestList(j)) {
    for (let a = 0; a < 2 && !hasFile(f) && !j.cancelled; a++)
      await runFF([...BASE, '-loglevel', 'error', ...hdr(hq), ...net(hq, j), ...PROBE, '-threads', '1', '-ss', String(t), ...recIn(j, hq), '-i', hq.url, '-an', '-sn', '-frames:v', '1', ...PNG_OUT, '-y', f], j, null, a === 0 ? 20000 : 60000, 1);
    if (hasFile(f) || j.cancelled) break;
  }
  return hasFile(f) ? rel : null;
}
ipcMain.handle('frame:full', async (e, { id, t }) => {
  const bad = fullOk(id); if (bad) return { error: bad };
  const rel = await fullGrab(jobs.get(id), id, t);
  return rel ? { rel } : { error: 'Could not cut the full frame from the video. Try again.' };
});
// Download saves the lossless full-quality PNG byte for byte. Nothing is changed on the way.
ipcMain.handle('frame:download', (e, { rel, to }) => {
  try {
    if (!rel || !hasFile(safe(rel))) return { error: 'That frame is no longer available. Run the scan again.' };
    fs.copyFileSync(safe(rel), to);
    return { ok: true };
  } catch (err) { return { error: err.message }; }
});
ipcMain.handle('frame:reveal', (e, p) => { shell.showItemInFolder(p); return true; });
ipcMain.handle('frame:copy', (e, rel) => { clipboard.writeImage(nativeImage.createFromPath(safe(rel))); return true; });
ipcMain.handle('scan:cleanup', (e, id) => { const j = jobs.get(id); if (j) { (j.pins || []).forEach(k => PINS.delete(k)); j.cancelled = true; j.procs.forEach(p => p.kill()); jobs.delete(id); } try { fs.rmSync(path.join(TMP, String(id).replace(/[^\w-]/g, '')), { recursive: true, force: true }); } catch { } });


// ---------- history ----------
// The 5 most recent finished scans of each account are kept on this computer: every frame as a near-lossless JPEG (q95, original size), so
// they can be browsed, copied and saved later without the video. Older scans are deleted automatically. Nothing here is sent to the server.
const HIST_KEEP = 5, HIST_FRAMES = 150, HIST_INDEX = () => path.join(HIST, 'index.json');
const clean = v => String(v ?? '').replace(/[^\w-]/g, '').slice(0, 64);
const readHist = () => { try { const j = JSON.parse(fs.readFileSync(HIST_INDEX(), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; } };
const writeHist = list => { try { fs.mkdirSync(HIST, { recursive: true }); fs.writeFileSync(HIST_INDEX(), JSON.stringify(list)); } catch { } };
const dropHist = e => { try { fs.rmSync(path.join(HIST, clean(e.id)), { recursive: true, force: true }); } catch { } };
const pubHist = e => ({ ...e, frames: e.frames.map(f => ({ ...f, hq: `__hist__/${e.id}/${f.file}`, fullHq: f.full ? `__hist__/${e.id}/${f.full}` : '' })) });
ipcMain.handle('history:save', (e, a) => {
  try {
    const uid = clean(a?.uid), id = clean(a?.id) || crypto.randomUUID().replace(/-/g, ''); if (!uid || !Array.isArray(a.items) || !a.items.length) return { ok: false };
    const dir = path.join(HIST, id); fs.mkdirSync(dir, { recursive: true });
    const frames = [];
    for (const it of a.items.slice(0, HIST_FRAMES)) {
      try {
        const file = `f${frames.length}.jpg`, img = nativeImage.createFromPath(safe(it.rel)); if (img.isEmpty()) continue;
        fs.writeFileSync(path.join(dir, file), img.toJPEG(95));
        frames.push({ file, t: +it.t || 0, score: it.score | 0, expr: it.expr | 0, sharp: it.sharp | 0, bad: it.bad ? String(it.bad).slice(0, 20) : '' });
      } catch { }
    }
    if (!frames.length) { dropHist({ id }); return { ok: false }; }
    const entry = { id, uid, at: Date.now(), title: String(a.title || '').slice(0, 200), channel: String(a.channel || '').slice(0, 100), url: String(a.url || '').slice(0, 500), live: !!a.live, frames };
    const list = [entry, ...readHist().filter(x => x.id !== id)], mine = list.filter(x => x.uid === uid), drop = new Set(mine.slice(HIST_KEEP).map(x => x.id));
    list.filter(x => drop.has(x.id)).forEach(dropHist);
    writeHist(list.filter(x => !drop.has(x.id)));
    return { ok: true, id };
  } catch (err) { return { ok: false, error: err.message }; }
});
// After a scan is saved to history, cut the WHOLE picture for each saved frame in the background (a few at a time, after the results are
// already on screen) and keep it next to the head crop, so "Full frame" also works later in History. Frames that fail just have no button.
let fullBusy = 0;
ipcMain.handle('history:addFull', async (e, { uid, id }) => {
  uid = clean(uid); id = clean(id);
  const j = jobs.get(id); if (!AUTH.token || !j?.info || j.live) return { ok: false };
  const entry = readHist().find(x => x.id === id && x.uid === uid); if (!entry) return { ok: false };
  const todo = entry.frames.map((f, i) => ({ f, i })), got = [];
  fullBusy++;
  try {
    await pool(4, todo.length, async k => {
      if (j.cancelled) return;
      const { f, i } = todo[k];
      try {
        const rel = await fullGrab(j, id, f.t); if (!rel) return;
        const img = nativeImage.createFromPath(safe(rel)); if (img.isEmpty()) return;
        const file = `full${i}.jpg`; fs.writeFileSync(path.join(HIST, id, file), img.toJPEG(92));
        got.push({ i, file });
      } catch { }
    });
  } finally { fullBusy--; }
  if (got.length) {       // re-read right before writing: other scans may have changed the index meanwhile
    const list = readHist(), cur = list.find(x => x.id === id && x.uid === uid);
    if (cur) { got.forEach(g => { if (cur.frames[g.i]) cur.frames[g.i].full = g.file; }); writeHist(list); }
  }
  return { ok: true, n: got.length };
});
ipcMain.handle('history:list', (e, uid) => { uid = clean(uid); return readHist().filter(x => x.uid === uid).sort((a, b) => b.at - a.at).slice(0, HIST_KEEP).map(pubHist); });
ipcMain.handle('history:delete', (e, { uid, id }) => { uid = clean(uid); const list = readHist(), hit = list.filter(x => x.uid === uid && x.id === clean(id)); hit.forEach(dropHist); writeHist(list.filter(x => !hit.includes(x))); return true; });
ipcMain.handle('history:clear', (e, uid) => { uid = clean(uid); const list = readHist(); list.filter(x => x.uid === uid).forEach(dropHist); writeHist(list.filter(x => x.uid !== uid)); return true; });
