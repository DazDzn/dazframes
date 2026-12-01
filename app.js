import * as A from './analyze.js';
import * as L from './logic.js';
import { startWall, startGlow } from './bg.js';
import { DEFAULT_API } from './config.js';

const fg = window.fg;
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const COST = 10;
const S = { api: localStorage.getItem('daz.api') || DEFAULT_API, token: localStorage.getItem('daz.token'), user: null, scan: null, device: null, free: 50, probe: null };

// The scrolling thumbnail wall behind the scan page is decoration only (it pauses while the window is not in front).
// Scan results are always real frames pulled from the video, never these images.
startGlow($('#glow'));
startWall($('#rows')); startWall($('#rows2'), 5);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = t => { t = Math.round(t); const h = t / 3600 | 0, m = (t % 3600) / 60 | 0, s = t % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
function parseT(v) {   // "1:23:45", "23:45", "90", "1h23m45s" -> seconds. blank -> null, junk -> NaN
  v = v.trim().toLowerCase(); if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return +v;
  if (/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(v)) return v.split(':').reduce((a, p) => a * 60 + +p, 0);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v.replace(/\s+/g, ''));
  return m && (m[1] || m[2] || m[3]) ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : NaN;
}
const money = n => '$' + (n || 0).toFixed(2);
const when = t => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const yieldNow = (() => { const ch = new MessageChannel(), q = []; ch.port1.onmessage = () => q.shift()?.(); return () => new Promise(r => { q.push(r); ch.port2.postMessage(0); }); })();
let tt; const toast = (m, err) => { const e = $('#toast'); e.textContent = m; e.classList.toggle('err', !!err); e.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => e.classList.remove('on'), 4600); };
const fileURL = rel => (fg.tmp || 'fg://app/__tmp__/') + rel;
const cleanErr = e => String(e || '').split('\n').pop().replace(/^\[[^\]]+\]\s*/, '').slice(0, 140);
const initial = s => (String(s || '?').trim()[0] || '?').toUpperCase();

