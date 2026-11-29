// Starts the real server + a fake Google/Discord/X, then walks through sign-up, welcome credits, deletion and farming attempts.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// ---- fake identity providers ----
const profiles = { google: { sub: 'g-1', email: 'Kid.One@gmail.com', email_verified: true, name: 'Kid One' }, discord: { id: 'd-9', username: 'kid9', global_name: 'Kid Nine', email: 'nine@example.com', verified: true } };
const idp = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), prov = u.pathname.split('/')[1], kind = u.pathname.split('/')[2];
  res.setHeader('content-type', 'application/json');
  if (kind === 'token') { let b = ''; req.on('data', c => b += c); req.on('end', () => { const f = new URLSearchParams(b); const ok = f.get('code') === 'good-' + prov; res.end(JSON.stringify(ok ? { access_token: 'tok-' + prov } : { error: 'bad' })); }); }
  else if (kind === 'me') res.end(JSON.stringify(req.headers.authorization === 'Bearer tok-' + prov ? profiles[prov] : {}));
  else res.end('{}');
});
await new Promise(r => idp.listen(0, r)); const IDP = 'http://127.0.0.1:' + idp.address().port;

// ---- fake Stripe: records every request and answers like the real thing, enough for memberships ----
const stripeLog = []; const subEnd = Math.floor(Date.now() / 1000) + 20 * 86400;
const fakeStripe = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const form = Object.fromEntries(new URLSearchParams(b)); stripeLog.push({ method: req.method, path: req.url, form });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/checkout/sessions') return res.end(JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.example/c/cs_1' }));
    if (req.url.startsWith('/subscriptions/') && req.method === 'GET') return res.end(JSON.stringify({ id: req.url.split('/')[2], status: 'active', items: { data: [{ current_period_end: subEnd }] } }));
    res.end('{}');
  });
});
await new Promise(r => fakeStripe.listen(0, r));

const dataFile = path.join(os.tmpdir(), 'daz-test-' + Date.now() + '.json');
Object.assign(process.env, {
  DATA_FILE: dataFile, FREE_CREDITS: '50', PUBLIC_URL: 'http://127.0.0.1:47831', FREE_PER_IP: '3', REG_PER_HOUR: '100', SERVER_SECRET: 'test', PORT: '0', SCAN_SILENT_MS: '700',
  TRUST_PROXY: '1', STRIPE_API_URL: 'http://127.0.0.1:' + fakeStripe.address().port, STRIPE_WEBHOOK_SECRET: 'whsec_test',
  GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', GOOGLE_AUTH_URL: IDP + '/google/auth', GOOGLE_TOKEN_URL: IDP + '/google/token', GOOGLE_ME_URL: IDP + '/google/me',
  DISCORD_CLIENT_ID: 'a', DISCORD_CLIENT_SECRET: 'b', DISCORD_AUTH_URL: IDP + '/discord/auth', DISCORD_TOKEN_URL: IDP + '/discord/token', DISCORD_ME_URL: IDP + '/discord/me',
});
const { server, sweepScans, sweepMemberships, db, creditPrice } = require('../server/index.js');
await new Promise(r => server.listen(47831, r));
const API = 'http://127.0.0.1:47831';

const call = async (p, { method = 'GET', body, token, ip } = {}) => {
  const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || ''; const j = ct.includes('json') ? await r.json() : await r.text(); return { status: r.status, ...(typeof j === 'object' ? j : { html: j }) };
};
const reg = (email, device, extra = {}) => call('/auth/register', { method: 'POST', body: { email, password: 'correct horse', device, ...extra } });
const dev = (id, fp = id + '-fp') => ({ id, fp });
let n = 0; const step = m => console.log('  ✓', m);

// 1. welcome credits on a fresh account
let a = await reg('first@example.com', dev('dev-A'));
assert.equal(a.status, 200); assert.equal(a.user.credits, 50); assert.equal(a.welcome, 50); step('new account gets 50 credits');

// 2. name change
let r = await call('/me/name', { method: 'POST', token: a.token, body: { name: '  Daz <b>Streams</b>  ' } });
assert.equal(r.user.name, 'Daz bStreams/b'); assert.equal((await call('/me/name', { method: 'POST', token: a.token, body: { name: 'x' } })).status, 400); step('change name (sanitised, validated)');

