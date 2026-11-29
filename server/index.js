// DazFrames account server: sign-in (email, Google, Discord, X), credits, one-time welcome credits, billing, admin tools.
// Zero dependencies (Node 18+). Run: node server/index.js     Make yourself admin once: node server/index.js make-admin you@email.com
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path');
// optional settings file next to this one: server/.env  (KEY=value per line). Real environment variables win over it.
try { for (const l of require('fs').readFileSync(require('path').join(__dirname, '.env'), 'utf8').split(/\r?\n/)) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(l); if (m && !l.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); } } catch { }
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const PORT = +env('PORT', 3000), COST = 10, PACK = 500, PRICE = 59;      // PACK / PRICE = the old one-time pack (only used when PAYMENT_LINK is set)
// Memberships. `credits` arrive EVERY month, whether the person pays monthly or once a year. Prices are in cents.
// Change a number here and the app picks it up (the Billing screen reads /me/plan). Existing members keep what they paid.
const PLANS = {
  c200: { credits: 200, month: 1900, year: 19900 },
  c500: { credits: 500, month: 4900, year: 49900 },
};
// Credit maker: the person picks any number of credits and pays once; they never expire. The more they take, the cheaper each credit:
// 13 cents each for a few, sliding down to 11 cents each from 2000 on (always above the best membership rate, ~9.8 cents, because these credits are bought once and kept).
// The price is always a round $10 step (rounded UP: $10, $110, $240, never $64 or $245) and is always worked out HERE, never taken from the app.
const CREDIT_MIN = 50, CREDIT_MAX = 5000, CREDIT_STEP = COST, CREDIT_BASE = 13, CREDIT_FLOOR = 11, CREDIT_FULL_AT = 2000, CREDIT_ROUND = 1000;   // CREDIT_ROUND: prices go up to the next $10 (1000 cents)
const creditPrice = c => Math.ceil(c * (CREDIT_BASE * CREDIT_FULL_AT - (CREDIT_BASE - CREDIT_FLOOR) * Math.min(c, CREDIT_FULL_AT)) / (CREDIT_FULL_AT * CREDIT_ROUND)) * CREDIT_ROUND;   // in cents, always a multiple of $10
const validCredits = c => Number.isInteger(c) && c >= CREDIT_MIN && c <= CREDIT_MAX && c % CREDIT_STEP === 0;
const FREEZE_MAX_DAYS = +env('FREEZE_MAX_DAYS', 90);          // longest a single freeze can last; the membership restarts by itself after that
const FREE = +env('FREE_CREDITS', 50);                       // welcome credits, given ONCE per person (see "welcome credits" below)
const IP_LIMIT = +env('FREE_PER_IP', 3);                     // at most this many welcome grants per network address per 30 days
const BONUS_OAUTH_ONLY = env('BONUS_OAUTH_ONLY', '') === '1'; // 1 = only Google / Discord / X sign-ups get welcome credits (hardest to farm)
const PUBLIC_URL = env('PUBLIC_URL', 'http://localhost:' + PORT).replace(/\/$/, '');
const SECRET = env('SERVER_SECRET', '');                     // salts the stored identity hashes. Set it once and never change it.
// No built-in fallback code any more: '199398' used to ship here as the default, which means it was sitting in the
// public source for anyone to read and redeem for free unlimited credits. Until you set your own private
// UNLIMITED_CODE in server/.env, the unlock feature is simply off (see the /me/redeem check below) rather than
// silently guarded by a code everyone can find.
const UNLIMITED_CODE = String(env('UNLIMITED_CODE', ''));
const APP_ID = env('APP_ID', 'dazframes-199398');             // the identity THIS deployment serves; a renamed/rebranded copy that reports a different id is refused below
const MIN_APP_VERSION = env('MIN_APP_VERSION', '');          // e.g. "2.5.0" — apps older than this are refused, so an old cracked/unpatched copy stops working once you raise this
const KNOWN_HASHES = new Set(String(env('KNOWN_APP_HASHES', '')).split(',').map(s => s.trim()).filter(Boolean));   // sha256 of the packaged app code for builds you put out yourself; set after your first real build (see docs)
const STRICT_INTEGRITY = env('STRICT_INTEGRITY', '') === '1'; // 1 = refuse scans from an app that fails the identity/version/hash check below, not just flag it
const DATA = env('DATA_FILE', path.join(__dirname, 'data.json'));
const TRUST_PROXY = env('TRUST_PROXY', '') === '1';          // 1 when running behind a proxy / host that sets x-forwarded-for

let db = { users: [], sessions: {}, scans: [], ledger: [], claims: {}, bans: {}, flags: [], salt: '' };
if (fs.existsSync(DATA)) db = { ...db, ...JSON.parse(fs.readFileSync(DATA, 'utf8')) };
if (!db.salt) db.salt = crypto.randomBytes(16).toString('hex');
let saveT = null;
const saveNow = () => { clearTimeout(saveT); saveT = null; fs.writeFileSync(DATA + '.tmp', JSON.stringify(db)); fs.renameSync(DATA + '.tmp', DATA); };
const save = () => { if (!saveT) saveT = setTimeout(saveNow, 150); };      // batched; flushed on exit
process.on('exit', () => { if (saveT) saveNow(); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));

// ---------- flags: anything that looks like account/credit abuse, surfaced in the admin sidebar, never blocks on its own ----------
const FLAG_KEEP = 3000;
function flag(type, note, ctx = {}) {
  db.flags.push({ id: rid(), type, note: String(note || '').slice(0, 200), userId: ctx.userId || '', ip: ctx.ip ? hid(ctx.ip) : '', at: Date.now() });
  if (db.flags.length > FLAG_KEEP) db.flags.splice(0, db.flags.length - FLAG_KEEP);
  save();
}
const rid = () => crypto.randomBytes(8).toString('hex');
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const hid = s => crypto.createHmac('sha256', SECRET + db.salt).update(String(s)).digest('hex').slice(0, 32);     // identity hash: raw emails / device ids are never stored in claims
const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };

// ---------- users ----------
const publicUser = u => ({
  id: u.id, email: u.email || '', name: u.name || '', role: u.role, credits: u.credits, unlimited: !!u.unlimited, createdAt: u.createdAt,
  providers: Object.keys(u.providers || {}), hasPassword: !!u.hash, welcomed: !!u.welcomed, banned: !!u.banned,
});
// u.credits is the whole balance. u.exp = { n, at } is the part of it that came from a membership and runs out at `at`.
// Scans use that part first, so the credits that expire are always spent before the ones that don't (packs, welcome credits, support).
function log(u, type, credits, extra = {}) {
  if (type === 'scan' && credits < 0 && u.exp) { u.exp.n -= Math.min(-credits, u.exp.n); if (u.exp.n <= 0) u.exp = null; }
  u.credits += credits;
  db.ledger.push({ id: rid(), userId: u.id, type, credits, at: Date.now(), ...extra });
  save();
}

