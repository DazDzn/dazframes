# 5. Stopping people from copying your app to get free credits

## The good news: the part that actually matters was already solid
Your worry is "someone copies my app and gets unlimited free scans." Good
news — **that already can't happen**, by design, and I didn't need to change
anything to make that true. Here's why:

- The app itself does none of the "is this person allowed to scan" checking.
  **Your server does.** Every scan has to call your server first
  (`/scan/start`), which checks real credits on a real account and deducts
  them, and the server refuses if there aren't enough.
- Someone who copies the `.exe`/`.app` files and runs them on another
  computer is still just... running DazFrames, pointed at **your** server.
  They still need a real account with real credits on your server to do
  anything. Copying the program doesn't copy any credits or any way to make
  new ones.
- The 50 free "welcome" credits are **one-time per person**, tracked by
  hashes of their email, their Google/Discord/X login, their computer, and
  their network — and that record is kept **even if they delete the
  account**, so making a new account doesn't refill it. This was already
  built in before I touched anything.
- I added a **ban system** (see `1-ADMIN-GUIDE.md`) on top of that: if
  someone is abusing it, you can now ban their account, and that blocks
  their email, social login, device, and network from ever signing up again.

So: copying your app's files does not get anyone free credits. The thing
people usually mean by "piracy" — getting the paid features without paying —
is already blocked at the server, not the app, which is exactly where it's
actually enforceable.

## The part I have to be honest about: fully "nobody can copy my files" isn't real
I want to be straight with you rather than oversell this: **no desktop app,
from anyone, can be made 100% impossible to copy or look inside.** The
program has to run on the person's own computer, which means their computer
necessarily has a full copy of it. This is true for every piece of desktop
software that exists, not a weakness specific to DazFrames. Anyone promising
you "uncrackable" or "impossible to copy" software is not being accurate.

What you *can* do is make it a bit more annoying to poke around in, and —
much more importantly — make it so poking around doesn't actually get
anyone anything, which the server design above already does.

### What's already working in your favor
- **electron-builder already packs your code into a single `app.asar`
  archive** inside the installer (this is the default, and nothing in this
  project turns it off). It's not a readable folder of loose files — someone
  has to deliberately unpack it to look at the source, which is a small
  speed bump, not a lock.
- Credits, bans, and the one-time welcome bonus all live **only on your
  server**, never on the person's computer, so there's nothing locally to
  edit or fake that would give them more than the app would normally show.

### Optional extra speed bumps (not required, modest benefit)
If you want to make the JavaScript harder to casually read (it does **not**
stop a determined person, it just slows down casual snooping):
- Run a tool like `javascript-obfuscator` on `src/app.js`, `src/logic.js`,
  and `src/analyze.js` as a step before `npm run dist`. This is optional and
  I didn't wire it into the build by default, because it can occasionally
  introduce subtle bugs and needs testing after every change — only add it
  if you specifically want that extra layer and are willing to test the
  build afterward.
- Code-signing (see `4-WINDOWS-WARNING-GUIDE.md`) also makes it harder for
  someone to silently repackage your installer with something malicious
  added and pass it off as yours, since a tampered file would no longer
  match your signature.

## What I just added: server-enforced scanning, flags, and a build check
Before this, there was one real gap: the app's **renderer** page
(`src/app.js`) was the thing that called your server to pay for a scan, and
the actual scanning (yt-dlp, ffmpeg, the face scoring) ran in the **main**
process (`main.js`) without checking in with anyone. Someone who edited
`src/app.js` to skip the `/scan/start` call could, in theory, still get
`main.js` to scan for free, because nothing in `main.js` itself required it.

That's closed now:
- Every expensive step in `main.js` (`scan:points`, `scan:grab`,
  `scan:sample`, `frame:hq`) now calls your server's new
  `GET /scan/:id/status` **itself**, with the signed-in account's token, and
  refuses to do anything if the server doesn't say that scan is really
  running on a real account. This check lives in the packed main process,
  not the page — editing `src/app.js` alone can no longer skip it.
- If your server is unreachable, this **fails closed**: the scan is refused
  rather than allowed. A person can't get a free scan just by cutting their
  own internet.

### Flags (Accounts → Flags, admin only)
The server now keeps a rolling list of things that look like abuse and shows
them in a new **Flags** page in the app, each linking to the account:
- re-claiming welcome credits (new account, same device/email/network)
- several accounts sharing one device or network
- repeated wrong unlock codes
- a banned identity trying to sign up again
- scans that start but never check back in, over and over (can mean a
  patched client)
- an app build the server doesn't recognize (see below)

A flag is a hint, not an automatic ban — nothing is blocked just for being
flagged; you still decide.

### Making a renamed/rebranded copy stop working against *your* server
You can't stop someone from copying the source and running their **own**
full copy with their **own** server under a new name — that's true of any
local app, and no setting changes it. What you *can* do is make sure a
modified or relabeled copy that still tries to use **your** server and
**your** customers' credits gets refused:
- The app reports an `appId`, its version, and a hash of its own code to
  `POST /app/attest` once at launch. Your server checks it against
  `APP_ID`, `MIN_APP_VERSION`, and `KNOWN_APP_HASHES` (new settings in
  `server/.env`, all optional, all blank/off by default).
- Set `MIN_APP_VERSION=2.5.6` (or whatever you just shipped) and raise it
  with each release to retire old or patched copies.
- After you cut a real build, run the app once, check the server log or the
  Flags page for the hash it reported, and add it to
  `KNOWN_APP_HASHES=<hash1>,<hash2>` (comma-separated; one per build you
  put out, since a code change changes the hash).
- Set `STRICT_INTEGRITY=1` once you've got `KNOWN_APP_HASHES` populated with
  your real builds, and the server will refuse scan tickets to anything
  that fails the check, not just flag it. Leave it off while you're testing
  so you don't lock yourself out.

## Two things fixed in this build
- **The unlock code (`/me/redeem`) had no secret of its own.** It shipped with a built-in
  fallback (`199398`) that worked the moment `UNLIMITED_CODE` was left blank in
  `server/.env` — and because that fallback lived in the public source, anyone who found it
  (including in a shared copy of this project) could type it into any account and get
  unlimited free scans, no exploit needed. That fallback is now gone: with `UNLIMITED_CODE`
  unset, the unlock box rejects every code, full stop. Set your own private value in
  `server/.env` to turn the feature back on for yourself.
- **The app identity string (`APP_ID`) is now `dazframes-199398`** on both the app
  (`main.js`) and the server's default (`server/index.js`), instead of the generic
  `dazframes` it used to report. This feeds the attestation check described above: once you
  set `KNOWN_APP_HASHES` from your real build and `STRICT_INTEGRITY=1`, a copy of the app
  that doesn't carry this exact id — a strip-down, a rename, a patched "free credits" build
  someone passes around — gets flagged as `rebrand-attempt` and refused by your server, not
  just logged. This is still the same honest trade-off as the rest of this guide: it stops a
  modified copy from quietly working against *your* server and *your* customers' credits; it
  can't stop someone from reading the source once they have the files, because nothing
  running on someone else's computer ever can.

### The one thing to keep doing
Keep `SERVER_SECRET` private and never commit your real `server/.env` or
`server/data.json` to a public GitHub repo. I added a `.gitignore` file to
this project so Git won't track either of those by default — but if you ever
copy a server file into a repo by hand, double-check it isn't one of these
two first. That secret is what keeps the identity hashes (used for bans and
the one-time bonus) impossible to reverse back into real emails or devices.
