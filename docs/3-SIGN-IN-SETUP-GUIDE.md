# 3. Setting up "Sign in with Google / Discord / X" — easy version

You don't have to set any of these up — email sign-in always works with zero
setup. These are optional extras. Each one is independent: set up whichever
you want, skip the rest.

**The pattern is the same for all three:** you register an "app" with that
company, they give you a **Client ID** and **Client Secret**, you put those
two values into your server's environment variables, and it starts working —
no code changes needed.

Every provider needs this same **redirect URL** registered on their side:

```
https://your-server-address/auth/oauth/callback/google      (or /discord, or /twitter)
```

(Use your real `PUBLIC_URL` from the publish guide instead of
`your-server-address`.)

---

## Google

1. Go to [Google Cloud Console](https://console.cloud.google.com/) →
   **APIs & Services** → **Credentials**.
2. Click **Create Credentials → OAuth client ID**.
3. Application type: **Web application**.
4. Under **Authorized redirect URIs**, add:
   `https://your-server-address/auth/oauth/callback/google`
5. Save. Copy the **Client ID** and **Client Secret** it gives you.
6. On your server, set:
   ```
   GOOGLE_CLIENT_ID=the client id
   GOOGLE_CLIENT_SECRET=the client secret
   ```
7. Restart the server. The Google button in the app lights up automatically.

(First-time setup: Google may also ask you to configure an "OAuth consent
screen" before it lets you create the client ID — just fill in an app name
and your email, nothing fancy needed for a small app.)

---

## Discord

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications)
   → **New Application**.
2. Open **OAuth2** in the sidebar.
3. Under **Redirects**, add:
   `https://your-server-address/auth/oauth/callback/discord`
4. Copy the **Client ID** and (under "Reset Secret" if needed) the
   **Client Secret**.
5. On your server, set:
   ```
   DISCORD_CLIENT_ID=the client id
   DISCORD_CLIENT_SECRET=the client secret
   ```
6. Restart the server.

---

## X (Twitter)

1. Go to the [X Developer Portal](https://developer.x.com/) → create a
   project and an app.
2. In the app's **User authentication settings**, turn on **OAuth 2.0**, type
   **Web App / Confidential client**.
3. Add the callback URL:
   `https://your-server-address/auth/oauth/callback/twitter`
4. Copy the **Client ID** and **Client Secret**.
5. On your server, set:
   ```
   TWITTER_CLIENT_ID=the client id
   TWITTER_CLIENT_SECRET=the client secret
   ```
6. Restart the server.

**Note:** X doesn't share the person's email address with apps, so accounts
made with "Continue with X" have no email on file. That's normal and the app
already handles it.

---

## How to tell it worked

Open the app, go to the sign-in screen. Any provider whose keys aren't set
shows its button greyed out with a tooltip explaining it's not set up yet.
Once the keys are set and the server is restarted, the button lights up and
works.

## Testing it yourself
Click the button, finish signing in in your browser, and the DazFrames app
window will pick it up automatically (it quietly checks every couple of
seconds while you're in the browser) and sign you straight in — no code or
link to paste back in.