// ---------- welcome credits: ONE time per person, even if the account is deleted and made again ----------
// When welcome credits are given, a one-way hash of everything that identifies the person is remembered in `claims`:
// the email (with Gmail dots and +tags removed), the Google / Discord / X account, the computer, and the network address.
// Deleting an account removes the user and their data but NOT these hashes, so signing up again with the same email, the same
// social account or on the same computer gets no second batch. The hashes can't be turned back into an email or a device.
const DISPOSABLE = new Set('mailinator.com guerrillamail.com guerrillamail.net sharklasers.com tempmail.com temp-mail.org 10minutemail.com yopmail.com trashmail.com getnada.com dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com moakt.com emailondeck.com mohmal.com tempr.email burnermail.io tmpmail.org mail.tm 1secmail.com discard.email spamgourmet.com mytemp.email'.split(' '));
function normEmail(e) {
  e = String(e || '').trim().toLowerCase();
  let [l, d] = e.split('@');
  if (!l || !d) return e;
  l = l.split('+')[0];
  if (d === 'googlemail.com') d = 'gmail.com';
  if (d === 'gmail.com') l = l.replace(/\./g, '');
  return l + '@' + d;
}
const clientIp = req => (TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress || '';
function claimKeys(u, ctx) {
  const k = [];
  if (u.email) k.push('e:' + hid(normEmail(u.email)));
  for (const [p, id] of Object.entries(u.providers || {})) k.push('p:' + p + ':' + hid(id));
  const d = ctx.device || {};
  if (d.id) k.push('d:' + hid(String(d.id).slice(0, 80)));
  if (d.fp) k.push('f:' + hid(String(d.fp).slice(0, 80)));
  return k;
}
// ---------- bans: once an account is banned, the SAME email, social account, computer or network cannot sign in or make a new account ----------
// `claimKeys` already turns everything that identifies a person into one-way hashes (see above). We reuse it for bans: every time someone
// registers, logs in or finishes a social sign-in, their current identity hashes (plus their network address) are remembered on the user
// record (`u.seen`, capped). Banning a user bans every hash ever seen on that account; signing up again or on a new account from the
// same email, social login, computer or network is then refused at the door, even though the OLD account and its data are untouched otherwise.
function seenKeys(u, ctx) { return [...claimKeys(u, ctx), 'i:' + hid(ctx.ip || 'none')]; }
function remember(u, ctx) {
  const keys = seenKeys(u, ctx);
  const others = new Set(db.users.filter(x => x.id !== u.id && (x.seen || []).some(k => keys.includes(k))).map(x => x.id));
  if (others.size >= 2) flag('multi-account', `${others.size + 1} accounts share a device or network (latest: ${u.email || u.id})`, { userId: u.id, ip: ctx.ip });
  u.seen = [...new Set([...(u.seen || []), ...keys])].slice(-40); save();
}
const isBanned = keys => keys.some(k => db.bans[k]);
function banUser(u) {
  u.banned = true;
  for (const k of (u.seen || [])) db.bans[k] = { at: Date.now() };
  for (const k of claimKeys(u, {})) db.bans[k] = { at: Date.now() };    // email / social id even if seen[] is empty (old accounts)
  for (const k of Object.keys(db.sessions)) if (db.sessions[k].uid === u.id) delete db.sessions[k];   // kick out any open session now
  save();
}
function unbanAccount(u) { u.banned = false; save(); }                 // lets THIS account sign in again; the hashes stay banned (see below)
function liftNetworkBan(u) { for (const k of (u.seen || [])) delete db.bans[k]; for (const k of claimKeys(u, {})) delete db.bans[k]; save(); }

function grantWelcome(u, ctx) {
  const keys = claimKeys(u, ctx), now = Date.now(), ipKey = 'i:' + hid(ctx.ip || 'none');
  const seen = keys.find(k => db.claims[k]);
  const ip = db.claims[ipKey], ipUsed = ip && now - ip.at < 30 * 864e5 ? ip.n : 0;
  let reason = '';
  if (!FREE) reason = 'off';
  else if (seen) reason = 'already-claimed';
  else if (ipUsed >= IP_LIMIT) reason = 'network-limit';
  else if (BONUS_OAUTH_ONLY && !Object.keys(u.providers || {}).length) reason = 'oauth-only';
  // remember this person from now on (also adds any NEW identifier of someone who is already known, e.g. a new email on the same computer)
  if (!reason || reason === 'already-claimed') for (const k of keys) if (!db.claims[k]) db.claims[k] = { at: now };
  if (!reason) {
    db.claims[ipKey] = { at: ipUsed ? ip.at : now, n: ipUsed + 1 };
    u.welcomed = true; log(u, 'bonus', FREE, { note: 'Welcome credits' });
  } else {
    db.ledger.push({ id: rid(), userId: u.id, type: 'bonus-denied', credits: 0, at: now, note: reason }); save();
    if (reason === 'already-claimed' || reason === 'network-limit') flag('bonus-farming', `New account tried to re-claim welcome credits (${reason})`, { userId: u.id, ip: ctx.ip });
  }
  return reason;
}

// ---------- sessions ----------
function newSession(u) {
  const t = crypto.randomBytes(32).toString('hex');
  const mine = Object.entries(db.sessions).filter(([, s]) => s.uid === u.id).sort((a, b) => a[1].at - b[1].at);
  while (mine.length >= 10) delete db.sessions[mine.shift()[0]];
  db.sessions[sha(t)] = { uid: u.id, exp: Date.now() + 30 * 864e5, at: Date.now() };
  save(); return { token: t, user: publicUser(u) };
}
const userFor = req => {
  const t = (req.headers.authorization || '').replace(/^Bearer /, ''), s = db.sessions[sha(t)];
  if (!s || s.exp < Date.now()) return null;
  return db.users.find(x => x.id === s.uid) || null;
};

// ---------- tiny router ----------
const routes = [];
const on = (method, pattern, ...fns) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fns });
const HttpErr = (code, msg) => Object.assign(new Error(msg), { code });
const needUser = (role) => req => { const u = userFor(req); if (!u) throw HttpErr(401, 'Please sign in again'); if (u.banned) throw HttpErr(403, 'This account has been banned.'); expireCredits(u); if (role && u.role !== role) throw HttpErr(403, 'Admins only'); req.user = u; };
const limits = {};
function limit(key, max, ms) {                       // simple sliding-window rate limit
  const now = Date.now(), a = (limits[key] = (limits[key] || []).filter(t => now - t < ms));
  if (a.length >= max) return false; a.push(now); return true;
}
setInterval(() => { const now = Date.now(); for (const k of Object.keys(limits)) if (!limits[k].some(t => now - t < 36e5)) delete limits[k]; for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now) delete db.sessions[k]; for (const [k, o] of oauth) if (now - o.at > 6e5) oauth.delete(k); }, 6e4).unref();

const readBody = (req, raw) => new Promise((res, rej) => {
  const chunks = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > 2e5) { rej(HttpErr(413, 'Too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { const b = Buffer.concat(chunks); if (raw) return res(b); try { res(b.length ? JSON.parse(b) : {}); } catch { rej(HttpErr(400, 'Bad request')); } });
  req.on('error', rej);
});
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const url = new URL(req.url, 'http://x'); req.query = url.searchParams;
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname); if (!m) continue;
      req.params = m.groups || {};
      if (req.url.startsWith('/billing/webhook')) req.raw = await readBody(req, true); else req.body = req.method === 'POST' ? await readBody(req) : {};
      let out;
      for (const f of r.fns) { out = await f(req, res); if (res.writableEnded) return; }
      return send(res, 200, out ?? {});
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!e.code || typeof e.code !== 'number') console.error(e);
    send(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'Something went wrong on the server' });
  }
});

// ---------- sign up / sign in with email ----------
const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
const deviceOf = b => ({ id: String(b?.device?.id || ''), fp: String(b?.device?.fp || '') });
function createUser(fields, ctx) {
  const u = { id: rid(), role: 'user', credits: 0, createdAt: Date.now(), providers: {}, ...fields };
  db.users.push(u);
  const reason = grantWelcome(u, ctx);
  save(); return { u, reason };
}

