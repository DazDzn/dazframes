# DazFrames 2.6.4

Finds the best thumbnail frames in a Twitch, Kick or YouTube stream or VOD.

**New here / the person running this app?** See **[docs/0-START-HERE.md](./docs/0-START-HERE.md)**
for plain-English, step-by-step guides: becoming admin, publishing the app,
setting up Google/Discord sign-in, the Windows "unverified" warning, and
protecting the app from abuse. This README below is the full technical
reference.

## Run it

```
npm install
npm run setup      # downloads the face models, yt-dlp and the brand fonts (once)
npm start          # the app
npm run server     # the account server (separate terminal; see "Server" below)
npm test           # unit + integration tests (needs ffmpeg on your PATH)
npm run dist       # build the installer
```

Express is no longer needed: the server now has zero dependencies, so `npm install` is lighter.

## What changed in 2.6.4

- **X (Twitter) sign-in removed.** The button, the server provider and the docs are gone. Google and Discord stay.
- **Unlimited code removed completely.** No code box, no `/me/redeem` route, no `UNLIMITED_CODE` setting, no unlimited flag.
- **Password eye.** The sign-in and delete-account password boxes have an eye button to show what you type.
- **New Google and Discord logos** on the sign-in buttons.
- **Credits update by themselves.** The sidebar balance refreshes every few seconds and when the window comes back to the front.
- **One account per verified email.** Signing in with Google and with Discord using the same verified email opens the same account (covered by a server test).
- The Server address box is only shown when running from source (`npm start`); the installed app never shows it.
- If you use `STRICT_INTEGRITY`, this release changes `src/app.js`, so add the new hash to `KNOWN_APP_HASHES` after building.

## What changed in 2.6.3

**Faster scans, same frames.** The slow part of a scan was never CPU — it's three passes of
network fetches (the sweep, the "Looking closer"/"Polishing" zoom-ins, and the final full-quality
verify) that were capped well below what a normal connection and CPU can actually push at once.
Concurrency caps are raised in `main.js` (`scan:sample`, `scan:points`, `frame:hq`), scaled off
`CPU` instead of small fixed numbers, so more of those fetches run in parallel. Nothing about
*which* frames get looked at, or how closely, changed. Separately, two spots in `src/app.js` that
were spending extra budget on margin rather than on frames anyone would ever see got trimmed:
`zoomBudget`/`polishBudget` (the two zoom-in passes already spend their budget best-sighting-first,
so the cut only shortens the lower-priority tail, not the moments most likely to hold the best
frame) and the oversampling multiplier on the final verify pool (1.6x → 1.35x — `top` itself, how
many frames you end up with, is unchanged; this only trims the spare candidates verified *beyond*
that, which is the single most expensive step in a scan). If you ever notice a particular video
coming back with noticeably fewer good frames than before, these are the four numbers to dial back
up (`PLAN.thorough` in `src/app.js`, and the three `Math.min(...)` concurrency lines in `main.js`).

**Heads up if you use `STRICT_INTEGRITY`:** this release changes `src/app.js`, which changes the
hash `codeHash()` reports (see "Making a renamed/rebranded copy stop working" below). Build 2.6.3,
run it once, and add the new hash it reports to `KNOWN_APP_HASHES` in `server/.env` — otherwise
your *own* legitimate 2.6.3 build will get refused by a server still pinned to 2.6.2's hash.

**Lightbox sizing.** Clicking a frame to open it full-size no longer puts it inside a fixed,
roughly-1920×1080-shaped box with black bars wherever the frame's own shape doesn't match (see
`.lb-frame` in `src/styles.css`) — the box now just caps the *maximum* size and the frame fills it
at its own real proportions, upscaled if it's small, with nothing padded around it.

## What changed in 2.6.2

Built from 2.5.10 with the billing system and the coin from 2.6.1: Billing and plan now has the monthly/yearly memberships with
freeze, the "Make your own pack" credit maker, and the red DazFrames coin artwork (`src/img/coin.webp`, `coin-sm.webp`).
Everything else, including the newer image viewer, is unchanged from 2.5.10. The old credit packs and slider are gone.

## What changed in 2.6.1

