# 2. Publishing DazFrames — easy version

There are two separate things to put online: **your server** (handles
accounts/credits — only you run this, once) and **the app** (the program
your customers download and install — you build this, and then anyone can
download it).

Do them in this order.

---

## Part A — Put your server online (do this first, once)

Your server is what remembers accounts, credits, and bans. It has to be
running 24/7 somewhere with a real web address (not "localhost").

1. **Pick somewhere to host it.** Any of these work and are beginner-friendly:
   Render, Railway, Fly.io, or a cheap VPS (DigitalOcean, Hetzner, etc.).
   Search "deploy a Node.js app on [Render/Railway/Fly]" for that provider's
   current click-through setup — it changes often enough that I won't give
   exact screenshots here.
2. **Set its environment variables** (most hosts have a page for this; if
   you're on a VPS, copy `server/.env.example` to `server/.env` and fill it
   in). At minimum set:
   - `PUBLIC_URL` — the `https://` address the host gives you, no trailing slash.
   - `SERVER_SECRET` — any long random text. Make it up once, then **never
     change it** (changing it breaks the one-time welcome-credit tracking).
   - `TRUST_PROXY=1` — almost all hosts need this.
   - `UNLIMITED_CODE` — your own private code (not the example one).
3. **Start it.** The host runs `npm install` then `node server/index.js` (or
   `npm run server`) automatically on most platforms — check your host's
   "start command" setting if it asks.
4. **Check it's alive**: visit `https://your-address/health` in a browser —
   you should see `{"ok":true}`.
5. **Back up `server/data.json` regularly.** That one file is your entire
   database (accounts, credits, bans). If your host wipes its disk between
   restarts, you'll lose everything — make sure your host's disk is
   "persistent", or point `DATA_FILE` at a persistent volume/mount.

You only do Part A once (and whenever you update the server code).

---

## Part B — Point the app at your server

Open `src/config.js` and change the one line:

```js
export const DEFAULT_API = 'https://your-address-from-part-a';
```

This has to be done **before** you build the installer in Part C — it's
baked into the app at build time. (While testing on your own machine with
`npm start`, you can still type a different address into Settings → Server,
but that box is hidden once the app is installed for real.)

---

## Part C — Build the installer(s)

**The easy way (recommended): let GitHub build all three for you.**

1. Push your code to a GitHub repository (if you haven't already).
2. Make sure the version number in `package.json` matches what you want
   (e.g. `"version": "2.5.0"`).
3. Tag and push:
   ```
   git tag v2.5.0
   git push --tags
   ```
4. GitHub Actions (the `.github/workflows/release.yml` file already in this
   project) will automatically build a Windows `.exe`, a macOS `.dmg`, and a
   Linux `.AppImage`, and attach all three to a new GitHub Release.
5. Go to your repo's **Releases** page on GitHub — your installers are there.

**The manual way (if you want to build on your own computer instead):**

```
npm install
npm run setup          # downloads yt-dlp and the face models, once
npm run dist:win       # on Windows → builds the .exe
npm run dist:mac       # on a Mac → builds the .dmg
npm run dist:linux     # on Linux → builds the .AppImage
```
You can only build the Windows installer *on* Windows, the Mac one *on* a
Mac, and so on — that's a limitation of the underlying tools, not of
DazFrames. This is exactly why the GitHub Actions method above is easier:
it runs all three operating systems for you automatically.

Finished installers land in the `release/` folder.

---

## Part D — Give people the file

Just share the link to your GitHub Release (or download the files from it
and host them on your own website/Discord/wherever). People run the
installer like any other program.

**Updates later:** right now, people re-download and install the new version
over the old one — there's no auto-update yet. If you want real in-app
auto-updates later, that needs `electron-updater` wired up with a `publish`
target, which isn't set up in this project yet.

---

## About the "Windows protected your PC" warning

This is covered fully in `4-WINDOWS-WARNING-GUIDE.md` — short version: it
shows up because the installer isn't digitally signed, and the only real fix
is buying a code-signing certificate.
