// Finds faces in a frame and judges each one.
//
// A frame is only ever SHOWN if it passes the hard gates below: the eyes are not closed, the face is clearly visible (not a profile),
// sharp and big enough. It does NOT have to look at the camera, and it does not have to smile: screaming, shocked, sad and angry faces count.
// Everything that passes is then ranked by a score: expression (any strong emotion), face angle, size, sharpness, lighting, eye contact (a small bonus).
// Each face also gets a face embedding (to tell people apart) and a tiny "look" fingerprint (to drop duplicates).
import { FaceLandmarker, ImageEmbedder, FilesetResolver } from '../node_modules/@mediapipe/tasks-vision/vision_bundle.mjs';
import { clamp } from './logic.js';

// ---------------------------------------------------------------------------------------------------------------------
// QUALITY GATES (hard rules). Tune here.
// ---------------------------------------------------------------------------------------------------------------------
const yieldTick = (() => { const ch = new MessageChannel(), q = []; ch.port1.onmessage = () => q.shift()?.(); return () => new Promise(r => { q.push(r); ch.port2.postMessage(0); }); })();
export const GATE = {
  blink: 0.62,        // eyeBlink blendshape above this AND a narrow eye (earBlink) = eyes closed. Screaming and squinting eyes stay allowed
  ear: 0.10,          // eye aspect ratio (height / width of the eye) below this = eyes shut for sure. Wide open is about 0.28-0.35
  earBlink: 0.17,     // with a high blink score, an eye narrower than this counts as shut
  earSoft: 0.17,      // below this the score is reduced (half closed)
  eye: 0,             // eye-contact is NOT required any more (0 = off). Raise to ~0.4 to only get frames that look at the camera
  facing: 0.2,        // head-angle score below this = head turned too far (about 32 degrees). Anything more frontal than that is a visible face
  sharp: 0.03,        // sharpness below this = blurry
  facePx: 60,         // face height in pixels (as if the video was 1080p) below this = too small for a usable thumbnail
};

let lm, embedder, facesNow = 0;
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d', { willReadFrequently: true })]; };
const [cv, cx] = mkCanvas(128, 128);       // sharpness + lighting
const [ev, ex] = mkCanvas(224, 224);       // face embedding input
const [hv, hx] = mkCanvas(9, 8);           // look fingerprint
const [thv, thx] = mkCanvas(16, 20);       // duplicate check thumbnail
thx.imageSmoothingQuality = 'high';
const [tcv, tcx] = mkCanvas(2, 2);         // tile scratch canvas

export async function init(gpu = false) {
  const fs = await FilesetResolver.forVisionTasks('../node_modules/@mediapipe/tasks-vision/wasm');
  const make = delegate => FaceLandmarker.createFromOptions(fs, {
    baseOptions: { modelAssetPath: '../models/face_landmarker.task', delegate },
    runningMode: 'IMAGE', numFaces: 6, minFaceDetectionConfidence: .55, minFacePresenceConfidence: .55,
    outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
  });
  if (gpu) { try { lm = await make('GPU'); } catch { lm = await make('CPU'); } } else lm = await make('CPU');       // CPU = no video memory used
  facesNow = 6;
  // The embedder is what lets DazFrames tell people apart. Optional: without it everyone is treated as one person.
  try { embedder = await ImageEmbedder.createFromOptions(fs, { baseOptions: { modelAssetPath: '../models/mobilenet_v3_small.tflite', delegate: 'CPU' }, runningMode: 'IMAGE', l2Normalize: true }); }
  catch (e) { console.warn('Face embedder missing (run npm run setup): people can not be told apart', e); embedder = null; }
  return { people: !!embedder };
}
// A facecam crop holds one person, so looking for fewer faces is faster.
export async function setMaxFaces(n) { if (lm && facesNow !== n) { await lm.setOptions({ numFaces: n }); facesNow = n; } }

export async function load(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('frame not found');
  return createImageBitmap(await r.blob());
}

