// Pure helpers (no DOM, no Electron) so they can be unit-tested with plain node: `npm test`.
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

// ---------------------------------------------------------------------------------------------------------------------
// TUNING. Everything you might want to change lives here.
// ---------------------------------------------------------------------------------------------------------------------
export const TUNE = {
  // People grouping. Two face groups are merged when their AVERAGE similarity (cosine, 0-1) is at least this.
  // Lower = fewer, bigger groups (use if one person still shows up twice). Higher = more, smaller groups (if two people merge).
  mergeWebcam: 0.50,        // a facecam is almost always ONE person, so merge eagerly
  mergeFull: 0.58,          // full frame / IRL: several people can really be in view, so be a little stricter
  leader: 0.86,             // first pass: frames this similar are certainly the same look (just speeds things up)
  absorbBelow: 0.03,        // a group with less than 3% of the faces is absorbed into the closest big group
  absorbSlack: 0.07,        // ...only if it is within this much of the merge threshold (so real, different people stay separate)
  minShare: 0.008,          // a group needs at least 0.8% of the faces (and at least 2) to be offered as a "person": everyone found is listed
  dominant: 0.65,           // if one person has 65%+ of the faces and nobody else has 15%+, the picker is skipped
  assign: 0.46,             // later (zoom-in) frames join a chosen person when this similar to them
  // Frame picking. Every frame that passes the quality gates is kept; the score only decides the order.
  minScore: 12,             // lowest score that can be shown (relaxed to relaxScore if too few frames pass)
  relaxScore: 5,
  // Duplicates. Only frames that are close in time AND look the same are merged, so every distinct moment survives.
  sameMoment: 1,           // seconds: frames this close in time are the same moment
  sameRun: 3,               // seconds: close in time AND the same expression/pose = the same moment
  twinDist: 3.2,            // final check: pictures this alike (and the same expression/pose) are the same frame, wherever they are in the video
  nearDist: 7,              // ...and this alike within nearTime seconds
  nearTime: 12,
  sameLook: 8,              // seconds: a near-identical face (same expression, pose, look) within this many seconds is a duplicate
};

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const unit = a => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; s = Math.sqrt(s) || 1; const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] / s; return o; };

// ---------- duplicates ----------
// A face "look" is a tiny fingerprint: a 64-bit difference hash of the face crop (hash = [hi, lo] uint32) and `sig`, a few expression/pose numbers (0-1).
export const hamming = (a, b) => {
  if (!a || !b) return 64;
  let x = (a[0] ^ b[0]) >>> 0, y = (a[1] ^ b[1]) >>> 0, n = 0;
  while (x) { n += x & 1; x >>>= 1; } while (y) { n += y & 1; y >>>= 1; }
  return n;
};
export const sigDist = (a, b) => {
  if (!a || !b) return 1;
  let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};
// thumb = a tiny grey picture of the whole head crop (16x20, 0-255). The distance ignores overall brightness (mean-centred), so the same
// picture at a different exposure still matches, while a different pose or expression does not.
export const thumbDist = (a, b) => {
  if (!a || !b || a.length !== b.length) return 99;
  let ma = 0, mb = 0; for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= a.length;
  let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - ma - (b[i] - mb));
  return d / a.length;
};
export function isDuplicate(a, b, T = TUNE) {
  const dt = Math.abs(a.t - b.t);
  if (dt < T.sameMoment) return true;
  const sd = sigDist(a.sig, b.sig);
  if (dt < T.sameRun && sd < .14) return true;
  if (dt < T.sameLook && a.hash && b.hash && sd < .07 && hamming(a.hash, b.hash) <= 5) return true;
  // the pictures themselves (final check only): practically the same picture is a duplicate at ANY time in the video,
  // a very similar one is a duplicate within a few seconds
  if (a.th && b.th) {
    const td = thumbDist(a.th, b.th);
    if (td < T.twinDist && sd < .12) return true;
    if (dt < T.nearTime && td < T.nearDist && sd < .16) return true;
  }
  return false;
}