async function api(p, { method = 'GET', body } = {}) {
  let r;
  try { r = await fetch(S.api + p, { method, headers: { 'content-type': 'application/json', ...(S.token ? { authorization: 'Bearer ' + S.token } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error("Can't reach the server at " + S.api); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Request failed'); e.status = r.status; if (r.status === 403 && /banned/i.test(e.message)) e.banned = true; throw e; }
  return j;
}

// ====================================================================================================================
// Sign in / sign up / sign out
// ====================================================================================================================
let mode = 'login';
function setMode(m) {
  mode = m; const reg = m === 'register';
  $('#auth-title').textContent = reg ? 'Create your account' : 'Sign in';
  $('#auth-submit').textContent = reg ? 'Create account' : 'Sign in';
  $('#auth-switch').textContent = reg ? 'Have an account? Sign in' : 'New here? Create an account';
  $('#name-row').classList.toggle('hidden', !reg);
  $('#password').autocomplete = reg ? 'new-password' : 'current-password';
  const f = $('#auth-free'); f.classList.toggle('hidden', !reg || !S.free); f.textContent = `New accounts get ${S.free} free credits, once per person.`;
}
function afterAuth(j, social) {
  S.token = j.token; localStorage.setItem('daz.token', j.token); setUser(j.user); enter();
  if (j.welcome) toast(`Welcome! ${j.welcome} free credits added.`);
  else if (j.welcomeDenied === 'already-claimed') toast('Welcome credits were already claimed by this email, social account or computer.');
  else if (j.welcomeDenied === 'network-limit') toast('Too many welcome credits were given from this network. You can still buy credits.');
  else if (social && j.user && !j.welcome) toast('Signed in as ' + (j.user.name || j.user.email));
}
$('#auth-form').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#auth-submit'); btn.disabled = true;
  try {
    const body = { email: $('#email').value, password: $('#password').value, device: S.device };
    if (mode === 'register') body.name = $('#name').value;
    afterAuth(await api('/auth/' + mode, { method: 'POST', body }));
  } catch (x) { toast(x.message, true); } finally { btn.disabled = false; }
};
$('#auth-switch').onclick = () => setMode(mode === 'login' ? 'register' : 'login');

let socialRun = null;
async function social(p) {
  if (socialRun) return;
  try {
    const s = await api('/auth/oauth/start', { method: 'POST', body: { provider: p, device: S.device } });
    const run = socialRun = { cancel: false };
    $('#soc-wait').classList.remove('hidden'); $$('.soc').forEach(b => b.disabled = true);
    fg.openExternal(s.url);
    try {
      let netFails = 0;
      while (!run.cancel) {
        await sleep(1500);
        let r; try { r = await api(`/auth/oauth/poll?state=${s.state}&poll=${s.poll}`); netFails = 0; }
        catch (e) { if (e.message.startsWith("Can't reach") && ++netFails < 8) continue; throw e; }
        if (r.pending) continue;
        return afterAuth(r, true);
      }
    } finally { socialRun = null; $('#soc-wait').classList.add('hidden'); loadProviders(); }
  } catch (e) { toast(e.message, true); }
}
$$('.soc').forEach(b => b.onclick = () => social(b.dataset.p));
$('#soc-cancel').onclick = () => { if (socialRun) socialRun.cancel = true; };
async function loadProviders() {
  try {
    const j = await api('/auth/providers'); S.free = j.freeCredits ?? S.free;
    $$('.soc').forEach(b => { const on = !!j.providers[b.dataset.p]; b.disabled = !on; b.title = on ? '' : 'This sign-in is not set up on the server yet'; });
  } catch { $$('.soc').forEach(b => { b.disabled = false; b.title = ''; }); }
  setMode(mode);
}

function setUser(u) {
  S.user = u;
  fg.setAuth({ token: S.token, api: S.api }).catch(() => { });    // keep the scan engine's own authorization in sync with who is signed in
  const inf = !!u.unlimited, cr = inf ? '∞' : u.credits.toLocaleString(), scans = inf ? '∞' : Math.floor(u.credits / COST);
  $('#credits-pill').textContent = cr + ' credits'; $('#side-scans').textContent = scans + ' scans left';
  $('#side-ring').style.setProperty('--p', inf ? 100 : Math.min(100, u.credits / 5));
  $('#me-name').textContent = u.name || u.email || 'Account'; $('#me-mail').textContent = u.email || (u.providers || []).join(' · '); $('#me-av').textContent = initial(u.name || u.email);
  $('#bal').textContent = cr; $('#bal-scans').textContent = scans;
  $('#m-credits').textContent = cr; $('#m-scans').textContent = scans;
  $('[data-view=admin]').classList.toggle('hidden', u.role !== 'admin');
  $('[data-view=flags]').classList.toggle('hidden', u.role !== 'admin');
  $('#hist-clear').classList.toggle('hidden', u.role !== 'admin');
  if (S.view === 'account') fillAccount();
}
const refreshMe = async () => { try { setUser((await api('/me')).user); } catch (e) { if (e.status === 401 || e.banned) logout(true); } };
// tell the server which app version this account is on (the admin Accounts page shows it); failures are ignored
const reportVersion = () => { if (S.token && fg.version) api('/me/app', { method: 'POST', body: { version: fg.version } }).catch(() => { }); };
let lastVerPing = 0;
function enter() { $('#auth').classList.add('hidden'); $('#shell').classList.remove('hidden'); go('scan'); lastVerPing = Date.now(); reportVersion(); }
function logout(expired) {
  if (!expired && S.token) fetch(S.api + '/auth/logout', { method: 'POST', headers: { authorization: 'Bearer ' + S.token, 'content-type': 'application/json' }, body: '{}' }).catch(() => { });
  if (S.scan) { S.scan.cancelled = true; fg.cancel(S.scan.id); S.scan.pickResolve?.(null); }
  localStorage.removeItem('daz.token'); S.token = null; S.user = null;
  $('#shell').classList.add('hidden'); $('#auth').classList.remove('hidden');
  $('#password').value = ''; setMode('login'); loadProviders();
  if (expired) toast('Please sign in again');
}
$('#logout').onclick = () => logout();

// ====================================================================================================================
// Navigation
// ====================================================================================================================
S.view = 'scan';
function go(v) {
  S.view = v;
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $$('.view').forEach(el => el.classList.toggle('hidden', el.id !== 'v-' + v));
  $('main').scrollTop = 0;
  if (v === 'credits') loadBilling();
  if (v === 'history') loadHistory();
  if (v === 'admin') loadAdmin();
  if (v === 'flags') loadFlags();
  if (v === 'account') { fillAccount(); loadYt(); loadPerf(); }
  if (v !== 'admin') $('#panel').classList.remove('on');
}
$$('#nav button').forEach(b => b.onclick = () => go(b.dataset.view));
$('#me').onclick = () => go('account');
$('#home-logo').onclick = e => { e.preventDefault(); e.stopPropagation(); go('scan'); $('main').scrollTo({ top: 0, behavior: 'smooth' }); };
addEventListener('focus', () => { if (S.token && S.user && Date.now() - lastVerPing > 36e5) { lastVerPing = Date.now(); reportVersion(); } if (S.token && S.user) { refreshMe(); if (S.view === 'credits') loadBilling(); } });

// ====================================================================================================================
// Billing and plan
// ====================================================================================================================
const usd = n => '$' + (Number.isInteger(n) ? n : n.toFixed(2));
const day = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
let billInterval = 'month';
function renderPlans() {
  const p = S.plan; if (!p) return;
  const m = p.membership, y = billInterval === 'year';
  document.querySelectorAll('#bill-interval button').forEach(b => b.classList.toggle('on', b.dataset.i === billInterval));
  $('#bill-interval').classList.toggle('hidden', !!m || p.plan === 'unlimited');
  $('#plans').classList.toggle('hidden', !!m || p.plan === 'unlimited');
  $('#plans').innerHTML = (p.plans || []).map(pl => `<div class="plan"><b>${pl.credits} credits</b><p class="muted">every month · ${pl.scans} scans</p><div class="pr">${usd(y ? pl.year : pl.month)}<small> / ${y ? 'year' : 'month'}</small></div><p class="fine">${y ? `${usd(pl.yearPerMonth)} a month, paid once a year` : 'Billed every month'}</p><button class="btn" data-plan="${pl.id}" ${p.canSubscribe ? '' : 'disabled'}>Join<svg class="ic"><use href="#i-out"/></svg></button></div>`).join('');
  $('#plans').querySelectorAll('[data-plan]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { const j = await api('/billing/subscribe', { method: 'POST', body: { plan: b.dataset.plan, interval: billInterval } }); fg.openExternal(j.url); toast('Complete the payment in your browser. Your credits arrive in a few seconds.'); }
    catch (e) { toast(e.message, true); } finally { b.disabled = false; }
  });
  const box = $('#member'); box.classList.toggle('hidden', !m);
  if (!m) { $('#member-note').textContent = p.canSubscribe ? 'Credits are added every month. On the monthly plan they last until the end of the month, on the yearly plan until the end of the year. Credits you buy in a pack, without a membership, never expire. Going away? You can freeze your membership.' : 'Memberships are not switched on for this server yet.'; return; }
  const frozen = m.status === 'frozen';
  const lines = [];
  if (frozen) lines.push(`Frozen. Nothing is charged and no credits are added. It restarts on <b>${day(m.frozenUntil)}</b>, or sooner if you unfreeze.`);
  else if (m.status === 'past_due') lines.push('Your last payment did not go through. Update your card under Payment methods.');
  else if (m.cancelAtPeriodEnd) lines.push(`Ends on <b>${day(m.periodEnd)}</b>. You keep your credits.`);
  else {
    lines.push(m.interval === 'year' ? `Renews on <b>${day(m.periodEnd)}</b> for ${usd(m.price)}.` : `Renews on <b>${day(m.periodEnd)}</b> for ${usd(m.price)} a month.`);
    if (m.nextGrantAt) lines.push(`Next ${m.creditsPerMonth} credits on <b>${day(m.nextGrantAt)}</b>.`);
  }
  if (p.expiring) lines.push(`<b>${p.expiring.credits}</b> membership credits run out on <b>${day(p.expiring.at)}</b>. Use them before then.`);
  const days = [[7, '1 week'], [14, '2 weeks'], [30, '1 month'], [60, '2 months'], [90, '3 months']].filter(d => d[0] <= (p.freezeMaxDays || 90));
  box.innerHTML = `<span class="badge ${frozen ? 'ice' : ''}">${frozen ? 'Frozen' : m.status === 'past_due' ? 'Payment problem' : 'Active'}</span><p class="muted">${lines.join('<br>')}</p>` + (frozen
    ? '<div class="row2"><button id="unfreeze" class="btn sm" type="button">Unfreeze now</button></div>'
    : m.status === 'active' && !m.cancelAtPeriodEnd ? `<div class="row2"><select id="freeze-days" aria-label="Freeze for">${days.map(d => `<option value="${d[0]}" ${d[0] === 30 ? 'selected' : ''}>${d[1]}</option>`).join('')}</select><button id="freeze" class="btn ghost sm" type="button">Freeze membership</button></div><p class="fine">${m.interval === 'year' ? 'Your renewal date moves back by the time you are away.' : 'You are not charged for the months you are away. Billing restarts when you come back.'}</p>` : '');
  const fz = $('#freeze'), uf = $('#unfreeze');
  if (fz) fz.onclick = async () => {
    const d = +$('#freeze-days').value; if (!confirm(`Freeze your membership for up to ${d} days? You can unfreeze any time. Credits you already have stay usable while you are away.`)) return;
    fz.disabled = true; try { await api('/me/membership/freeze', { method: 'POST', body: { days: d } }); toast('Membership frozen. Enjoy your time away.'); } catch (e) { toast(e.message, true); } loadBilling();
  };
  if (uf) uf.onclick = async () => {
    if (S.plan.membership.interval === 'month' && !confirm('Unfreeze now? Your card is charged today and your new month starts.')) return;
    uf.disabled = true; try { await api('/me/membership/unfreeze', { method: 'POST' }); toast('Welcome back. Your membership is active again.'); refreshMe(); } catch (e) { toast(e.message, true); } loadBilling();
  };
  $('#member-note').textContent = 'Membership credits last until the end of the month (yearly plan: the end of the year). Credits you buy in a pack never expire. To cancel or change your card, use Manage plan.';
}
document.querySelectorAll('#bill-interval button').forEach(b => b.onclick = () => { billInterval = b.dataset.i; renderPlans(); });
// ---- credit maker: pick any amount, pay once, the credits never expire. The server works out the real price; this is the same maths for the live preview. ----
const MK = { credits: 500, coins: [] };
const MK_SPOTS = [[-105, 70, -16], [105, 66, 14], [-58, 118, 8], [60, 120, -10], [0, 138, 4], [-112, -4, -22], [112, -8, 20], [-92, -52, -12], [92, -56, 12], [-30, -88, -6], [34, -92, 8], [-110, 112, 14], [112, 110, -12], [0, -112, 0]];
const mkCfg = () => (S.plan && S.plan.creditMaker) || null;
const mkCents = c => { const m = mkCfg(), r = m.round || 1000; return Math.ceil(c * (m.base * m.fullAt - (m.base - m.floor) * Math.min(c, m.fullAt)) / (m.fullAt * r)) * r; };   // a round $10 step, rounded up (same as the server)
const mkSnap = v => { const m = mkCfg(); v = Math.round((+v || m.min) / m.step) * m.step; return Math.max(m.min, Math.min(m.max, v)); };
function renderMaker() {
  const m = mkCfg(), box = $('#maker'); box.classList.toggle('hidden', !m); if (!m) return;
  const c = MK.credits = mkSnap(MK.credits), cents = mkCents(c), rate = cents / c, off = Math.max(0, Math.round((1 - rate / m.base) * 100));
  if (document.activeElement !== $('#mk-input')) $('#mk-input').value = c;
  $('#mk-range').value = c; $('#mk-range').min = m.min; $('#mk-range').max = m.max; $('#mk-range').step = m.step;
  $('#mk-scans').textContent = c / 10; $('#mk-rate').textContent = rate.toFixed(1).replace(/\.0$/, '') + '¢'; $('#mk-save').textContent = off + '%';
  $('#mk-price').textContent = usd(cents / 100);
  $('#mk-go-t').textContent = `Get ${c.toLocaleString()} credits`; $('#mk-go').disabled = !m.enabled;
  $('#mk-note').textContent = m.enabled ? 'One payment, no subscription. Credits are added a few seconds after you pay and never expire.' : 'Payments are not switched on for this server yet.';
  document.querySelectorAll('#mk-chips button').forEach(b => b.classList.toggle('on', +b.dataset.c === c));
  // the more credits, the bigger the pile of coins next to the big one
  const want = c <= m.min ? 0 : Math.min(MK_SPOTS.length, Math.max(1, Math.round(c / 150))), st = $('#mk-stage');
  if (!st.querySelector('.mk-hero')) st.innerHTML = '<div class="mk-hero"><img src="img/coin.webp" alt="" draggable="false"></div>';
  while (MK.coins.length < want) { const i = MK.coins.length, [x, y, r] = MK_SPOTS[i], d = document.createElement('div'); d.className = 'mk-pile'; d.style.transform = `translate(${x}px,${y}px) rotate(${r}deg)`; d.style.zIndex = 1 + Math.round(y / 40) + 2; d.innerHTML = '<img src="img/coin.webp" alt="" draggable="false">'; st.appendChild(d); MK.coins.push(d); }
  while (MK.coins.length > want) { const d = MK.coins.pop(); d.classList.add('out'); setTimeout(() => d.remove(), 320); }
}
(function wireMaker() {
  const set = v => { MK.credits = v; renderMaker(); };
  $('#mk-chips').innerHTML = [100, 250, 500, 1000, 2000].map(n => `<button type="button" data-c="${n}">${n.toLocaleString()}</button>`).join('');
  $('#mk-chips').onclick = e => { const b = e.target.closest('button'); if (b) set(+b.dataset.c); };
  $('#mk-range').oninput = e => set(+e.target.value);
  $('#mk-minus').onclick = () => set(MK.credits - 50); $('#mk-plus').onclick = () => set(MK.credits + 50);
  $('#mk-input').oninput = e => { const v = +e.target.value; if (v > 0 && mkCfg()) { MK.credits = Math.max(mkCfg().min, Math.min(mkCfg().max, v)); renderMaker(); } };
  $('#mk-input').onchange = e => set(mkCfg() ? +e.target.value : MK.credits);
  $('#mk-input').onblur = () => set(MK.credits);
  const st = $('#mk-stage'), tilt = (x, y) => { const h = st.querySelector('.mk-hero'); if (h) h.style.transform = `rotateY(${x}deg) rotateX(${y}deg)`; };
  $('#maker').addEventListener('mousemove', e => { const r = st.getBoundingClientRect(); tilt(((e.clientX - r.left) / r.width - .5) * 34, -((e.clientY - r.top) / r.height - .5) * 26); });
  $('#maker').addEventListener('mouseleave', () => tilt(0, 0));
  $('#mk-go').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try { const j = await api('/billing/credits', { method: 'POST', body: { credits: MK.credits } }); fg.openExternal(j.url); toast('Complete the payment in your browser. Your credits arrive in a few seconds.'); }
    catch (err) { toast(err.message, true); } finally { b.disabled = !(mkCfg() && mkCfg().enabled); }
  };
})();
async function loadBilling() {
  try {
    const [p, h] = await Promise.all([api('/me/plan'), api('/me/history')]);
    S.plan = p;
    $('#plan-name').textContent = p.label;
    $('#plan-note').textContent = !p.canManage ? 'Plan and payment-method changes are not switched on for this server yet.' : !p.hasBilling ? 'Your billing profile is created with your first purchase.' : 'Opens the secure billing page: cancel your plan, update or remove your card, download receipts.';
    const pr = $('#promo'); pr.classList.toggle('hidden', !p.promo);
    if (p.promo) { $('#promo-t').textContent = `${p.promo.percent}% off with code`; $('#promo-c').textContent = p.promo.code; $('#promo-u').textContent = `until ${day(p.promo.until)}. Type it in the “Add promotion code” box at checkout.`; }
    renderPlans(); renderMaker();
    { // "credits at a glance" (from the recent history the server returns)
      const it = h.items, scans = it.filter(i => i.label === 'Scan').length, refunds = it.filter(i => i.label === 'Scan refunded').length;
      const used = -it.filter(i => i.credits < 0 && i.label !== 'Credits expired').reduce((a, i) => a + i.credits, 0) - it.filter(i => i.label === 'Scan refunded').reduce((a, i) => a + i.credits, 0);
      const added = it.filter(i => i.credits > 0 && i.label !== 'Scan refunded').reduce((a, i) => a + i.credits, 0);
      const top = it.find(i => i.credits > 0 && i.label !== 'Scan refunded' && !/^Welcome/.test(i.label));
      $('#u-scans').textContent = Math.max(0, scans - refunds); $('#u-used').textContent = Math.max(0, used); $('#u-added').textContent = added;
      $('#u-last').textContent = (top ? `Last top-up: ${top.credits} credits on ${when(top.at)}.` : 'Based on your recent activity. Your first top-up shows up here.') + (p.expiring ? ` ${p.expiring.credits} membership credits run out on ${day(p.expiring.at)}.` : '');
    }
    $('#history').innerHTML = h.items.length ? h.items.map(i => `<li><span>${esc(i.label)}<br><small>${when(i.at)}</small></span><b class="${i.credits > 0 ? 'pos' : 'neg'}">${i.credits > 0 ? '+' : ''}${i.credits || ''}</b></li>`).join('') : '<li class="empty">Nothing yet. Your scans and purchases show up here.</li>';
  } catch (e) { toast(e.message, true); }
}
const openBilling = async btn => {
  btn.disabled = true;
  try { const j = await api('/billing/portal'); fg.openExternal(j.url); toast('Opened your billing page in the browser'); }
  catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
};
$('#manage-plan').onclick = e => openBilling(e.currentTarget);
$('#manage-pay').onclick = e => openBilling(e.currentTarget);

// ====================================================================================================================
// Settings: name, server, delete account
// ====================================================================================================================
function fillAccount() {
  const u = S.user; if (!u) return;
  if (document.activeElement !== $('#set-name')) $('#set-name').value = u.name || '';
  $('#set-email').value = u.email || '(this account has no email)'; $('#api-url').value = S.api;
  const label = { google: 'Google', discord: 'Discord', twitter: 'X' };
  $('#sec-email').textContent = u.email || 'a social account (no email)';
  $('#set-prov').innerHTML = [u.hasPassword ? 'Email and password' : '', ...(u.providers || []).map(p => label[p] || p)].filter(Boolean).map(t => `<span>${esc(t)}</span>`).join('');
}
// the settings menu: one panel at a time
function setTab(t) {
  $$('.acct-nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $$('.spane').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== t));
  if (t === 'plan') fillPlanTab();
}
$$('.acct-nav button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
async function fillPlanTab() {
  const u = S.user; if (!u) return;
  $('#sp-credits').textContent = u.unlimited ? 'Unlimited' : (u.credits || 0).toLocaleString();
  $('#sp-credits-note').textContent = u.unlimited ? 'No limit on scans.' : `${Math.floor((u.credits || 0) / 10)} scans left. Credits you buy in a pack, without a membership, never expire.`;
  try {
    const p = await api('/me/plan');
    $('#sp-plan').textContent = p.label || 'Free';
    $('#sp-plan-note').textContent = p.membership ? (p.membership.status === 'frozen' ? 'Your membership is frozen.' : `${p.membership.creditsPerMonth} credits every month.`) : 'No membership. You can top up with a credit pack any time.';
    if (p.expiring) $('#sp-credits-note').textContent += ` ${p.expiring.credits} membership credits run out on ${day(p.expiring.at)}.`;
  } catch { $('#sp-plan').textContent = '—'; $('#sp-plan-note').textContent = ''; }
}
$('#sp-open-billing').onclick = () => go('credits');
$('#save-name').onclick = async () => {
  const name = $('#set-name').value.trim();
  if (name.length < 2) return toast('Name needs at least 2 characters', true);
  try { const j = await api('/me/name', { method: 'POST', body: { name } }); setUser(j.user); toast('Name updated'); } catch (e) { toast(e.message, true); }
};
$('#set-name').addEventListener('keydown', e => e.key === 'Enter' && $('#save-name').click());
$('#save-api').onclick = () => { let v = $('#api-url').value.trim().replace(/\/+$/, ''); if (!/^https?:\/\//.test(v)) return toast('The address must start with http:// or https://', true); S.api = v; localStorage.setItem('daz.api', v); fg.setAuth({ token: S.token, api: S.api }).catch(() => { }); toast('Server address saved'); loadProviders(); };

const delChk = () => { $('#del-go').disabled = $('#del-confirm').value.trim() !== 'DELETE' || (S.user?.hasPassword && !$('#del-pw').value); };
$('#del-open').onclick = () => { $('#del-pw').value = ''; $('#del-confirm').value = ''; $('#del-pw-row').classList.toggle('hidden', !S.user.hasPassword); delChk(); $('#deldlg').classList.remove('hidden'); setTimeout(() => ($('#del-pw-row').classList.contains('hidden') ? $('#del-confirm') : $('#del-pw')).focus(), 30); };
const delClose = () => $('#deldlg').classList.add('hidden');
$('#del-cancel').onclick = delClose; $('#deldlg').onclick = e => e.target.id === 'deldlg' && delClose();
$('#del-pw').oninput = $('#del-confirm').oninput = delChk;
$('#del-go').onclick = async () => {
  const b = $('#del-go'); b.disabled = true;
  try { const uid = S.user?.id; await api('/me/delete', { method: 'POST', body: { confirm: $('#del-confirm').value.trim(), password: $('#del-pw').value } }); if (uid) fg.histClear(uid); delClose(); logout(true); toast('Your account was deleted.'); }
  catch (e) { toast(e.message, true); delChk(); }
};

// ====================================================================================================================
// Admin
// ====================================================================================================================
let users = [];
async function loadAdmin() { try { users = (await api('/admin/users')).users; drawUsers(); } catch (e) { toast(e.message, true); } }

const FLAG_LABEL = { 'bonus-farming': 'Re-claiming welcome credits', 'multi-account': 'Shared device/network', 'code-bruteforce': 'Wrong unlock codes', 'ban-evasion': 'Banned identity retried', 'scan-abandoned': 'Scans never checked back in', 'rebrand-attempt': 'Wrong app identity', 'old-version': 'Outdated app', 'tamper': 'Unrecognized app build' };
async function loadFlags() {
  try {
    const { flags } = await api('/admin/flags');
    $('#flags-empty').classList.toggle('hidden', !!flags.length);
    $('#flags').innerHTML = flags.map(f => `<tr${f.user ? ` data-id="${f.user.id}" class="rowlink"` : ''}><td class="muted">${when(f.at)}</td><td><b>${esc(FLAG_LABEL[f.type] || f.type)}</b></td><td>${f.user ? esc(f.user.name || f.user.email || f.user.id) : '—'}</td><td class="muted">${esc(f.note)}</td></tr>`).join('');
    $$('#flags tr.rowlink').forEach(tr => tr.onclick = () => { go('admin'); setTimeout(() => openUser(tr.dataset.id), 0); });
  } catch (e) { toast(e.message, true); }
}
function drawUsers() {
  const q = $('#user-q').value.trim().toLowerCase();
  const newest = users.map(u => u.appVersion).filter(Boolean).sort(verCmp).pop() || '';
  $('#users').innerHTML = users.filter(u => !q || (u.email || '').toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q)).map(u => `<tr data-id="${u.id}"><td><b>${esc(u.name || '—')}</b>${u.banned ? '<span class="badge-ban">Banned</span>' : ''}<br><small>${esc(u.email || (u.providers || []).join(', '))}${u.role === 'admin' ? ' · admin' : ''}</small></td><td>${u.unlimited ? '∞' : u.credits}</td><td>${u.scans}</td><td>${money(u.paid)}</td><td>${verCell(u, newest)}</td><td>${when(u.createdAt)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No accounts</td></tr>';
  $$('#users tr[data-id]').forEach(tr => tr.onclick = () => openUser(tr.dataset.id));
}
$('#user-q').oninput = drawUsers;
$('#hist-clear').onclick = async () => {
  if (!confirm('Clear ALL of your history? This permanently removes your scans, credit history and payment history. Your credits stay as they are.')) return;
  try {
    await api('/me/history/clear', { method: 'POST', body: {} });
    try { const l = S.user?.id ? await fg.histList(S.user.id) : []; for (const h of l) await fg.histDelete({ uid: S.user.id, id: h.id }); } catch {}
    toast('History cleared'); if (S.view === 'history') loadHistory(); loadBilling && loadBilling();
  } catch (e) { toast(e.message, true); }
};

// app versions like "3.0.10": compared number by number. An account on an older version than the newest one seen is shown in orange.
const verCmp = (x, y) => { const p = String(x).split('.').map(n => parseInt(n) || 0), q = String(y).split('.').map(n => parseInt(n) || 0); for (let i = 0; i < Math.max(p.length, q.length); i++) { const d = (p[i] || 0) - (q[i] || 0); if (d) return d; } return 0; };
const verCell = (u, newest) => u.appVersion ? `<span${newest && verCmp(u.appVersion, newest) < 0 ? ' style="color:#ffb454;font-weight:600"' : ''}>${esc(u.appVersion)}</span><br><small>${u.appSeen ? when(u.appSeen) : ''}</small>` : '<span class="muted">—</span>';
async function openUser(id) {
  try {
    const j = await api('/admin/users/' + id), u = j.user, p = $('#panel');
    p.innerHTML = `<button class="btn ghost sm" id="pn-x">Close</button><h3 style="margin-top:18px">${esc(u.name || u.email)}${u.banned ? '<span class="badge-ban">Banned</span>' : ''}</h3><p class="muted">${esc(u.email || (u.providers || []).join(', '))}<br>Joined ${when(u.createdAt)}<br>App version: ${u.appVersion ? esc(u.appVersion) + (u.appSeen ? ' (seen ' + when(u.appSeen) + ')' : '') : 'not seen yet'}</p>
      <div class="big">${u.unlimited ? '∞' : u.credits} <small>credits</small></div>
      <div class="row2"><input id="pn-n" type="number" placeholder="Credits (− removes)"><input id="pn-usd" type="number" step="0.01" placeholder="Paid $"></div><div class="row2"><input id="pn-note" placeholder="Note" style="flex:1"><button class="btn sm" id="pn-add">Apply</button></div>
      <h3 class="sec">Access</h3>
      ${u.role === 'admin' ? '<p class="muted">Admins can\'t be banned here.</p>' : u.banned
        ? '<div class="row2"><button class="btn sm" id="pn-unban">Unban this account</button><button class="btn bad ghost sm" id="pn-unban-net">Unban + lift network block</button></div><p class="fine">This account is signed out and blocked. "Unban" lets just this account sign in again; the device/network stays blocked until you lift it too.</p>'
        : '<div class="row2"><input id="pn-ban-why" placeholder="Reason (optional)" style="flex:1"><button class="btn bad sm" id="pn-ban">Ban</button></div><p class="fine">Signs them out now and blocks this email, their Google/Discord/X login, this computer and this network from ever signing in or making a new account again.</p>'}
      <h3 class="sec">History</h3><div class="row2"><button class="btn bad ghost sm" id="pn-clear">Clear this account's history</button></div><p class="fine">Permanently removes their scans, credit history and payment history. Their credit balance does not change.</p>
      ${u.role === 'admin' ? '' : '<h3 class="sec">Delete account</h3><div class="row2"><button class="btn bad sm" id="pn-del">Delete this account</button></div><p class="fine">Permanently removes the account, its sign-ins and scan history. Payment records stay anonymous. It does not block them from signing up again: use Ban for that.</p>'}
      <h3 class="sec">Ledger</h3><ul class="list">${j.ledger.map(l => `<li><span>${esc(l.type)}${l.note ? ' · ' + esc(l.note) : ''}<br><small>${when(l.at)}</small></span><b class="${l.credits > 0 ? 'pos' : 'neg'}">${l.credits > 0 ? '+' : ''}${l.credits}</b></li>`).join('') || '<li class="empty">Empty</li>'}</ul>
      <h3 class="sec">Scans</h3><ul class="list">${j.scans.map(s => `<li><span>${esc(s.title || s.url)}<br><small>${when(s.at)} · ${esc(s.status)}</small></span><b class="neg">${s.frames || ''}</b></li>`).join('') || '<li class="empty">None</li>'}</ul>`;
    p.classList.add('on'); $('#pn-x').onclick = () => p.classList.remove('on');
    $('#pn-add').onclick = async () => {
      try { await api(`/admin/users/${id}/credits`, { method: 'POST', body: { credits: +$('#pn-n').value, paidUsd: +$('#pn-usd').value || 0, note: $('#pn-note').value } }); toast('Updated'); await loadAdmin(); openUser(id); } catch (e) { toast(e.message, true); }
    };
    const $$id = sel => $(sel, p);
    $$id('#pn-clear').onclick = async () => {
      if (!confirm('Clear ALL history for this account? This permanently removes their scans, credit history and payment history. Their credits stay the same.')) return;
      try { const r = await api(`/admin/users/${id}/clear-history`, { method: 'POST', body: {} }); toast(`History cleared (${r.scans} scans, ${r.lines} lines)`); await loadAdmin(); openUser(id); } catch (e) { toast(e.message, true); }
    };
    if ($$id('#pn-del')) $$id('#pn-del').onclick = async () => {
      const who = u.email || u.name || 'this account';
      if (prompt(`Permanently delete ${who}? This cannot be undone.\n\nType DELETE to confirm.`) !== 'DELETE') return;
      try { await api(`/admin/users/${id}/delete`, { method: 'POST', body: { confirm: 'DELETE' } }); toast('Account deleted'); p.classList.remove('on'); await loadAdmin(); } catch (e) { toast(e.message, true); }
    };
    if ($$id('#pn-ban')) $$id('#pn-ban').onclick = async () => {
      if (!confirm('Ban this account? They will be signed out, and this email, social login, computer and network will be blocked from signing in or making a new account.')) return;
      try { await api(`/admin/users/${id}/ban`, { method: 'POST', body: { reason: $$id('#pn-ban-why').value } }); toast('Account banned'); await loadAdmin(); openUser(id); } catch (e) { toast(e.message, true); }
    };
    if ($$id('#pn-unban')) $$id('#pn-unban').onclick = async () => { try { await api(`/admin/users/${id}/unban`, { method: 'POST', body: {} }); toast('Account unbanned'); await loadAdmin(); openUser(id); } catch (e) { toast(e.message, true); } };
    if ($$id('#pn-unban-net')) $$id('#pn-unban-net').onclick = async () => {
      if (!confirm('Also lift the device/network block? Anyone who shares that email, login, computer or network will be able to sign up again.')) return;
      try { await api(`/admin/users/${id}/unban`, { method: 'POST', body: { network: true } }); toast('Account and network unbanned'); await loadAdmin(); openUser(id); } catch (e) { toast(e.message, true); }
    };
  } catch (e) { toast(e.message, true); }
}

// ====================================================================================================================
// Scan options
// ====================================================================================================================
const OPT = { area: localStorage.getItem('daz.area') === 'full' ? 'full' : 'webcam', depth: 'thorough' };       // one depth only: thorough
const HINT = {
  webcam: 'Webcam: finds the facecam and reads only that, so gameplay is ignored. Use for desktop streams.',
  full: 'Full frame: reads the whole picture and every face in it. Use for IRL streams and camera-only videos.',
};
function bindSeg(sel, key) {
  const el = $(sel), paint = () => $$('button', el).forEach(b => { b.classList.toggle('on', b.dataset.v === OPT[key]); b.setAttribute('aria-pressed', b.dataset.v === OPT[key]); });
  $$('button', el).forEach(b => b.onclick = () => { OPT[key] = b.dataset.v; localStorage.setItem('daz.' + key, OPT[key]); paint(); $('#opt-hint').textContent = HINT[b.dataset.v]; });
  paint();
}
bindSeg('#seg-area', 'area'); $('#opt-hint').textContent = HINT[OPT.area];

// sweep = fast pass over the WHOLE video. zoom = denser pass around the best moments of the chosen people. polish = ultra-dense pass right
// at the very best ones, to land on the exact peak of a smile. verify = the finalists are re-cut from the best quality stream and re-judged.
const PLAN = {
  // target = how many moments get sampled across the whole video (each is a tiny download, so scan time follows this number, not the video length).
  // zoomBudget / polishBudget = how many extra frames the two refinement passes may look at. They are spent on EVERY sighting of the chosen
  // person (best first), not on a fixed top-N, so no good moment is left behind. top = safety cap on how many verified frames are kept.
  // zoomBudget/polishBudget trimmed ~20% from 4500/2800: both passes already spend their budget best-sighting-first, so the
  // cut comes out of the long tail of lower-priority moments, not the ones most likely to hold the best frame. polishStep
  // (how fine the final zoom-in is) is untouched, so a kept sighting still gets the exact same sub-second precision as before.
  thorough: { target: 600, minStep: 1, maxStep: 120, zoomBudget: 1000, polishBudget: 500, polishStep: .2, top: 900, bad: 48, camH: 1080, fullH: 720, fullW: 1280 },
};
const STEPS = 5;
const STALL_MS = 5 * 60e3;          // a scan with no progress at all for this long is cancelled and refunded

// ====================================================================================================================
// Scanning
// ====================================================================================================================
const ready = (fg.perfGet ? fg.perfGet() : Promise.resolve({ light: false })).then(pf => A.init(!pf.light)).catch(e => { console.error(e); toast('Face model missing. Run: npm run setup', true); throw e; });
ready.then(r => { if (!r.people) toast('People model missing: run npm run setup. Until then everyone in a video counts as one person.', true); }).catch(() => { });
fg.onScan(ev => S.scan && ev.id === S.scan.id && S.scan.on?.(ev));
let hqHandler = null; fg.onHq(ev => hqHandler?.(ev));
$('#stop').onclick = () => { const sc = S.scan; if (!sc) return; if (sc.cancel) sc.cancel(); else { sc.cancelled = true; fg.cancel(sc.id); sc.pickResolve?.(null); } };
$('#url').addEventListener('keydown', e => e.key === 'Enter' && $('#go').click());
const setBusy = b => { fg.busy?.(b); window.fgEnergy = b ? 1 : 0; $('#go').classList.toggle('hidden', b); $('#stop').classList.toggle('hidden', !b); ['#url', '#t-from', '#t-to'].forEach(s => $(s).disabled = b); $$('#opts button').forEach(x => x.disabled = b); };
const phase = (txt, pct) => { if (S.scan?.dead) return; if (S.scan && (txt !== S.scan.lastTxt || pct !== S.scan.lastPct)) { S.scan.lastTxt = txt; S.scan.lastPct = pct; S.scan.beat = Date.now(); } $('#st-phase').textContent = txt; if (pct != null) { $('#st-bar').style.width = Math.round(pct * 100) + '%'; $('#st-pct').textContent = pct > 0 && pct < 1 ? Math.round(pct * 100) + '%' : pct >= 1 ? 'Done' : ''; } };
const setStep = n => $$('#steps li').forEach((li, i) => { li.classList.toggle('done', i < n); li.classList.toggle('now', i === n); });
const compose = (cam, b) => cam ? { x: cam.x + b.x * cam.w, y: cam.y + b.y * cam.h, w: b.w * cam.w, h: b.h * cam.h } : b;
$('#st-fix').onclick = async () => {
  const b = $('#st-fix'); b.disabled = true;
  const r = await fg.ytSignIn(); b.disabled = false;
  if (r && r.ok) { toast('Signed in to YouTube. Press Scan again.'); b.classList.add('hidden'); if (typeof loadYt === 'function') loadYt(); }
  else { go('account'); setTab('app'); $('#yt-card').scrollIntoView({ behavior: 'smooth' }); if (r && r.error) toast(r.error, true); }
};

// Runs one sampling pass (the main process cuts frames out of the video in parallel) while this window scores them as they arrive.
async function runStage(sc, tag, params, expected, label, p0, p1, scoreOpts) {
  const st = sc.stage = { tag, queue: [], sampled: false, done: 0 };
  const worker = (async () => {
    const buf = [];
    for (;;) {
      if (sc.cancelled) return;
      while (buf.length < 12 && st.queue.length) { const f = st.queue.shift(); buf.push({ f, p: A.load(fileURL(f.rel)).catch(() => null) }); }
      if (!buf.length) { if (st.sampled && !st.queue.length) return; await sleep(8); continue; }
      const { f, p } = buf.shift(), bmp = await p;
      st.done++; sc.analyzed++; sc.beat = Date.now();
      if (bmp) {
        let faces = []; try { faces = A.score(bmp, scoreOpts); } catch (e) { console.warn(e); }
        bmp.close?.();
        for (const x of faces) {
          if (!x.gate) sc.rej[x.why] = (sc.rej[x.why] || 0) + 1;
          if (x.gate || x.emb) sc.cands.push({ ...x, rel: f.rel, t: f.t, tag, fullBox: compose(sc.cam, x.box) });     // closed-eye frames are kept only to recognise people, never shown
        }
      }
      if (st.done % 6 === 0) phase(`${label} ${st.done.toLocaleString()} / ${Math.max(expected, st.done).toLocaleString()} frames · ${sc.cands.filter(c => c.gate).length} usable faces`, p0 + (p1 - p0) * Math.min(.99, st.done / Math.max(1, expected)));
      await yieldNow();
    }
  })();
  const r = params.times ? await fg.points({ id: sc.id, tag, ...params }) : await fg.sample({ id: sc.id, tag, ...params });
  st.sampled = true; await worker;
  return r;
}

// ---------- draw a box around the facecam (only when it could not be found automatically) ----------
function pickCamArea(sc, frames, guess) {
  return new Promise(resolve => {
    const dlg = $('#camdlg'), img = $('#cam-img'), box = $('#cam-box'), stage = $('#cam-stage');
    let i = Math.floor(frames.length / 2), r = guess ? { ...guess } : null, d = null;
    const done = v => { dlg.classList.add('hidden'); sc.pickResolve = null; resolve(v); };
    sc.pickResolve = () => done(null);
    const show = () => { img.src = fileURL(frames[i].rel); $('#cam-n').textContent = `Frame ${i + 1} of ${frames.length}`; };
    const paint = () => { box.classList.toggle('hidden', !r); if (r) box.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`; $('#cam-use').disabled = !r; };
    const rel = e => { const b = stage.getBoundingClientRect(); return { x: L.clamp((e.clientX - b.left) / b.width), y: L.clamp((e.clientY - b.top) / b.height) }; };
    stage.onpointerdown = e => { d = rel(e); stage.setPointerCapture(e.pointerId); };
    stage.onpointermove = e => { if (!d) return; const p = rel(e); r = { x: Math.min(d.x, p.x), y: Math.min(d.y, p.y), w: Math.abs(p.x - d.x), h: Math.abs(p.y - d.y) }; paint(); };
    stage.onpointerup = () => { d = null; if (r && (r.w < .04 || r.h < .04)) { r = null; paint(); } };
    $('#cam-next').onclick = () => { i = (i + 1) % frames.length; show(); };
    $('#cam-full').onclick = () => done('full');
    $('#cam-cancel').onclick = () => done(null);
    $('#cam-use').onclick = () => {   // pad the box so the streamer can move around inside it
      const w = Math.min(1, r.w * 1.5), h = Math.min(1, r.h * 1.5);
      done({ x: L.clamp(r.x + r.w / 2 - w / 2, 0, 1 - w), y: L.clamp(r.y + r.h / 2 - h / 2, 0, 1 - h), w, h });
    };
    show(); paint(); dlg.classList.remove('hidden');
  });
}

// ---------- who do you want? ----------
// Each person is shown with up to three different moments, so it is obvious they are the same guy. "Merge" and "Split" re-group instantly (no rescan).
async function thumbOf(f) {
  if (f.thumb) return f.thumb;
  try {
    const bmp = await A.load(fileURL(f.rel)), b = f.box, cw = Math.max(8, b.w * bmp.width), ch = Math.max(8, b.h * bmp.height);
    const c = document.createElement('canvas'); c.width = 200; c.height = 250;
    c.getContext('2d').drawImage(bmp, b.x * bmp.width, b.y * bmp.height, cw, ch, 0, 0, 200, 250); bmp.close?.();
    return f.thumb = c.toDataURL('image/jpeg', .85);
  } catch { return ''; }
}
function pickPeople(sc, first) {
  return new Promise(resolve => {
    const box = $('#people'), grid = $('#people-grid'); let people = first; const sel = new Set(people.map(p => p.pid));      // everyone ticked to start: untick whoever you do not want
    const finish = v => { $('#people').classList.add('hidden'); sc.pickResolve = null; resolve(v); };
    sc.pickResolve = () => finish(null);
    const paintSel = () => { $$('.pcard', grid).forEach(el => el.classList.toggle('on', sel.has(+el.dataset.pid))); $('#people-go').textContent = sel.size ? `Get frames (${sel.size})` : 'Choose someone'; $('#people-go').disabled = !sel.size; };
    async function render() {
      const shown = people;       // everyone that was found, not just the first few
      const thumbs = await Promise.all(shown.map(p => Promise.all(p.samples.map(thumbOf))));
      grid.innerHTML = shown.map((p, i) => `<button class="pcard" data-pid="${p.pid}" type="button"><span class="tick"><svg class="ic"><use href="#i-check"/></svg></span><span class="main">${thumbs[i][0] ? `<img src="${thumbs[i][0]}" alt="">` : ''}</span>${thumbs[i].length > 1 ? `<span class="more">${thumbs[i].slice(1).map(t => `<img src="${t}" alt="">`).join('')}</span>` : ''}<span class="meta"><span>Person ${i + 1}</span><small>${p.n.toLocaleString()} faces · ${Math.round(p.share * 100)}%</small></span></button>`).join('');
      $$('.pcard', grid).forEach(el => el.onclick = () => { const id = +el.dataset.pid; sel.has(id) ? sel.delete(id) : sel.add(id); paintSel(); });
      $('#people-sub').textContent = `${people.length} ${people.length === 1 ? 'person' : 'people'} found${people.hiddenFaces ? ` · ${people.hiddenFaces} stray detections ignored` : ''}. Tap a card to select or unselect that person — everyone starts selected.${people.length > 1 ? ' Pick more than one and each person gets their own tab in the results.' : ''}`;
      paintSel();
    }
    const regroup = async d => {
      sc.bias = L.clamp((sc.bias || 0) + d, -.3, .3);
      people = sc.people = L.cluster(sc.cands, { webcam: sc.webcam, bias: sc.bias });
      sel.clear(); people.forEach(p => sel.add(p.pid)); await render();
    };
    $('#people-merge').onclick = () => regroup(-.1); $('#people-split').onclick = () => regroup(.1);
    $('#people-all').onclick = () => { people.forEach(p => sel.add(p.pid)); paintSel(); }; $('#people-none').onclick = () => { sel.clear(); paintSel(); };
    $('#people-go').onclick = () => finish([...sel]);
    box.classList.remove('hidden'); render().then(() => box.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  });
}

// ---------- final check: every finalist is re-cut from the BEST quality video and judged again on the sharp picture ----------
const dedupe = list => { const out = []; for (const g of [...list].sort((a, b) => b.score - a.score)) if (out.every(o => o.pid !== g.pid || !L.isDuplicate(o, g))) out.push(g); return out; };
async function verifyAll(sc, pool, want, wantBad) {
  pool.forEach((f, i) => { f.key = 'k' + i; });
  const byKey = new Map(pool.map(f => [f.key, f])), ver = [], pend = [];
  let cutFail = 0, got = 0;
  const check = async (f, rel) => {
    let bmp = null, v = null;
    try { bmp = await A.load(fileURL(rel)); v = A.verify(bmp, f.fullBox.h); } catch (e) { console.warn(e); }
    bmp?.close?.();
    if (!v) { sc.rej.noface = (sc.rej.noface || 0) + 1; sc.vrej.noface = (sc.vrej.noface || 0) + 1; return; }
    const item = { ...f, hq: rel, face: rel, score: v.score, expr: v.expr, eye: v.eye, sharp: v.sharp, sig: v.sig, hash: v.hash, th: v.th };
    if (!v.gate) { sc.rej[v.why] = (sc.rej[v.why] || 0) + 1; sc.vrej[v.why] = (sc.vrej[v.why] || 0) + 1; item.bad = v.why; }     // kept, but ranked at the bottom
    ver.push(item);
  };
  // every finished cut is judged right away while the others are still being cut (no waiting between batches)
  hqHandler = ev => {
    if (ev.id !== sc.id) return; got++;
    const f = byKey.get(ev.key); if (f && ev.rel) pend.push(check(f, ev.rel)); else if (!ev.skipped) cutFail++;
    phase(`Checking candidates in full quality · ${got} / ${pool.length} · ${ver.length} verified`, .8 + .17 * Math.min(1, got / Math.max(1, pool.length)));
  };
  try {
    await fg.hq({ id: sc.id, deadline: Math.max(sc.deadline || 0, Date.now() + 45000), items: pool.map(f => ({ key: f.key, t: f.t, fullBox: f.fullBox, rel: f.rel, box: f.box })) });
    for (let w = 0; got < pool.length && !sc.cancelled && w < 200; w++) await sleep(25);      // the last events can arrive just after the call returns
    await Promise.all(pend);
  } finally { hqHandler = null; }
  sc.cutFail = cutFail;
  const uniq = dedupe(ver); sc.dups = ver.length - uniq.length;       // near-identical frames that were verified but dropped
  // best to worst: the good frames by score, then the weak ones, mildest first and eyes-closed last
  return L.rankFrames([...uniq.filter(f => !f.bad).slice(0, want), ...uniq.filter(f => f.bad).slice(0, wantBad)]);
}

// what the final check threw away, in words (shown when nothing passed, so a failed scan says why)
const WHY = { noface: 'no face found in the full-quality picture', eyes: 'eyes closed', away: 'head turned away', blur: 'blurry', small: 'face too small' };
const whyNone = sc => { const t = Object.entries(sc.vrej || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${n.toLocaleString()} ${WHY[k] || k}`); return t.length ? ` (${t.join(', ')})` : ''; };

// ---------- results ----------
const curRel = f => f.hq;                               // what is shown and saved: the lossless frame exactly as cut from the video (history: the saved copy)
const tierOf = f => f.bad ? { k: 'bad', t: L.BAD_LABEL[f.bad] || 'Weak' } : f.score >= 70 ? { k: 'top', t: 'Excellent' } : f.score >= 50 ? { k: 'good', t: 'Good' } : f.score >= 30 ? { k: 'ok', t: 'Okay' } : { k: 'weak', t: 'Weak' };
const extOf = f => (/\.(\w+)$/.exec(f.hq) || [, 'png'])[1];

// size slider: how big the frame cards are. The frames sit in their own scroll area, so any size works however many frames there are.
const SIZE_MIN = 160, SIZE_MAX = 230;      // 8 zoom stops: small enough to see a lot, big enough that nothing in a card gets cut off
const SIZE = { v: Math.min(SIZE_MAX, Math.max(SIZE_MIN, +localStorage.getItem('daz.size') || 190)) };
function applySize() { document.documentElement.style.setProperty('--card', SIZE.v + 'px'); $$('.size-in').forEach(i => { i.value = SIZE.v; }); }
$$('.size-in').forEach(i => i.oninput = () => { SIZE.v = +i.value; localStorage.setItem('daz.size', SIZE.v); applySize(); });
applySize();
let showWeak = localStorage.getItem('daz.weak') !== '0';

const cardsHTML = (picks, live) => picks.map((f, i) => { const t = tierOf(f);
  return `<article class="fcard${i === 0 && !f.bad ? ' first' : ''}${f.bad ? ' weak' : ''}" data-i="${i}" style="animation-delay:${Math.min(i, 14) * 35}ms"><div class="fimg"><img src="${fileURL(f.hq)}" alt="" loading="lazy" decoding="async"><span class="pill l">#${i + 1}</span><span class="pill r">${live ? 'live +' : ''}${fmtT(f.t)}</span><span class="tier ${t.k}">${esc(t.t)}</span></div>
    <div class="fmeta"><div class="fring ${f.bad ? 'bad' : ''}" style="--p:${f.score}">${f.score}</div><div class="fchips"><span>Expression <b>${f.expr}%</b></span><span>Sharpness <b>${f.sharp}%</b></span></div></div>
    <div class="facts"><button class="cp" data-a="copy" type="button" title="Copy the picture" aria-label="Copy the picture"><svg class="ic"><use href="#i-copy"/></svg></button><button class="dl" data-a="dl" data-rel="${esc(f.hq)}" type="button" title="Save the picture"><svg class="ic"><use href="#i-down"/></svg><span class="lbl">Download</span></button></div></article>`; }).join('');
function bindCards(root, picks) {
  $$('.fcard', root).forEach(el => {
    const f = picks[el.dataset.i];
    el.querySelector('[data-a=copy]').onclick = async e => { e.stopPropagation(); await fg.copy(curRel(f)); toast('Frame copied'); };
    el.querySelector('[data-a=dl]').onclick = e => { e.stopPropagation(); downloadOne(f, picks.indexOf(f)); };
    el.querySelector('.fimg').onclick = () => openLb(f);
  });
}
// the frames that are on screen: the weak ones can be hidden, and when more than one person was chosen, a tab
// narrows the view to just that person's frames ("all" shows everyone together, still best to worst overall)
const visible = picks => {
  let list = showWeak ? picks : picks.filter(f => !f.bad);
  const sc = S.scan, tab = sc?.activeTab;
  if (tab && tab !== 'all') list = list.filter(f => String(f.pid) === tab);
  return list;
};

// When two or more people were selected, split the results into "Person 1 / Person 2 / …" folders (tabs) plus an "All" tab,
// using the same numbering the people picker showed. One person selected = no tabs, same as before.
function drawPersonTabs(sc) {
  const el = $('#person-tabs');
  if (!sc.sel || sc.sel.length < 2 || !sc.people) { el.classList.add('hidden'); el.innerHTML = ''; sc.activeTab = 'all'; return; }
  if (!sc.activeTab) sc.activeTab = 'all';
  const labelOf = pid => { const i = sc.people.findIndex(p => p.pid === pid); return 'Person ' + (i >= 0 ? i + 1 : pid); };
  const counts = pid => sc.picks.filter(f => String(f.pid) === String(pid)).length;
  const tabs = [{ id: 'all', label: `All (${sc.picks.length})` }, ...sc.sel.map(pid => ({ id: String(pid), label: `${labelOf(pid)} (${counts(pid)})` }))];
  el.innerHTML = tabs.map(t => `<button type="button" class="ptab${sc.activeTab === t.id ? ' on' : ''}" data-id="${esc(t.id)}">${esc(t.label)}</button>`).join('');
  el.classList.remove('hidden');
  $$('.ptab', el).forEach(b => b.onclick = () => { sc.activeTab = b.dataset.id; $$('.ptab', el).forEach(x => x.classList.toggle('on', x === b)); drawGrid(); });
}

function draw(picks) {
  $('#results-head').classList.remove('hidden'); $('#save-all').classList.remove('hidden');
  const sc = S.scan, r = sc.rej || {}, nGood = picks.filter(f => !f.bad).length, nBad = picks.length - nGood, bits = [`${sc.analyzed.toLocaleString()} frames checked`];
  sc.picks = picks;
  $('#rh-title').textContent = `Frames, best to worst (${picks.length})`;
  if (nBad) bits.push(`${nGood.toLocaleString()} good · ${nBad.toLocaleString()} weak at the bottom`);
  if (sc.dups) bits.push(`${sc.dups.toLocaleString()} duplicates removed`);
  $('#rh-sub').textContent = bits.join(' · ');
  const q = $('#rh-hd'); q.classList.toggle('hidden', !sc.quality); q.textContent = sc.quality ? `Read at ${sc.quality}` : '';
  $('#weak-row').classList.toggle('hidden', !nBad); $('#weak-chk').checked = showWeak;
  drawPersonTabs(sc);
  drawGrid();
  drawTimeline(picks.filter(f => !f.bad));
  $('#save-all').onclick = () => downloadAll(visible(sc.picks));
  paintDl();
}
function drawGrid() {
  const sc = S.scan; if (!sc?.picks) return;
  const list = visible(sc.picks);
  // weak frames are always at the end of the ranking, so hiding them never changes the numbers of the others
  $('#grid').innerHTML = cardsHTML(list, sc.live);
  bindCards($('#grid'), list);
  $('#gridwrap').scrollTop = 0;
  if (!sc.fell) { sc.fell = true; waterfall($('#grid')); } else $('#grid').classList.remove('fall');
}
// Cards drop in as a diagonal wave. Only the first few rows (what is on screen) are staggered, so it stays quick however many frames there are.
function waterfall(grid) {
  const cards = [...grid.children]; if (!cards.length) return;
  const cols = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  cards.forEach((c, i) => { const r = Math.floor(i / cols), k = i % cols; c.style.animationDelay = (r < 5 ? (r + k) * 45 : 0) + 'ms'; });
  grid.classList.remove('fall'); void grid.offsetWidth; grid.classList.add('fall');
}
$('#weak-chk').onchange = e => { showWeak = e.target.checked; localStorage.setItem('daz.weak', showWeak ? '1' : '0'); const sc = S.scan; if (sc?.picks) { drawGrid(); $('#save-all').onclick = () => downloadAll(visible(sc.picks)); } };

// ---------- download (saves the picture exactly as it is) ----------
const dlText = new Map();   // frame file -> label while busy
let allText = null;
const nameOf = (f, i) => `frame${i != null && i >= 0 ? '-' + (i + 1) : ''}-${fmtT(f.t).replace(/:/g, '-')}.${extOf(f)}`;
function paintDl() {
  $$('button.dl').forEach(b => {
    const t = dlText.get(b.dataset.rel), lbl = b.querySelector('.lbl');
    b.classList.toggle('busy', t != null && t !== 'Saved'); lbl.textContent = t ?? 'Download';
  });
  $$('.saveall').forEach(all => { all.disabled = allText != null; all.querySelector('.lbl').textContent = allText ?? 'Download all'; });
}
const setDl = (rel, t) => { t == null ? dlText.delete(rel) : dlText.set(rel, t); paintDl(); };
async function downloadOne(f, i, tag) {
  if (dlText.has(f.hq) || allText != null) return;
  const nm = nameOf(f, i), to = await fg.pickSave(tag ? nm.replace(/(\.\w+)$/, '-' + tag + '$1') : nm); if (!to) return;
  setDl(f.hq, 'Saving…');
  const r = await fg.download({ rel: f.hq, to });
  if (r.error) { setDl(f.hq, null); return toast(r.error, true); }
  setDl(f.hq, 'Saved'); toast(f.hq.startsWith('__hist__/') ? 'Saved the frame' : 'Saved the full-quality frame'); setTimeout(() => setDl(f.hq, null), 1800);
}
async function downloadAll(picks) {
  if (allText != null) return;
  const dir = await fg.pickDir(); if (!dir) return;
  const sep = dir.includes('\\') ? '\\' : '/', n = picks.length; let last = null;
  allText = 'Saving…'; paintDl();
  for (let i = 0; i < n; i++) {
    const f = picks[i]; allText = `Saving ${i + 1}/${n}`; paintDl();
    const r = await fg.download({ rel: curRel(f), to: dir + sep + nameOf(f, i) });
    if (r.error) { allText = null; paintDl(); return toast(r.error, true); }
    last = dir + sep + nameOf(f, i);
  }
  allText = null; paintDl(); toast(`${n} frames saved`);
  if (last) fg.reveal(last);
}

// ====================================================================================================================
// History: the 5 most recent scans of this account (kept on this computer, see main.js)
// ====================================================================================================================
async function saveHistory(sc, picks, url) {
  try {
    if (!S.user?.id || !picks.length) return;
    await fg.histSave({ uid: S.user.id, id: sc.id, title: $('#st-title').textContent, channel: sc.info?.channel || '', url, live: sc.live, items: picks.map(f => ({ rel: f.hq, t: f.t, score: f.score, expr: f.expr, sharp: f.sharp, bad: f.bad || '' })) });
    if (S.view === 'history') loadHistory();
    if (!sc.live) fg.histAddFull({ uid: S.user.id, id: sc.id }).catch(() => { });      // in the background: the full pictures for History's "Full frame" button
  } catch (e) { console.warn('history', e); }
}
let hist = [], histOpen = null;
async function loadHistory() {
  try { hist = S.user?.id ? await fg.histList(S.user.id) : []; } catch { hist = []; }
  histOpen = null; $('#hist-open').classList.add('hidden'); $('#hist-list').classList.remove('hidden');
  $('#hist-list').innerHTML = hist.length ? hist.map((h, i) => { const good = h.frames.filter(f => !f.bad), best = good[0] || h.frames[0];
    return `<article class="hcard" data-i="${i}"><div class="himg"><img src="${fileURL(best.hq)}" alt="" loading="lazy"></div><div class="hbody"><b>${esc(h.title || 'Untitled')}</b><span class="muted">${esc(h.channel || '')}${h.channel ? ' · ' : ''}${when(h.at)}</span><span class="muted">${good.length} good frames${h.frames.length > good.length ? ' · ' + (h.frames.length - good.length) + ' weak' : ''} · best score ${best.score}</span>
      <div class="row2"><button class="btn sm" data-a="open" type="button">Open frames</button><button class="btn ghost sm" data-a="del" type="button" aria-label="Remove from history"><svg class="ic"><use href="#i-trash"/></svg></button></div></div></article>`; }).join('')
    : '<div class="card hempty"><svg class="ic"><use href="#i-clock"/></svg><b>No scans yet</b><span class="muted">Your 5 most recent scans show up here, with all their frames.</span></div>';
  $$('#hist-list .hcard').forEach(el => {
    const h = hist[el.dataset.i];
    el.querySelector('[data-a=open]').onclick = () => openHistory(h);
    el.querySelector('.himg').onclick = () => openHistory(h);
    el.querySelector('[data-a=del]').onclick = async () => { await fg.histDelete({ uid: S.user.id, id: h.id }); loadHistory(); };
  });
}
function openHistory(h) {
  histOpen = h; $('#hist-list').classList.add('hidden'); $('#hist-open').classList.remove('hidden');
  const good = h.frames.filter(f => !f.bad).length;
  $('#h-title').textContent = h.title || 'Untitled'; $('#h-sub').textContent = `${when(h.at)} · ${good} good frames, best to worst${h.frames.length > good ? ` · ${h.frames.length - good} weak at the bottom` : ''}. Saved copies of the frames (high-quality JPEG).`;
  $('#hgrid').innerHTML = cardsHTML(h.frames, h.live); bindCards($('#hgrid'), h.frames); $('#hwrap').scrollTop = 0;
  $('#h-save-all').onclick = () => downloadAll(h.frames); paintDl();
}
$('#h-back').onclick = loadHistory;

// where on the video the good moments are: bars = best score in that slice, pins = the picked frames
function drawTimeline(picks) {
  const sc = S.scan; if (!sc || !sc.dur) return;
  const N = 90, bins = new Array(N).fill(0), from = sc.from || 0, pos = t => Math.min(100, Math.max(0, (t - from) / sc.dur * 100));
  const mine = sc.cands.filter(c => sc.sel.includes(c.pid) && c.gate);
  for (const c of mine) { const k = Math.min(N - 1, Math.max(0, Math.floor((c.t - from) / sc.dur * N))); bins[k] = Math.max(bins[k], c.score); }
  const el = $('#tl'); el.classList.remove('hidden');
  el.innerHTML = `<header><b>Where the best moments are</b><span class="muted">${mine.length.toLocaleString()} usable faces</span></header>
    <div class="tl-track"><div class="tl-heat">${bins.map(v => `<i style="--h:${Math.max(6, v)}%"></i>`).join('')}</div>${picks.slice(0, 40).map((f, i) => `<button class="pin${i === 0 ? ' top' : ''}" data-i="${i}" style="left:${pos(f.t).toFixed(2)}%" title="#${i + 1} · ${fmtT(f.t)}"></button>`).join('')}</div>
    <div class="tl-lab"><span>${fmtT(from)}</span><span>${fmtT(from + sc.dur)}</span></div>`;
  $$('.pin', el).forEach(p => {
    const card = () => $(`.fcard[data-i="${p.dataset.i}"]`);
    p.onmouseenter = () => card()?.classList.add('hl'); p.onmouseleave = () => card()?.classList.remove('hl');
    p.onclick = () => card()?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

// ---------- start a scan ----------
$('#go').onclick = async () => {
  const url = $('#url').value.trim();
  if (/^\d{4,12}$/.test(url)) return redeem(url);
  if (!/^https?:\/\/([\w-]+\.)?(twitch\.tv|kick\.com|youtube\.com|youtu\.be)\//i.test(url)) return toast('Paste a Twitch, Kick or YouTube link', true);
  const rg = readRange(); if (rg.error) return toast(rg.error, true);
  const pr = S.probe && S.probe.url === url ? S.probe : null;
  if (pr && !pr.live && pr.duration) {
    if (rg.from != null && rg.from >= pr.duration) return toast(`That video is only ${fmtT(pr.duration)} long`, true);
    if (rg.to != null && rg.to - (rg.from || 0) < 2) return toast('Pick a range of at least a few seconds', true);
  }
  if (!S.user.unlimited && S.user.credits < COST) { toast('You need 10 credits for a scan', true); return go('credits'); }
  try { await ready; } catch { return; }

  let rec;
  try { rec = await api('/scan/start', { method: 'POST', body: { url } }); setUser({ ...S.user, credits: rec.credits }); }
  catch (e) { if (e.status === 402) go('credits'); return toast(e.message, true); }

  if (S.scan?.id && S.scan.id !== rec.id) fg.cleanup(S.scan.id);
  setBusy(true);
  $('#hero').classList.add('compact'); $('.bento').classList.add('gone'); $('#status').classList.remove('hidden');
  $('#grid').innerHTML = ''; $('#results-head').classList.add('hidden'); $('#tl').classList.add('hidden'); $('#people').classList.add('hidden'); $('#person-tabs').classList.add('hidden');
  $('#st-title').textContent = 'Reading the video…'; $('#st-sub').textContent = ''; $('#st-thumb').removeAttribute('src');
  phase('Connecting', .02); setStep(0); $('#st-fix').classList.add('hidden');

  const sc = S.scan = { id: rec.id, live: false, dur: 0, from: 0, cands: [], analyzed: 0, cam: null, sel: [], people: [], cancelled: false, finished: false, dead: false, beat: Date.now(), stage: null, rej: {}, vrej: {}, dups: 0, bias: 0, webcam: false, quality: '' };
  sc.on = ev => { if (ev.type === 'frames' && sc.stage && ev.tag === sc.stage.tag) { sc.stage.queue.push(...ev.frames); sc.beat = Date.now(); } };
  const stopTimers = () => { clearInterval(sc.wd); clearInterval(sc.hb); };
  sc.stop = stopTimers;
  // Every way a scan can end without frames (cancel, stall, error) comes through here and gives the 10 credits back.
  const fail = async (msg, code) => {
    if (sc.finished) return; sc.finished = true; stopTimers();
    setBusy(false); $('#people').classList.add('hidden'); $('#camdlg').classList.add('hidden'); phase(msg, 0); sc.dead = true; setStep(-1); toast(msg, true);
    if (code === 'AUTH') $('#st-fix').classList.remove('hidden');
    let j = null;
    for (let i = 0; i < 4 && !j; i++) {
      try { j = await api('/scan/finish', { method: 'POST', body: { id: sc.id, ok: false } }); }
      catch (e) { if (e.status === 401 || e.status === 404) break; await sleep(1500 * (i + 1)); }
    }
    if (j) setUser({ ...S.user, credits: j.credits });
    else { toast('Could not reach the server to refund right now. It will be refunded automatically.', true); refreshMe(); }
  };
  // Cancel: stop the work and refund straight away, without waiting for the running steps to unwind.
  sc.cancel = msg => { if (sc.finished) return; sc.cancelled = true; fg.cancel(sc.id); sc.pickResolve?.(null); return fail(msg || 'Scan cancelled. Credits refunded.'); };
  // Watchdog: no progress for STALL_MS (percentage, counters and incoming frames all frozen) = stuck, so stop it and refund.
  // It waits while you are choosing a person or drawing the facecam box, because that time is yours.
  sc.wd = setInterval(() => {
    if (sc.finished) return stopTimers();
    if (sc.pickResolve) { sc.beat = Date.now(); return; }
    if (Date.now() - sc.beat > STALL_MS) sc.cancel('The scan got stuck and was stopped after 5 minutes. Credits refunded.');
  }, 5000);
  // Heartbeat: lets the server refund the scan itself if the app is closed or crashes mid-scan.
  const ping = () => api('/scan/ping', { method: 'POST', body: { id: sc.id } }).catch(() => { });
  sc.hb = setInterval(ping, 30e3);
  try { await runScan(sc, url, rg, fail); }
  catch (e) { console.error(e); await fail(sc.cancelled ? 'Scan cancelled. Credits refunded.' : 'Scan failed: ' + cleanErr(e.message) + '. Credits refunded.'); }
};

async function runScan(sc, url, rg, fail) {
  const P0 = PLAN[OPT.depth], abort = () => sc.cancelled ? fail('Scan cancelled. Credits refunded.') : null;
  let area = OPT.area;

  // 1. open the link
  const info = await fg.open({ id: sc.id, url });
  if (info.error) return fail(info.error + (info.code === 'SETUP' ? '' : ' Credits refunded.'), info.code);
  if (sc.cancelled) return abort();
  const live = sc.live = info.live, full = info.duration || 0; sc.quality = info.quality || '';
  let from = 0, to = 0;
  if (live) { to = 60; }
  else {
    if (!full) return fail('Could not read the video length. Credits refunded.');
    from = Math.max(0, rg.from || 0); to = Math.min(full, rg.to ?? full);          // blank range = the WHOLE video
    if (from >= full) return fail('Start time is past the end of the video. Credits refunded.');
    if (to - from < 2) return fail('The end time has to be after the start time. Credits refunded.');
  }
  const span = to - from; sc.from = from; sc.dur = span;
  // Work scales with video length: the refinement passes and the full-quality check used to spend the same big budget on a 10 minute clip
  // as on a 6 hour VOD. Now a full hour (or more) gets the full budget and shorter videos get a proportional share, with a floor so even a
  // very short clip is still gone over closely. The sightings are still spent best-first, so the best moments are still found.
  // Time target for the whole scan: a quarter of the video length, never under 90 s and never over 8 min (30 min VOD ~ 7.5 min, 5 min clip ~ 1.5 min).
  // The first sweep is coarse (the zoom passes go back over every sighting at fine steps), the refinement budgets follow the length,
  // and the final full-quality check stops starting new cuts once the time is up (best candidates are always cut first).
  const budgetS = live ? 240 : L.clamp(span * 0.25, 90, 480);
  sc.t0 = Date.now(); sc.deadline = sc.t0 + budgetS * 1000;
  const marks = [['start', sc.t0]], mark = n => marks.push([n, Date.now()]);
  const P = { ...P0, zoomBudget: Math.round(L.clamp(span * 0.5, 250, P0.zoomBudget)), polishBudget: Math.round(L.clamp(span * 0.25, 150, P0.polishBudget)), poolMax: Math.round(L.clamp(span * 0.25, 120, 450)) };
  $('#st-title').textContent = info.title || 'Untitled';
  $('#st-sub').textContent = `${info.channel || ''} · ${live ? 'Live, capturing ' + fmtT(span) : (info.recording ? (info.partial ? 'Still live, newest part ' : 'Still live, recorded part ') : '') + fmtT(from) + ' → ' + fmtT(to)} · ${area === 'webcam' ? 'Webcam' : 'Full frame'} · Thorough${sc.quality ? ' · ' + sc.quality : ''}`;
  if (info.thumbnail) $('#st-thumb').src = info.thumbnail;

  // 2. webcam mode: find the facecam first (a face that sits in the same spot for most of the video), then only ever cut that area out.
  // If it can't be found on its own, you draw a box around it. Gameplay faces are never searched.
  if (area === 'webcam') {
    phase('Finding the facecam', .04); setStep(0);
    const ORDER = [.5, .17, .83, .33, .67, .08, .92, .25, .75, .42, .58, .04, .96, .13, .87, .38], n = live ? 4 : ORDER.length;
    const times = live ? Array.from({ length: n }, (_, i) => from + span * (i + .5) / n) : ORDER.map(q => from + Math.min(span - .5, span * q));
    const frames = []; let next = 0;
    const more = async () => {          // frames are fetched a few at a time, and only as many as it takes to be sure
      const b = times.slice(next, next + (live ? n : 4)); next += b.length;
      const g = await fg.grab({ id: sc.id, times: b, maxH: 1080 });
      for (const f of (g.frames || [])) frames.push(f);
    };
    const getFrame = async k => { while (frames.length <= k && next < times.length && !sc.cancelled) await more(); return frames[k] ? A.load(fileURL(frames[k].rel)).catch(() => null) : null; };
    await A.setMaxFaces(6);
    const found = await A.findCam(n, getFrame, (k, m) => phase(`Finding the facecam (${k}/${m})`, .04 + .02 * k / m));
    if (sc.cancelled) return abort();
    if (!frames.length) return fail('Could not read the video. Credits refunded.');
    if (found.ok) sc.cam = found.region;       // region null + full = the face fills the frame, nothing to crop
    else {
      phase('Draw a box around the facecam to continue', .06);
      const pick = await pickCamArea(sc, [...frames].sort((a, b) => a.t - b.t), found.region);
      if (!pick || sc.cancelled) return abort();
      if (pick === 'full') area = 'full'; else sc.cam = pick;
    }
  }
  sc.webcam = area === 'webcam';
  await A.setMaxFaces(sc.cam ? 2 : 10);
  const regionH = sc.cam ? sc.cam.h : 1;

  // 3. sweep the whole video
  const step = live ? 2 : L.sweepStep(span, P);
  const maxH = area === 'webcam' ? P.camH : P.fullH, width = sc.cam ? 900 : P.fullW;
  mark('setup'); setStep(1); phase('Scanning the whole video', .06);
  // VODs: jump straight to evenly spaced moments (downloads a few seconds at each, never the whole video).
  // Live: capture the next minute at the BEST quality (a live stream can't be re-read later).
  const n = Math.max(1, Math.ceil(span / step)), times = Array.from({ length: n }, (_, i) => from + Math.min(span - .5, (i + .5) * span / n));
  const expected = live ? Math.ceil(span / step) : n;
  const r = await runStage(sc, 's', live
    ? { ranges: [{ t0: from, t1: to }], step, key: false, maxH: 4320, width: sc.cam ? 0 : 1920, crop: sc.cam, best: true }
    : { times, maxH, width, crop: sc.cam }, expected, 'Scanning', .06, .5, { regionH });
  if (sc.cancelled || r.error === 'Cancelled') return abort();
  if (r.error) return fail(r.error);
  if (!sc.cands.length) return fail(r.coverage < .5 ? `Could not read the video (${cleanErr(r.err) || 'the stream refused the connection'}). Credits refunded.` : 'No clear face found. Credits refunded.');
  const coverage = r.coverage;
  if (coverage < .9) toast(`Only ${Math.round(coverage * 100)}% of the video could be read${r.err ? ' (' + cleanErr(r.err) + ')' : ''}. Results come from that part.`);

  // 4. who is in it? Skipped when it is clearly one person; otherwise you choose.
  mark('sweep'); setStep(2); phase('Sorting faces into people', .5); await yieldNow();
  const people = sc.people = L.cluster(sc.cands, { webcam: sc.webcam });
  if (!people.length || !sc.cands.some(c => c.gate)) return fail('No frame where they look at the camera with eyes open. Credits refunded.');
  let chosen = [people[0].pid];
  if (people.length > 1) { const pick = await pickPeople(sc, people); if (!pick || sc.cancelled) return abort(); chosen = pick; }
  sc.sel = chosen;
  const chosenPeople = sc.people.filter(p => chosen.includes(p.pid));
  $('#people').classList.add('hidden');
  if (!sc.cands.some(c => chosen.includes(c.pid) && c.gate)) return fail('No good frame of that person. Credits refunded.');

  // 5. look closer. Round 1 samples a window around EVERY sighting of the chosen people (best first, never re-reading time that was already read);
  // round 2 samples very densely around every good frame to land on the exact peak of the expression. Both read the best stream available.
  mark('people'); setStep(3);
  const zoomW = sc.cam ? 1000 : 1600;
  if (!live) {
    const zs = L.clamp(step / 8, .4, 1), covZ = [], covP = [];
    const zw = L.densify(sc.cands, chosen, covZ, { from, to, half: L.clamp(step * .6, 1.2, 10), step: zs, budget: P.zoomBudget });
    if (zw.ranges.length) {
      const before = sc.cands.length;
      phase('Looking closer at every moment they are on camera', .52);
      const z = await runStage(sc, 'z', { ranges: zw.ranges, step: zs, key: false, maxH: 1080, width: zoomW, crop: sc.cam, deadline: Math.max(sc.t0 + (sc.deadline - sc.t0) * .62, Date.now() + 20000) }, zw.samples, 'Looking closer', .52, .7, { regionH, emb: 'gate' });
      if (sc.cancelled || z.error === 'Cancelled') return abort();
      L.assign(sc.cands.slice(before), chosenPeople);
    }
    const pw = L.densify(sc.cands, chosen, covP, { from, to, half: .6, step: P.polishStep, budget: P.polishBudget, gatedOnly: true, minScore: L.TUNE.minScore });
    if (pw.ranges.length) {
      const before = sc.cands.length;
      phase('Polishing the good frames', .7);
      const m = await runStage(sc, 'm', { ranges: pw.ranges, step: P.polishStep, key: false, maxH: 1080, width: zoomW, crop: sc.cam, deadline: Math.max(sc.t0 + (sc.deadline - sc.t0) * .8, Date.now() + 15000) }, pw.samples, 'Polishing', .7, .8, { regionH, emb: 'gate' });
      if (sc.cancelled || m.error === 'Cancelled') return abort();
      L.assign(sc.cands.slice(before), chosenPeople);
    }
  }

  // 6. final check. The finalists are re-cut from the best quality the site offers and judged again on the SHARP picture.
  // Only frames that pass (eyes open, looking at the camera, sharp, big enough) and are not duplicates are ever shown.
  mark('refine'); setStep(4);
  // 1.6x -> 1.35x: this is just the safety margin of extra candidates verified beyond `top`, in case some fail the full-quality
  // re-check (closed eye, blur, duplicate). `top` itself (900) is unchanged, so the number of frames you end up with doesn't drop —
  // this only trims the spare pool behind it, which is the single most expensive step in a scan (one real network cut per candidate).
  const pool = L.pickBest(sc.cands, chosen, Math.min(P.poolMax, Math.ceil(P.top * 1.35)));        // every distinct good moment goes to the full-quality check
  if (!pool.length) return fail('No frame where they look at the camera with eyes open. Credits refunded.');
  const worst = L.pickWorst(sc.cands, chosen, Math.ceil(P.bad * 1.6));            // a few frames that fail a gate, to fill the bottom of the ranking
  const ok = await verifyAll(sc, [...pool, ...worst], P.top, P.bad);
  if (sc.cancelled) return abort();
  if (!ok.some(f => !f.bad)) return fail(sc.cutFail > (pool.length + worst.length) / 2 ? 'Could not read the video in full quality. Credits refunded.' : `No frame passed the quality checks${whyNone(sc)}. Credits refunded.`);
  sc.finished = true; sc.stop?.(); sc.info = info;
  draw(ok);
  const nGood = ok.filter(f => !f.bad).length;
  mark('final');
  const fmtS = ms => ms >= 60000 ? Math.floor(ms / 60000) + 'm' + String(Math.round(ms % 60000 / 1000)).padStart(2, '0') + 's' : Math.round(ms / 1000) + 's';
  const lap = marks.slice(1).map((m, i) => `${m[0]} ${fmtS(m[1] - marks[i][1])}`).join(' · '); console.log('scan timing:', lap);
  phase(`${nGood} verified frames from ${sc.analyzed.toLocaleString()} checked · ${fmtS(Date.now() - sc.t0)}${coverage < .9 ? ` · ${Math.round(coverage * 100)}% of the video read` : ''} (${lap})`, 1); setStep(STEPS); setBusy(false);
  try { const j = await api('/scan/finish', { method: 'POST', body: { id: sc.id, ok: true, title: $('#st-title').textContent, frames: ok.length } }); setUser({ ...S.user, credits: j.credits }); } catch { }
  saveHistory(sc, ok, url);
}

async function redeem(code) {
  try { const j = await api('/me/redeem', { method: 'POST', body: { code } }); setUser(j.user); $('#url').value = ''; toast('Unlimited scans unlocked'); }
  catch (e) { toast(e.message, true); }
}

// ====================================================================================================================
// YouTube access (Settings)
// ====================================================================================================================
const ytMsg = (t, cls = '') => { const m = $('#yt-msg'); m.textContent = t; m.className = 'yt-msg ' + (cls || 'muted'); };
const ytLabel = id => id === 'session' ? 'your DazFrames sign-in' : id === 'plain' ? 'no login needed' : id === 'alt' ? 'an alternate YouTube connection' : id === 'file' ? 'your cookies.txt' : id?.startsWith('br:') ? id.slice(3) + ' cookies' : id;
async function loadYt() {
  const y = await fg.ytGet();
  $('#yt-source').value = y.source;
  $('#yt-file-row').classList.toggle('hidden', y.source !== 'file');
  $('#yt-file').textContent = y.cookiesFile || 'No file chosen';
  $('#yt-signin').textContent = y.signedIn ? 'Sign in again' : 'Sign in to YouTube'; $('#yt-signout').classList.toggle('hidden', !y.signedIn);
  if (y.signedIn) ytMsg('Signed in. Press "Test YouTube" to check it.', 'ok');
  else if (y.worked && y.source === 'auto') ytMsg('Last worked with: ' + ytLabel(y.worked));
}
$('#yt-signin').onclick = async () => {
  const b = $('#yt-signin'); b.disabled = true; ytMsg('Sign in in the window that opened. It closes by itself when done.');
  const r = await fg.ytSignIn(); b.disabled = false;
  if (r.ok) { await loadYt(); ytMsg('Signed in. Press "Test YouTube" to check it.', 'ok'); } else ytMsg(r.error || 'Sign-in was not finished.', 'bad');
};
$('#yt-signout').onclick = async () => { await fg.ytSignOut(); await loadYt(); ytMsg('Signed out.'); };
$('#yt-source').onchange = async () => {
  const source = $('#yt-source').value;
  await fg.ytSet({ source }); $('#yt-file-row').classList.toggle('hidden', source !== 'file'); ytMsg('Saved. Press "Test YouTube" to check it.');
};
$('#yt-pick').onclick = async () => {
  const r = await fg.ytPickCookies(); if (!r) return;
  await fg.ytSet({ source: 'file', cookiesFile: r.path }); $('#yt-file').textContent = r.path;
  ytMsg(r.looksOk ? 'Cookies file saved. Press "Test YouTube".' : 'Saved, but that file does not look like a YouTube cookies.txt. Export it while on youtube.com.', r.looksOk ? 'muted' : 'bad');
};
$('#yt-test').onclick = async () => {
  const b = $('#yt-test'); b.disabled = true; ytMsg('Testing YouTube… this can take up to a minute the first time.');
  const r = await fg.ytTest(); b.disabled = false;
  if (r.ok) { ytMsg('YouTube works (' + ytLabel(r.via) + ').', 'ok'); loadYt().then(() => ytMsg('YouTube works (' + ytLabel(r.via) + ').', 'ok')); }
  else ytMsg(r.error, 'bad');
};
$('#yt-update').onclick = async () => {
  const b = $('#yt-update'); b.disabled = true; ytMsg('Updating the video reader…');
  const r = await fg.ytUpdate(); b.disabled = false;
  ytMsg(r.ok ? (r.msg || 'Up to date.') : 'Could not update automatically. Run "npm run setup -- --force" to re-download it. ' + (r.msg || ''), r.ok ? 'ok' : 'bad');
};

// ====================================================================================================================
// Lightbox, link chips, scan range
// ====================================================================================================================
let lbF = null;
// The viewer opens on the head crop (what the grid shows). "Full frame" cuts the whole picture at that moment, once, then toggles back and forth.
const lbSrc = () => lbF.mode === 'full' && lbF.full ? lbF.full : lbF.f.hq;
const canFull = f => !!f.fullHq || (!!S.scan?.id && !S.scan.live && S.scan.picks?.includes(f) && !f.hq.startsWith('__hist__/'));
function lbShow() {
  const f = lbF.f, full = lbF.mode === 'full' && lbF.full;
  $('#lb-img').src = fileURL(lbSrc());
  $('#lb-save').dataset.rel = lbSrc();
  $('#lb-info').textContent = `${f.bad ? (L.BAD_LABEL[f.bad] || 'Weak') + ' · ' : ''}Score ${f.score} · expression ${f.expr}% · sharpness ${f.sharp}% · ${fmtT(f.t)}${full ? ' · full frame' : ''}`;
  const b = $('#lb-full'); b.classList.toggle('hidden', !canFull(f)); b.disabled = !!lbF.busy;
  b.querySelector('.lbl').textContent = lbF.busy ? 'Cutting full frame…' : full ? 'Back to face' : 'Full frame';
  paintDl();
}
function openLb(f) { lbF = { f, mode: 'face', full: f.fullHq || null, busy: false }; lbShow(); $('#lb').classList.remove('hidden'); }
const closeLb = () => { $('#lb').classList.add('hidden'); lbF = null; };
$('#lb-close').onclick = closeLb; $('#lb').onclick = e => e.target.id === 'lb' && closeLb();
$('#lb-copy').onclick = async () => { await fg.copy(lbSrc()); toast(lbF.mode === 'full' ? 'Full frame copied' : 'Frame copied'); };
$('#lb-save').onclick = () => { const full = lbF.mode === 'full' && lbF.full; downloadOne(full ? { ...lbF.f, hq: lbF.full } : lbF.f, (S.scan?.picks || histOpen?.frames || []).indexOf(lbF.f), full ? 'full' : '');  };
$('#lb-full').onclick = async () => {
  const st = lbF; if (!st || st.busy) return;
  if (st.mode === 'full') { st.mode = 'face'; return lbShow(); }
  if (st.full) { st.mode = 'full'; return lbShow(); }
  st.busy = true; lbShow();
  let r; try { r = await fg.full({ id: S.scan.id, t: st.f.t }); } catch (e) { r = { error: e.message }; }
  st.busy = false;
  if (r?.rel) st.full = r.rel, st.mode = 'full'; else toast(r?.error || 'Could not get the full frame.', true);
  if (lbF === st) lbShow();       // the viewer may have been closed or moved to another frame while it was cutting
};
addEventListener('keydown', e => { if (e.key === 'Escape') { closeLb(); delClose(); $('#panel').classList.remove('on'); } });
$('#url').addEventListener('input', () => {
  const v = $('#url').value.toLowerCase();
  $$('.chips [data-p]').forEach(c => c.classList.toggle('on', (c.dataset.p === 'twitch' && v.includes('twitch.tv')) || (c.dataset.p === 'kick' && v.includes('kick.com')) || (c.dataset.p === 'youtube' && /youtube\.com|youtu\.be/.test(v))));
});
function readRange() {
  const from = parseT($('#t-from').value), to = parseT($('#t-to').value);
  if (Number.isNaN(from) || Number.isNaN(to)) return { error: 'Use a time like 1:23:45, 23:45 or 90 (seconds)' };
  if (from != null && to != null && to <= from) return { error: '"To" has to be after "From"' };
  return { from, to };
}
function rangeInfo() {
  const el = $('#range-info'), p = S.probe, rg = readRange();
  el.classList.toggle('err', !!rg.error); $('#range').style.opacity = p?.live ? .4 : '';
  if (rg.error) return el.textContent = rg.error;
  if (!p) return el.textContent = '';
  if (p.pending) return el.textContent = 'Reading video length…';
  if (p.error) return el.textContent = p.error;
  if (p.live) return el.textContent = 'Live stream: scans the next 60 seconds';
  if (!p.duration) return el.textContent = '';
  const a = rg.from || 0, b = Math.min(p.duration, rg.to ?? p.duration);
  if (a >= p.duration) return el.textContent = `That video is only ${fmtT(p.duration)} long`;
  el.textContent = p.recording
    ? (p.partial
      ? `Still live (${fmtT(p.elapsed)} so far): this link only lets DazFrames read the newest ${fmtT(p.duration)}, not the live feed · ${fmtT(a)} → ${fmtT(b)}`
      : `Still live: scans everything already recorded (${fmtT(p.duration)} so far), not the live feed · ${fmtT(a)} → ${fmtT(b)}`)
    : `Length ${fmtT(p.duration)} · scanning ${fmtT(a)} → ${fmtT(b)}${rg.from == null && rg.to == null ? ' (whole video)' : ''}`;
}
let probeT, probeSeq = 0;
$('#url').addEventListener('input', () => {
  clearTimeout(probeT);
  const url = $('#url').value.trim();
  if (!/^https?:\/\/([\w-]+\.)?(twitch\.tv|kick\.com|youtube\.com|youtu\.be)\//i.test(url)) { S.probe = null; return rangeInfo(); }
  probeT = setTimeout(async () => {
    const seq = ++probeSeq; S.probe = { url, pending: true }; rangeInfo();
    const r = await fg.probe(url);
    if (seq !== probeSeq) return;
    S.probe = r.error ? { url, error: r.error } : { url, duration: r.duration, live: r.live, recording: r.recording, partial: r.partial, elapsed: r.elapsed }; rangeInfo();
  }, 500);
});
$('#t-from').addEventListener('input', rangeInfo); $('#t-to').addEventListener('input', rangeInfo);

// ====================================================================================================================
// Performance (light mode)
// ====================================================================================================================
async function loadPerf() { const p = await fg.perfGet(); $('#perf-light').value = p.light ? '1' : '0'; }
$('#perf-light').onchange = async e => {
  const light = e.target.value === '1';
  if (S.scan && !S.scan.finished && !S.scan.cancelled) { toast('Wait for the scan to finish first', true); return loadPerf(); }
  if (confirm('DazFrames restarts to apply this. Continue?')) await fg.perfSet(light); else loadPerf();
};
// the animated background and glass blur are only drawn while the window is in front (a running game gets the whole GPU)
const idle = () => document.body.classList.toggle('idle', !document.hasFocus());
addEventListener('blur', idle); addEventListener('focus', idle); idle();

// ====================================================================================================================
// Boot
// ====================================================================================================================
if (!fg.isDev) $('#server-card')?.classList.add('hidden');       // customers of the installed app never need to see the server address
(async () => {
  try { S.device = await fg.device(); } catch { S.device = { id: '', fp: '' }; }
  fg.attest(S.api).then(r => { if (r && r.ok === false) toast('This copy of the app could not be verified by the server and may be out of date or modified.', true); }).catch(() => { });
  setMode('login'); loadProviders();
  if (S.token) { try { setUser((await api('/me')).user); return enter(); } catch (e) { if (e.message.startsWith("Can't reach")) toast(e.message, true); else if (e.status === 401 || e.banned) { localStorage.removeItem('daz.token'); if (e.banned) toast(e.message, true); } } }
  $('#auth').classList.remove('hidden');
})();

// ---- app updates: the installed app downloads new versions by itself; this shows the button when one is ready ----
function showUpdate(s) {
  const b = $('#upd'); if (!b || !s) return;
  const on = s.status === 'downloading' || s.status === 'ready';
  b.classList.toggle('hidden', !on); b.classList.toggle('busy', s.status === 'downloading');
  $('#upd-t').textContent = s.status === 'ready' ? `Restart to update to ${s.version}` : `Downloading update ${s.version || ''}…`;
  // the first time a new version is ready, ask on screen: update now, or later (the sidebar button stays, and it installs by itself when the app is closed)
  if (s.status === 'ready' && showUpdate.told !== s.version) {
    showUpdate.told = s.version;
    $('#upd-h').textContent = `DazFrames ${s.version || ''} is ready`.replace('  ', ' ');
    $('#upd-msg').textContent = 'A new update has been downloaded. Update now to restart into the new version, or update later and use the Restart to update button in the sidebar whenever you are ready.';
    $('#upddlg').classList.remove('hidden');
  }
}
async function installUpdate() {
  if (!$('#stop').classList.contains('hidden') && !confirm('A scan is running. Restarting now stops it. Restart anyway?')) return;
  await fg.updInstall();
}
if ($('#upd-check')) {
  $('#upd-ver').textContent = 'You have version ' + fg.version + (fg.isDev ? ' (running from source, so automatic updates are off)' : '') + '.';
  $('#upd-check').onclick = async () => {
    const b = $('#upd-check'), out = $('#upd-res'); b.disabled = true; out.textContent = 'Checking…';
    let r; try { r = await fg.updCheck(); } catch (e) { r = { status: 'error', error: e.message }; }
    b.disabled = false;
    out.textContent = r.status === 'available' ? `Version ${r.latest} found. It is downloading now; you will be asked to restart when it is ready.`
      : r.status === 'current' ? `You are up to date (you have ${r.current}, newest published is ${r.latest || r.current}).`
      : r.status === 'dev' ? 'This copy runs from source (npm start). Install DazFrames-Setup from the GitHub release to get updates.'
      : 'Could not check: ' + (r.error || 'unknown error');
  };
}
if (fg.updGet) {
  fg.updGet().then(showUpdate).catch(() => { }); fg.onUpdate(showUpdate);
  $('#upd').onclick = installUpdate;
  $('#upd-now').onclick = () => { $('#upddlg').classList.add('hidden'); installUpdate(); };
  $('#upd-later').onclick = () => { $('#upddlg').classList.add('hidden'); toast('OK. Press “Restart to update” in the sidebar whenever you are ready.'); };
}

$('#promo-code').onclick = async () => { try { await navigator.clipboard.writeText($('#promo-c').textContent); toast('Code copied'); } catch { toast($('#promo-c').textContent); } };
