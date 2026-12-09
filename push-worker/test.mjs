/* Worker self-check with a fake fetch: node test.mjs */
import assert from "node:assert/strict";
import worker, { plain } from "./src/index.js";

const { subtle } = globalThis.crypto;
const b64u = (buf) => Buffer.from(buf).toString("base64url");
const vapid = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const client = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const env = {
  FIREBASE_PROJECT_ID: "p", ALLOWED_ORIGINS: "https://jvnvn.github.io", VAPID_SUBJECT: "https://x.test/",
  VAPID_PUBLIC_KEY: b64u(await subtle.exportKey("raw", vapid.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey("jwk", vapid.privateKey)).d,
};
const sub = { endpoint: { stringValue: "https://fcm.googleapis.com/fcm/send/abc" }, p256dh: { stringValue: b64u(await subtle.exportKey("raw", client.publicKey)) }, auth: { stringValue: b64u(crypto.getRandomValues(new Uint8Array(16))) } };
let docs, pushed, pushes = [];
globalThis.fetch = async (url, init = {}) => {
  if (String(url).startsWith("https://firestore.googleapis.com/")) {
    if (init.headers.authorization !== "Bearer good") return new Response("{}", { status: 403 });
    const path = String(url).split("/documents/")[1];
    if (path.includes("?")) {
      const col = path.split("?")[0];
      const list = Object.entries(docs).filter(([k]) => k.startsWith(col + "/")).map(([k, f]) => ({ name: `projects/p/databases/(default)/documents/${k}`, fields: f }));
      return new Response(JSON.stringify({ documents: list }));
    }
    return docs[path] ? new Response(JSON.stringify({ fields: docs[path] })) : new Response("{}", { status: 404 });
  }
  pushed = { url, init };
  pushes.push(String(url));
  return new Response("", { status: 201 });
};
const call = (body, token = "good", origin = "https://jvnvn.github.io", path = "/notify") => worker.fetch(new Request(`https://w.test${path}`, {
  method: "POST", headers: { authorization: `Bearer ${token}`, origin, "content-type": "application/json" }, body: JSON.stringify(body),
}), env);
const note = (ageMs) => ({ uid: { stringValue: "emp1" }, title: { stringValue: "Leave approved" }, body: { stringValue: "ok" }, createdAt: { timestampValue: new Date(Date.now() - ageMs).toISOString() } });

docs = { "notifications/n1": note(1000), "pushSubs/emp1": sub };
let r = await call({ id: "n1" });
assert.equal(r.status, 200); assert.deepEqual(await r.json(), { sent: true, status: 201 });
assert.equal(pushed.url, "https://fcm.googleapis.com/fcm/send/abc");
assert.equal(pushed.init.headers["content-encoding"], "aes128gcm");
assert.match(pushed.init.headers.authorization, /^vapid t=.+, k=/);
assert.equal(r.headers.get("access-control-allow-origin"), "https://jvnvn.github.io");

r = await call({ id: "n1" }, "bad"); assert.equal(r.status, 403, "rules deny = no push");
docs["notifications/n1"] = note(11 * 60 * 1000); pushed = null;
r = await call({ id: "n1" }); assert.equal(r.status, 409); assert.equal(pushed, null, "old notices are not re-sent");
docs = { "notifications/n2": note(0) };
r = await call({ id: "n2" }); assert.deepEqual(await r.json(), { sent: false, reason: "employee has no phone subscription" });
r = await call({ id: "../users/x" }); assert.equal(r.status, 400);
r = await worker.fetch(new Request("https://w.test/notify", { method: "OPTIONS", headers: { origin: "https://evil.test" } }), env);
assert.equal(r.headers.get("access-control-allow-origin"), "https://jvnvn.github.io", "other sites are not allowed");
assert.deepEqual(plain({ a: { stringValue: "x" }, b: { integerValue: "3" } }), { a: "x", b: 3 });

// New application → every reviewer phone except the applicant's own.
const staff = (ep) => ({ ...sub, endpoint: { stringValue: ep } });
const app = (status, ageMs) => ({ uid: { stringValue: "sup1" }, employeeName: { stringValue: "Kim" }, leaveTypeName: { stringValue: "Sick Leave" },
  startDate: { stringValue: "2026-12-14" }, endDate: { stringValue: "2026-12-14" }, status: { stringValue: status },
  submittedAt: { timestampValue: new Date(Date.now() - ageMs).toISOString() } });
docs = { "leaveApplications/a1": app("FOR_SUPERVISOR_REVIEW", 1000),
  "staffPushSubs/hr1": staff("https://fcm.googleapis.com/fcm/send/hr1"), "staffPushSubs/sup1": staff("https://fcm.googleapis.com/fcm/send/sup1") };
pushes = [];
r = await call({ id: "a1" }, "good", undefined, "/notify-application");
assert.deepEqual(await r.json(), { sent: 1, of: 1 });
assert.deepEqual(pushes, ["https://fcm.googleapis.com/fcm/send/hr1"], "applicant's own phone is skipped");
docs["leaveApplications/a1"] = app("APPROVED", 1000); pushes = [];
r = await call({ id: "a1" }, "good", undefined, "/notify-application"); assert.equal(r.status, 409); assert.equal(pushes.length, 0);
docs["leaveApplications/a1"] = app("FOR_SUPERVISOR_REVIEW", 11 * 60 * 1000);
r = await call({ id: "a1" }, "good", undefined, "/notify-application"); assert.equal(r.status, 409, "old applications are not re-announced");
r = await call({ id: "a1" }, "bad", undefined, "/notify-application"); assert.equal(r.status, 403, "rules deny = no push");
console.log("push worker: all checks passed");