// ---------- people ----------
function person(pid, members, cen) {
  const good = members.filter(m => m.gate).sort((a, b) => b.score - a.score), pool = good.length ? good : [...members].sort((a, b) => b.score - a.score);
  let t0 = Infinity, t1 = -Infinity;
  for (const m of members) { t0 = Math.min(t0, m.t); t1 = Math.max(t1, m.t); }
  // up to 3 different moments of the SAME person, so the picker shows that it is one guy
  const samples = pool.length ? [pool[0]] : [], span = Math.max(1, t1 - t0);
  for (const c of pool.slice(0, 40)) {
    if (samples.length >= 3) break;
    if (samples.every(s => Math.abs(s.t - c.t) >= span * .18)) samples.push(c);
  }
  return { pid, n: members.length, best: pool[0], samples, cen, t0, t1 };
}

// Groups face candidates into people. Sets c.pid on each candidate (-1 = not usable). Returns the people, biggest first.
// (1) fast leader pass into tight "looks", (2) centroid-linkage merging of those looks, (3) two faces seen in the SAME frame
// are never merged (that is two different people), (4) tiny groups are absorbed into the closest big one, or dropped.
export function cluster(cands, opts = {}) {
  const T = { ...TUNE, ...opts }, merge = (opts.webcam ? T.mergeWebcam : T.mergeFull) + (opts.bias || 0);   // bias: +0.1 splits people more, -0.1 merges more
  const withE = cands.filter(c => c.emb);
  if (!withE.length) {
    cands.forEach(c => { c.pid = 0; });
    const p = person(0, cands, null);
    return cands.length ? Object.assign([{ ...p, noEmb: true, auto: true, share: 1 }], { hiddenFaces: 0 }) : [];
  }
  cands.forEach(c => { c.pid = -1; });
  const items = withE.map(c => { if (!c.embU) c.embU = unit(c.emb); return c; }).sort((a, b) => b.score - a.score);
  const dim = items[0].embU.length;

  let cl = [];
  const add = (k, c) => { for (let i = 0; i < dim; i++) k.sum[i] += c.embU[i]; k.n++; k.m.push(c); k.frames.add(c.rel); k.cen = null; };
  const mk = c => { const k = { sum: new Float32Array(dim), n: 0, m: [], frames: new Set(), cen: null }; add(k, c); cl.push(k); };
  const cen = k => k.cen || (k.cen = unit(k.sum));
  // (1) leader pass. A face never joins a look that already holds another face from the same frame.
  for (const c of items) {
    let bi = -1, bs = -1;
    for (let i = 0; i < cl.length; i++) { if (cl[i].frames.has(c.rel)) continue; const s = dot(c.embU, cen(cl[i])); if (s > bs) { bs = s; bi = i; } }
    if (bi >= 0 && (bs >= T.leader || cl.length >= 140)) add(cl[bi], c); else mk(c);
  }

  // (2) centroid linkage: groups merge when the angle between their centres is small. Centres average the noise of expression / pose /
  // lighting away, so a person with many looks still ends up as one group. A Gram matrix keeps this cheap (<= 140 groups).
  const link = (a, b) => dot(a.sum, b.sum) / (Math.sqrt(dot(a.sum, a.sum) * dot(b.sum, b.sum)) || 1);
  const clash = (a, b) => { const [s, l] = a.frames.size < b.frames.size ? [a, b] : [b, a]; for (const f of s.frames) if (l.frames.has(f)) return true; return false; };
  const join = (a, b) => { for (let i = 0; i < dim; i++) a.sum[i] += b.sum[i]; a.n += b.n; a.m.push(...b.m); b.frames.forEach(f => a.frames.add(f)); a.cen = null; };
  {
    const K = cl.length, G = cl.map(a => Float64Array.from(cl, b => dot(a.sum, b.sum))), alive = new Array(K).fill(true);
    const sim = (i, j) => G[i][j] / Math.sqrt(G[i][i] * G[j][j] || 1);
    for (;;) {
      let bi = -1, bj = -1, bs = merge;
      for (let i = 0; i < K; i++) if (alive[i]) for (let j = i + 1; j < K; j++) if (alive[j]) { const s = sim(i, j); if (s >= bs && !clash(cl[i], cl[j])) { bs = s; bi = i; bj = j; } }
      if (bi < 0) break;
      const gij = G[bi][bj], gii = G[bi][bi], gjj = G[bj][bj];
      for (let m = 0; m < K; m++) { const v = G[bi][m] + G[bj][m]; G[bi][m] = v; G[m][bi] = v; }
      G[bi][bi] = gii + gjj + 2 * gij; alive[bj] = false; join(cl[bi], cl[bj]);
    }
    cl = cl.filter((_, i) => alive[i]);
  }

  // (3) tiny groups join the closest big group when they plausibly are that person
  const total = items.length;
  cl.sort((a, b) => b.n - a.n);
  const small = k => k.n < Math.max(3, Math.round(total * T.absorbBelow));
  for (const k of [...cl].reverse()) {
    if (!small(k) || cl.length < 2) continue;
    let best = null, bs = -1;
    for (const o of cl) if (o !== k && !small(o)) { const s = link(k, o); if (s > bs && !clash(k, o)) { bs = s; best = o; } }
    if (best && bs >= merge - T.absorbSlack) { join(best, k); cl.splice(cl.indexOf(k), 1); }
  }
  cl.sort((a, b) => b.n - a.n);
  const minN = Math.max(2, Math.round(total * T.minShare));
  let keep = cl.filter(k => k.n >= minN);
  if (!keep.length) keep = [cl[0]];
  const people = keep.map((k, pid) => { k.m.forEach(c => { c.pid = pid; }); return person(pid, k.m, cen(k)); });
  const auto = people.length === 1 || (people[0].n / total >= T.dominant && people.slice(1).every(p => p.n / total < .15));
  people.forEach(p => { p.auto = auto; p.share = p.n / total; });
  people.hiddenFaces = total - keep.reduce((a, k) => a + k.n, 0);
  return people;
}

