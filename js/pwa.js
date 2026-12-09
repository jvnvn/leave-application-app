/* PWA glue: service worker registration + "install app" strip.
 * The strip only mounts on pages that render the employee column. */
import { openModal } from "./ui/components.js";
import { APP_CONFIG } from "./config.js";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((err) => {
      console.warn("Service worker registration failed", err);
    });
  });
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.navigator.standalone === true
  );
}

/* iPadOS 13+ reports a Mac user agent, hence the touch-capable check. */
function isIosSafari() {
  if (/CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent)) return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

const IOS_STEPS = `
  <h3 style="margin:0 0 10px">Add to Home Screen</h3>
  <ol class="install-steps">
    <li>Tap the <strong>Share</strong> button in Safari's toolbar.</li>
    <li>Choose <strong>Add to Home Screen</strong>.</li>
    <li>Tap <strong>Add</strong> — the app appears on your Home Screen.</li>
  </ol>
  <button class="btn btn-primary" style="width:100%" data-close>Got it</button>
`;

let deferredPrompt = null;
let strip = null;

function removeStrip() {
  if (!strip) return;
  strip.remove();
  strip = null;
}

function mountStrip(mode) {
  const column = document.querySelector(".emp-col");
  if (strip || !column || isStandalone()) return;
  strip = document.createElement("div");
  strip.className = "install-strip";
  strip.setAttribute("role", "region");
  strip.setAttribute("aria-label", "Install app");
  strip.innerHTML = `
    <span class="install-strip-text">Install Aurora Leave for quick access</span>
    ${mode === "install" ? '<a class="install-strip-link" href="download.html">Get APK</a>' : ""}
    <button class="install-strip-btn" type="button">${mode === "ios" ? "Show me how" : "Install"}</button>
    <button class="install-strip-x" type="button" aria-label="Dismiss">✕</button>
  `;
  strip.querySelector(".install-strip-btn").addEventListener("click", async () => {
    if (mode === "ios") return openModal(IOS_STEPS);
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    removeStrip();
  });
  strip.querySelector(".install-strip-x").addEventListener("click", removeStrip);
  column.prepend(strip);
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredPrompt = event;
  mountStrip("install");
});

window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  removeStrip();
});

if (isIosSafari()) mountStrip("ios");

// Update pop-up inside the Android app when a newer APK is on downloads/.
// "Later" hides it until the app is opened again.
(function updatePrompt() {
  let code = null;
  try {
    const v = sessionStorage.getItem("lms.apkCode");
    code = v === null ? null : Number(v);
    if (code === null || sessionStorage.getItem("lms.apkLater") === String(APP_CONFIG.apk.latestCode)) return;
  } catch { return; }
  if (code >= APP_CONFIG.apk.latestCode) return;
  const show = () => {
    openModal(`<h3 style="margin:0 0 8px">Update available</h3>
      <p style="margin:0 0 6px">Version ${APP_CONFIG.apk.latestName} of Aurora Leave is ready.</p>
      <p style="color:var(--muted);font-size:14px;margin:0 0 14px">Download it and tap Install. Your account and leave records stay as they are.</p>
      <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
        <button class="btn btn-ghost" data-close id="upd-later">Later</button>
        <a class="btn btn-primary" id="upd-now" href="download.html">Update now</a>
      </div>`);
    const later = document.getElementById("upd-later");
    if (later) later.addEventListener("click", () => { try { sessionStorage.setItem("lms.apkLater", String(APP_CONFIG.apk.latestCode)); } catch { /* ignore */ } });
  };
  // Let the page draw first so the pop-up is not wiped by the page's own render.
  if (document.readyState === "complete") setTimeout(show, 800);
  else window.addEventListener("load", () => setTimeout(show, 800));
})();