on('POST', '/auth/register', async req => {
  const ip = clientIp(req);
  if (!limit('reg:' + ip, +env('REG_PER_HOUR', 8), 36e5)) throw HttpErr(429, 'Too many sign-ups from this network. Try again later.');
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) throw HttpErr(400, 'Enter a valid email');
  if (DISPOSABLE.has(email.split('@')[1])) throw HttpErr(400, 'Use a permanent email address (temporary inboxes are not allowed)');
  if (pw.length < 8) throw HttpErr(400, 'Password needs at least 8 characters');
  if (pw.length > 200) throw HttpErr(400, 'Password is too long');
  if (db.users.some(u => u.email === email || (u.email && normEmail(u.email) === normEmail(email)))) throw HttpErr(400, 'That email already has an account');
  const ctx = { ip, device: deviceOf(req.body) };
  if (isBanned(seenKeys({ email }, ctx))) { flag('ban-evasion', `Banned identity tried to register again (${normEmail(email)})`, { ip }); throw HttpErr(403, 'This account cannot be created.'); }
  const salt = crypto.randomBytes(16).toString('hex');
  const { u, reason } = createUser({ email, name: cleanName(req.body.name) || email.split('@')[0].slice(0, 24), salt, hash: scrypt(pw, salt) }, ctx);
  remember(u, ctx);
  return { ...newSession(u), welcome: u.welcomed ? FREE : 0, welcomeDenied: u.welcomed ? '' : reason };
});
on('POST', '/auth/login', async req => {
  const email = String(req.body.email || '').trim().toLowerCase(), key = clientIp(req) + '|' + email;
  if (!limit('login:' + key, 5, 10 * 6e4)) throw HttpErr(429, 'Too many attempts. Try again in 10 minutes.');
  const u = db.users.find(x => x.email === email);
  const ok = u && u.hash && eq(scrypt(String(req.body.password || ''), u.salt), u.hash);
  if (!ok) throw HttpErr(401, u && !u.hash ? 'This account uses ' + Object.keys(u.providers || {}).join(' / ') + ' sign-in. Use that button instead.' : 'Wrong email or password');
  if (u.banned) throw HttpErr(403, 'This account has been banned.');
  limits['login:' + key] = [];
  remember(u, { ip: clientIp(req), device: deviceOf(req.body) });
  return newSession(u);
});
on('POST', '/auth/logout', (req) => { const t = (req.headers.authorization || '').replace(/^Bearer /, ''); delete db.sessions[sha(t)]; save(); return { ok: true }; });

// ---------- sign in with Google / Discord / X ----------
// Desktop-app flow: the app asks for a login link, opens it in the browser, and polls until the server has finished the exchange.
const EP = (k, d) => env(k, d);
const PROVIDERS = {
  google: {
    id: env('GOOGLE_CLIENT_ID', ''), secret: env('GOOGLE_CLIENT_SECRET', ''), scope: 'openid email profile',
    auth: EP('GOOGLE_AUTH_URL', 'https://accounts.google.com/o/oauth2/v2/auth'), token: EP('GOOGLE_TOKEN_URL', 'https://oauth2.googleapis.com/token'), me: EP('GOOGLE_ME_URL', 'https://openidconnect.googleapis.com/v1/userinfo'),
    extra: { prompt: 'select_account' },
    profile: j => ({ pid: j.sub, email: j.email_verified ? j.email : '', name: j.name || '' }),
  },
  discord: {
    id: env('DISCORD_CLIENT_ID', ''), secret: env('DISCORD_CLIENT_SECRET', ''), scope: 'identify email',
    auth: EP('DISCORD_AUTH_URL', 'https://discord.com/oauth2/authorize'), token: EP('DISCORD_TOKEN_URL', 'https://discord.com/api/oauth2/token'), me: EP('DISCORD_ME_URL', 'https://discord.com/api/users/@me'),
    extra: { prompt: 'consent' },
    profile: j => ({ pid: j.id, email: j.verified ? j.email : '', name: j.global_name || j.username || '' }),
  },
  twitter: {
    id: env('TWITTER_CLIENT_ID', ''), secret: env('TWITTER_CLIENT_SECRET', ''), scope: 'users.read tweet.read', pkce: true, basic: true,
    auth: EP('TWITTER_AUTH_URL', 'https://x.com/i/oauth2/authorize'), token: EP('TWITTER_TOKEN_URL', 'https://api.x.com/2/oauth2/token'), me: EP('TWITTER_ME_URL', 'https://api.x.com/2/users/me'),
    extra: {},
    profile: j => ({ pid: j.data && j.data.id, email: '', name: (j.data && (j.data.name || j.data.username)) || '' }),     // X does not share an email address
  },
};
const oauth = new Map();     // state -> { provider, verifier, poll, device, ip, at, status, result }
const b64u = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const redirectUri = p => `${PUBLIC_URL}/auth/oauth/callback/${p}`;

on('GET', '/auth/providers', () => ({ providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, !!(p.id && p.secret)])), freeCredits: FREE }));
on('POST', '/auth/oauth/start', async req => {
  const p = PROVIDERS[req.body.provider];
  if (!p) throw HttpErr(400, 'Unknown sign-in provider');
  if (!p.id || !p.secret) throw HttpErr(400, req.body.provider[0].toUpperCase() + req.body.provider.slice(1) + ' sign-in is not set up on the server yet.');
  if (!limit('oa:' + clientIp(req), 30, 36e5)) throw HttpErr(429, 'Too many attempts. Try again later.');
  const state = crypto.randomBytes(24).toString('hex'), poll = crypto.randomBytes(24).toString('hex'), verifier = b64u(crypto.randomBytes(48));
  oauth.set(state, { provider: req.body.provider, verifier, poll, device: deviceOf(req.body), ip: clientIp(req), at: Date.now(), status: 'pending' });
  const q = new URLSearchParams({ client_id: p.id, redirect_uri: redirectUri(req.body.provider), response_type: 'code', scope: p.scope, state, ...p.extra });
  if (p.pkce) { q.set('code_challenge', b64u(crypto.createHash('sha256').update(verifier).digest())); q.set('code_challenge_method', 'S256'); }
  return { url: p.auth + '?' + q, state, poll };
});
const page = (title, msg, ok) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>DazFrames</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#060307;color:#fff;font:16px/1.5 system-ui,sans-serif"><div style="max-width:360px;text-align:center;padding:32px"><div style="width:56px;height:56px;margin:0 auto 20px;border-radius:16px;background:${ok ? '#e50914' : '#3a0a0e'};display:grid;place-items:center;font-size:28px">${ok ? '&#10003;' : '!'}</div><h1 style="font-size:24px;margin:0 0 8px">${title}</h1><p style="color:#ffffffa0;margin:0">${msg}</p></div>`;
on('GET', '/auth/oauth/callback/:provider', async (req, res) => {
  const st = oauth.get(req.query.get('state') || ''), p = PROVIDERS[req.params.provider];
  const fail = (m) => { if (st) { st.status = 'error'; st.result = { error: m }; } send(res, 200, page('Sign-in failed', m + ' You can close this window and try again in DazFrames.', false), 'text/html'); };
  if (!st || !p || st.provider !== req.params.provider || st.status !== 'pending') return send(res, 400, page('Sign-in expired', 'Go back to DazFrames and press the button again.', false), 'text/html');
  if (req.query.get('error') || !req.query.get('code')) return fail('The sign-in was cancelled.');
  try {
    const form = new URLSearchParams({ grant_type: 'authorization_code', code: req.query.get('code'), redirect_uri: redirectUri(st.provider), client_id: p.id });
    if (p.pkce) form.set('code_verifier', st.verifier); if (!p.basic) form.set('client_secret', p.secret);
    const tr = await fetch(p.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...(p.basic ? { authorization: 'Basic ' + Buffer.from(p.id + ':' + p.secret).toString('base64') } : {}) }, body: form });
    const tok = await tr.json(); if (!tok.access_token) throw new Error('token');
    const me = await (await fetch(p.me, { headers: { authorization: 'Bearer ' + tok.access_token, accept: 'application/json' } })).json();
    const prof = p.profile(me); if (!prof.pid) throw new Error('profile');
    const email = String(prof.email || '').toLowerCase();
    // find the account: same social id, else the same VERIFIED email (so Google and Discord with one email are one account), else make one
    let u = db.users.find(x => x.providers && x.providers[st.provider] === String(prof.pid));
    if (!u && email) u = db.users.find(x => x.email && normEmail(x.email) === normEmail(email));
    let welcome = 0;
    const octx = { ip: st.ip, device: st.device };
    if (u) {
      if (u.banned) throw new Error('banned');
      u.providers = { ...u.providers, [st.provider]: String(prof.pid) }; if (!u.name) u.name = cleanName(prof.name); save();
    } else {
      if (email && DISPOSABLE.has(email.split('@')[1])) throw new Error('disposable');
      if (isBanned(seenKeys({ email, providers: { [st.provider]: String(prof.pid) } }, octx))) throw new Error('banned');
      const c = createUser({ email, name: cleanName(prof.name) || 'Streamer', providers: { [st.provider]: String(prof.pid) } }, octx);
      u = c.u; welcome = u.welcomed ? FREE : 0;
    }
    remember(u, octx);
    st.status = 'done'; st.result = { ...newSession(u), welcome };
    send(res, 200, page('You’re signed in', 'Go back to DazFrames. You can close this window.', true), 'text/html');
  } catch (e) { fail(e.message === 'disposable' ? 'Use a permanent email address.' : e.message === 'banned' ? 'This account cannot sign in.' : 'Could not finish signing in.'); }
});
on('GET', '/auth/oauth/poll', req => {
  const key = req.query.get('state') || '', st = oauth.get(key);
  if (!st || !eq(st.poll, req.query.get('poll') || '')) throw HttpErr(404, 'Sign-in expired. Press the button again.');
  if (st.status === 'pending') {
    if (Date.now() - st.at > 6e5) { oauth.delete(key); throw HttpErr(410, 'Sign-in timed out. Press the button again.'); }
    return { pending: true };
  }
  oauth.delete(key);
  if (st.status === 'error') throw HttpErr(400, st.result.error);
  return st.result;
});