// Full-head crop: a 4:5 portrait that keeps the WHOLE head, including hair, hats, headphones, glasses and a bit of neck.
// Takes the face box (0-1) and the frame's width/height ratio, returns {x,y,w,h} as 0-1 fractions of the frame.
export const CROP_RATIO = 4 / 5, HEAD_UP = 1.0, HEAD_DOWN = 0.8;
export function faceCrop(x0, y0, x1, y1, ar) {
  const fh = y1 - y0, cx = (x0 + x1) / 2 * ar;
  let ch = fh * (1 + HEAD_UP + HEAD_DOWN), cw = ch * CROP_RATIO;
  if (cw > ar) { cw = ar; ch = cw / CROP_RATIO; }
  if (ch > 1) { ch = 1; cw = ch * CROP_RATIO; }
  const left = clamp(cx - cw / 2, 0, ar - cw), top = clamp(y0 - fh * HEAD_UP, 0, 1 - ch);
  return { x: left / ar, y: top, w: cw / ar, h: ch };
}

// Tiles used only to find a small facecam inside a big gameplay frame (the detector only sees faces that are a decent share of the image).
const TILES = [
  ...[[0, 0], [.29, 0], [.58, 0], [0, .5], [.29, .5], [.58, .5]].map(([x, y]) => ({ x, y, w: .42, h: .5 })),
  ...[0, .37, .74].flatMap(x => [0, .33, .66].map(y => ({ x, y, w: .26, h: .34 }))),
];

function bounds(L) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of L) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  return { x0, y0, x1, y1 };
}
// eye aspect ratio from the landmarks: (two eyelid gaps) / (2 x eye width). Measured in pixels so the picture's shape doesn't matter.
const EYES = [[33, 160, 158, 133, 153, 144], [362, 385, 387, 263, 373, 380]];
function ear(L, sw, sh) {
  const d = (a, b) => Math.hypot((L[a].x - L[b].x) * sw, (L[a].y - L[b].y) * sh);
  const e = EYES.map(([o, u1, u2, i, l2, l1]) => (d(u1, l1) + d(u2, l2)) / (2 * d(o, i) || 1));
  return { l: e[0], r: e[1], min: Math.min(e[0], e[1]), avg: (e[0] + e[1]) / 2 };
}

