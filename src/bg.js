// The website's scrolling thumbnail wall, usable in any container, plus a soft red glow that follows the cursor.
// Walls speed up while a scan is running (window.fgEnergy = 1) and pause when hidden.
const FILES = Array.from({ length: 30 }, (_, i) => `img/wall/b${String(i + 1).padStart(2, '0')}.webp`);
const walls = []; let en = 0, last = 0, running = false;
window.fgEnergy = 0;

export function startWall(rowsEl, seed = 0) {
  const GAP = 12, w = { el: rowsEl, rows: [] };
  const box = rowsEl.parentElement;
  function build() {
    const H = box.clientHeight, W = box.clientWidth;
    rowsEl.innerHTML = ''; w.rows = [];
    if (!H || !W) return;
    const th = Math.max(96, H * .24), tw = th * 16 / 9;
    const n = Math.ceil(H / (th + GAP)) + 1, per = Math.ceil(W / (tw + GAP)) + 2;
    for (let r = 0; r < n; r++) {
      const set = Array.from({ length: per }, (_, i) => FILES[(r * 7 + i * 3 + seed) % FILES.length]);
      const row = document.createElement('div'); row.className = 'row';
      row.innerHTML = [...set, ...set].map(f => `<img src="${f}" alt="" style="height:${th}px;width:${tw}px">`).join('');
      rowsEl.appendChild(row);
      const loop = per * (tw + GAP);
      w.rows.push({ el: row, loop, x: Math.random() * loop, v: (r % 2 ? -1 : 1) * (14 + (r % 3) * 5) });
    }
  }
  let t0; new ResizeObserver(() => { clearTimeout(t0); t0 = setTimeout(build, 150); }).observe(box);
  build(); walls.push(w);
  if (!running && !matchMedia('(prefers-reduced-motion: reduce)').matches) { running = true; requestAnimationFrame(loop); }
}
function loop(t) {
  requestAnimationFrame(loop);
  const dt = Math.min(.1, (t - last) / 1000); last = t;
  if (document.hidden || !document.hasFocus()) return;
  en += (window.fgEnergy - en) * Math.min(1, dt * 2);
  for (const w of walls) {
    if (!w.el.offsetParent) continue;
    for (const r of w.rows) {
      r.x = (r.x + r.v * (1 + en * 3.5) * dt) % r.loop; if (r.x < 0) r.x += r.loop;
      r.el.style.transform = `translate3d(${-r.x}px,0,0)`;
    }
  }
}
export function startGlow(glowEl) {
  addEventListener('pointermove', e => { if (glowEl) glowEl.style.translate = `${e.clientX}px ${e.clientY}px`; });
}
