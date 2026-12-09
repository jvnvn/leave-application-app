/* Aurora Leave push sender (Cloudflare Worker).
 * The app is on the free Firebase plan, so nothing server-side can react to a
 * new notification. Instead the reviewer's app calls POST /notify with the new
 * notification's id and the reviewer's Firebase ID token. This Worker reads
 * the notification and the employee's push subscription from Firestore WITH
 * THAT TOKEN, so Firestore rules decide what it may read, then sends a Web
 * Push to the employee's phone. It holds no Firebase credentials. */
import { buildPushPayload } from "@block65/webcrypto-web-push";

const MAX_AGE_MS = 10 * 60 * 1000; // only fresh notices, so old ones can't be re-sent

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (request.method !== "POST" || !["/notify", "/notify-application"].includes(url.pathname)) return json({ error: "not found" }, 404, cors);
    const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "sign in first" }, 401, cors);
    let id = "";
    try { ({ id = "" } = await request.json()); } catch { /* bad body */ }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return json({ error: "bad id" }, 400, cors);
    if (url.pathname === "/notify-application") return notifyApplication(env, token, id, cors);

    const note = await readDoc(env, token, `notifications/${id}`);
    if (note.status !== 200) return json({ error: "notification not readable" }, note.status === 404 ? 404 : 403, cors);
    const n = note.fields;
    if (!n.uid || Date.now() - Date.parse(n.createdAt || 0) > MAX_AGE_MS) return json({ error: "too old" }, 409, cors);

    const sub = await readDoc(env, token, `pushSubs/${n.uid}`);
    if (sub.status === 404) return json({ sent: false, reason: "employee has no phone subscription" }, 200, cors);
    if (sub.status !== 200) return json({ error: "subscription not readable" }, 403, cors);
    const s = sub.fields;
    if (!/^https:\/\//.test(s.endpoint || "")) return json({ sent: false, reason: "bad subscription" }, 200, cors);

    const status = await push(env, s, { title: n.title || "Aurora Leave", body: n.body || "", tag: id, url: "employee.html" });
    // 404/410: the phone dropped this subscription; the app saves a new one on next open.
    return json({ sent: status >= 200 && status < 300, status }, 200, cors);
  },
};

/* New application: the applicant's app calls this right after submitting.
 * The application must be readable with the applicant's token, just
 * submitted, and still waiting for the first review. Every reviewer phone
 * (staffPushSubs) except the applicant's own gets one push. */
async function notifyApplication(env, token, id, cors) {
  const app = await readDoc(env, token, `leaveApplications/${id}`);
  if (app.status !== 200) return json({ error: "application not readable" }, app.status === 404 ? 404 : 403, cors);
  const a = app.fields;
  if (a.status !== "FOR_SUPERVISOR_REVIEW" || Date.now() - Date.parse(a.submittedAt || 0) > MAX_AGE_MS) return json({ error: "not a new application" }, 409, cors);
  const subs = await listDocs(env, token, "staffPushSubs");
  const message = {
    title: "New leave application",
    body: `${a.employeeName || "An employee"} · ${a.leaveTypeName || "Leave"} · ${a.startDate || ""} to ${a.endDate || ""}`.slice(0, 300),
    tag: `app-${id}`, url: "admin.html",
  };
  const targets = subs.filter((s) => s.id !== a.uid && /^https:\/\//.test(s.endpoint || ""));
  const results = await Promise.allSettled(targets.map((s) => push(env, s, message)));
  return json({ sent: results.filter((r) => r.status === "fulfilled" && r.value >= 200 && r.value < 300).length, of: targets.length }, 200, cors);
}

async function push(env, s, message) {
  const payload = await buildPushPayload(
    { data: JSON.stringify(message), options: { ttl: 24 * 3600, urgency: "high" } },
    { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
    { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
  );
  return (await fetch(s.endpoint, payload)).status;
}

// shortcut: one page of 200 reviewer phones; page with nextPageToken if staff ever exceed that.
async function listDocs(env, token, collection) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${collection}?pageSize=200`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) return [];
  const body = await res.json();
  return (body.documents || []).map((d) => ({ id: d.name.split("/").pop(), ...plain(d.fields || {}) }));
}

async function readDoc(env, token, path) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) return { status: res.status, fields: {} };
  const doc = await res.json();
  return { status: 200, fields: plain(doc.fields || {}) };
}

// Firestore REST values ({stringValue: "x"}) to plain values; only the flat
// string/timestamp/number/bool fields this Worker reads.
export function plain(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = v.stringValue ?? v.timestampValue ?? v.booleanValue ?? (v.integerValue !== undefined ? Number(v.integerValue) : v.doubleValue);
  }
  return out;
}

function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim());
  return {
    "access-control-allow-origin": allowed.includes(origin) ? origin : allowed[0] || "",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json" } });
}