**Credit maker.** Billing and plan has a new "Make your own pack" card: the customer picks any number of credits
(50 to 5000, in steps of 10 = one scan) with a slider, the +/- buttons, quick chips or by typing, sees the scans and the price
live, and pays once. Credits never expire. The price is 13¢ per credit, sliding down to 11¢ per credit from 2000 credits, rounded up to the next $10 (so $10, $110, $240, never $64 or $245)
(`CREDIT_BASE`, `CREDIT_FLOOR`, `CREDIT_FULL_AT` at the top of `server/index.js`; the app reads them from `/me/plan`).
The server works out the price itself when it creates the Stripe checkout (`POST /billing/credits`) and only adds the credits
once Stripe says the money has arrived (`checkout.session.completed` / `async_payment_succeeded`), once per payment.
Add `checkout.session.async_payment_succeeded` to your Stripe webhook events.

**The DazFrames coin.** The red coin (`src/img/coin.webp`, `coin-sm.webp`, your artwork unchanged, only resized) replaces the
lightning icon next to the credit balance in the sidebar and on the Billing screen, and is the centrepiece of the credit maker:
it tilts in 3D when the mouse moves over the card and a pile of coins grows around it as the amount grows.

**Tests.** `tests/ui_stubs.js` was missing the newer `attest`, `setAuth`, `busy`, `ytSignIn`, `ytSignOut` bridge functions, so
the browser tests could not start; they are added. (`tests/ui.test.py` still stops at its scan step, as it did before this change.)

## What changed in 2.6.0

**Memberships.** Billing and plan now sells two memberships, each monthly or yearly:

| Plan | Monthly | Yearly (credits still arrive every month) |
|---|---|---|
| 200 credits / month | $19 | $199 |
| 500 credits / month | $49 | $499 |

Credits never expire. The server makes the Stripe checkout page itself (no Payment Links to set up), the plan is taken from
metadata the server put on the checkout, and every payment is credited once (`ref` = the Stripe id). Monthly plans get their
credits from each paid invoice; yearly plans pay once and the server adds each month's credits itself (`sweepMemberships`, hourly).
Prices and credit amounts are `PLANS` at the top of `server/index.js`.

**Freeze.** A member can freeze before a trip (1 day up to `FREEZE_MAX_DAYS`, default 90) from Billing and plan:
nothing is charged and no credits are added while frozen; credits already in the balance stay usable. Monthly: Stripe stops
collecting (`pause_collection`) and on unfreeze the billing month restarts that day, so no month is paid for nothing. Yearly:
the renewal date moves back by the days away and the monthly credits continue where they stopped. A freeze ends by itself
on the chosen date.

Server webhook events to enable: `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`,
`customer.subscription.updated`, `customer.subscription.deleted`. Deleting an account cancels its subscription.
The old one-time $59 pack still works if `PAYMENT_LINK` is set, but the app no longer shows it.

## What changed in 2.5.1

**Admin can ban people, not just add credits.** New Ban / Unban buttons on
each account in Accounts, plus `node server/index.js ban|unban|unban-network
<email>` from the terminal. A ban signs the account out immediately and
blocks that email, social login, computer **and** network from signing in or
registering again — not just that one account. See `docs/1-ADMIN-GUIDE.md`.

**Frames for several people are grouped into tabs.** When you pick more than
one person in the people picker, results now show "All / Person 1 / Person
2 …" tabs above the grid instead of one long mixed list — click a tab to see
just that person's frames, best to worst.

**Zoom out further.** The frame-size slider's minimum is lower, so many more
frame cards fit on screen at once.

**Clicking the DazFrames logo goes home.** The logo in the sidebar now
returns you to the Scan page, like most apps.

**Clearer about the two scrollbars.** A short note above the results grid
explains that the frames scroll in their own box, separate from the page.

**New owner guides** in `docs/` covering admin, publishing, sign-in setup,
the Windows signing warning, and realistic anti-piracy expectations.

## What changed in 2.5

