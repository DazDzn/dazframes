// Loads main.js with a pretend Electron, a pretend yt-dlp (serving local videos) and the REAL ffmpeg.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), Module = require('module'), { execFileSync } = require('child_process');
// The test uses a pretend yt-dlp and . Any real bin/ folder is moved aside while it runs and put back afterwards.
const BIN = path.join(__dirname, '..', 'bin'), BAK = BIN + '.real-backup', FAKE = path.join(__dirname, 'fakebin');
if (fs.existsSync(BIN)) fs.renameSync(BIN, BAK);
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(FAKE, 'yt-dlp'), path.join(BIN, 'yt-dlp'));
fs.chmodSync(path.join(BIN, 'yt-dlp'), 0o755);
const restore = () => { fs.rmSync(BIN, { recursive: true, force: true }); if (fs.existsSync(BAK)) fs.renameSync(BAK, BIN); };
process.on('exit', restore);
const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'daz-ud-')); const ROOT = path.join(__dirname, '..'), handlers = {}, ons = {}, sent = [], dialogs = { save: null, open: null };
let protoHandler = null, readyCb = null;
const pngSize = f => { const b = fs.readFileSync(f); return b.toString('ascii', 1, 4) === 'PNG' ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : { width: 0, height: 0 }; };
const electron = {
  app: { disableHardwareAcceleration() { }, relaunch() { }, exit() { }, commandLine: { appendSwitch() { } }, getAppPath: () => ROOT, getPath: () => UD, isPackaged: false, whenReady: () => ({ then: f => { readyCb = f; } }), on() { }, quit() { }, requestSingleInstanceLock: () => true },
  BrowserWindow: class { constructor() { this.webContents = { send: (c, ev) => sent.push([c, ev]), setWindowOpenHandler() { }, on() { } }; } setMenuBarVisibility() { } loadURL() { } once() { } show() { } isDestroyed() { return false; } },
  ipcMain: { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { ons[c] = f; } },
  dialog: { showSaveDialog: async () => dialogs.save, showOpenDialog: async () => dialogs.open }, shell: { openExternal() { }, showItemInFolder() { } }, clipboard: { writeImage() { } }, safeStorage: { isEncryptionAvailable: () => false },
  powerSaveBlocker: { start: () => 7, stop() { } },
  nativeImage: { createFromPath: f => ({ getSize: () => pngSize(f) }) }, protocol: { registerSchemesAsPrivileged() { }, handle: (s, f) => { protoHandler = f; } },
};
const load = Module._load;
Module._load = function (req, ...a) { if (req === 'electron') return electron; if (req === 'ffmpeg-static') return '/usr/local/bin/ffmpeg'; return load.call(this, req, ...a); };
require('../main.js');
const H = (c, a) => handlers[c]({}, a);
const dims = f => { const o = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).toString().trim().split(','); return { w: +o[0], h: +o[1] }; };
const TMP = path.join(os.tmpdir(), 'dazframes'); const step = m => console.log('  ✓', m);