// Scores every face found in `src`. (ox,oy,sw,sh) is src's position inside the sample frame (FW x FH); regionH is how much of the
// full video height the sample covers (1 for a normal frame, <1 for a facecam crop), so face size is judged in real pixels.
function detect(src, sw, sh, ox, oy, FW, FH, regionH, wantEmb = true) {
  const r = lm.detect(src), out = [];
  for (let i = 0; i < r.faceLandmarks.length; i++) {
    const L = r.faceLandmarks[i], { x0, y0, x1, y1 } = bounds(L);
    const sx0 = (ox + x0 * sw) / FW, sx1 = (ox + x1 * sw) / FW, sy0 = (oy + y0 * sh) / FH, sy1 = (oy + y1 * sh) / FH;
    const facePx = (sy1 - sy0) * regionH * 1080;           // face height as if the video were 1080p
    if (facePx < 45) continue;                               // far too small to ever be useful
    const b = {};
    for (const c of r.faceBlendshapes[i].categories) b[c.categoryName] = c.score;
    const g = n => b[n] || 0, avg = (a, c) => (g(a) + g(c)) / 2;

    const smileRaw = avg('mouthSmileLeft', 'mouthSmileRight');
    const smile = clamp(smileRaw * 1.7 + avg('cheekSquintLeft', 'cheekSquintRight') * .15);
    const jaw = g('jawOpen'), brow = g('browInnerUp'), wide = avg('eyeWideLeft', 'eyeWideRight');
    // "Excited": mouth open together with a smile, raised brows or wide eyes (a hyped thumbnail face). Mouth open with none of
    // those is just a person mid-word, which looks bad as a still.
    const lift = clamp(smileRaw * 1.2 + brow * .8 + wide);
    const excite = clamp(jaw * 1.4) * lift;
    const expr0 = Math.max(smile, excite);                    // (the full expression score is worked out below, once the other emotions are known)
    // Other strong emotions are just as good for a thumbnail: a scream or shout (mouth wide open with tense or wide eyes and brows),
    // shock, sadness (frown, inner brows up, lip corners down) and anger (brows pulled down hard).
    const frown = avg('mouthFrownLeft', 'mouthFrownRight'), bdown = avg('browDownLeft', 'browDownRight'), squintE = avg('eyeSquintLeft', 'eyeSquintRight');
    const scream = clamp(jaw * 1.6) * clamp(.45 + squintE * .6 + bdown * .5 + wide * .6 + brow * .5);
    const sad = clamp(frown * 1.5 + brow * .9 + avg('mouthLowerDownLeft', 'mouthLowerDownRight') * .3 - .1);
    const anger = clamp(bdown * 1.3 + avg('noseSneerLeft', 'noseSneerRight') * .6 - .1);
    const midWord = jaw > .2 && lift < .25 && scream < .35 ? .8 : 1, pucker = Math.max(g('mouthFunnel'), g('mouthPucker')) > .4 ? .8 : 1;
    const odd = g('cheekPuff') > .4 || g('tongueOut') > .3 ? .8 : 1;
    const expr = Math.max(expr0, sad * .9, scream, anger * .85);

    // eyes: the blink blendshape AND the real eyelid gap must agree before a face is called "eyes closed". Screaming faces squint hard, so one check alone would throw them out
    const blink = Math.max(avg('eyeBlinkLeft', 'eyeBlinkRight'), Math.max(g('eyeBlinkLeft'), g('eyeBlinkRight')) * .85);
    const E = ear(L, sw, sh), open = clamp((E.min - .1) / .18);
    const squint = squintE;
    const horiz = Math.max((g('eyeLookOutLeft') + g('eyeLookInRight')) / 2, (g('eyeLookInLeft') + g('eyeLookOutRight')) / 2);
    const vert = Math.max(avg('eyeLookUpLeft', 'eyeLookUpRight'), avg('eyeLookDownLeft', 'eyeLookDownRight'));
    const eye = 1 - clamp(Math.max(horiz * .3, vert) * 1.8);       // looking left or right is just as good a thumbnail as looking at the camera; looking down or up is not
    const m = r.facialTransformationMatrixes[i].data;
    let pitch = Math.atan2(m[6], m[10]) * 180 / Math.PI;
    if (pitch > 90) pitch -= 180; else if (pitch < -90) pitch += 180;
    const yaw = Math.atan2(-m[2], Math.hypot(m[6], m[10])) * 180 / Math.PI;
    const facing = clamp(1 - Math.max(Math.abs(yaw), Math.abs(pitch)) / 40);
    const size = clamp(facePx / 220);
    const cut = sx0 < .004 || sy0 < .004 || sx1 > .996 || sy1 > .996;

    // sharpness + lighting measured on the face only (Laplacian variance on a 128px face crop) + the look fingerprint
    const bw = (x1 - x0) * sw, bh = (y1 - y0) * sh, pad = .1;
    const px = Math.max(0, x0 * sw - bw * pad), py = Math.max(0, y0 * sh - bh * pad), pw = Math.min(sw - px, bw * (1 + 2 * pad)), ph = Math.min(sh - py, bh * (1 + 2 * pad));
    cx.drawImage(src, px, py, pw, ph, 0, 0, 128, 128);
    const d = cx.getImageData(0, 0, 128, 128).data, gr = new Float32Array(16384);
    let mean = 0;
    for (let k = 0; k < 16384; k++) { gr[k] = .299 * d[k * 4] + .587 * d[k * 4 + 1] + .114 * d[k * 4 + 2]; mean += gr[k]; }
    mean /= 16384;
    let s = 0, s2 = 0, n = 0;
    for (let y = 1; y < 127; y++) for (let x = 1; x < 127; x++) { const k = y * 128 + x, l = 4 * gr[k] - gr[k - 1] - gr[k + 1] - gr[k - 128] - gr[k + 128]; s += l; s2 += l * l; n++; }
    const sharp = clamp((s2 / n - (s / n) ** 2) / 300), light = clamp(1 - Math.abs(mean - 125) / 125);
    hx.drawImage(cv, 0, 0, 128, 128, 0, 0, 9, 8);
    const hd = hx.getImageData(0, 0, 9, 8).data; let hi = 0, lo = 0;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const a = hd[(y * 9 + x) * 4] * .299 + hd[(y * 9 + x) * 4 + 1] * .587 + hd[(y * 9 + x) * 4 + 2] * .114, c = hd[(y * 9 + x + 1) * 4] * .299 + hd[(y * 9 + x + 1) * 4 + 1] * .587 + hd[(y * 9 + x + 1) * 4 + 2] * .114, bit = a > c ? 1 : 0, k = y * 8 + x;
      if (k < 32) hi = (hi | (bit << (31 - k))) >>> 0; else lo = (lo | (bit << (63 - k))) >>> 0;
    }

    let raw = .34 * expr + .08 * eye + .16 * facing + .13 * size + .14 * sharp + .07 * light + .08 * open;
    raw *= .78 + .22 * Math.min(1, Math.min(eye, facing) / .45);          // only a mild bonus for a frontal face and level eyes
    raw *= 1 - clamp((blink - .3) * 2) * .6;                              // eyes closing
    raw *= E.min < GATE.earSoft ? .6 + .4 * clamp((E.min - GATE.ear) / (GATE.earSoft - GATE.ear)) : 1;
    raw *= midWord * pucker * odd;
    if (cut) raw *= .75;
    // Prefer frames where the whole head fits: little room above the face means hair / a hat is cut off, little at the sides means headphones are.
    const fwid = sx1 - sx0, fht = sy1 - sy0;
    if (sy0 < fht * .55) raw *= .82;
    if (Math.min(sx0, 1 - sx1) < fwid * .45) raw *= .9;

    // hard gates: a frame that fails ANY of these is never shown, however high it would score
    const why = E.min < GATE.ear || (blink > GATE.blink && E.min < GATE.earBlink) ? 'eyes' : eye < GATE.eye || facing < GATE.facing ? 'away' : sharp < GATE.sharp ? 'blur' : facePx < GATE.facePx ? 'small' : '';

    let e = null;
    if (wantEmb && embedder && facing > .2 && facePx >= 48 && (wantEmb !== 'gate' || !why)) {       // 'gate' = only embed faces that pass (zoom passes: faster)
      const side = Math.min(Math.max(bw, bh) * 1.3, sw, sh), left = clamp((x0 + x1) / 2 * sw - side / 2, 0, sw - side), top = clamp((y0 + y1) / 2 * sh - side / 2, 0, sh - side);
      ex.drawImage(src, left, top, side, side, 0, 0, 224, 224);
      try { e = Float32Array.from(embedder.embed(ev).embeddings[0].floatEmbedding); } catch { e = null; }
    }
    out.push({
      score: why ? Math.min(11, Math.round(raw * 30)) : Math.max(12, Math.round(raw * 100)), gate: !why, why, expr: Math.round(expr * 100), eye: Math.round(eye * 100), facing: Math.round(facing * 100), blink, open: E.min, sharp: Math.round(sharp * 100), facePx,
      sig: [clamp(smileRaw * 1.5), clamp(jaw * 1.5), clamp(brow * 1.5), clamp(E.min / .4), clamp((yaw + 40) / 80), clamp((pitch + 40) / 80)], hash: [hi, lo],
      box: faceCrop(sx0, sy0, sx1, sy1, FW / FH), fb: { x0: sx0, y0: sy0, x1: sx1, y1: sy1 }, ar: FW / FH, emb: e,
    });
  }
  return out;
}