// Gives newly scanned candidates (the zoomed-in passes) the pid of the chosen person they match best.
export function assign(cands, chosen, same = TUNE.assign) {
  for (const c of cands) {
    c.pid = -1;
    if (chosen.length === 1 && chosen[0].noEmb) { c.pid = chosen[0].pid; continue; }
    if (!c.emb) continue;
    if (!c.embU) c.embU = unit(c.emb);
    let bs = same - 1e-9;
    for (const p of chosen) { const s = dot(c.embU, p.cen); if (s > bs) { bs = s; c.pid = p.pid; } }
  }
}

// ---------- picking ----------
// Frames of the chosen people that pass the quality gates, best first, with no duplicates (same moment OR same look).
export function pickBest(cands, pids, top = 60, T = TUNE) {
  const run = min => {
    const pool = cands.filter(c => pids.includes(c.pid) && c.gate && c.score >= min).sort((a, b) => b.score - a.score), out = [];
    for (const f of pool) {
      if (out.every(o => o.pid !== f.pid || !isDuplicate(o, f, T))) out.push(f);
      if (out.length >= top) break;
    }
    return out;
  };
  const a = run(T.minScore);
  return a.length >= Math.min(8, top) ? a : run(T.relaxScore);
}

// ---------- the bottom of the ranking ----------
// Frames that fail a quality gate are not thrown away any more: they are shown LAST, worst at the very end (closed eyes), so the list
// reads best to worst. BAD_ORDER = how bad a reason is (higher = worse).
export const BAD_ORDER = { small: 1, blur: 2, away: 3, eyes: 4 };
export const BAD_LABEL = { small: 'Face too small', blur: 'Blurry', away: 'Looking away', eyes: 'Eyes closed' };
// A few examples of each way a frame can go wrong, for the chosen people, as candidates for the full-quality check.
export function pickWorst(cands, pids, n = 24, T = TUNE) {
  const cap = { eyes: Math.ceil(n * .45), away: Math.ceil(n * .25), blur: Math.ceil(n * .2), small: Math.ceil(n * .1) }, got = { eyes: 0, away: 0, blur: 0, small: 0 }, out = [];
  const pool = cands.filter(c => !c.gate && c.why && cap[c.why] && pids.includes(c.pid)).sort((a, b) => b.score - a.score);
  for (const f of pool) {
    if (got[f.why] >= cap[f.why] || out.length >= n) continue;
    if (out.some(o => isDuplicate(o, f, T))) continue;
    out.push(f); got[f.why]++;
  }
  return out;
}
// good frames first (best score first), then the bad ones from mildest to worst
export const rankFrames = list => [...list].sort((a, b) => (!!a.bad - !!b.bad) || (a.bad ? (BAD_ORDER[a.bad] || 0) - (BAD_ORDER[b.bad] || 0) || b.score - a.score : b.score - a.score));