// ---------- account ----------
const auth = needUser();
on('GET', '/me', auth, req => ({ user: publicUser(req.user) }));
on('POST', '/me/name', auth, req => {
  const n = cleanName(req.body.name);
  if (n.length < 2) throw HttpErr(400, 'Name needs at least 2 characters');
  req.user.name = n; save(); return { user: publicUser(req.user) };
});
on('POST', '/me/delete', auth, async req => {
  const u = req.user;
  if (!limit('del:' + u.id, 5, 36e5)) throw HttpErr(429, 'Too many attempts. Try again later.');
  if (req.body.confirm !== 'DELETE') throw HttpErr(400, 'Type DELETE to confirm');
  if (u.hash && !eq(scrypt(String(req.body.password || ''), u.salt), u.hash)) throw HttpErr(401, 'Wrong password');
  // a membership must not keep billing a deleted account
  if (u.sub && u.sub.status !== 'canceled' && stripeKey()) { try { await stripe('DELETE', '/subscriptions/' + u.sub.id); } catch (e) { console.error('Could not cancel subscription of deleted account', u.sub.id, e.message); } }
  // removes the user, their sessions and scan history. Payment records stay (anonymous) for accounting. Welcome-credit claims stay on purpose.
  db.users = db.users.filter(x => x.id !== u.id);
  for (const [k, s] of Object.entries(db.sessions)) if (s.uid === u.id) delete db.sessions[k];
  db.scans = db.scans.filter(s => s.userId !== u.id);
  db.ledger = db.ledger.filter(l => l.userId !== u.id || l.amountUsd).map(l => l.userId === u.id ? { ...l, userId: 'deleted', note: undefined } : l);
  saveNow(); return { ok: true };
});
const codeFails = {};
on('POST', '/me/redeem', auth, req => {
  if (!UNLIMITED_CODE) throw HttpErr(400, 'Invalid code');
  const f = codeFails[req.user.id];
  if (f && f.n >= 8 && Date.now() - f.at < 30 * 60e3) throw HttpErr(429, 'Too many attempts. Try again later.');
  if (!eq(String(req.body.code || '').trim(), UNLIMITED_CODE)) {
    const n = (f && Date.now() - f.at < 30 * 60e3 ? f.n : 0) + 1;
    codeFails[req.user.id] = { n, at: Date.now() };
    if (n === 5) flag('code-bruteforce', `${n} wrong unlock codes in a row`, { userId: req.user.id });
    throw HttpErr(400, 'Invalid code');
  }
  delete codeFails[req.user.id];
  if (!req.user.unlimited) { req.user.unlimited = true; log(req.user, 'code', 0, { note: 'Unlimited credits' }); }
  return { user: publicUser(req.user) };
});
const LABEL = { purchase: 'Bought credits', admin: 'Added by support', scan: 'Scan', refund: 'Scan refunded', bonus: 'Welcome credits', code: 'Unlimited unlocked', membership: 'Membership credits', expire: 'Credits expired' };
on('GET', '/me/history', auth, req => ({
  items: db.ledger.filter(l => l.userId === req.user.id && l.type !== 'bonus-denied').map(l => ({ at: l.at, credits: l.credits, label: (LABEL[l.type] || l.type) + (l.note && !['scan', 'bonus'].includes(l.type) ? ' · ' + l.note : '') })).sort((a, b) => b.at - a.at).slice(0, 100),
}));


// Clear history: wipes ONE account's scans, credit history and payment history. The credit balance is not changed.
// Money lines with a Stripe reference are kept only as blank, anonymous stubs (no name, no amount, nothing shown anywhere): they stop a
// payment that Stripe sends a second time from adding its credits twice.
function clearHistory(u) {
  const scans = db.scans.filter(s => s.userId === u.id).length;
  db.scans = db.scans.filter(s => s.userId !== u.id);
  let lines = 0;
  db.ledger = db.ledger.flatMap(l => {
    if (l.userId !== u.id) return [l];
    lines++;
    return l.ref && (l.amountUsd || ['membership', 'purchase'].includes(l.type)) ? [{ id: l.id, userId: 'cleared', type: 'cleared', credits: 0, at: l.at, ref: l.ref }] : [];
  });
  saveNow(); return { scans, lines };
}

