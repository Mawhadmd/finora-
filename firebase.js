1/* ============================================================
   Finora — Firebase backend (auth + Firestore sync)
   Loaded as an ES module. Talks to the classic app.js via a few
   globals: setActiveUser(), startApp(), applyRemoteState(), Auth.
   ============================================================ */

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager,
  doc, setDoc, onSnapshot, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { firebaseConfig, isConfigured, WORKER_URL } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);

/* ---- Public facade used by app.js ---- */
const Auth = {
  currentUser: null,
  mode: "local",            // "cloud" when signed in with Google, else "local"
  signOut() {
    localStorage.removeItem("finora.guest");
    if (auth) { signOut(auth).finally(() => location.reload()); }
    else location.reload();
  },
};
window.Auth = Auth;

let auth = null;
let db = null;
let unsub = null;          // Firestore listener cleanup
let saveTimer = null;
let started = false;       // app booted once

function bootOnce() {
  if (started) return;
  started = true;
  window.startApp();
}

/* ============================================================
   Cloud (Google) data sync — one Firestore doc per user.
   ============================================================ */
function subscribeUserDoc(uid) {
  const ref = doc(db, "users", uid);

  // Debounced writer, exposed to app.js as Backend.save()
  window.Backend = {
    mode: "cloud",
    save(state) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        setDoc(ref, { state, updatedAt: serverTimestamp() }, { merge: true })
          .catch((e) => console.warn("cloud save failed", e));
      }, 800);
    },
  };
  Auth.mode = "cloud";

  let seeded = false;
  unsub = onSnapshot(ref, (snap) => {
    // Only act on confirmed server state, not our own pending local write.
    if (snap.metadata.hasPendingWrites) return;

    if (snap.exists() && snap.data().state) {
      window.applyRemoteState(snap.data().state);
    } else if (!seeded) {
      // First sign-in on a fresh account: seed the cloud doc from whatever
      // is in this device's local state (often empty defaults).
      seeded = true;
      setDoc(ref, { state: window.getState(), updatedAt: serverTimestamp() }, { merge: true })
        .catch((e) => console.warn("seed failed", e));
    }
    bootOnce();
  }, (err) => {
    console.error("snapshot error", err);
    bootOnce(); // still let them use the app from local cache
  });
}

/* ============================================================
   Sign-in handlers
   ============================================================ */
async function googleSignIn() {
  setLoginError("");
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (["auth/popup-blocked", "auth/operation-not-supported-in-this-environment",
         "auth/cancelled-popup-request"].includes(e.code)) {
      // Standalone PWAs often block popups — fall back to a full redirect.
      await signInWithRedirect(auth, provider);
    } else if (e.code !== "auth/popup-closed-by-user") {
      console.error(e);
      setLoginError(e.message || "Sign-in failed.");
    }
  }
}

function guestLogin() {
  const user = { sub: "guest", name: "Local account", email: "On this device only", picture: "" };
  localStorage.setItem("finora.guest", "1");
  Auth.currentUser = user;
  Auth.mode = "local";
  window.Backend = { mode: "local", save() {} }; // no cloud
  window.setActiveUser(user);
  bootOnce();
}

/* ============================================================
   UI helpers
   ============================================================ */
function setLoginError(msg) {
  const el = $("login-setup");
  if (!el) return;
  if (!msg) { el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  el.textContent = "⚠️ " + msg;
}
// Swap the loading spinner for the actual sign-in buttons (only when signed out).
function revealLogin() {
  $("login-spinner")?.classList.add("hidden");
  $("login-actions")?.classList.remove("hidden");
}
function showSetupNotice() {
  const el = $("login-setup");
  if (!el) return;
  el.classList.remove("hidden");
  el.innerHTML =
    "⚠️ Cloud sync isn't configured yet. Open <code>firebase-config.js</code> and " +
    "follow the setup steps to enable Google sign-in. You can still " +
    "<b>Continue without an account</b> below (this device only).";
}

/* ============================================================
   Boot
   ============================================================ */
function wireButtons() {
  $("google-btn")?.addEventListener("click", googleSignIn);
  $("guest-btn")?.addEventListener("click", guestLogin);
}

function init() {
  wireButtons();

  if (!isConfigured) {
    revealLogin();
    showSetupNotice();
    $("google-btn")?.setAttribute("disabled", "true");
    return; // guest still works
  }

  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() }),
  });

  // AI helpers — routed through our secure Cloudflare Worker (Groq).
  async function callWorker(action, payload) {
    if (!WORKER_URL || WORKER_URL.startsWith("PASTE_")) {
      throw new Error("AI isn't set up yet (Worker URL missing).");
    }
    if (!auth.currentUser) throw new Error("Sign in with Google to use AI.");
    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken },
      body: JSON.stringify({ action, payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "AI request failed (" + res.status + ")");
    return data;
  }
  window.Grok = {
    advise: (snapshot) => callWorker("advise", snapshot).then((d) => d.advice),
    valuate: (items, currency) => callWorker("valuate", { items, currency }).then((d) => d.values),
  };

  onAuthStateChanged(auth, (user) => {
    if (!user) { revealLogin(); return; } // signed out — show the buttons
    Auth.currentUser = {
      sub: user.uid,
      name: user.displayName,
      email: user.email,
      picture: user.photoURL,
    };
    window.setActiveUser(Auth.currentUser); // namespaces local cache by uid
    subscribeUserDoc(user.uid);
    bootOnce(); // show the app immediately from local cache; cloud updates follow
  });

  // Safety net: if auth never resolves, don't trap the user on a blank spinner.
  setTimeout(() => { if (!started) revealLogin(); }, 5000);
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