// 3. spend credits -> delete account -> sign up again: NO second 50
await call('/scan/start', { method: 'POST', token: a.token, body: { url: 'https://twitch.tv/videos/1' } });
assert.equal((await call('/me', { token: a.token })).user.credits, 40);
assert.equal((await call('/me/delete', { method: 'POST', token: a.token, body: { confirm: 'DELETE', password: 'wrong' } })).status, 401);
assert.equal((await call('/me/delete', { method: 'POST', token: a.token, body: { password: 'correct horse' } })).status, 400);
assert.equal((await call('/me/delete', { method: 'POST', token: a.token, body: { confirm: 'DELETE', password: 'correct horse' } })).status, 200);
assert.equal((await call('/me', { token: a.token })).status, 401, 'session is gone after deleting');
assert.equal((await call('/auth/login', { method: 'POST', body: { email: 'first@example.com', password: 'correct horse' } })).status, 401, 'cannot sign in to a deleted account');
let b = await reg('first@example.com', dev('dev-A'));
assert.equal(b.status, 200); assert.equal(b.user.credits, 0); assert.equal(b.welcomeDenied, 'already-claimed'); step('delete account, sign up again with same email: 0 credits');

// 4. dodges: gmail dots / +tags, new email on the same computer, new email + new fingerprint-only match
let g1 = await reg('Some.One+x@gmail.com', dev('dev-B')); assert.equal(g1.user.credits, 50);
await call('/me/delete', { method: 'POST', token: g1.token, body: { confirm: 'DELETE', password: 'correct horse' } });
let g2 = await reg('someone+2@googlemail.com', dev('dev-C')); assert.equal(g2.user.credits, 0, 'gmail alias of a claimed address'); step('gmail dots / +tags / googlemail alias: 0 credits');
let d1 = await reg('brand.new@example.com', dev('dev-A')); assert.equal(d1.user.credits, 0, 'same computer id'); step('brand-new email on the same computer: 0 credits');
let d2 = await reg('another.new@example.com', { id: 'fresh-id', fp: 'dev-A-fp' }); assert.equal(d2.user.credits, 0, 'same hardware fingerprint, reinstalled app'); step('reinstalled app (new id, same hardware fingerprint): 0 credits');
assert.equal((await reg('Some.One@gmail.com', dev('dev-Z'))).status, 400, 'alias of an existing account is rejected') ; step('alias of an existing account is rejected');
assert.equal((await reg('x@mailinator.com', dev('dev-Q'))).status, 400); step('disposable inboxes are rejected');

// 5. network limit: 3 welcome grants per IP (we already used 2: first@, someone+x)
let n1 = await reg('n1@example.com', dev('n-1')); assert.equal(n1.user.credits, 50);
let n2 = await reg('n2@example.com', dev('n-2')); assert.equal(n2.user.credits, 0); assert.equal(n2.welcomeDenied, 'network-limit'); step('network limit stops mass sign-ups from one place');

// 6. a legit person who was only blocked by the shared network is NOT permanently locked out
//    (their identifiers weren't burned), so on another network the same account type would still qualify. We just check they can sign in.
assert.equal((await call('/auth/login', { method: 'POST', body: { email: 'n2@example.com', password: 'correct horse' } })).status, 200); step('denied users can still use the app and buy credits');

