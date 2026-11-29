# 4. Making the "Windows protected your PC" warning go away

## The honest truth first
There is **no free way** to remove this warning. Every unsigned `.exe` from
every small developer shows it — it's not something specific to your app,
and it's not a bug. It happens because Windows (SmartScreen) only trusts
installers that are **digitally signed** by a certificate it recognizes, and
signing certificates cost money and require some ID verification. I'm not
going to pretend there's a free workaround, because there isn't one — any
guide that claims otherwise is either lying or describing something that
tricks the user into bypassing their own protection, which isn't something
to recommend.

## The real fix: buy a code-signing certificate

1. **Buy a certificate** from a company that sells them (search "code signing
   certificate" — DigiCert, SSL.com, Sectigo and others all sell these;
   prices and offerings change, so compare current options rather than
   trusting an old number). There are two kinds:
   - **OV (Organization Validation)** — cheaper, but Windows still shows a
     brief "unknown publisher" style warning until your installer has been
     downloaded enough times to build up reputation with Microsoft
     SmartScreen. That can take weeks.
   - **EV (Extended Validation)** — pricier and needs more ID/business
     verification, but removes the warning **immediately**, with no
     reputation-building wait. If you want the warning gone right away, this
     is the one to get.
   Either kind usually requires you to prove you're a real person or
   business (ID documents, sometimes a notarized form) — budget a few days
   for the verification step, not just the payment.
2. **You'll typically end up with either:**
   - A `.pfx`/`.p12` certificate file + a password, or
   - A physical **USB hardware token** (common for EV certificates — the key
     never leaves the USB stick, which is why EV builds usually have to
     happen on a machine with that USB stick plugged in, not on GitHub's
     cloud build machines).
3. **Using it with this project:**
   - If you have a `.pfx` file: in your GitHub repository settings, add two
     **secrets**: `CSC_LINK` (a `base64:` link or path to the `.pfx`, per
     electron-builder's docs — search "electron-builder code signing
     CSC_LINK" for the exact current format) and `CSC_KEY_PASSWORD` (the
     certificate's password). The `release.yml` workflow already included in
     this project is wired to pick these up automatically — you don't need
     to edit it.
   - If you have a USB hardware token (typical for EV): you'll need to build
     the Windows installer **on your own Windows computer** with the token
     plugged in (`npm run dist:win`), not through GitHub Actions, since the
     key can't be uploaded as a secret.
4. **Rebuild and re-release** following `2-PUBLISH-GUIDE.md`. The new
   installer will be signed, and the warning will be gone (immediately for
   EV, or quickly for OV as downloads build up).

## What macOS needs too, while you're at it
macOS has its own version of this problem. To avoid the "unidentified
developer" block on a Mac, you need an **Apple Developer Program**
membership (currently an annual fee — check Apple's current price, it's
changed over the years) and to **notarize** your build with Apple after
signing it. This is separate from the Windows certificate above.

## If you don't want to pay (for now)
That's a completely reasonable choice for a small or early-stage app. Just
know that:
- The installer still works fine — people just have to click through one
  extra screen ("More info" → "Run anyway" on Windows, or right-click →
  Open on a Mac).
- Tell your users up front that this is expected, so they don't think
  something is actually wrong.
- You can always buy a certificate later once you have more users.