// ---------- billing ----------
const stripeKey = () => env('STRIPE_SECRET_KEY', '');
const STRIPE_API = () => env('STRIPE_API_URL', 'https://api.stripe.com/v1');   // only the tests change this
const stripe = async (method, p, form) => {
  const r = await fetch(STRIPE_API() + p, { method, headers: { authorization: 'Bearer ' + stripeKey(), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined });
  const j = await r.json(); if (!r.ok) throw HttpErr(502, (j.error && j.error.message) || 'Stripe error'); return j;
};

// ---- memberships ----
// u.sub = { id (Stripe subscription), plan, interval: 'month'|'year', status: 'active'|'frozen'|'past_due'|'canceled', periodEnd, cancelAtPeriodEnd,
//           grantsLeft + nextGrantAt (yearly only: the server hands out each month's credits), frozenAt, frozenUntil }
// Monthly: Stripe charges every month and each paid invoice adds that month's credits.
// Yearly:  Stripe charges once a year; the server adds the credits itself, once a month, for 12 months (see sweepMemberships).
// Membership credits last until the end of the period that was paid: the month on a monthly plan, the whole year on a yearly plan (see expireCredits).
// Credits bought as a pack, without a membership, never expire.
const addMonths = (t, n) => { const d = new Date(t); d.setUTCMonth(d.getUTCMonth() + n); return d.getTime(); };
// Festive offer shown in the app until PROMO_UNTIL. The discount itself is a coupon + promotion code you make in Stripe (same code, same end date);
// customers type the code in the "Add promotion code" box on the Stripe page. To stop showing it earlier set PROMO_CODE=off in .env.
const PROMO_CODE = String(env('PROMO_CODE', 'DAZWINTER')).toUpperCase(), PROMO_PERCENT = Number(env('PROMO_PERCENT', '20')) || 0, PROMO_UNTIL = Date.parse(env('PROMO_UNTIL', '2026-12-10T23:59:59+01:00')) || 0;
const EXPIRY_GRACE = 6 * 36e5;     // a few hours of slack so a renewal that lands a little late never finds the old credits already gone
// Membership credits last to the end of the paid month (monthly plan) or year (yearly plan), then expire. Pack, welcome and support credits never expire.
function expireCredits(u, now = Date.now(), force = false) {
  const e = u.exp; if (!e) return 0;
  if (!force && (e.at > now || (u.sub && u.sub.status === 'frozen'))) return 0;      // a frozen membership keeps its credits until it restarts
  const lose = Math.min(e.n, Math.max(0, u.credits)); u.exp = null;
  if (lose > 0 && !u.unlimited) { u.credits -= lose; db.ledger.push({ id: rid(), userId: u.id, type: 'expire', credits: -lose, at: now }); }
  save(); return lose;
}
// carry = true is for the monthly top-ups inside one paid year: what is left stays, all of it runs out together at the end of the year.
function grantMembershipCredits(u, credits, expiresAt, extra, carry = false) {
  if (!carry) expireCredits(u, Date.now(), true);      // what is left of the last paid period ends here, the new one starts fresh
  log(u, 'membership', credits, extra);
  u.exp = { n: (carry && u.exp ? u.exp.n : 0) + credits, at: expiresAt }; save();
}
const periodEndFor = (interval, now) => addMonths(now, interval === 'year' ? 12 : 1) + EXPIRY_GRACE;
const subPeriodEnd = o => ((o.current_period_end ?? (o.items && o.items.data && o.items.data[0] && o.items.data[0].current_period_end)) || 0) * 1000;
const planLabel = sub => `${PLANS[sub.plan].credits} credits / month · ${sub.interval === 'year' ? 'billed yearly' : 'billed monthly'}`;
const userOfSub = id => id && db.users.find(x => x.sub && x.sub.id === id);

function startMembership(u, subId, plan, interval, ref, paidCents, now = Date.now()) {
  const P = PLANS[plan]; if (!P) return;
  u.sub = { id: subId, plan, interval, status: 'active', periodEnd: 0, cancelAtPeriodEnd: false, grantsLeft: interval === 'year' ? 11 : 0, nextGrantAt: interval === 'year' ? addMonths(now, 1) : 0, yearEnd: interval === 'year' ? addMonths(now, 12) : 0 };
  grantMembershipCredits(u, P.credits, periodEndFor(interval, now), { amountUsd: paidCents / 100, ref, note: interval === 'year' ? 'Yearly plan, month 1 of 12' : 'Monthly plan' });
}
function renewMembership(u, ref, paidCents, now = Date.now()) {
  const m = u.sub, P = PLANS[m.plan];
  m.status = 'active'; m.grantsLeft = m.interval === 'year' ? 11 : 0; m.nextGrantAt = m.interval === 'year' ? addMonths(now, 1) : 0; m.yearEnd = m.interval === 'year' ? addMonths(now, 12) : 0;
  grantMembershipCredits(u, P.credits, periodEndFor(m.interval, now), { amountUsd: paidCents / 100, ref, note: m.interval === 'year' ? 'Yearly plan renewed, month 1 of 12' : 'Monthly renewal' });
}
// Keep our copy in step with Stripe (cancel from the Stripe portal, failed card, ...). A frozen membership stays frozen.
function applySub(u, o) {
  const m = u.sub; if (!m || m.id !== o.id) return;
  const end = subPeriodEnd(o); if (end) m.periodEnd = end;
  m.cancelAtPeriodEnd = !!o.cancel_at_period_end;
  if (o.status === 'canceled') { m.status = 'canceled'; m.frozenAt = m.frozenUntil = 0; }
  else if (m.status !== 'frozen') m.status = (o.status === 'past_due' || o.status === 'unpaid') ? 'past_due' : 'active';
  save();
}

const planInfo = u => {
  const spent = db.ledger.filter(l => l.userId === u.id && l.amountUsd).reduce((a, l) => a + l.amountUsd, 0), m = u.sub && u.sub.status !== 'canceled' ? u.sub : null;
  const label = u.unlimited ? 'Unlimited' : m ? planLabel(m) + (m.status === 'frozen' ? ' (frozen)' : '') : 'Pay as you go';
  return {
    plan: u.unlimited ? 'unlimited' : m ? m.plan : 'credits', label, credits: u.credits, pack: { credits: PACK, price: PRICE, scans: PACK / COST }, spent,
    canBuy: !!env('PAYMENT_LINK', ''), canSubscribe: !!stripeKey(), canManage: !!stripeKey(), hasBilling: !!(u.stripeCustomer || spent),
    plans: Object.entries(PLANS).map(([id, p]) => ({ id, credits: p.credits, scans: p.credits / COST, month: p.month / 100, year: p.year / 100, yearPerMonth: Math.round(p.year / 12) / 100 })),
    expiring: u.exp && u.exp.n > 0 && !u.unlimited ? { credits: Math.min(u.exp.n, u.credits), at: u.exp.at } : null,
    promo: PROMO_CODE !== 'OFF' && PROMO_PERCENT > 0 && PROMO_UNTIL > Date.now() ? { code: PROMO_CODE, percent: PROMO_PERCENT, until: PROMO_UNTIL } : null,
    freezeMaxDays: FREEZE_MAX_DAYS,
    creditMaker: { min: CREDIT_MIN, max: CREDIT_MAX, step: CREDIT_STEP, base: CREDIT_BASE, floor: CREDIT_FLOOR, fullAt: CREDIT_FULL_AT, round: CREDIT_ROUND, enabled: !!stripeKey() },
    membership: m && { plan: m.plan, interval: m.interval, status: m.status, creditsPerMonth: PLANS[m.plan].credits, price: PLANS[m.plan][m.interval] / 100, periodEnd: m.periodEnd || 0, cancelAtPeriodEnd: !!m.cancelAtPeriodEnd, frozenAt: m.frozenAt || 0, frozenUntil: m.frozenUntil || 0, nextGrantAt: m.interval === 'year' && m.grantsLeft > 0 ? m.nextGrantAt : 0 },
  };
};
on('GET', '/me/plan', auth, req => planInfo(req.user));
// The old one-time pack (a plain Stripe Payment Link). Still works if PAYMENT_LINK is set; the app no longer shows it.
on('GET', '/billing/checkout', auth, req => {
  const link = env('PAYMENT_LINK', '');
  if (!link) throw HttpErr(400, 'Payments are not set up yet. Ask support to add credits.');
  return { url: `${link}${link.includes('?') ? '&' : '?'}client_reference_id=${req.user.id}${req.user.email ? '&prefilled_email=' + encodeURIComponent(req.user.email) : ''}`, price: PRICE, credits: PACK };
});
// Start a membership: makes a Stripe Checkout page for the chosen plan and sends back its address.
on('POST', '/billing/subscribe', auth, async req => {
  if (!stripeKey()) throw HttpErr(400, 'Payments are not set up yet. Ask support to add credits.');
  const u = req.user, plan = String(req.body.plan || ''), interval = String(req.body.interval || '');
  if (!PLANS[plan] || !['month', 'year'].includes(interval)) throw HttpErr(400, 'Pick a plan and monthly or yearly billing');
  if (u.sub && u.sub.status !== 'canceled') throw HttpErr(400, 'You already have a membership. Use Manage plan to change or cancel it.');
  if (!limit('sub:' + u.id, 10, 36e5)) throw HttpErr(429, 'Too many attempts. Try again later.');
  const P = PLANS[plan], md = { uid: u.id, plan, interval };
  const priceId = env(`STRIPE_PRICE_${plan}_${interval}`.toUpperCase(), '');          // optional: use a price you made in Stripe instead of an inline one
  const form = {
    mode: 'subscription', client_reference_id: u.id, success_url: env('PORTAL_RETURN_URL', PUBLIC_URL), cancel_url: env('PORTAL_RETURN_URL', PUBLIC_URL),
    'line_items[0][quantity]': '1',
    ...(priceId ? { 'line_items[0][price]': priceId } : {
      'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(P[interval]), 'line_items[0][price_data][recurring][interval]': interval,
      'line_items[0][price_data][product_data][name]': `DazFrames ${P.credits} credits / month`,
      'line_items[0][price_data][product_data][description]': `${P.credits} credits a month (${P.credits / COST} scans). ${interval === 'year' ? 'Credits are added every month and last until the end of the year. Billed yearly.' : 'Credits last until the end of the month. Billed monthly.'}`,
    }),
    allow_promotion_codes: 'true', locale: 'en',
    ...Object.fromEntries(Object.entries(md).flatMap(([k, v]) => [[`metadata[${k}]`, v], [`subscription_data[metadata][${k}]`, v]])),
    ...(u.stripeCustomer ? { customer: u.stripeCustomer } : u.email ? { customer_email: u.email } : {}),
  };
  const s = await stripe('POST', '/checkout/sessions', form);
  return { url: s.url, plan, interval, price: P[interval] / 100, credits: P.credits };
});
// Credit maker: one payment for exactly the number of credits the person chose. Credits never expire.
on('POST', '/billing/credits', auth, async req => {
  if (!stripeKey()) throw HttpErr(400, 'Payments are not set up yet. Ask support to add credits.');
  const u = req.user, credits = Number(req.body.credits);
  if (!validCredits(credits)) throw HttpErr(400, `Choose between ${CREDIT_MIN} and ${CREDIT_MAX} credits, in steps of ${CREDIT_STEP}.`);
  if (!limit('credits:' + u.id, 10, 36e5)) throw HttpErr(429, 'Too many attempts. Try again later.');
  const cents = creditPrice(credits), md = { uid: u.id, kind: 'credits', credits: String(credits) };
  const form = {
    mode: 'payment', client_reference_id: u.id, success_url: env('PORTAL_RETURN_URL', PUBLIC_URL), cancel_url: env('PORTAL_RETURN_URL', PUBLIC_URL),
    'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(cents),
    'line_items[0][price_data][product_data][name]': `DazFrames ${credits} credits`, 'line_items[0][price_data][product_data][description]': `${credits / COST} scans. Credits never expire.`,
    'customer_creation': 'always', allow_promotion_codes: 'true', locale: 'en',
    ...Object.fromEntries(Object.entries(md).flatMap(([k, v]) => [[`metadata[${k}]`, v], [`payment_intent_data[metadata][${k}]`, v]])),
    ...(u.stripeCustomer ? { customer: u.stripeCustomer } : u.email ? { customer_email: u.email } : {}),
  };
  if (form.customer) delete form.customer_creation;
  const o = await stripe('POST', '/checkout/sessions', form);
  return { url: o.url, credits, price: cents / 100 };
});
// Freeze: "I'm going on holiday." Nothing is charged and no credits are added while frozen, the credits already in the balance stay usable,
// and the membership restarts by itself after the chosen number of days (or earlier, when the person presses Unfreeze).
//  monthly: Stripe stops collecting (pause_collection); on unfreeze the billing month restarts today, so no month is wasted.
//  yearly:  the renewal date is pushed back by the days frozen and the monthly credits pick up where they stopped.
on('POST', '/me/membership/freeze', auth, async req => {
  const u = req.user, m = u.sub;
  if (!m || m.status === 'canceled') throw HttpErr(400, 'You do not have a membership.');
  if (m.status === 'frozen') throw HttpErr(400, 'Your membership is already frozen.');
  if (m.status !== 'active') throw HttpErr(400, 'Your last payment did not go through. Update your card first (Payment methods), then you can freeze.');
  if (m.cancelAtPeriodEnd) throw HttpErr(400, 'Your membership is already set to end, so there is nothing to freeze.');
  if (!limit('freeze:' + u.id, 4, 864e5)) throw HttpErr(429, 'Too many attempts. Try again later.');
  const days = Math.trunc(+req.body.days || 30);
  if (days < 1 || days > FREEZE_MAX_DAYS) throw HttpErr(400, `Choose between 1 and ${FREEZE_MAX_DAYS} days.`);
  const now = Date.now(), prev = { ...m };
  if (m.interval === 'year') {
    const o = await stripe('GET', '/subscriptions/' + m.id), end = subPeriodEnd(o);
    if (!end || end <= now) throw HttpErr(400, 'Your yearly plan is about to renew. Try again in a moment.');
    m.periodEnd = end; m.status = 'frozen'; m.frozenAt = now; m.frozenUntil = now + days * 864e5; save();
    try { await stripe('POST', '/subscriptions/' + m.id, { trial_end: String(Math.ceil((end + days * 864e5) / 1000)), proration_behavior: 'none' }); }
    catch (e) { Object.assign(m, prev); save(); throw e; }
  } else {
    m.status = 'frozen'; m.frozenAt = now; m.frozenUntil = now + days * 864e5; save();
    try { await stripe('POST', '/subscriptions/' + m.id, { 'pause_collection[behavior]': 'void' }); }
    catch (e) { Object.assign(m, prev); save(); throw e; }
  }
  db.ledger.push({ id: rid(), userId: u.id, type: 'freeze', credits: 0, at: now, note: `Frozen for up to ${days} days` }); save();
  return { membership: planInfo(u).membership };
});
async function unfreezeMembership(u, now = Date.now()) {
  const m = u.sub; if (!m || m.status !== 'frozen') return false;
  const prev = { ...m }, away = Math.max(0, now - m.frozenAt);
  if (u.exp) u.exp.at += away;                                       // the credits waited for them while frozen
  m.status = 'active'; m.frozenAt = m.frozenUntil = 0;               // set first: the payment webhook of a restart can arrive before Stripe's reply does
  if (m.interval === 'year') { if (m.yearEnd) m.yearEnd += away; m.nextGrantAt = (m.nextGrantAt || now) + away; m.periodEnd = (m.periodEnd || now) + away; }
  save();
  try {
    if (m.interval === 'year') await stripe('POST', '/subscriptions/' + m.id, { trial_end: String(Math.ceil(m.periodEnd / 1000)), proration_behavior: 'none' });
    else await stripe('POST', '/subscriptions/' + m.id, { pause_collection: '', billing_cycle_anchor: 'now', proration_behavior: 'none' });   // charges the new month now
  } catch (e) { Object.assign(m, prev); save(); throw e; }
  db.ledger.push({ id: rid(), userId: u.id, type: 'unfreeze', credits: 0, at: now, note: 'Membership restarted' }); save();
  return true;
}
on('POST', '/me/membership/unfreeze', auth, async req => {
  const u = req.user;
  if (!u.sub || u.sub.status !== 'frozen') throw HttpErr(400, 'Your membership is not frozen.');
  await unfreezeMembership(u);
  return { membership: planInfo(u).membership };
});

// Yearly members: add each month's credits when it is due. Everyone: restart memberships whose freeze has run out. Hourly, and once at start-up.
async function sweepMemberships(now = Date.now()) {
  let n = 0;
  for (const u of db.users) {
    expireCredits(u, now);
    const m = u.sub; if (!m) continue;
    if (m.status === 'frozen' && m.frozenUntil && m.frozenUntil <= now) { try { if (await unfreezeMembership(u, now)) n++; } catch (e) { console.error('Auto-unfreeze failed for', u.id, e.message); } }
    if (m.interval === 'year' && m.status === 'active' && m.grantsLeft > 0) {
      const total = 12;
      while (m.grantsLeft > 0 && m.nextGrantAt && m.nextGrantAt <= now && (!m.yearEnd || m.nextGrantAt < m.yearEnd)) {
        const k = total - m.grantsLeft + 1;
        grantMembershipCredits(u, PLANS[m.plan].credits, Math.max((m.yearEnd || addMonths(now, 12)) + EXPIRY_GRACE, now + 864e5), { note: `Yearly plan, month ${k} of 12` }, true);
        m.grantsLeft--; m.nextGrantAt = addMonths(m.nextGrantAt, 1); n++;
      }
      save();
    }
  }
  return n;
}
setInterval(() => sweepMemberships().catch(e => console.error(e)), 36e5).unref();
if (require.main === module) setTimeout(() => sweepMemberships().catch(e => console.error(e)), 5e3).unref();

// Stripe's customer portal: the person updates or removes their card, sees receipts, cancels a plan. Needs STRIPE_SECRET_KEY and the portal switched on in Stripe.
on('GET', '/billing/portal', auth, async req => {
  if (!stripeKey()) throw HttpErr(400, 'Billing management is not set up yet. Ask support.');
  const u = req.user; let cid = u.stripeCustomer;
  if (!cid && u.email) { const f = await stripe('GET', '/customers?limit=1&email=' + encodeURIComponent(u.email)); cid = f.data[0] && f.data[0].id; if (cid) { u.stripeCustomer = cid; save(); } }
  if (!cid) throw HttpErr(404, 'No billing profile yet. It is created with your first purchase.');
  const s = await stripe('POST', '/billing_portal/sessions', { customer: cid, return_url: env('PORTAL_RETURN_URL', PUBLIC_URL) });
  return { url: s.url };
});
on('POST', '/billing/webhook', (req, res) => {
  const secret = env('STRIPE_WEBHOOK_SECRET', '');
  if (!secret) { res.writeHead(404); return res.end(); }
  const sig = Object.fromEntries(String(req.headers['stripe-signature'] || '').split(',').map(p => p.split('=')));
  const want = crypto.createHmac('sha256', secret).update(sig.t + '.' + req.raw).digest('hex');
  if (!sig.v1 || !sig.t || Math.abs(Date.now() / 1000 - +sig.t) > 300 || !eq(want, sig.v1)) { res.writeHead(400); return res.end(); }
  const ev = JSON.parse(req.raw), o = ev.data.object;
  if (ev.type === 'checkout.session.completed' || ev.type === 'checkout.session.async_payment_succeeded') {
    const u = db.users.find(x => x.id === o.client_reference_id);
    if (u && o.customer) u.stripeCustomer = o.customer;
    if (u && o.mode === 'subscription') {
      // first payment of a membership: the plan comes from the metadata WE put on the session (signed by Stripe), never from the app
      const plan = o.metadata && o.metadata.plan, interval = o.metadata && o.metadata.interval;
      if (PLANS[plan] && ['month', 'year'].includes(interval) && o.payment_status !== 'unpaid' && !db.ledger.some(l => l.ref === o.id)) {
        startMembership(u, o.subscription, plan, interval, o.id, o.amount_total || PLANS[plan][interval]);
      }
    } else if (u && o.metadata && o.metadata.kind === 'credits') {
      // credit maker: the amount comes from the metadata WE put on the checkout, and only once the money has really arrived
      const credits = Number(o.metadata.credits);
      if (validCredits(credits) && o.payment_status === 'paid' && !db.ledger.some(l => l.ref === o.id)) log(u, 'purchase', credits, { amountUsd: o.amount_total / 100, ref: o.id, note: 'Your own pack' });
    } else if (u && !db.ledger.some(l => l.ref === o.id)) log(u, 'purchase', PACK, { amountUsd: o.amount_total / 100, ref: o.id, note: 'Stripe' });
  } else if (ev.type === 'invoice.paid') {
    // every later payment (monthly renewal, yearly renewal, the restart after a freeze). The very first invoice is handled by the checkout event above.
    const u = userOfSub(o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription));
    if (u && u.sub.status !== 'canceled' && o.billing_reason !== 'subscription_create' && o.amount_paid > 0 && !db.ledger.some(l => l.ref === o.id)) renewMembership(u, o.id, o.amount_paid);
  } else if (ev.type === 'invoice.payment_failed') {
    const u = userOfSub(o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription));
    if (u && u.sub.status === 'active') { u.sub.status = 'past_due'; save(); }
  } else if (ev.type === 'customer.subscription.updated' || ev.type === 'customer.subscription.deleted') {
    applySub(userOfSub(o.id), ev.type === 'customer.subscription.deleted' ? { ...o, status: 'canceled' } : o);
  }
  send(res, 200, { received: true });
});