// 7. OAuth (Google): start -> provider redirects -> callback -> poll
const providers = await call('/auth/providers'); assert.deepEqual(providers.providers, { google: true, discord: true }); step('server reports the two providers (Google and Discord only, no X)');
async function social(provider, device) {
  const s = await call('/auth/oauth/start', { method: 'POST', body: { provider, device } });
  assert.equal(s.status, 200); assert.ok(s.url.startsWith(IDP + '/' + provider + '/auth?'), s.url);
  const q = new URL(s.url).searchParams; assert.equal(q.get('redirect_uri'), API + '/auth/oauth/callback/' + provider);
  assert.equal((await call(`/auth/oauth/poll?state=${s.state}&poll=${s.poll}`)).pending, true);
  assert.equal((await call(`/auth/oauth/poll?state=${s.state}&poll=wrong`)).status, 404, 'poll needs the secret only the app has');
  const cb = await call(`/auth/oauth/callback/${provider}?code=good-${provider}&state=${s.state}`); assert.match(cb.html, /signed in/);
  const done = await call(`/auth/oauth/poll?state=${s.state}&poll=${s.poll}`); assert.equal(done.status, 200, JSON.stringify(done));
  assert.equal((await call(`/auth/oauth/poll?state=${s.state}&poll=${s.poll}`)).status, 404, 'a sign-in can only be collected once'); return done;
}
const gg = await social('google', dev('social-1')); assert.equal(gg.user.credits, 0, 'IP limit already used up in this test'); assert.deepEqual(gg.user.providers, ['google']); assert.equal(gg.user.name, 'Kid One');
step('Google sign-in works end to end (new account, name from Google)');
const gg2 = await social('google', dev('social-1')); assert.equal(gg2.user.id, gg.user.id); step('signing in with Google again returns the same account');
const dd = await social('discord', dev('social-2')); assert.equal(dd.user.name, 'Kid Nine'); step('Discord sign-in works');
assert.equal((await call('/auth/oauth/start', { method: 'POST', body: { provider: 'twitter', device: dev('x') } })).status >= 400, true); step('X sign-in no longer exists');
// the same verified email on Google and on Discord is ONE account (the Discord profile is swapped for one with Google's email)
const keepDiscord = profiles.discord;
profiles.discord = { id: 'd-77', username: 'kidone', global_name: 'Kid One D', email: 'kid.one@gmail.com', verified: true };
const dm = await social('discord', dev('social-1')); assert.equal(dm.user.id, gg.user.id); assert.deepEqual([...dm.user.providers].sort(), ['discord', 'google']); step('Google and Discord with the same verified email sign in to the same account');
profiles.discord = keepDiscord;
// cancelled sign-in
const sc = await call('/auth/oauth/start', { method: 'POST', body: { provider: 'google', device: dev('s') } });
await call(`/auth/oauth/callback/google?error=access_denied&state=${sc.state}`); assert.equal((await call(`/auth/oauth/poll?state=${sc.state}&poll=${sc.poll}`)).status, 400); step('cancelled sign-in reports an error');
// bad code
const sb = await call('/auth/oauth/start', { method: 'POST', body: { provider: 'discord', device: dev('s') } });
await call(`/auth/oauth/callback/discord?code=evil&state=${sb.state}`); assert.equal((await call(`/auth/oauth/poll?state=${sb.state}&poll=${sb.poll}`)).status, 400); step('bad code is rejected');
// forged callback with unknown state
assert.equal((await call('/auth/oauth/callback/google?code=good-google&state=nope')).status, 400); step('callback with an unknown state is rejected');

// 8. social accounts: deleting then re-signing in with the same Google account gives no new bonus
await call('/me/delete', { method: 'POST', token: dd.token, body: { confirm: 'DELETE' } });
const dd2 = await social('discord', dev('another-computer')); assert.equal(dd2.user.credits, 0, 'same Discord account'); step('delete Discord account, sign in again with it on another computer: 0 credits');

