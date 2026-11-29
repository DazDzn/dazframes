// Downloads the face models, yt-dlp (reads Twitch/Kick/YouTube links) and the brand fonts. Upscaling needs no download: it uses your Nano Banana API key (Settings).
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const force = process.argv.includes('--force');   // npm run setup -- --force  re-downloads yt-dlp
async function dl(url, dest, always) {
  if (fs.existsSync(dest) && !(always && force)) return console.log('already have', path.basename(dest));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' -> ' + r.status);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  console.log('downloaded', path.basename(dest));
}
// Brand fonts from the website (Bricolage Grotesque + DM Sans), saved locally so the app works offline.
async function fonts() {
  const dir = path.join(root, 'src', 'fonts');
  if (fs.existsSync(path.join(dir, 'fonts.css'))) return console.log('already have fonts');
  fs.mkdirSync(dir, { recursive: true });
  const ua = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' };
  let css = await (await fetch('https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,800&family=DM+Sans:wght@400;500;700&display=swap', { headers: ua })).text();
  let i = 0;
  for (const m of [...css.matchAll(/url\((https:[^)]+\.woff2)\)/g)]) {
    const name = `f${i++}.woff2`;
    fs.writeFileSync(path.join(dir, name), Buffer.from(await (await fetch(m[1])).arrayBuffer()));
    css = css.split(m[1]).join(name);
  }
  fs.writeFileSync(path.join(dir, 'fonts.css'), css); console.log('downloaded fonts');
}
(async () => {
  await fonts();
  await dl('https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    path.join(root, 'models', 'face_landmarker.task'));
  // Face embedder: lets DazFrames tell different people in a video apart (the "who do you want?" step). Optional.
  await dl('https://storage.googleapis.com/mediapipe-models/image_embedder/mobilenet_v3_small/float32/1/mobilenet_v3_small.tflite',
    path.join(root, 'models', 'mobilenet_v3_small.tflite')).catch(e => console.warn('People picker model not downloaded (' + e.message + '). Everyone will be treated as one person. Re-run npm run setup to retry.'));
  const remote = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp';
  const dest = path.join(root, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  await dl('https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + remote, dest, true);
  if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
})().catch(e => { console.error(e); process.exit(1); });