// ---------- scans ----------
on('POST', '/scan/start', auth, req => {
  const cost = req.user.unlimited ? 0 : COST;
  if (req.user.credits < cost) throw HttpErr(402, `A scan costs ${COST} credits`);
  const s = { id: rid(), userId: req.user.id, url: String(req.body.url || '').slice(0, 300), status: 'running', at: Date.now(), cost };
  db.scans.push(s); log(req.user, 'scan', -cost, { ref: s.id });
  return { id: s.id, credits: req.user.credits };
});
on('POST', '/scan/finish', auth, req => {
  const s = db.scans.find(x => x.id === req.body.id && x.userId === req.user.id);
  if (!s || s.status !== 'running') return { credits: req.user.credits };
  s.status = req.body.ok ? 'done' : 'failed'; s.title = String(req.body.title || '').slice(0, 200); s.frames = +req.body.frames || 0;
  if (!req.body.ok && s.cost) log(req.user, 'refund', s.cost, { ref: s.id }); else save();
  return { credits: req.user.credits };
});

// The app pings every 30 s while a scan runs. A scan that goes silent (app closed, crash, no network) is refunded here.
on('POST', '/scan/ping', auth, req => {
  const s = db.scans.find(x => x.id === req.body.id && x.userId === req.user.id);
  if (s && s.status === 'running') s.ping = Date.now();
  return { ok: true };
});
const SCAN_SILENT_MS = +env('SCAN_SILENT_MS', 10 * 60e3);
function sweepScans(now = Date.now()) {
  let n = 0;
  for (const s of db.scans) {
    if (s.status !== 'running' || now - (s.ping || s.at) < SCAN_SILENT_MS) continue;
    const u = db.users.find(x => x.id === s.userId);
    s.status = 'failed'; n++;
    if (u && s.cost) log(u, 'refund', s.cost, { ref: s.id, note: 'Scan stopped responding' });
  }
  if (n) {
    save();
    const since = now - 24 * 36e5;
    for (const u of db.users) {
      const dead = db.scans.filter(s => s.userId === u.id && s.status === 'failed' && s.at > since && !s.ping).length;
      if (dead >= 6) flag('scan-abandoned', `${dead} scans in 24h never pinged back (possible tampered app)`, { userId: u.id });
    }
  }
  return n;
}
setInterval(sweepScans, 60e3).unref();