// 9. credits / refunds / plan / history / billing
const me = await reg('buyer@example.com', dev('buyer-dev')); // network-limit => 0 credits, fine
assert.equal((await call('/scan/start', { method: 'POST', token: me.token, body: { url: 'x' } })).status, 402);
assert.equal((await call('/me/redeem', { method: 'POST', token: me.token, body: { code: '1' } })).status, 404, 'the unlimited code route is gone');
assert.equal((await call('/scan/start', { method: 'POST', token: me.token, body: { url: 'x' } })).status, 402);
const plan = await call('/me/plan', { token: me.token }); assert.equal(plan.plan, 'credits'); assert.equal(plan.canManage, false);
assert.equal((await call('/billing/portal', { token: me.token })).status, 400); assert.equal((await call('/billing/checkout', { token: me.token })).status, 400);
step('no unlimited code, plan info, billing endpoints answer sensibly when Stripe is not configured');
const hist = await call('/me/history', { token: a.token }); assert.equal(hist.status, 401);
// 9b. memberships: 200 / 500 credits, monthly or yearly, freeze and unfreeze
{
  const crypto = require('node:crypto');
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  const hook = async (type, object) => {
    const raw = JSON.stringify({ type, data: { object } }), t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', 'whsec_test').update(t + '.' + raw).digest('hex');
    const r = await fetch(API + '/billing/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${v1}` }, body: raw }); return r.status;
  };
  const mk = async name => { const r = await reg(name + '@example.com', dev(name + '-dev'), {}); return r; };
  const bal = async tok => (await call('/me', { token: tok })).user.credits;
  const planOf = tok => call('/me/plan', { token: tok });
  const last = () => stripeLog[stripeLog.length - 1];
  const DAY = 864e5;

  // the price list the app shows
  const m1 = await mk('member1');
  const pl = await planOf(m1.token); assert.equal(pl.canSubscribe, true);
  assert.deepEqual(pl.plans.map(p => [p.credits, p.month, p.year]), [[200, 19, 199], [500, 49, 499]]);
  step('price list: 200 credits $19/mo or $199/yr, 500 credits $49/mo or $499/yr');

  // checkout is built on the server with the right amount; bad input is refused
  assert.equal((await call('/billing/subscribe', { method: 'POST', token: m1.token, body: { plan: 'c999', interval: 'month' } })).status, 400);
  assert.equal((await call('/billing/subscribe', { method: 'POST', token: m1.token, body: { plan: 'c200', interval: 'week' } })).status, 400);
  assert.equal((await call('/billing/subscribe', { method: 'POST' })).status, 401);
  const co = await call('/billing/subscribe', { method: 'POST', token: m1.token, body: { plan: 'c500', interval: 'year' } });
  assert.equal(co.status, 200); assert.match(co.url, /checkout\.stripe\.example/);
  assert.equal(last().form['line_items[0][price_data][unit_amount]'], '49900'); assert.equal(last().form['line_items[0][price_data][recurring][interval]'], 'year');
  assert.equal(last().form.client_reference_id, m1.user.id); assert.equal(last().form['subscription_data[metadata][plan]'], 'c500');
  const co2 = await call('/billing/subscribe', { method: 'POST', token: m1.token, body: { plan: 'c200', interval: 'month' } });
  assert.equal(last().form['line_items[0][price_data][unit_amount]'], '1900');
  step('Stripe checkout is created server-side with the right price and interval');

  // a forged webhook gives nothing
  const before = await bal(m1.token);
  const forged = await fetch(API + '/billing/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${Math.floor(Date.now() / 1000)},v1=deadbeef` }, body: JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_fake', mode: 'subscription', client_reference_id: m1.user.id, subscription: 'sub_fake', metadata: { plan: 'c500', interval: 'year' } } } }) });
  assert.equal(forged.status, 400);
  assert.equal(await bal(m1.token), before);

  // yearly 500: paying gives month 1 now, 11 more arrive monthly, never twice
  const sess = { id: 'cs_y500', mode: 'subscription', client_reference_id: m1.user.id, customer: 'cus_1', subscription: 'sub_y500', payment_status: 'paid', amount_total: 49900, metadata: { uid: m1.user.id, plan: 'c500', interval: 'year' } };
  assert.equal(await hook('checkout.session.completed', sess), 200); await hook('checkout.session.completed', sess);
  assert.equal(await bal(m1.token), before + 500, 'paid once, credited once');
  assert.equal((await call('/billing/subscribe', { method: 'POST', token: m1.token, body: { plan: 'c200', interval: 'month' } })).status, 400, 'cannot start a second membership');
  let mp = (await planOf(m1.token)).membership; assert.equal(mp.status, 'active'); assert.equal(mp.interval, 'year'); assert.equal(mp.creditsPerMonth, 500);
  const u1 = db.users.find(u => u.id === m1.user.id), t0 = Date.now();
  assert.equal(await sweepMemberships(t0 + 5 * DAY), 0, 'nothing due yet');
  assert.equal(await sweepMemberships(t0 + 32 * DAY), 1); assert.equal(await bal(m1.token), before + 1000, 'month 2 credits');
  await sweepMemberships(t0 + 32 * DAY); assert.equal(await bal(m1.token), before + 1000, 'sweeping again adds nothing');
  step('yearly plan: month 1 on payment, each following month added once by the server');

  // freeze the yearly plan: renewal pushed back, no credits while frozen
  assert.equal((await call('/me/membership/freeze', { method: 'POST', token: m1.token, body: { days: 500 } })).status, 400, 'too long');
  const fz = await call('/me/membership/freeze', { method: 'POST', token: m1.token, body: { days: 60 } });
  assert.equal(fz.status, 200); assert.equal(fz.membership.status, 'frozen');
  const trial = stripeLog.find(r => r.path === '/subscriptions/sub_y500' && r.method === 'POST' && r.form.trial_end);
  assert.ok(trial && trial.form.proration_behavior === 'none', 'Stripe was told to hold the renewal');
  assert.equal(+trial.form.trial_end, subEnd + 60 * 86400, 'renewal pushed back by the freeze length');
  assert.equal((await call('/me/membership/freeze', { method: 'POST', token: m1.token, body: { days: 10 } })).status, 400, 'already frozen');
  const fbal = await bal(m1.token);
  assert.equal(await sweepMemberships(t0 + 50 * DAY), 0, 'no credits while frozen'); assert.equal(await bal(m1.token), fbal);
  assert.equal((await planOf(m1.token)).plan, 'c500'); assert.match((await planOf(m1.token)).label, /frozen/);
  step('freeze (yearly): renewal date pushed back, no credits added while away');

  // unfreeze after 40 days: the renewal and the credit schedule both move by 40 days
  const dueBefore = u1.sub.nextGrantAt, frozenAt = u1.sub.frozenAt;
  u1.sub.frozenAt = Date.now() - 40 * DAY;                                        // pretend the freeze started 40 days ago
  const un = await call('/me/membership/unfreeze', { method: 'POST', token: m1.token }); assert.equal(un.status, 200); assert.equal(un.membership.status, 'active');
  const back = stripeLog.filter(r => r.path === '/subscriptions/sub_y500' && r.form.trial_end).pop();
  assert.ok(Math.abs(+back.form.trial_end - (subEnd + 40 * 86400)) < 5, 'renewal now = old date + 40 days actually frozen');
  assert.ok(Math.abs(u1.sub.nextGrantAt - (dueBefore + 40 * DAY)) < 5000, 'next monthly credits also moved by 40 days');
  assert.equal((await call('/me/membership/unfreeze', { method: 'POST', token: m1.token })).status, 400, 'not frozen any more');
  step('unfreeze (yearly): renewal and monthly credits shift by exactly the time frozen');

  // monthly 200: renewal invoices add credits; freeze pauses billing; unfreeze restarts the month today
  const m2 = await mk('member2'); const b2 = await bal(m2.token);
  await hook('checkout.session.completed', { id: 'cs_m200', mode: 'subscription', client_reference_id: m2.user.id, customer: 'cus_2', subscription: 'sub_m200', payment_status: 'paid', amount_total: 1900, metadata: { uid: m2.user.id, plan: 'c200', interval: 'month' } });
  assert.equal(await bal(m2.token), b2 + 200);
  await hook('invoice.paid', { id: 'in_first', subscription: 'sub_m200', billing_reason: 'subscription_create', amount_paid: 1900 });
  assert.equal(await bal(m2.token), b2 + 200, 'the first invoice is not credited a second time');
  await hook('invoice.paid', { id: 'in_2', subscription: 'sub_m200', billing_reason: 'subscription_cycle', amount_paid: 1900 }); await hook('invoice.paid', { id: 'in_2', subscription: 'sub_m200', billing_reason: 'subscription_cycle', amount_paid: 1900 });
  assert.equal(await bal(m2.token), b2 + 400, 'monthly renewal adds 200 once');
  const f2 = await call('/me/membership/freeze', { method: 'POST', token: m2.token, body: { days: 30 } }); assert.equal(f2.status, 200);
  assert.equal(last().form['pause_collection[behavior]'], 'void', 'Stripe stops collecting');
  const hb = await bal(m2.token);
  await hook('invoice.paid', { id: 'in_3', subscription: 'sub_m200', billing_reason: 'subscription_cycle', amount_paid: 0 });
  assert.equal(await bal(m2.token), hb, 'a voided/zero invoice adds nothing');
  assert.equal(await sweepMemberships(Date.now() + 10 * DAY), 0, 'still frozen after 10 days');
  assert.equal((await planOf(m2.token)).membership.status, 'frozen');
  // the freeze runs out by itself
  assert.equal(await sweepMemberships(Date.now() + 31 * DAY), 1); assert.equal((await planOf(m2.token)).membership.status, 'active');
  const rs = last(); assert.equal(rs.form.pause_collection, ''); assert.equal(rs.form.billing_cycle_anchor, 'now'); assert.equal(rs.form.proration_behavior, 'none');
  await hook('invoice.paid', { id: 'in_4', subscription: 'sub_m200', billing_reason: 'subscription_update', amount_paid: 1900 });
  assert.equal(await bal(m2.token), hb + 200, 'the restart payment brings the new month of credits');
  const hh = await call('/me/history', { token: m2.token }); assert.ok(hh.items.some(i => /Membership credits/.test(i.label)));
  step('monthly plan: renewals credit once, freeze pauses billing, freeze ends by itself and the month restarts');

  // a failed card, a cancel from the Stripe portal, a user who cannot freeze while unpaid
  await hook('invoice.payment_failed', { id: 'in_5', subscription: 'sub_m200' });
  assert.equal((await planOf(m2.token)).membership.status, 'past_due');
  assert.equal((await call('/me/membership/freeze', { method: 'POST', token: m2.token, body: { days: 7 } })).status, 400);
  await hook('customer.subscription.updated', { id: 'sub_m200', status: 'active', cancel_at_period_end: true, current_period_end: subEnd });
  assert.equal((await planOf(m2.token)).membership.cancelAtPeriodEnd, true);
  await hook('customer.subscription.deleted', { id: 'sub_m200', status: 'canceled' });
  const after = await planOf(m2.token); assert.equal(after.membership, null); assert.equal(after.plan, 'credits');
  assert.equal((await call('/me/membership/freeze', { method: 'POST', token: m2.token, body: { days: 7 } })).status, 400);
  assert.equal((await call('/billing/subscribe', { method: 'POST', token: m2.token, body: { plan: 'c500', interval: 'month' } })).status, 200, 'a cancelled member can join again');
  step('failed card, cancel at period end and cancelled: handled, and a cancelled member can re-join');


  // ---- credit maker: any amount, one payment, credits kept for good ----
  const m3 = await mk('maker1'); const b3 = await bal(m3.token);
  const pl3 = await planOf(m3.token); assert.deepEqual([pl3.creditMaker.min, pl3.creditMaker.max, pl3.creditMaker.step, pl3.creditMaker.enabled], [50, 5000, 10, true]);
  for (const bad of [0, 40, 49, 55, 5010, 100000, -100, 1.5, 'abc', null]) assert.equal((await call('/billing/credits', { method: 'POST', token: m3.token, body: { credits: bad } })).status, 400, 'refused: ' + bad);
  assert.equal((await call('/billing/credits', { method: 'POST', body: { credits: 100 } })).status, 401);
  for (const [c, cents] of [[50, 1000], [100, 2000], [500, 7000], [1000, 12000], [2000, 22000], [5000, 55000]]) {
    const r = await call('/billing/credits', { method: 'POST', token: m3.token, body: { credits: c } }); assert.equal(r.status, 200, 'credits ' + c);
    assert.equal(last().form['line_items[0][price_data][unit_amount]'], String(cents), c + ' credits cost ' + cents + ' cents'); assert.equal(last().form.mode, 'payment'); assert.equal(r.price, cents / 100);
    assert.equal(last().form['metadata[credits]'], String(c)); assert.equal(last().form.client_reference_id, m3.user.id);
  }
  for (let c = 50; c <= 5000; c += 10) { assert.equal(creditPrice(c) % 1000, 0, 'a round $10 at ' + c); assert.ok(creditPrice(c) / c > 9.8, 'dearer per credit than the 500/month plan at ' + c); }
  step('credit maker: price worked out on the server (13c each sliding to 11c each, rounded up to a round $10), bad amounts refused');

  const paid = { id: 'cs_pack1', mode: 'payment', client_reference_id: m3.user.id, customer: 'cus_3', payment_status: 'paid', amount_total: 5750, metadata: { uid: m3.user.id, kind: 'credits', credits: '500' } };
  await hook('checkout.session.completed', paid); await hook('checkout.session.completed', paid); await hook('checkout.session.async_payment_succeeded', paid);
  assert.equal(await bal(m3.token), b3 + 500, 'paid once, credited once');
  await hook('checkout.session.completed', { ...paid, id: 'cs_unpaid', payment_status: 'unpaid' }); assert.equal(await bal(m3.token), b3 + 500, 'not credited until the money has arrived');
  await hook('checkout.session.async_payment_succeeded', { ...paid, id: 'cs_unpaid', payment_status: 'paid' }); assert.equal(await bal(m3.token), b3 + 1000, 'credited when a slow payment lands');
  await hook('checkout.session.completed', { ...paid, id: 'cs_bad', metadata: { kind: 'credits', credits: '999999' } }); await hook('checkout.session.completed', { ...paid, id: 'cs_bad2', metadata: { kind: 'credits', credits: '-500' } });
  assert.equal(await bal(m3.token), b3 + 1000, 'nonsense amounts in the metadata give nothing');
  const h3 = await call('/me/history', { token: m3.token }); assert.ok(h3.items.some(i => /Bought credits · Your own pack/.test(i.label) && i.credits === 500));
  const own = db.users.find(u => u.id === m3.user.id); assert.equal(own.sub, undefined, 'a credit pack is not a membership');
  step('credit maker payment: credited once, only when paid, forged amounts ignored, shown in history');

  // deleting the account stops the subscription in Stripe
  await call('/me/delete', { method: 'POST', token: m1.token, body: { confirm: 'DELETE', password: 'correct horse' } });
  assert.ok(stripeLog.some(r => r.method === 'DELETE' && r.path === '/subscriptions/sub_y500'), 'subscription cancelled when the account is deleted');
  step('deleting an account cancels its subscription');
  delete process.env.STRIPE_SECRET_KEY;
}