export function score(bmp, opts = {}) {
  return detect(bmp, bmp.width, bmp.height, 0, 0, bmp.width, bmp.height, opts.regionH || 1, opts.emb === 'gate' ? 'gate' : opts.emb !== false);
}

// Re-judges a frame that was re-cut from the full quality video. The head crop holds one main face: take the biggest one near the middle.
// This is the final check, done on sharp pixels, so what is shown is what was verified.
export function verify(bmp, regionH) {
  const faces = score(bmp, { regionH, emb: false });
  let best = null, bs = -1;
  for (const f of faces) {
    const c = { x: (f.fb.x0 + f.fb.x1) / 2, y: (f.fb.y0 + f.fb.y1) / 2 }, area = (f.fb.x1 - f.fb.x0) * (f.fb.y1 - f.fb.y0), s = area * (1 - Math.min(1, Math.hypot(c.x - .5, c.y - .42)));
    if (s > bs) { bs = s; best = f; }
  }
  if (best) {
    thx.drawImage(bmp, 0, 0, bmp.width, bmp.height, 0, 0, 16, 20);
    const d = thx.getImageData(0, 0, 16, 20).data, th = new Uint8Array(320);
    for (let k = 0; k < 320; k++) th[k] = .299 * d[k * 4] + .587 * d[k * 4 + 1] + .114 * d[k * 4 + 2];
    best.th = th;
  }
  return best;
}