// Zoom-in windows around the best moments (second pass). Peaks are spread apart so the pass covers the whole video.
export function peakWindows(cands, pids, from, to, step, n) {
  const pool = cands.filter(c => pids.includes(c.pid) && c.gate).sort((a, b) => b.score - a.score), w = clamp(step * 0.9, 1.5, 6), out = [];
  for (const c of pool) {
    if (out.every(o => Math.abs(o.c - c.t) >= step * 2)) out.push({ c: c.t, t0: Math.max(from, c.t - w), t1: Math.min(to, c.t + w) });
    if (out.length >= n) break;
  }
  return out.filter(o => o.t1 - o.t0 > 0.4).map(({ t0, t1 }) => ({ t0, t1 }));
}
// Third pass: very short, very dense windows around the very best moments, to land on the exact peak of a smile or reaction.
export function microWindows(cands, pids, from, to, n, half = .75) {
  const pool = cands.filter(c => pids.includes(c.pid) && c.gate).sort((a, b) => b.score - a.score), out = [];
  for (const c of pool) {
    if (out.every(o => Math.abs(o.c - c.t) >= 2.5)) out.push({ c: c.t, t0: Math.max(from, c.t - half), t1: Math.min(to, c.t + half) });
    if (out.length >= n) break;
  }
  return out.filter(o => o.t1 - o.t0 > 0.3).map(({ t0, t1 }) => ({ t0, t1 }));
}

// Seconds between sweep samples: the whole video always gets covered, longer videos just get a bigger step.
export const sweepStep = (span, P) => clamp(Math.ceil(span / P.target), P.minStep, P.maxStep);

// ---------- adaptive refinement (what makes the scan find every good moment) ----------
// `covered` is a sorted list of time ranges that were already sampled at this density. addRange / freeParts keep it cheap (binary search).
const lowerIdx = (cov, t) => { let lo = 0, hi = cov.length; while (lo < hi) { const m = (lo + hi) >> 1; if (cov[m].t1 < t) lo = m + 1; else hi = m; } return lo; };
export function addRange(cov, r) {
  const i = lowerIdx(cov, r.t0); let t0 = r.t0, t1 = r.t1, j = i;
  while (j < cov.length && cov[j].t0 <= t1) { t0 = Math.min(t0, cov[j].t0); t1 = Math.max(t1, cov[j].t1); j++; }
  cov.splice(i, j - i, { t0, t1 });
}
export function freeParts(cov, w) {
  const out = []; let cur = w.t0;
  for (let i = lowerIdx(cov, w.t0); i < cov.length && cov[i].t0 < w.t1; i++) {
    if (cov[i].t0 > cur) out.push({ t0: cur, t1: cov[i].t0 });
    cur = Math.max(cur, cov[i].t1);
  }
  if (cur < w.t1) out.push({ t0: cur, t1: w.t1 });
  return out;
}
export function mergeRanges(list, gap = 0) {
  const out = [];
  for (const x of [...list].filter(r => r.t1 > r.t0).sort((a, b) => a.t0 - b.t0)) {
    const l = out[out.length - 1];
    if (l && x.t0 <= l.t1 + gap) l.t1 = Math.max(l.t1, x.t1); else out.push({ t0: x.t0, t1: x.t1 });
  }
  return out;
}
// Picks the time ranges to look at more closely: a window of +-half around EVERY sighting of the chosen people (best sightings first), skipping
// time that was already sampled at this density, until `budget` samples are used. Not a top-N list: with a big enough budget the whole
// stretch where the person is on camera gets covered. gatedOnly = only seeds that already passed the quality gates (and minScore).
// Returns { ranges, samples } and adds the new ranges to `covered`.
export function densify(cands, pids, covered, o) {
  const { from, to, half, step, budget, gatedOnly = false, minScore = 0 } = o, want = new Set(pids);
  const pool = cands.filter(c => want.has(c.pid) && (c.gate ? c.score >= minScore : !gatedOnly)).map(c => ({ t: c.t, pr: c.gate ? 100 + c.score : c.score * .5 })).sort((a, b) => b.pr - a.pr);
  const fresh = []; let samples = 0;
  for (const c of pool) {
    const parts = freeParts(covered, { t0: Math.max(from, c.t - half), t1: Math.min(to, c.t + half) }).filter(p => p.t1 - p.t0 >= step * .99);
    if (!parts.length) continue;
    const n = parts.reduce((a, p) => a + Math.ceil((p.t1 - p.t0) / step), 0);
    if (samples + n > budget) { if (samples >= budget * .97) break; continue; }
    for (const p of parts) { addRange(covered, p); fresh.push(p); }
    samples += n;
  }
  return { ranges: mergeRanges(fresh, 1.0), samples };
}