// ---------- app identity / integrity ----------
// Called once by the app's main process at launch (not by the renderer, so it can't be skipped just by editing src/app.js).
// Three independent checks: is this build registered as a real DazFrames build (appId + a known code hash), and is it at
// least the minimum version. None of this can make a local app literally un-copyable — see docs/5-PROTECTING-YOUR-APP-GUIDE.md —
// but a renamed/re-signed/patched copy that doesn't match fails here and (in strict mode) gets no scan tickets from YOUR server.
const verLt = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };
on('POST', '/app/attest', req => {
  const appId = String(req.body.appId || ''), version = String(req.body.version || ''), hash = String(req.body.hash || ''), ip = clientIp(req);
  const problems = [];
  if (appId !== APP_ID) { problems.push('app-id'); flag('rebrand-attempt', `App reported id "${appId}", not "${APP_ID}"`, { ip }); }
  if (MIN_APP_VERSION && verLt(version, MIN_APP_VERSION)) { problems.push('old-version'); flag('old-version', `App version ${version || '?'} is below ${MIN_APP_VERSION}`, { ip }); }
  if (KNOWN_HASHES.size && !KNOWN_HASHES.has(hash)) { problems.push('code-hash'); flag('tamper', `App code hash is not one of your known builds (version ${version || '?'})`, { ip }); }
  const ok = !problems.length || !STRICT_INTEGRITY;
  return { ok, problems, strict: STRICT_INTEGRITY, minVersion: MIN_APP_VERSION || null };
});
// The app's main process checks this before every expensive step of a scan, so a client that skips calling /scan/start
// entirely (editing app.js to go straight to the local ffmpeg/face code) still gets refused by the real process.
on('GET', '/scan/:id/status', auth, req => {
  const s = db.scans.find(x => x.id === req.params.id && x.userId === req.user.id);
  if (!s) throw HttpErr(404, 'No such scan');
  return { status: s.status, ok: s.status === 'running' && (req.user.unlimited || req.user.credits >= 0) };
});

