# 1. Becoming admin & managing everyone's accounts

This is the easy version. You only need to do the "become admin" part **once**.

## Step 1 — Make sure your server is running somewhere

You need your account server (`server/index.js`) running and reachable (see
`2-PUBLISH-GUIDE.md` if you haven't set that up yet). For now, testing on your
own computer works too:

```
npm run server
```

## Step 2 — Create your own normal account first

Open the DazFrames app and sign up for an account **the normal way** (email,
or Google/Discord/X) — exactly like any customer would. Remember the email
you used.

## Step 3 — Turn that account into an admin account

On the computer/server where `server/index.js` and its `data.json` file live,
open a terminal in the `dazframes` folder and run:

```
node server/index.js make-admin you@email.com
```

Replace `you@email.com` with the exact email you signed up with. You'll see:

```
you@email.com is now admin
```

That's it — you're an admin forever (until you change it back by hand in
`server/data.json`, which you shouldn't normally need to do).

## Step 4 — See it in the app

Sign out and back in (or just restart the app). A new **Accounts** item now
appears in the left sidebar, under Workspace. Only admin accounts see this —
regular customers never do.

## Step 5 — What you can do on the Accounts page

- **See everyone**: every account, their credits (or "∞" for unlimited),
  how many scans they've completed, how much they've paid, and when they
  joined.
- **Search**: the box at the top filters by name or email.
- **Click a person** to open their side panel. From there you can see:
  - Their full **ledger** (every credit added/removed and why — welcome
    bonus, purchases, scans, refunds, your own adjustments).
  - Their recent **scans**.
  - **Give or remove credits**: type a number (e.g. `100` to add, `-50` to
    remove) and an optional note, then **Apply**. You can also log a dollar
    amount if you gave them credits because they paid you outside Stripe.
  - **Ban** them (see below), or **Unban** if they were already banned.

## Step 6 — Banning someone

Click their row → **Ban** → optionally type a reason → confirm.

This immediately:
- Signs them out everywhere, right away.
- Blocks their email address from signing in or registering again.
- Blocks their Google/Discord/X login from being used again.
- Blocks **that computer** from signing in or making a new account.
- Blocks **that network connection (IP address)** from making a new account.

Their old account and its history stay on record — nothing is deleted. They
just can't use it, and can't just make a new one from the same device/email/
network to get around it.

**Undoing a ban:**
- **"Unban this account"** — lets only that specific account log in again.
  The device/network stays blocked from making *new* accounts (in case the
  person tries to dodge the ban with a different email).
- **"Unban + lift network block"** — also frees up that device/network/email
  so a brand-new account can be made from them again. Use this if you're
  confident the block is no longer needed (e.g. you banned the wrong person,
  or several people share that network and you don't want to punish all of
  them).

### A fair-warning note on bans
If someone is on a shared network (university wifi, an office, a VPN, a
family router), banning them can — in rare cases — make it harder for other,
innocent people on that same network to sign up, until you lift the network
block. This is the normal trade-off every anti-abuse system makes between
"hard to get around" and "never affects anyone else." If you think that's
happened, open their entry and use **Unban + lift network block**.

## Command-line shortcuts (optional)
If you'd rather not open the app's Accounts page, you can do the same two
things from the terminal on the server:

```
node server/index.js ban user@email.com
node server/index.js unban user@email.com          # account only
node server/index.js unban-network user@email.com   # also lifts the device/network block
```