**Frames are ranked best to worst, all the way down.** The list now ends with the weak frames instead of hiding them: it starts with the frames you would actually use (smiling, screaming, shocked, looking at the camera **or to the left or right**, eyes open, sharp) and ends with closed eyes. Every card has a label (Excellent, Good, Okay, Weak, or the reason it is weak: Face too small, Blurry, Looking away, Eyes closed). A **Show weak frames** switch in the results bar hides them. Looking sideways is no longer held against a frame (only looking up or down is), and a three-quarter head turn is penalised less. A scan still only costs credits if it finds at least one good frame. `BAD_ORDER` / `pickWorst` / `rankFrames` in `src/logic.js`; how many weak frames are kept is `bad` in `PLAN` (`src/app.js`).

**Many frames: own scroll area and a size slider.** The frames sit in their own scroll area with a visible scroll bar, and a slider in the results bar makes the cards smaller or bigger (remembered). Cards far down the list are not drawn until you scroll to them, so hundreds of frames stay smooth.

**History.** The 5 most recent finished scans of your account are listed under **History** with all their frames (best to worst). They are stored **on this computer** (`history` in the app's user data folder) as high-quality JPEG copies, so you can copy and save them later without the video; older ones are deleted automatically, and deleting your account wipes them. Fresh scans still save the lossless PNG.

**The people picker finds everybody.** Every person it finds is listed (no limit of 8, no 3% cut-off: a person with just a couple of good faces still gets a card, only single stray detections are ignored), the list scrolls, and there are **Select all / Select none** links. Full-frame scans look for up to 10 faces per picture (was 6) and also recognise smaller and more turned faces. Thresholds are in `TUNE` (`src/logic.js`): `minShare`, `absorbBelow`, `absorbSlack`.

**Ready to publish.** `npm run dist:win|mac|linux`, a GitHub Actions workflow that builds all three, and `src/config.js` for your server address. See "Publishing the app" below.

## Publishing the app

1. **Host the server** (`server/`) somewhere with HTTPS and a disk that survives restarts (Render, Railway, Fly, a VPS). Fill in `server/.env` (see `.env.example`), and set `PUBLIC_URL`, `SERVER_SECRET`, `TRUST_PROXY=1`.
2. **Point the app at it:** edit `DEFAULT_API` in `src/config.js` to your server's `https://` address. Without this every installed copy looks for a server on the customer's own computer. (The Server box in Settings is hidden in the installed app.)
3. **Build the installers:** `npm install`, `npm run setup`, then `npm run dist:win` (on Windows: `.exe` installer), `npm run dist:mac` (on a Mac: `.dmg`) or `npm run dist:linux` (`.AppImage`). Output goes to `release/`. Build each one on its own system, or let `.github/workflows/release.yml` do all three when you push a tag like `v2.5.0`.
4. **Give people the file** (GitHub Releases, your website). Unsigned installers work but show a "Windows protected your PC" / "unidentified developer" warning. To remove it, buy a code-signing certificate (Windows) and an Apple Developer account (macOS, also needed for notarisation) and put the certificate in the `CSC_LINK` / `CSC_KEY_PASSWORD` secrets used by the workflow.
5. **Updates:** people install the new version over the old one. Automatic in-app updates need `electron-updater` and a `publish` target in `package.json`, which is not set up yet.

## What changed in 2.4.1

**Live broadcasts: the whole stream, and frames that actually come back.** A YouTube live link only lists the newest ~15 minutes in its playlist, and that playlist slides forward every second. So a 3 hour stream was read as "14:50 so far", and, worse, `0:00` moved while the scan ran: the final full-quality cuts came from other moments than the ones that had been judged. In Full frame mode the head crop sat in the wrong place, so every frame was rejected ("No frame passed the quality checks"). Now the broadcast is **frozen when the scan opens**: the playlists are read once, YouTube's older segments (numbered `/sq/N/`) are added back as far as they can really be fetched, and ffmpeg reads that fixed copy from a tiny server that only listens on this computer (`pinned recordings` in `main.js`). A given time is the same moment for the whole scan, and the length is the whole broadcast so far. If a site only lets a link read the newest part, the range box says so ("this link only lets DazFrames read the newest 14:50"). `tests/live.test.cjs` covers a sliding, numbered playlist: the full length, the partial case, and identical pictures at the same time after the live playlist slid forward.

**A failed scan now says why.** When nothing passes the final check, the message lists what was thrown away, e.g. "(412 no face found in the full-quality picture, 30 blurry)".

**Cleaner screens.** The line under "Full frame: reads the whole picture…" is no longer cut off while a scan runs (the scan header used to be a pill shape that clipped the first letters). The People picker keeps only the person cards: the text-only "Only Person 1 / Only Person 2 / Both" row is gone (tap the cards, everyone starts ticked).

## What changed in 2.3 and 2.4

**Glass look.** The scan page now matches the DazFrames preview: frosted, see-through cards and sidebar (backdrop blur), the "Find the frame that gets the click." hero with the thumbnail wall lit in red behind it, a glass link bar and pill controls, and the bottom row with **credits left / scans available / credits per scan** next to **How frames are ranked** (the real v2.2 weights: expression 34, face angle 16, eyes open and lighting 15, sharpness 14, face size 13, eye contact 8). Every screen and all v2.2 features are unchanged. The blur pauses while the window is not in front, as before.

**Cancel refunds at once.** Pressing Cancel stops the work and gives the 10 credits back immediately (it no longer waits for the running step to wind down). Frames are only shown when the scan completes, so a cancelled scan never costs credits. If the refund request fails (no connection), the app retries 4 times and the server refunds it later by itself.

**Stuck scans cancel themselves.** If nothing moves for 5 minutes (percentage, frame counters and incoming frames all frozen) the scan is stopped and refunded. Time spent choosing a person or drawing the facecam box does not count. The limit is `STALL_MS` in `src/app.js`.

**Live broadcasts: the recorded part, not the live feed.** If a streamer is still live and you paste the VOD link of that broadcast (`twitch.tv/videos/…`, `kick.com/…/videos/…`), or a YouTube link that has a recorded window, the app scans what is **already recorded** (0:00 → now, fixed at the moment you press Scan) like any other VOD: range, People, full-quality cuts, everything works. Nothing that is streamed after you pressed Scan is captured. The range box says "Still live: scans what is already recorded (x so far)". Only a link to the live channel itself with nothing recorded to seek in (`twitch.tv/channel`) is still captured live (the next minute). The newest 10 s are left out because those segments may be half written. `tests/live.test.cjs` checks this against a real, still-growing HLS playlist.

**The moving thumbnail wall is now in the installed app too** (it used to be `npm start` only), and the installer ships its images. The Webcam / Full frame / Quick / Thorough buttons keep their v2.2 look (red when selected). More red glow on the hero, the cards and the credits box.

**Server safety net.** While a scan runs the app pings `/scan/ping` every 30 s. A scan that goes silent for 10 minutes (app closed, crash, power cut) is refunded by the server (`SCAN_SILENT_MS`).

`python3 tests/ui_refund.test.py` tests cancel, the 5-minute stall and the heartbeat.

## What changed in 2.2

**Upscaling is removed.** No Upscale button on the cards or in the large view, no Upscale / API key card in Settings, no AI code left in the app. Every frame is the real picture from the video.

**No duplicate frames.** Besides the time and expression rules, the final check now compares the pictures themselves (a tiny grey thumbnail of each verified head crop, ignoring brightness). A practically identical picture is dropped wherever it is in the video, a very similar one within 12 s, and the best-scoring copy is the one kept. Limits are `twinDist`, `nearDist`, `nearTime` in `TUNE` (`src/logic.js`).

**People picker asks every time.** Whenever more than one person is found, you are asked who you want: tap the cards, or use **Only Person 1**, **Only Person 2** and **Both / Everyone**. Everyone starts ticked. People with 3% of the faces (was 5%) are offered. Merge / Split still regroup without rescanning.

**New look.** The palette (near-black, signal red `#e50914`), red veil and grid, cursor glow, logo styling and Settings icon follow the updated design file. Nothing else was taken from it.

**Every good frame is found.** The old scan only zoomed in on the top 26 moments and kept the best 60 / 100, so good frames were left behind. Now:
- the zoom pass looks around **every** sighting of the chosen person (best first), never re-reading time that was already read (`densify` in `src/logic.js`);
- the polish pass samples very densely (every 0.2 s on Quick, 0.1 s on Thorough) around **every** frame that passed the gates;
- **every** distinct candidate goes to the full-quality check, and everything that passes is shown (safety cap: 400 on Quick, 900 on Thorough). Only near-identical neighbours are merged (`sameMoment` .6 s, `sameRun` 1.5 s, `sameLook` 4 s), and the lowest allowed score is 12 (`TUNE.minScore`);
- the sweep takes more samples (700 Quick, 2000 Thorough). The budgets are in `PLAN` in `src/app.js`.

**Quicker.** More downloads at once (sweep up to 48, zoom / polish 16, full-quality cuts up to 16), the full-quality check is one continuous pipeline instead of batches that wait for each other, the zoom and polish passes only compute a face fingerprint for faces that pass the gates, and the analyser is fed 8 frames ahead instead of 4.

**Keeps running behind a game or another tab.** Background throttling is switched off (window, timers and renderer), the computer is kept from sleeping while a scan runs, and the ffmpeg jobs run at below-normal priority so a game keeps its frame rate. You can minimise the app or alt-tab and the scan continues at full speed.

**GPU by default, light mode optional.** The face model runs on the GPU because it is faster. Settings > Performance has a Light mode (no GPU, no VRAM, runs on the CPU, same frames, a little slower, restarts the app). The animated background and glass blur stop while the window isn't in front.

**Quality is unchanged on purpose.** Frames are cut from the best stream the site offers, never scaled, as lossless PNG with exact colour conversion, and Download copies that file byte for byte. Nothing smooths, denoises or enhances them.

## What changed in 2.1

**Many more faces.** Version 2.0 only kept frames that looked straight at the camera and then dropped every near-identical face from *anywhere* in the video, so a streamer sitting in one pose came back as a single frame. Now:
- eye contact is **not required** (`GATE.eye = 0`); the face only has to be clearly visible (not a profile), sharp, big enough and **not eyes-closed**. Closed eyes need *both* the blink score and the real eyelid gap to agree, so screaming and squinting faces are kept;
- screaming, shouting, shock, sadness and anger count as expressions, not just smiles (`analyze.js`);
- a frame is only a duplicate when it is close in time **and** looks the same (`sameLook` is 12 s instead of the whole video), so you get one frame per moment;
- more frames are returned (60 on Quick, 100 on Thorough, was 36 / 60), and the lowest allowed score is lower (`TUNE.minScore`).
The best expressions are still ranked first. To get stricter again, raise `GATE.eye` / `GATE.facing` and `TUNE.minScore`.

**Highest quality capture.** Every frame you see is cut from the best stream the site offers as a lossless PNG, with exact colour conversion (no softening). Live captures are kept lossless too. Download saves that file byte for byte.

**(Removed in 2.2) Upscale button.** Nothing is upscaled unless you press **Upscale** on a frame (cards and large view). It sends only that frame to Nano Banana 2 (`gemini-3.1-flash-image`) with a prompt that forbids smoothing and asks for real pores, hair and grain, then mixes a little of the real picture back in. Use Original / Upscaled in the large view to compare. Add your Gemini API key in **Settings > Upscaling** (stored on your computer, encrypted by the system when available). The model name and 2K / 4K size can be changed there. The old Upscale tool in the sidebar and the Real-ESRGAN download are gone.

**New look.** Larger text and controls, a calmer black, red and white design, result cards with Copy / Download always visible, a sticky results bar and a wider default window.

## What changed in 2.0

**Frames are better, and they are checked twice.**
- A frame is only shown if it passes hard rules: eyes open (blink score *and* the real eyelid gap), looking at the camera, head facing forward, sharp, and a big enough face. Closed or half-closed eyes can no longer slip through because the rest of the frame scored well.
- After the scan, the finalists are re-cut from the **best quality stream** the site offers (1080p60 source on Twitch/Kick, up to 4K on YouTube, codec fallbacks if one can't be read) as lossless PNG, and **judged again on that sharp picture**. What you see is what was verified. Previously the cards were drawn from small 480-720p frames first.
- Duplicates are removed by *moment* (same second) and by *look* (same expression, pose and face, at any time in the video).
- Live streams are captured at full quality, since they can't be re-read later.

**Scan is faster and more thorough.** Same system (sweep, zoom, pick), plus:
- quicker facecam detection (stops as soon as the answer is clear, instead of always analysing 16 frames);
- more parallel downloads, no separate face-cutting step, and the people thumbnails are cut in the window;
- a new *polish* pass that samples every 0.2 s right around the best moments, so it lands on the exact peak of a smile or reaction.

**People picker.** The old picker used one similarity cutoff, so one person with different expressions was split into several cards. Now:
- faces are grouped by centroid linkage (noise from expression, pose and lighting averages out);
- two faces in the *same frame* are never merged (that is two people);
- passers-by with a few frames are dropped;
- if one person clearly dominates, the picker is skipped;
- each card shows up to three different moments of the same person;
- "Same person shown twice? Merge" and "Different people merged? Split" regroup instantly without rescanning.

The thresholds are in `src/logic.js` (`TUNE`), commented.

**Accounts.** Sign in with Google, Discord or X; change name; delete account; Billing and plan (manage plan and payment methods open Stripe's secure portal).

**Welcome credits are one time only.** When the 50 credits are given, one-way hashes of the email (Gmail dots, `+tags` and googlemail removed), the Google/Discord account, the computer (random id *and* a hardware fingerprint that survives reinstalling the app) and the network address are remembered. **Deleting an account removes the user and their data but not those hashes**, so signing up again with the same email or social account, or on the same computer, gets no second gift. Disposable inboxes are refused, and there is a per-network limit. The hashes can't be turned back into an email or a device.

## Server

```
cp server/.env.example server/.env     # then fill it in
npm run server
node server/index.js make-admin you@email.com
```

Host it somewhere with HTTPS and a persistent disk (the data lives in `server/data.json`; back it up). Set `TRUST_PROXY=1` behind a proxy, and `PUBLIC_URL` to its public address. In the app: Settings, Server, enter that address (or change the default in `src/app.js`).

**Social sign-in setup.** For each provider create an app and register the redirect URL `PUBLIC_URL/auth/oauth/callback/<google|discord>`:
- Google: Cloud Console, APIs and services, Credentials, OAuth client ID (Web application). Scopes: openid, email, profile.
- Discord: Developer Portal, OAuth2. Scopes: identify, email.
- X: Developer Portal, your app, User authentication settings, OAuth 2.0 (type: Web App / confidential client). X does not share email, so X accounts have no email.

A button stays disabled in the app until that provider's keys are set on the server. Sign-in opens the browser, and the app collects the result by polling (no custom URL scheme needed).

**Billing.** Memberships need `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` (see 2.6.0 above and `.env.example`). "Manage plan" and "Payment methods" open Stripe's Customer portal (switch it on in Stripe: Settings, Billing, Customer portal); that is where a member cancels or changes the card.

**Set `SERVER_SECRET`.** The server prints a warning if it is missing.

## Honest limits

- No system can fully stop someone who makes a *new* email, uses a *new* computer and a *new* network every time. This blocks the easy and common routes (re-registering the same email or Gmail alias, same social account, same computer, reinstalling, one network). To make it much harder, set `BONUS_OAUTH_ONLY=1`: only Google/Discord accounts then get the welcome credits.
- Two people sharing one computer can only claim the welcome credits once between them.
- The Google/Discord code is tested against a fake provider (full flow state and one-time-use checks), not against the real ones, because that needs your keys. Check each provider once.
- Face and people recognition was tested with synthetic data and a stand-in for MediaPipe, not hours of real stream footage. If one person still appears twice, press "Merge"; if two people merge, press "Split"; or adjust `TUNE` in `src/logic.js`. The eye, blur and angle limits are in `GATE` in `src/analyze.js`.
- The final cut can only be as sharp as the source video the site serves; a 720p-only VOD stays 720p.
- The new scan (more sightings, bigger budgets, faster pipeline) is tested with synthetic data and the stand-in for the app window, not on hours of real stream footage. If a scan feels too slow, lower the budgets in `PLAN`; if you still want more frames, raise them or `TUNE.relaxScore`.

## Tests

`npm test` runs: people grouping and duplicate logic (synthetic faces), the account server end to end (sign-up, welcome-credit farming attempts, delete and re-register, Google/Discord against a fake provider, refunds, admin), and the main process against real ffmpeg (sweep, zoom, full-quality cut, byte-exact download, Upscale button against a stand-in service, file-protocol lockdown). `python3 tests/ui.test.py` (needs Playwright) drives the real interface in Chromium with a stand-in for Electron.