// ---------- admin ----------
const admin = needUser('admin');
const stats = u => ({ ...publicUser(u), scans: db.scans.filter(s => s.userId === u.id && s.status === 'done').length, paid: db.ledger.filter(l => l.userId === u.id && l.amountUsd).reduce((a, l) => a + l.amountUsd, 0) });
on('GET', '/admin/users', admin, () => ({ users: db.users.map(stats).sort((a, b) => b.createdAt - a.createdAt) }));
on('GET', '/admin/users/:id', admin, req => {
  const u = db.users.find(x => x.id === req.params.id); if (!u) throw HttpErr(404, 'User not found');
  return { user: stats(u), scans: db.scans.filter(s => s.userId === u.id).sort((a, b) => b.at - a.at).slice(0, 100), ledger: db.ledger.filter(l => l.userId === u.id).sort((a, b) => b.at - a.at).slice(0, 100) };
});
on('POST', '/admin/users/:id/credits', admin, req => {
  const u = db.users.find(x => x.id === req.params.id), n = Math.trunc(+req.body.credits);
  if (!u) throw HttpErr(404, 'User not found');
  if (!n) throw HttpErr(400, 'Enter a number of credits (negative removes)');
  const paid = +req.body.paidUsd || 0;
  log(u, 'admin', n, { amountUsd: paid || undefined, note: String(req.body.note || `by ${req.user.email || req.user.name}`).slice(0, 120) });
  return { user: stats(u) };
});
on('POST', '/admin/users/:id/clear-history', admin, req => {
  const u = db.users.find(x => x.id === req.params.id); if (!u) throw HttpErr(404, 'User not found');
  const r = clearHistory(u); console.log(`History cleared for ${u.id} by ${req.user.id}: ${r.scans} scans, ${r.lines} lines`);
  return { ok: true, ...r };
});
// an admin clearing their own history (same wipe, from the Billing screen)
on('POST', '/me/history/clear', admin, req => ({ ok: true, ...clearHistory(req.user) }));
// Ban: signs the account out now, and remembers every email / social login / computer / network ever seen on it, so none of
// them can sign in OR make a brand-new account afterwards. The account and its history are kept (nothing is deleted).
on('POST', '/admin/users/:id/ban', admin, req => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u) throw HttpErr(404, 'User not found');
  if (u.role === 'admin') throw HttpErr(400, "Can't ban an admin. Remove their admin role first (edit data.json) if you really mean to.");
  banUser(u);
  db.ledger.push({ id: rid(), userId: u.id, type: 'ban', credits: 0, at: Date.now(), note: String(req.body.reason || '').slice(0, 120) }); save();
  return { user: stats(u) };
});
// Unban: lets this ONE account sign in again. It does NOT by itself let new accounts from the same email / device / network
// through again — use "Unban (and lift network block)" for that, once you are sure it is safe to.
on('POST', '/admin/users/:id/unban', admin, req => {
  const u = db.users.find(x => x.id === req.params.id); if (!u) throw HttpErr(404, 'User not found');
  if (req.body.network) liftNetworkBan(u); else unbanAccount(u);
  return { user: stats(u) };
});
on('GET', '/admin/flags', admin, () => ({ flags: [...db.flags].sort((a, b) => b.at - a.at).slice(0, 300).map(f => ({ ...f, user: f.userId ? (db.users.find(x => x.id === f.userId) || {}) && { id: f.userId, name: (db.users.find(x => x.id === f.userId) || {}).name, email: (db.users.find(x => x.id === f.userId) || {}).email } : null })) }));
on('GET', '/health', () => ({ ok: true }));

if (process.argv[2] === 'make-admin') {
  const u = db.users.find(x => x.email === (process.argv[3] || '').toLowerCase());
  if (!u) { console.log('No such user. Register in the app first.'); process.exit(1); }
  u.role = 'admin'; saveNow(); console.log(u.email, 'is now admin'); process.exit(0);
}
if (process.argv[2] === 'ban' || process.argv[2] === 'unban') {
  const u = db.users.find(x => x.email === (process.argv[3] || '').toLowerCase());
  if (!u) { console.log('No such user.'); process.exit(1); }
  if (process.argv[2] === 'ban') { banUser(u); console.log(u.email, 'is now banned (account, and every email/device/network seen on it).'); }
  else { unbanAccount(u); console.log(u.email, 'can sign in again. (Run "unban-network <email>" too if you also want to lift the device/network block.)'); }
  saveNow(); process.exit(0);
}
if (process.argv[2] === 'unban-network') {
  const u = db.users.find(x => x.email === (process.argv[3] || '').toLowerCase());
  if (!u) { console.log('No such user.'); process.exit(1); }
  liftNetworkBan(u); saveNow(); console.log('Network block lifted for', u.email); process.exit(0);
}
if (require.main === module) {
  if (!SECRET) console.warn('! SERVER_SECRET is not set. Set it (any long random text) so identity hashes cannot be rebuilt from this file. Do not change it later.');
  if (!process.env.UNLIMITED_CODE) console.warn('! UNLIMITED_CODE is not set: the unlock-code box will reject every code until you set UNLIMITED_CODE=... in server/.env to something private.');
  server.listen(PORT, () => console.log('DazFrames server on http://localhost:' + PORT + ` (welcome credits: ${FREE})`));
}
module.exports = { server, sweepScans, sweepMemberships, db, creditPrice };   // `db` is exported only so tests can promote a user to admin in-process; it is never reachable over HTTP
