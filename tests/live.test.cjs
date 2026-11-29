// Loads main.js with a pretend Electron, a pretend yt-dlp (serving local videos) and the REAL ffmpeg.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), Module = require('module'), { execFileSync } = require('child_process');
// The test uses a pretend yt-dlp and . Any real bin/ folder is moved aside while it runs and put back afterwards.
const BIN = path.join(__dirname, '..', 'bin'), BAK = BIN + '.real-backup', FAKE = path.join(__dirname, 'fakebin');
if (fs.existsSync(BIN)) fs.renameSync(BIN, BAK);
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(FAKE, 'yt-dlp-live'), path.join(BIN, 'yt-dlp'));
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


const http = require('http'), { execFileSync: ex } = require('child_process');
const HLS = fs.mkdtempSync(path.join(os.tmpdir(), 'daz-hls-'));
for (const [d, secs, extra] of [['vod', 60, ['-hls_list_size', '0']], ['chan', 12, ['-hls_list_size', '3']]]) {
  fs.mkdirSync(path.join(HLS, d));
  // omit_endlist = the broadcast is still running: the playlist has no end marker yet
  ex('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=duration=${secs}:size=320x180:rate=10`, '-c:v', 'libx264', '-g', '20', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'event', '-hls_flags', 'omit_endlist', ...extra, path.join(HLS, d, 'index.m3u8')]);
}
// A YouTube-style stream: 64 segments of 10 s exist; the playlist is a SLIDING window of the newest 5 (so "0:00" moves as the stream grows) with
// absolute URLs numbered /sq/N/, `edge` = how many segments exist now, `oldest` = the oldest one the server still serves.
const YT = path.join(HLS, 'yt'); fs.mkdirSync(YT);
ex('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=640:size=320x180:rate=10', '-c:v', 'libx264', '-g', '100', '-f', 'hls', '-hls_time', '10', '-hls_list_size', '0', '-hls_segment_filename', path.join(YT, 'seg%d.ts'), path.join(YT, 'index.m3u8')]);
const ytState = { edge: 51, oldest: 0 };
const srv = http.createServer((q, r) => {
  const yt = /^\/ytlive\/index\.m3u8/.test(q.url), sq = /\/ytlive\/videoplayback\/.*\/sq\/(\d+)\/file\/seg\.ts/.exec(q.url);
  if (yt) {
    const first = Math.max(0, ytState.edge - 5), L = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-MEDIA-SEQUENCE:' + first];
    for (let n = first; n < ytState.edge; n++) L.push('#EXTINF:10.000,', `http://127.0.0.1:47911/ytlive/videoplayback/id/abc/itag/96/sq/${n}/file/seg.ts`);
    r.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); return r.end(L.join('\n') + '\n');
  }
  if (/^\/scan\/.*\/status/.test(q.url)) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ ok: true })); }
  if (sq) { const n = +sq[1]; if (n >= ytState.edge || n < ytState.oldest) { r.writeHead(404); return r.end(); } return fs.readFile(path.join(YT, `seg${n}.ts`), (e, b) => { r.writeHead(200, { 'content-type': 'video/mp2t' }); r.end(b); }); }
 const f = path.join(HLS, decodeURIComponent(q.url)); fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': f.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' }); r.end(b); }); });
