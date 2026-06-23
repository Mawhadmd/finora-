# Finora — deploy free to Firebase + install on iPhone

You only do steps 1–3 **once**. After that, updating is a single command.

---

## 1. Create the Firebase project (free)

Follow the setup steps at the top of [`firebase-config.js`](firebase-config.js):
- Create the project
- Enable **Google** sign-in
- Create **Firestore** + paste the security rules
- Paste your `firebaseConfig` values into `firebase-config.js`

## 2. Install the Firebase CLI (one time)

You have Node installed, so in a terminal **in this folder**:

```bash
npm install -g firebase-tools
firebase login
```

`firebase login` opens a browser — sign in with the same Google account.

## 3. Connect this folder to your project

```bash
firebase use --add
```

Pick the project you created, give it any alias (e.g. `default`).

## 4. Deploy 🚀

```bash
firebase deploy
```

When it finishes it prints a **Hosting URL** like:

```
https://your-project.web.app
```

That URL is your app, live over HTTPS, for free.

> Re-deploy any time you change the code: just run `firebase deploy` again.

---

## 5. Install it on your iPhone

1. Open **Safari** on the iPhone and go to your `https://your-project.web.app` URL.
2. Tap **Continue with Google** and sign in.
3. Tap the **Share** button → **Add to Home Screen** → **Add**.

You now have a real Finora app icon. It works offline, and because you
signed in with Google, **your data syncs** — sign in on any other phone
and everything is there.

---

## Notes

- The values in `firebase-config.js` are *meant* to be public (that's how
  Firebase web apps work). Your data is protected by the **Firestore
  security rules**, which only let a signed-in user read/write their own
  document.
- "Continue without an account" still exists as a local-only mode (no sync) —
  handy offline or before you finish setup.
- Free tier limits (Firestore: ~50k reads / 20k writes per day) are far beyond
  what a personal tracker uses.