(async () => {
  readyCb(); // app.whenReady
  // Fake account server: just enough for the main process's own "is this scan still authorized" check to pass,
  // so these tests exercise the real scan pipeline without needing the real server/index.js running.
  const authSrv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })); });
  await new Promise(r => authSrv.listen(0, '127.0.0.1', r));
  const authPort = authSrv.address().port;
  await H('auth:set', { token: 'test-token', api: `http://127.0.0.1:${authPort}` });
  process.on('exit', () => authSrv.close());
  // ---- app protocol: serves the app, nothing else ----
  const get = async p => protoHandler({ url: 'fg://app' + p });
  assert.equal((await get('/src/bg.js')).status, 200);
  assert.equal((await get('/package.json')).status, 403); assert.equal((await get('/server/index.js')).status, 403); assert.equal((await get('/src/../server/index.js')).status, 403);
  assert.equal((await get('/__tmp__/../../etc/passwd')).status, 403); step('app protocol serves only src/, models/, mediapipe (no server/, no path tricks)');

  // ---- open a "stream" ----
  const open = await H('scan:open', { id: 's1', url: 'https://www.twitch.tv/videos/1' });
  assert.equal(open.ok, true, JSON.stringify(open)); assert.equal(open.quality, '1080p'); assert.equal(open.duration, 20); step('opens the link and reports the best quality it will read: ' + open.quality);

  // ---- sweep: points at the LOW quality stream ----
  const pts = await H('scan:points', { id: 's1', times: [1, 5, 9, 13, 17], maxH: 480, width: 640, tag: 's' });
  assert.equal(pts.ok, true); assert.equal(pts.frames, 5); assert.equal(pts.coverage, 1);
  const ev = sent.filter(x => x[0] === 'scan:event' && x[1].type === 'frames').flatMap(x => x[1].frames); assert.equal(ev.length, 5);
  assert.deepEqual(dims(path.join(TMP, ev[0].rel)), { w: 640, h: 360 }); step('sweep grabs frames from the light stream (640x360), 5/5, full coverage');
  // crop + scale as the webcam mode does
  const cp = await H('scan:points', { id: 's1', times: [2, 6], maxH: 1080, width: 400, crop: { x: .1, y: .1, w: .5, h: .5 }, tag: 'c' }); assert.equal(cp.frames, 2);
  const cev = sent.filter(x => x[0] === 'scan:event' && x[1].tag === 'c').flatMap(x => x[1].frames); const cd = dims(path.join(TMP, cev[0].rel)); assert.equal(cd.w, 400); step('facecam crop + scale works: ' + cd.w + 'x' + cd.h);
  // bad time past the end is not an error
  const past = await H('scan:points', { id: 's1', times: [500], maxH: 480, tag: 'p' }); assert.equal(past.ok, true); step('time past the end of the video is handled');

  // ---- zoom-in: dense frames in ranges ----
  const sm = await H('scan:sample', { id: 's1', ranges: [{ t0: 4, t1: 7 }], step: .5, key: false, maxH: 1080, width: 800, tag: 'z', best: false });
  assert.equal(sm.ok, true); assert.ok(sm.frames >= 5 && sm.frames <= 7, 'frames ' + sm.frames);
  const zev = sent.filter(x => x[0] === 'scan:event' && x[1].tag === 'z').flatMap(x => x[1].frames).sort((a, b) => a.t - b.t);
  assert.ok(Math.abs(zev[0].t - 4) < .1 && zev.every((f, i) => i === 0 || Math.abs(f.t - zev[i - 1].t - .5) < .05)); step('dense zoom-in pass: ' + zev.length + ' frames, exact timestamps ' + zev.map(f => f.t.toFixed(1)).join(','));

  // ---- HQ cut: must come from the 1080p stream even though the sweep used 360p ----
  sent.length = 0;
  const box = { x: .25, y: .1, w: .4, h: .6 };
  const hq = await H('frame:hq', { id: 's1', items: [{ key: 'a', t: 5.2, fullBox: box }, { key: 'b', t: 11, fullBox: box }, { key: 'c', t: 99, fullBox: box }] });
  assert.equal(hq.ok, true);
  const hv = sent.filter(x => x[0] === 'hq:ready').map(x => x[1]); assert.equal(hv.length, 3); assert.equal(hv.filter(x => x.rel).length, 2, 'the one past the end has no frame');
  const hr = hv.find(x => x.key === 'a'); const hd = dims(path.join(TMP, hr.rel)); assert.deepEqual(hd, { w: 768, h: 648 }, JSON.stringify(hd)); step('final cut comes from the 1080p stream, lossless PNG ' + hd.w + 'x' + hd.h + ' (sweep was 360p)');
  assert.ok(execFileSync('file', [path.join(TMP, hr.rel)]).toString().includes('PNG'));

  // ---- download saves the lossless frame exactly as it is (never changed) ----
  const to = path.join(os.tmpdir(), 'dl-' + Date.now() + '.png');
  const dl = await H('frame:download', { rel: hr.rel, to }); assert.equal(dl.ok, true, JSON.stringify(dl));
  assert.ok(fs.readFileSync(to).equals(fs.readFileSync(path.join(TMP, hr.rel))), 'saved file must be byte-identical to the cut frame'); assert.deepEqual(dims(to), { w: 768, h: 648 });
  step('download: saves the full-quality frame byte for byte (' + dims(to).w + 'x' + dims(to).h + '), nothing upscaled');
  assert.ok((await H('frame:download', { rel: 'nope/x.png', to })).error); step('download of a missing frame gives a clear error');

  assert.equal(await H('app:busy', true), true); assert.equal(await H('app:busy', false), true); step('scan keep-awake can be switched on and off');
  assert.deepEqual(await H('perf:get'), { light: false }); step('the GPU is used by default');
  // ---- upscaling is gone ----
  assert.ok(!handlers['frame:upscale'] && !handlers['frame:upscaleCancel'] && !handlers['ai:get'] && !handlers['ai:set'], 'no upscale or AI handlers remain'); step('the Upscale feature is removed from the app');
  assert.ok(!handlers['tool:run'] && !handlers['tool:pick'], 'the Upscale tool is gone'); step('the Upscale tool is removed from the app');

  // ---- device id is stable ----
  const d1 = await H('device:get'), d2 = await H('device:get'); assert.equal(d1.id, d2.id); assert.equal(d1.fp.length, 64); step('device id is stable across calls');

  // ---- cleanup ----
  await H('scan:cleanup', 's1'); assert.ok(!fs.existsSync(path.join(TMP, 's1'))); step('scan files are removed when asked');
  console.log('main process tests passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
