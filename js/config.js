/* APP_CONFIG — app-wide settings. The app is Firestore-only: the in-browser
 * demo backend (?backend=local) was removed — js/data/repository.js always
 * talks to js/data/firestore-adapter.js.
 * Run locally with any static server:  python3 -m http.server 8000
 * or:  npx serve .
 */
import { installedApkCode } from "./core/rules.js";

export const APP_CONFIG = {
  appName: "Leave Management System",
  version: "1.1.0",
  orgName: "Municipality of Aurora, Isabela",
  // Firebase Web SDK (modular) is loaded lazily via dynamic import() from the
  // official gstatic CDN on first data access.
  firebaseCdnVersion: "12.4.0",
  firebaseConfig: {
    apiKey: "AIzaSyCcTcFNUtoJI4vn6Y5YTMxp3ipK6qCSq48",
    authDomain: "leaveapplication-d9556.firebaseapp.com",
    projectId: "leaveapplication-d9556",
    storageBucket: "leaveapplication-d9556.firebasestorage.app",
    messagingSenderId: "1022934149903",
    appId: "1:1022934149903:web:0643ff63366c2a6e496c7a",
    measurementId: "G-9Y24D78CS2",
  },
  // Automatic invite emails via EmailJS (free tier, REST — no SDK). Setup in
  // docs/FIRESTORE.md §10; with any ID empty, emails are off and HR keeps the
  // copy-link flow.
  email: {
    publicKey: "2f_1JJpxnduD2lyNl", // emailjs.com → Account → General → Public Key (safe to expose)
    serviceId: "service_c12gp18", // Email Services → service ID (service_xxxx)
    templateId: "template_e8tdk78", // Email Templates → template ID (template_xxxx)
  },
  // Phone push while the app is closed: a free Cloudflare Worker sends Web
  // Push (source in push-worker/). The VAPID public key is meant to be public.
  push: {
    url: "https://aurora-leave-push.jakearimbuyutan.workers.dev/notify",
    vapidPublicKey: "BCiS8GSBXDI3v2Z3qwhZQAO0nxR6q5eRNxop3R8A8DFXreP1GDMl1Z55fqUHkuJLU-3h06ICjZAUfxBmLysIrtM",
  },
  // Newest Android app on downloads/. Bump with every APK build: the app
  // shows an update pop-up when the installed one is older.
  apk: { latestCode: 9, latestName: "1.0.8" },
  // ?emulator=1|0 connects/disconnects the Firestore/Auth adapters to local
  // emulators. Resolved (and persisted for the tab) below from the URL.
  emulator: {
    firestoreHost: "127.0.0.1",
    firestorePort: 8080,
    authUrl: "http://127.0.0.1:9099",
  },
  // Resolved below; firebase-app.js reads THIS (not the URL) so the choice
  // survives redirects that drop the query string.
  useEmulator: false,
};

// Emulator resolution for testing — no file edit needed: ?emulator=1|0
// Priority: URL param > this tab's stored choice > default above. The choice
// is stored in sessionStorage because in-app redirects (login -> location
// .replace("admin.html")) drop the query string; without it, the page after
// such a redirect silently falls back to the real project ("Missing or
// insufficient permissions." against the emulators).
try {
  const MODE_KEY = "lms.v1.mode";
  const params = new URLSearchParams(location.search);
  const qEmulator = params.get("emulator");
  let saved = null;
  try { saved = JSON.parse(window.sessionStorage.getItem(MODE_KEY) || "null"); } catch { saved = null; }
  if (!saved || typeof saved.emulator !== "boolean") saved = null;
  let emulator = saved ? !!saved.emulator : false;
  if (qEmulator === "1" || qEmulator === "0") {
    emulator = qEmulator === "1";
    try { window.sessionStorage.setItem(MODE_KEY, JSON.stringify({ emulator })); } catch { /* storage blocked */ }
  }
  APP_CONFIG.useEmulator = emulator;
  // Remember which APK opened this session before any redirect drops ?apk=.
  const APK_KEY = "lms.apkCode";
  const code = installedApkCode(location.search, document.referrer, window.sessionStorage.getItem(APK_KEY));
  if (code !== null) window.sessionStorage.setItem(APK_KEY, String(code));
} catch { /* non-browser (tests) */ }
