// ---- injected before the app: a pretend Electron bridge (window.fg) -------------------------------------------------
(() => {
  const calls = window.__calls = [], listeners = { scan: [], hq: [], up: [] };
  const log = (n, a) => { calls.push([n, a]); };
  const SC = window.__scenario = { persons: 1, frames: 0 };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const person = i => SC.persons === 2 ? (i % 5 < 3 ? 'A' : 'B') : 'A';
  const emit = (id, tag, frames) => listeners.scan.forEach(f => f({ type: 'frames', id, tag, frames }));
  window.fg = {
    isDev: false, platform: 'win32', tmp: 'http://localhost:8765/tmp/',
    device: async () => ({ id: 'dev-1', fp: 'fp-1' }),
    probe: async u => { log('probe', u); return { duration: 600, live: false }; },
    open: async a => { log('open', a); return { ok: true, title: 'Test stream', channel: 'tester', thumbnail: '', duration: 600, live: false, quality: '1080p60' }; },
    grab: async a => ({ ok: true, frames: a.times.map((t, i) => ({ rel: `g/${i}_A.png`, t })) }),
    points: async a => {
      const fr = a.times.map((t, i) => ({ rel: `${a.tag}/f${i}_${person(i)}.png`, t })); SC.frames += fr.length;
      for (let i = 0; i < fr.length; i += 25) { emit(a.id, a.tag, fr.slice(i, i + 25)); await sleep(5); }
      return { ok: true, frames: fr.length, coverage: 1 };
    },
    sample: async a => {
      const fr = []; for (const r of a.ranges) for (let t = r.t0; t < r.t1; t += a.step) fr.push({ rel: `${a.tag}/f${fr.length}_A.png`, t });
      for (let i = 0; i < fr.length; i += 25) { emit(a.id, a.tag, fr.slice(i, i + 25)); await sleep(5); }
      return { ok: true, frames: fr.length, coverage: 1 };
    },
    hq: async a => {
      log('hq', a.items.length);
      a.items.forEach((it, i) => listeners.hq.forEach(f => f({ id: a.id, key: it.key, rel: `hq/${it.key}_A.png`, done: i + 1, total: a.items.length })));
      return { ok: true };
    },
    cancel: async () => true, cleanup: async () => true, copy: async r => { log('copy', r); return true; },
    pickSave: async () => '/tmp/frame.png', pickDir: async () => '/tmp', reveal: async () => true,
    download: async a => { log('download', a); await sleep(30); return { ok: true }; },
    perfGet: async () => ({ light: false }), perfSet: async () => true,
    histSave: async a => { log('histSave', a); return { ok: true }; }, histList: async () => [], histDelete: async () => true, histClear: async () => true,
    ytGet: async () => ({ source: 'auto' }), ytSet: async () => true, ytPickCookies: async () => null, ytTest: async () => ({ ok: true, via: 'plain' }), ytUpdate: async () => ({ ok: true }),
    openExternal: async u => { log('openExternal', u); return true; }, attest: async () => ({ ok: true }), setAuth: async () => true, busy: async () => true, ytSignIn: async () => ({ ok: true }), ytSignOut: async () => ({ ok: true }),
    onScan: cb => listeners.scan.push(cb), onHq: cb => listeners.hq.push(cb),
  };
})();
