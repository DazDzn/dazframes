import assert from 'node:assert/strict';
import { cluster, assign, pickBest, isDuplicate, peakWindows, microWindows, hamming, densify, thumbDist, addRange, freeParts, TUNE } from '../src/logic.js';

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
const D = 128, vec = () => Float32Array.from({ length: D }, gauss);
const norm = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
// a face embedding for person `base`: the identity plus "expression / pose / lighting" variation of strength `v`
const face = (base, v) => Float32Array.from(norm(base.map((x, i) => x / Math.hypot(...base) + v * gauss() / Math.sqrt(D))));
const cos = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
let rel = 0;
const cand = (emb, t, o = {}) => ({ emb, t, rel: 'f' + (o.rel ?? rel++), score: 40 + rnd() * 55, gate: true, sig: [rnd(), rnd(), rnd(), rnd(), rnd(), rnd()], hash: [Math.floor(rnd() * 2 ** 32), Math.floor(rnd() * 2 ** 32)], ...o });

// 1. ONE person with strongly varying looks must come out as ONE person (this was the "4 cards, same guy" bug)
{
  const A = vec(); const c = [];
  for (let i = 0; i < 400; i++) c.push(cand(face(A, 1.1 + rnd() * .8), i * 7));
  const sample = [face(A, 1.4), face(A, 1.4)]; console.log('  same-person pair cosine in this test ~', cos(...sample).toFixed(2));
  const p = cluster(c, { webcam: true });
  assert.equal(p.length, 1, 'one person must stay one person, got ' + p.length);
  assert.ok(p[0].auto, 'a single person skips the picker');
  assert.equal(p[0].samples.length, 3);
}
// 2. two different people in one video -> two cards, picker shown
{
  const A = vec(), B = vec(), c = [];
  for (let i = 0; i < 300; i++) c.push(cand(face(A, 1.0), i * 5));
  for (let i = 0; i < 200; i++) c.push(cand(face(B, 1.0), 1500 + i * 5));
  const p = cluster(c, { webcam: false });
  assert.equal(p.length, 2); assert.ok(!p[0].auto);
  assert.ok(p[0].n >= 280 && p[1].n >= 180);
  // every member of A really is in the same person
  const pidA = new Set(c.slice(0, 300).map(x => x.pid)); assert.equal(pidA.size, 1);
}
// 3. everyone found is offered, even a person who shows up in only a few frames; a single stray detection is noise and is not
{
  const A = vec(), B = vec(), N = vec(), c = [];
  for (let i = 0; i < 300; i++) c.push(cand(face(A, 1.0), i * 5));
  for (let i = 0; i < 6; i++) c.push(cand(face(B, 1.0), 40 + i * 300));      // 6 / 306 = 2% : a real, but rare, second person
  let p = cluster(c, { webcam: true });
  assert.equal(p.length, 2, 'a person with a handful of frames is still listed');
  c.length = 0;
  for (let i = 0; i < 300; i++) c.push(cand(face(A, 1.0), i * 5));
  c.push(cand(face(N, 1.0), 77));                                            // 1 face: noise
  p = cluster(c, { webcam: true });
  assert.equal(p.length, 1, 'one stray detection should not become a card');
  assert.ok(p[0].auto);
}
// 4. two faces in the SAME frame are never merged, even if the embedding says they look alike
{
  const A = vec(), c = [];
  const B = Float32Array.from(norm(A.map((x, i) => x + 0.5 * gauss()))); // twin-ish: cosine ~0.9 with A
  for (let i = 0; i < 80; i++) { c.push(cand(face(A, .3), i * 4, { rel: 'x' + i })); c.push(cand(face(B, .3), i * 4, { rel: 'x' + i })); }
  const p = cluster(c, { webcam: false });
  assert.equal(p.length, 2, 'two faces in one frame = two people');
}
// 5. later frames are assigned to the chosen person
{
  const A = vec(), B = vec(), c = [];
  for (let i = 0; i < 100; i++) c.push(cand(face(A, 1.0), i * 5));
  for (let i = 0; i < 80; i++) c.push(cand(face(B, 1.0), 800 + i * 5));
  const p = cluster(c, { webcam: false });
  const later = [cand(face(A, 1.0), 9000), cand(face(B, 1.0), 9005), cand(face(vec(), 1.0), 9010)];
  assign(later, [p[0]]);
  assert.equal(later[0].pid, p[0].pid === c[0].pid ? p[0].pid : -1);
  assert.equal(later[2].pid, -1, 'a stranger is not assigned');
}
// 6. pickBest: no duplicates, gate respected, sorted
{
  const mk = (t, score, o = {}) => ({ t, score, pid: 0, gate: true, rel: 'r' + t, sig: [.5, .5, .5, .5, .5, .5], hash: [1, 2], ...o });
  const c = [mk(10, 90), mk(10.5, 88), mk(11, 87),         // same moment  -> 1 kept
    mk(11.4, 86, { sig: [.5, .5, .5, .5, .5, .55] }),       // 1.4s later, same expression -> duplicate
    mk(30, 85, { sig: [.9, .1, .9, .5, .5, .5], hash: [0xffff0000, 0] }),   // different expression -> kept
    mk(500, 84),                                             // identical look but minutes later -> a different moment, kept (used to be dropped)
    mk(600, 99, { gate: false }),                            // eyes closed: never shown
    mk(700, 60, { sig: [.1, .9, .2, .8, .5, .5], hash: [0x0f0f0f0f, 0xf0f0f0f0] })];
  const out = pickBest(c, [0], 10);
  assert.deepEqual(out.map(x => x.t), [10, 30, 500, 700], JSON.stringify(out.map(x => x.t)));
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) assert.ok(!isDuplicate(out[i], out[j]));
}
// 6b. regression: a streamer who sits in the same pose must still give many frames (this used to collapse to ONE frame)
{
  const still = Array.from({ length: 40 }, (_, i) => ({ t: i * 20, score: 40 + (i % 5), pid: 0, gate: true, rel: 'r' + i, sig: [.5, .5, .5, .5, .5, .5], hash: [1, 2] }));
  const out = pickBest(still, [0], 100);
  assert.equal(out.length, 40, 'one frame per moment, got ' + out.length);
  const burst = Array.from({ length: 10 }, (_, i) => ({ t: 100 + i * 1.0, score: 50, pid: 0, gate: true, rel: 'b' + i, sig: [.5, .5, .5, .5, .5, .5], hash: [1, 2] }));
  assert.ok(pickBest(burst, [0], 100).length <= 3, 'frames within a few seconds that look the same are still merged');
}
// 7. windows
{
  const c = Array.from({ length: 50 }, (_, i) => ({ t: i * 10, score: 50 + (i % 7) * 5, pid: 0, gate: true }));
  const w = peakWindows(c, [0], 0, 500, 10, 8); assert.ok(w.length <= 8 && w.length > 3);
  for (let i = 1; i < w.length; i++) assert.ok(w.every((x, k) => k === i || Math.abs(x.t0 - w[i].t0) >= 10));
  const m = microWindows(c, [0], 0, 500, 6); assert.ok(m.length === 6 && m.every(x => x.t1 - x.t0 <= 1.51));
}
// 8. adaptive refinement: covers EVERY sighting (not a top-N), never re-samples covered time, respects the budget
{
  const c = Array.from({ length: 100 }, (_, i) => ({ t: i * 6, score: 20 + (i % 9) * 8, pid: 0, gate: i % 11 !== 0, rel: 'r' + i }));
  const cov = [], d = densify(c, [0], cov, { from: 0, to: 600, half: 3.6, step: .5, budget: 99999 });
  const total = d.ranges.reduce((a, r) => a + r.t1 - r.t0, 0);
  assert.ok(total > 560 && total <= 601, 'every sighting is covered, got ' + total + 's');
  assert.equal(densify(c, [0], cov, { from: 0, to: 600, half: 3.6, step: .5, budget: 99999 }).ranges.length, 0, 'already covered time is not sampled again');
  const small = densify(c, [0], [], { from: 0, to: 600, half: 3.6, step: .5, budget: 100 });
  assert.ok(small.samples <= 100 && small.samples > 90, 'budget respected: ' + small.samples);
  assert.ok(small.ranges.length > 0 && small.ranges.every(r => r.t1 > r.t0));
  const g = densify(c, [0], [], { from: 0, to: 600, half: .6, step: .2, budget: 99999, gatedOnly: true, minScore: 60 });
  assert.ok(g.ranges.length > 0 && g.ranges.length < 60, 'only strong gated seeds: ' + g.ranges.length);
  const cv = []; addRange(cv, { t0: 5, t1: 10 }); addRange(cv, { t0: 20, t1: 30 }); addRange(cv, { t0: 9, t1: 21 });
  assert.deepEqual(cv, [{ t0: 5, t1: 30 }]);
  assert.deepEqual(freeParts([{ t0: 5, t1: 10 }, { t0: 20, t1: 30 }], { t0: 0, t1: 40 }), [{ t0: 0, t1: 5 }, { t0: 10, t1: 20 }, { t0: 30, t1: 40 }]);
}
// 9. final duplicate check on the pictures themselves
{
  const th = f => Uint8Array.from({ length: 320 }, (_, i) => f(i)), base = th(i => 40 + (i * 37) % 160);
  const bright = th(i => 40 + (i * 37) % 160 + 25), other = th(i => 40 + (i * 91) % 170), sig = [.5, .5, .5, .5, .5, .5];
  assert.ok(thumbDist(base, bright) < 0.01, 'brightness alone does not make a picture different'); assert.ok(thumbDist(base, other) > 20);
  const mk = (t, thumb, sg = sig) => ({ t, sig: sg, hash: [t, t * 7], th: thumb });
  assert.ok(isDuplicate(mk(10, base), mk(900, bright)), 'the same picture minutes later is a duplicate');
  assert.ok(!isDuplicate(mk(10, base), mk(900, other)), 'a different picture is kept');
  assert.ok(!isDuplicate(mk(10, base), mk(900, bright, [.9, .1, .9, .5, .5, .5])), 'same picture but a different expression is kept');
}
assert.equal(hamming([0xffffffff, 0], [0, 0]), 32);
// 11. ranking: good frames by score, then weak ones from mildest to worst (eyes closed last); weak examples cover each failure
{
  const { rankFrames, pickWorst, BAD_ORDER } = await import('../src/logic.js');
  const f = (score, bad, t) => ({ score, bad: bad || '', t });
  const r = rankFrames([f(5, 'eyes', 1), f(80, '', 2), f(9, 'blur', 3), f(40, '', 4), f(8, 'eyes', 5), f(10, 'away', 6)]);
  assert.deepEqual(r.map(x => x.t), [2, 4, 3, 6, 5, 1], 'good first, then blur, away, eyes closed last');
  assert.ok(BAD_ORDER.eyes > BAD_ORDER.away && BAD_ORDER.away > BAD_ORDER.blur);
  const cands = [];
  for (let i = 0; i < 40; i++) cands.push({ pid: 0, gate: false, why: 'eyes', score: 5, t: i * 30, sig: [i / 40, 0, 0, 0, 0, 0] });
  for (let i = 0; i < 10; i++) cands.push({ pid: 0, gate: false, why: 'away', score: 7, t: 2000 + i * 30, sig: [0, i / 10, 0, 0, 0, 0] });
  cands.push({ pid: 1, gate: false, why: 'eyes', score: 5, t: 5, sig: [0, 0, 0, 0, 0, 0] });           // somebody else: never picked
  cands.push({ pid: 0, gate: true, why: '', score: 90, t: 9, sig: [0, 0, 0, 0, 0, 0] });                  // a good frame is not a weak example
  const w = pickWorst(cands, [0], 20);
  assert.ok(w.length <= 20 && w.every(x => x.pid === 0 && !x.gate));
  assert.ok(w.some(x => x.why === 'eyes') && w.some(x => x.why === 'away'), 'both kinds are represented');
}
console.log('logic tests passed');