(async () => {
  await new Promise(r => srv.listen(47911, r));
  readyCb();
  await H('auth:set', { token: 'test-token', api: 'http://127.0.0.1:47911' });
  const VOD = 'https://www.twitch.tv/videos/123456', CHAN = 'https://www.twitch.tv/somechannel';

  const pv = await H('scan:probe', VOD);
  assert.equal(pv.live, false, 'a VOD of a running stream is not "live"'); assert.equal(pv.recording, true);
  assert.ok(pv.duration >= 45 && pv.duration <= 52, 'length = what is recorded so far (60 s minus the safety margin), got ' + pv.duration);
  step('probe: the VOD link of a stream that is still live reports the recorded length (' + pv.duration + ' s), not "live"');
  const pc = await H('scan:probe', CHAN);
  assert.equal(pc.live, true); assert.equal(pc.recording, false); step('probe: the live channel link itself is still live capture');

  const open = await H('scan:open', { id: 'v1', url: VOD });
  assert.equal(open.ok, true, JSON.stringify(open)); assert.equal(open.live, false); assert.equal(open.recording, true); assert.equal(open.duration, pv.duration);
  step('open: scanned as a recording of fixed length');

  // frames from the START, the MIDDLE and the END of what is recorded, each one different
  const pts = await H('scan:points', { id: 'v1', times: [3, 25, 44], maxH: 180, width: 320, tag: 's' });
  assert.equal(pts.ok, true, JSON.stringify(pts)); assert.equal(pts.frames, 3, 'got ' + pts.frames); assert.equal(pts.coverage, 1);
  const ev = sent.filter(x => x[0] === 'scan:event' && x[1].type === 'frames').flatMap(x => x[1].frames);
  const hashes = ev.map(f => require('crypto').createHash('md5').update(fs.readFileSync(path.join(TMP, f.rel))).digest('hex'));
  assert.equal(new Set(hashes).size, 3, 'three different moments'); assert.deepEqual(ev.map(f => Math.round(f.t)).sort((a, b) => a - b), [3, 25, 44]);
  step('sweep reaches the start, the middle and the end of the recorded part (it can seek back, nothing live is captured)');

  const hq = await H('frame:hq', { id: 'v1', items: [{ key: 'k0', t: 10, fullBox: { x: 0, y: 0, w: 1, h: 1 }, rel: ev[0].rel, box: { x: 0, y: 0, w: 1, h: 1 } }] });
  const hqEv = sent.filter(x => x[0] === 'hq:ready'); assert.ok(hqEv.length && hqEv[0][1].rel, 'full-quality cut of an earlier moment works'); step('full-quality cut of an earlier moment works');

  const oc = await H('scan:open', { id: 'c1', url: CHAN });
  assert.equal(oc.ok, true); assert.equal(oc.live, true); assert.equal(oc.recording, false); step('open: the live channel is still captured live (next minute)');
  // ---- a YouTube-style stream: the playlist only lists the newest 50 s, but the whole 510 s that exist so far can be scanned, and a time stays the same moment ----
  const YTU = 'https://www.youtube.com/watch?v=live1';
  const py = await H('scan:probe', YTU);
  assert.equal(py.live, false); assert.equal(py.recording, true); assert.equal(py.partial, false);
  assert.equal(py.duration, 500, 'the whole broadcast so far (51 segments x 10 s, minus the 10 s margin), not the 50 s the playlist lists. got ' + py.duration);
  step('probe: a sliding YouTube playlist reports the WHOLE broadcast (' + py.duration + ' s), not the 50 s it lists');
  ytState.oldest = 17; const pp = await H('scan:probe', YTU);
  assert.equal(pp.duration, 330, 'only segments 17..50 still exist: got ' + pp.duration); assert.equal(pp.partial, true);
  step('probe: when older segments are gone it reads as far back as exists (' + pp.duration + ' s) and says it is only part of the broadcast');
  ytState.oldest = 0;
  const oy = await H('scan:open', { id: 'y1', url: YTU });
  assert.equal(oy.ok, true, JSON.stringify(oy)); assert.equal(oy.duration, 500); assert.equal(oy.recording, true);
  const grab = async (tag, t) => { sent.length = 0; const r = await H('scan:points', { id: 'y1', times: [t], maxH: 180, width: 320, tag }); assert.equal(r.frames, 1, JSON.stringify(r)); const f = sent.filter(x => x[0] === 'scan:event').flatMap(x => x[1].frames)[0]; return require('crypto').createHash('md5').update(fs.readFileSync(path.join(TMP, f.rel))).digest('hex'); };
  const before = [await grab('a', 15), await grab('b', 123), await grab('c', 480)];
  assert.equal(new Set(before).size, 3, 'start, middle and end are different moments');
  ytState.edge = 60;                                    // the stream carries on for 90 s, the live playlist slides forward 9 segments
  const after = [await grab('d', 15), await grab('e', 123), await grab('f', 480)];
  assert.deepEqual(after, before, 'the same time is the same moment even after the live playlist slid forward');
  step('the broadcast is frozen at open: t=15, 123 and 480 give the very same pictures after the live playlist slid forward by 90 s');
  const yhq = await H('frame:hq', { id: 'y1', items: [{ key: 'k0', t: 123, fullBox: { x: 0, y: 0, w: 1, h: 1 }, rel: 'x', box: { x: 0, y: 0, w: 1, h: 1 } }] });
  const yEv = sent.filter(x => x[0] === 'hq:ready'); assert.ok(yEv.length && yEv[yEv.length - 1][1].rel, 'full-quality cut works from the frozen playlist'); step('full-quality cut works from the frozen playlist');
  await H('scan:cleanup', 'y1');
  console.log('live tests passed'); srv.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
