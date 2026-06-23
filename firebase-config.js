/* ============================================================
   Finora — Firebase configuration

   SETUP (one-time, all free — ~5 min):

   1. Go to  https://console.firebase.google.com  ->  "Add project".
      Name it (e.g. "finora"), accept defaults. You can disable
      Google Analytics — not needed.

   2. AUTH:  left menu -> Build -> Authentication -> Get started
      -> Sign-in method -> enable "Google" -> Save.

   3. DATABASE:  Build -> Firestore Database -> Create database
      -> Start in *production mode* -> pick a location -> Enable.
      Then open the "Rules" tab and paste these rules (so each user
      can only read/write their OWN data), then Publish:

         rules_version = '2';
         service cloud.firestore {
           match /databases/{database}/documents {
             match /users/{uid} {
               allow read, write: if request.auth != null
                                  && request.auth.uid == uid;
             }
           }
         }

   4. CONFIG:  Project settings (gear icon) -> "Your apps"
      -> Web app (</> icon) -> register app -> copy the
      `firebaseConfig` values and paste them below.

   5. AUTHORIZED DOMAINS: Authentication -> Settings ->
      Authorized domains. Firebase auto-adds your hosting domain
      and localhost. After you deploy (see DEPLOY.md), the
      *.web.app domain is already allowed.
   ============================================================ */

export const firebaseConfig = {
  apiKey: "AIzaSyA7FKPHdfXDL3eh9tEC3FR8ADb6DLC7sDY",
  authDomain: "finora-5e078.firebaseapp.com",
  projectId: "finora-5e078",
  storageBucket: "finora-5e078.firebasestorage.app",
  messagingSenderId: "651688775986",
  appId: "1:651688775986:web:1eea051bf1cc6c9021472b",
};

// Leave this as-is. It lets the app detect an unconfigured setup
// and show setup instructions instead of crashing.
export const isConfigured = !firebaseConfig.apiKey.startsWith("PASTE_");

// Cloudflare Worker that securely proxies AI (Groq) calls.
// Paste your Worker URL here, e.g. "https://finora-ai.you.workers.dev".
export const WORKER_URL = "https://finora-ai.mohammedbus13.workers.dev";