// ---------- facecam finder ----------
// Looks at full frames spread over the video, finds where a face keeps showing up in the same spot, and returns that area (with room
// for the streamer to move). The scan then cuts out only that area, so game footage never gets analysed.
function boxesOn(src, sw, sh, ox, oy, FW, FH) {
  const out = [];
  for (const L of lm.detect(src).faceLandmarks) {
    const { x0, y0, x1, y1 } = bounds(L), w = (x1 - x0) * sw / FW, h = (y1 - y0) * sh / FH;
    if (h < .04) continue;
    out.push({ cx: (ox + (x0 + x1) / 2 * sw) / FW, cy: (oy + (y0 + y1) / 2 * sh) / FH, w, h });
  }
  return out;
}
const overlap = (a, b) => {
  const ix = Math.max(0, Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2)), iy = Math.max(0, Math.min(a.cy + a.h / 2, b.cy + b.h / 2) - Math.max(a.cy - a.h / 2, b.cy - b.h / 2));
  return ix * iy / Math.min(a.w * a.h, b.w * b.h);
};
const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

function tally(hits) {
  const groups = [];
  for (const h of hits) {
    const g = groups.find(q => Math.hypot(q.cx - h.cx, q.cy - h.cy) < .07);
    if (g) { g.items.push(h); g.cx = g.items.reduce((a, i) => a + i.cx, 0) / g.items.length; g.cy = g.items.reduce((a, i) => a + i.cy, 0) / g.items.length; }
    else groups.push({ cx: h.cx, cy: h.cy, items: [h] });
  }
  groups.forEach(g => { g.n = new Set(g.items.map(i => i.k)).size; });
  groups.sort((a, b) => b.n - a.n || b.items[0].h - a.items[0].h);
  return groups;
}

// `frames` is a function (k) -> Promise<ImageBitmap|null> or an array. Returns { region, full, ok, n, of }.
// ok = a face sat in the same spot in at least half of the frames (what a real facecam does and a game character does not).
// It stops early once the answer is clear, which is most of the time. If ok is false, `region` is only a best guess.
export async function findCam(count, getFrame, onStep) {
  const hits = []; let seen = 0, groups = [];
  for (let k = 0; k < count; k++) {
    const bmp = await getFrame(k); if (!bmp) continue;
    seen++;
    const FW = bmp.width, FH = bmp.height;
    let boxes = boxesOn(bmp, FW, FH, 0, 0, FW, FH);
    const big = boxes.some(b => b.h > .22);                  // a big face is already found: no need to search the small tiles
    if (!big) for (const t of TILES) {
      const sx = Math.round(t.x * FW), sy = Math.round(t.y * FH), sw = Math.round(t.w * FW), sh = Math.round(t.h * FH);
      if (tcv.width !== sw || tcv.height !== sh) { tcv.width = sw; tcv.height = sh; }
      tcx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      boxes = boxes.concat(boxesOn(tcv, sw, sh, sx, sy, FW, FH));
    }
    bmp.close?.();
    boxes.sort((a, b) => b.w * b.h - a.w * a.h);
    const keep = [];
    for (const b of boxes) if (!keep.some(o => overlap(o, b) > .3)) keep.push(b);
    keep.forEach(b => hits.push({ ...b, k }));
    groups = tally(hits);
    onStep?.(k + 1, count);
    if (seen >= 5 && groups[0] && groups[0].n >= 5 && groups[0].n / seen >= .8) break;       // clear answer: stop early
    await yieldTick();          // let the window repaint between frames
  }
  const best = groups[0], need = Math.max(3, Math.ceil(seen * .5));
  if (!best || best.n < 2) return { region: null, full: false, ok: false, n: best ? best.n : 0, of: seen };
  const hs = best.items.map(i => i.h).sort((a, b) => a - b), ws = best.items.map(i => i.w).sort((a, b) => a - b);
  const fh = hs[Math.min(hs.length - 1, Math.floor(hs.length * .85))], fw = ws[Math.min(ws.length - 1, Math.floor(ws.length * .85))];
  const ok = best.n >= need;
  if (ok && fh > .4) return { region: null, full: true, ok, n: best.n, of: seen };   // the face fills the frame (no separate facecam)
  const cx0 = med(best.items.map(i => i.cx)), cy0 = med(best.items.map(i => i.cy));
  const w = clamp(fw * 3.8, .14, .75), h = clamp(fh * 3.5, .14, .75);
  return { region: { x: clamp(cx0 - w / 2, 0, 1 - w), y: clamp(cy0 - h * .46, 0, 1 - h), w, h }, full: false, ok, n: best.n, of: seen };
}
