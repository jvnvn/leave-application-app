/* Phone push while the app is closed. The employee's phone subscribes once
 * (pushSubs/{uid}); after HR approves, rejects or gives points, the reviewer's
 * app asks the Cloudflare sender (push-worker/) to push that notice. Never
 * throws: a missed push must not fail the approval itself. */
import { APP_CONFIG } from "../config.js";
import { repo } from "../data/repository.js";
import { firebaseCtx } from "../data/firebase-app.js";

const enabled = () => !APP_CONFIG.useEmulator && !!(APP_CONFIG.push && APP_CONFIG.push.url);
const keyBytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Subscribe this phone (permission must already be granted) and store it:
 *  employees in pushSubs, reviewers in staffPushSubs (with their role). */
export async function savePushSubscription(uid, collection = "pushSubs", extra = {}) {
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
    await repo.create(collection, { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, ...extra, updatedAt: new Date().toISOString() }, uid);
    return true;
  } catch (e) {
    console.warn("push subscribe failed", e);
    return false;
  }
}

/** Ask the sender to push one notification to its owner's phone. */
export function sendPush(notificationId) {
  return post(APP_CONFIG.push.url, notificationId);
}

/** Ask the sender to tell reviewers' phones about a just-submitted application. */
export function sendApplicationPush(applicationId) {
  return post(APP_CONFIG.push.url.replace(/\/notify$/, "/notify-application"), applicationId);
}

async function post(url, id) {
  if (!enabled() || !id) return;
  try {
    const { auth } = await firebaseCtx();
    const token = auth.currentUser && (await auth.currentUser.getIdToken());
    if (!token) return;
    await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id }),
      keepalive: true,
    });
  } catch (e) {
    console.warn("push send failed", e);
  }
}