// 10. refund
const c = await call('/auth/login', { method: 'POST', body: { email: 'n1@example.com', password: 'correct horse' } });
const s1 = await call('/scan/start', { method: 'POST', token: c.token, body: { url: 'x' } }); assert.equal(s1.credits, 40);
assert.equal((await call('/scan/finish', { method: 'POST', token: c.token, body: { id: s1.id, ok: false } })).credits, 50);
assert.equal((await call('/scan/finish', { method: 'POST', token: c.token, body: { id: s1.id, ok: false } })).credits, 50, 'cannot refund twice');
const h = await call('/me/history', { token: c.token }); assert.ok(h.items.some(i => i.label === 'Welcome credits') && h.items.some(i => i.label === 'Scan refunded')); step('failed scan refunds once; history is readable');
// 10b. a scan whose app went silent (closed / crashed) is refunded by the server; a scan that keeps pinging is not
const bal0 = (await call('/me', { token: c.token })).user.credits;
const s2 = await call('/scan/start', { method: 'POST', token: c.token, body: { url: 'https://twitch.tv/videos/1' } });
const s3 = await call('/scan/start', { method: 'POST', token: c.token, body: { url: 'https://twitch.tv/videos/2' } });
assert.equal((await call('/me', { token: c.token })).user.credits, bal0 - 20);
await new Promise(r => setTimeout(r, 900));
await call('/scan/ping', { method: 'POST', token: c.token, body: { id: s3.id } });
assert.ok(sweepScans() >= 1, 'the silent scan is swept');
assert.equal((await call('/me', { token: c.token })).user.credits, bal0 - 10, 'silent scan refunded, pinging scan still charged');
assert.equal((await call('/scan/finish', { method: 'POST', token: c.token, body: { id: s2.id, ok: false } })).credits, bal0 - 10, 'no double refund after the sweep');
assert.equal((await call('/scan/finish', { method: 'POST', token: c.token, body: { id: s3.id, ok: true, frames: 3 } })).credits, bal0 - 10, 'finished scan keeps its charge');
step('a scan whose app went silent is refunded once; an active one is not');
// 11. non-admins cannot see accounts
assert.equal((await call('/admin/users', { token: c.token })).status, 403); step('customers cannot open the admin API');
// 11b. banning: the account is signed out, cannot log back in, and the same email / device / network cannot make a new account either;
// an unrelated device/email still can. Unban lets only the account back in; unban+network also lifts the device/network block.
{
  const { db } = require('../server/index.js');
  const owner = await reg('owner@example.com', dev('dev-owner'));
  const admin = db.users.find(u => u.id === owner.user.id); admin.role = 'admin';
  const V_IP = '203.0.113.9', OTHER_IP = '198.51.100.7';
  const victim = await call('/auth/register', { method: 'POST', ip: V_IP, body: { email: 'victim@example.com', password: 'correct horse', device: dev('dev-victim') } });
  assert.equal((await call('/me', { token: victim.token })).status, 200, 'victim session works before ban');
  const list = await call('/admin/users', { token: owner.token });
  const vid = list.users.find(u => u.email === 'victim@example.com').id;
  const banRes = await call(`/admin/users/${vid}/ban`, { method: 'POST', token: owner.token, body: { reason: 'test' } });
  assert.equal(banRes.user.banned, true);
  assert.ok([401, 403].includes((await call('/me', { token: victim.token })).status), 'old session is rejected right after ban (signed out)');
  const loginAttempt = await call('/auth/login', { method: 'POST', ip: V_IP, body: { email: 'victim@example.com', password: 'correct horse', device: dev('dev-victim') } });
  assert.equal(loginAttempt.status, 403, 'banned account cannot log back in');
  const sameDeviceNewEmail = await call('/auth/register', { method: 'POST', ip: V_IP, body: { email: 'fresh-face@example.com', password: 'correct horse', device: dev('dev-victim') } });
  assert.equal(sameDeviceNewEmail.status, 403, 'same device+network cannot create a brand-new account after a ban');
  const sameEmailNewDevice = await call('/auth/register', { method: 'POST', ip: OTHER_IP, body: { email: 'victim@example.com', password: 'correct horse', device: dev('dev-brand-new') } });
  assert.equal(sameEmailNewDevice.status, 400, 'that email already has an (banned) account, so it is refused for the ordinary reason');
  const unrelated = await call('/auth/register', { method: 'POST', ip: OTHER_IP, body: { email: 'totally-unrelated@example.com', password: 'correct horse', device: dev('dev-unrelated') } });
  assert.equal(unrelated.status, 200, 'a different device, email AND network is not blocked by someone else\'s ban');
  await call(`/admin/users/${vid}/unban`, { method: 'POST', token: owner.token, body: {} });
  assert.equal((await call('/auth/login', { method: 'POST', ip: V_IP, body: { email: 'victim@example.com', password: 'correct horse', device: dev('dev-victim') } })).status, 200, 'unbanned account can log in again');
  assert.equal((await call('/auth/register', { method: 'POST', ip: V_IP, body: { email: 'fresh-face2@example.com', password: 'correct horse', device: dev('dev-victim') } })).status, 403, 'the device/network is still blocked until the network block is lifted too');
  await call(`/admin/users/${vid}/unban`, { method: 'POST', token: owner.token, body: { network: true } });
  assert.equal((await call('/auth/register', { method: 'POST', ip: V_IP, body: { email: 'fresh-face3@example.com', password: 'correct horse', device: dev('dev-victim') } })).status, 200, 'network block lifted: that device/network can make a new account again');
  step('banning blocks the account, its device and its network; unban (and unban+network) restore access correctly');
}
// 12. stored data has no raw emails or device ids in the claims
server.close(); idp.close(); fakeStripe.close();
await new Promise(r => setTimeout(r, 400));
const raw = fs.readFileSync(dataFile, 'utf8'); const dbj = JSON.parse(raw);
assert.ok(Object.keys(dbj.claims).length > 8); assert.ok(!JSON.stringify(dbj.claims).includes('dev-A') && !JSON.stringify(dbj.claims).includes('example.com'));
assert.ok(!raw.includes('"token"'), 'raw session tokens are not stored'); step('claims hold only hashes; session tokens are stored hashed');
console.log('server tests passed'); process.exit(0);
