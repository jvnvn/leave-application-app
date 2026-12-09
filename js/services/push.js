/* Phone push while the app is closed. The employee's phone subscribes once
 * (pushSubs/{uid}); after HR approves, rejects or gives points, the reviewer's
 * app asks the Cloudflare sender (push-worker/) to push that notice. Never
 * throws: a missed push must not fail the approval itself. */
import { APP_CONFIG } from "../config.js";
import { repo } from "../data/repository.js";
import { firebaseCtx } from "../data/firebase-app.js";

const enabled = () => !APP_CONFIG.useEmulator && !!(APP_CONFIG.push && APP_CONFIG.push.url);
const keyBytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Subscribe this phone (permission must already be granted) and store it. */
export async function savePushSubscription(uid) {
  if (!enabled() || !uid || !("PushManager" in window) || Notification.permission !== "granted") return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const key = APP_CONFIG.push.vapidPublicKey;
    let sub = await reg.pushManager.getSubscription();
    const subKey = sub && sub.options && sub.options.applicationServerKey;
    if (sub && subKey && btoa(String.fromCharCode(...new Uint8Array(subKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") !== key) {
      await sub.unsubscribe(); // made for an old sender key
      sub = null;
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    const j = sub.toJSON();
    await repo.create("pushSubs", { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, updatedAt: new Date().toISOString() }, uid);
    return true;
  } catch (e) {
    console.warn("push subscribe failed", e);
    return false;
  }
}

/** Ask the sender to push one notification to its owner's phone. */
export async function sendPush(notificationId) {
  if (!enabled() || !notificationId) return;
  try {
    const { auth } = await firebaseCtx();
    const token = auth.currentUser && (await auth.currentUser.getIdToken());
    if (!token) return;
    await fetch(APP_CONFIG.push.url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id: notificationId }),
      keepalive: true,
    });
  } catch (e) {
    console.warn("push send failed", e);
  }
}
