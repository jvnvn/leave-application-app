/* Auth seam: signIn / signOut / onAuthChanged / currentUser / createUser /
 * sendPasswordReset / invites. Firebase Auth backed; the cached session in
 * localStorage only gates page boot — activeSession() re-validates it
 * against live Auth. */
import { repo } from "../data/repository.js";
import { firebaseCtx } from "../data/firebase-app.js";
import { inviteStatus, isPhoneNumber, normalizePhone, isEmailAddress, isPersonName, isUsername, usernameEmail, isUsernameEmail } from "../core/rules.js";
import { LEAVE_TYPE_CODE } from "../core/constants.js";

const SESSION_KEY = "lms.v1.session";
const subs = new Set();

function emit(user) {
  subs.forEach((cb) => { try { cb(user); } catch (e) { console.error(e); } });
}

function localSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setLocalSession(user) {
  try {
    if (user) localStorage.setItem(SESSION_KEY, JSON.stringify(user));
    else localStorage.removeItem(SESSION_KEY);
  } catch (e) {
    console.error(e);
  }
}

async function firebaseAuth() {
  const c = await firebaseCtx();
  return { auth: c.auth, mod: c.authMod };
}

function toPublicUser(u) {
  if (!u) return null;
  const { password: _pw, ...rest } = u;
  return rest;
}

function signInErrorMessage(err) {
  switch (err && err.code) {
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Incorrect sign-in name or password.";
    case "auth/invalid-email":
      return "Enter a valid email address.";
    case "auth/too-many-requests":
      return "Too many sign-in attempts. Try again later or reset your password.";
    case "auth/network-request-failed":
      return "Network error. Check your connection and try again.";
    case "auth/user-disabled":
      return "This account has been disabled.";
    default:
      return (err && err.message) || "Sign in failed.";
  }
}

/** Email as typed, or the email linked to a mobile number (null if none). */
export async function loginEmail(id) {
  const v = String(id || "").trim();
  if (v.includes("@")) return v;
  if (!isPhoneNumber(v)) {
    if (isUsername(v)) return usernameEmail(v);
    throw new Error("Enter your email, username, or mobile number like 09171234567.");
  }
  const link = await repo.get("phoneLogins", normalizePhone(v)).catch(() => null);
  // Old invites could store a mobile number in the email field; that link
  // can never sign in, so treat it as an unknown number.
  return link && isEmailAddress(link.email) ? link.email : null;
}

export async function signIn(idOrEmail, password) {
  const email = await loginEmail(idOrEmail);
  if (!email) throw new Error("Incorrect mobile number or password.");
  const { auth, mod } = await firebaseAuth();
  let cred;
  try {
    cred = await mod.signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    throw new Error(signInErrorMessage(err));
  }
  const profile = await repo.get("users", cred.user.uid);
  if (!profile) {
    // A self-made account waits for HR before it gets a profile.
    const req = await repo.get("accountRequests", cred.user.uid).catch(() => null);
    await mod.signOut(auth);
    if (req && req.status === "pending") throw new Error("Your account is waiting for HR approval. Try again after HR approves it.");
    if (req && req.status === "rejected") throw new Error(`HR did not approve this account${req.rejectReason ? `: ${req.rejectReason}` : "."} Ask HR for help.`);
    throw new Error("No employee profile for this login — ask HR to invite you.");
  }
  if (profile.status !== "active") {
    await mod.signOut(auth);
    throw new Error("Account is deactivated.");
  }
  const sess = { uid: cred.user.uid, email: profile.email || cred.user.email, name: profile.name || "", role: profile.role, department: profile.department || "", position: profile.position || "", employeeNo: profile.employeeNo || "", sex: profile.sex || "", phone: profile.phone || "", dateHired: profile.dateHired || "" };
  setLocalSession(sess);
  emit(sess);
  return { uid: cred.user.uid, ...toPublicUser({ id: cred.user.uid, ...profile }) };
}

export async function signOut() {
  const { auth, mod } = await firebaseAuth();
  await mod.signOut(auth);
  setLocalSession(null);
  emit(null);
}

export function onAuthChanged(cb) {
  subs.add(cb);
  return () => subs.delete(cb);
}

export function currentUser() {
  return localSession();
}

/** Page-boot session. Verifies the cached session against live Firebase Auth
 *  and clears it when stale (signed out in another tab, account deleted, or a
 *  cache left over from the retired in-browser demo mode).
 *  Never throws: on SDK/network failure it keeps the cached session so offline
 *  use still works. Result is cached per page load. */
let booting = null;
export function activeSession() {
  if (!booting) booting = validateCloudSession();
  return booting;
}

async function validateCloudSession() {
  const cached = localSession();
  let auth, mod;
  try {
    ({ auth, mod } = await firebaseAuth());
  } catch (e) {
    console.error(e);
    return cached; // SDK/CDN unavailable — don't lock the user out.
  }
  const fbUser = await firstAuthState(auth, mod, 2500);
  if (fbUser === "timeout") return cached;
  if (!fbUser) {
    if (cached) setLocalSession(null);
    return null;
  }
  let profile;
  try {
    profile = await repo.get("users", fbUser.uid);
  } catch (e) {
    console.error(e);
    return cached && cached.uid === fbUser.uid ? cached : null;
  }
  if (!profile || profile.status !== "active") {
    try { await mod.signOut(auth); } catch { /* ignore */ }
    setLocalSession(null);
    return null;
  }
  const sess = { uid: fbUser.uid, email: profile.email || fbUser.email, name: profile.name || "", role: profile.role, department: profile.department || "", position: profile.position || "", employeeNo: profile.employeeNo || "", sex: profile.sex || "", phone: profile.phone || "", dateHired: profile.dateHired || "" };
  setLocalSession(sess);
  return sess;
}

/** First Firebase Auth state, or "timeout". Firebase persists the sign-in
 *  locally, so this value decides whether the cached session is still real. */
function firstAuthState(auth, mod, ms) {
  return new Promise((resolve) => {
    let done = false;
    let unsub = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (unsub) { try { unsub(); } catch { /* ignore */ } }
      resolve(v);
    };
    try {
      unsub = mod.onAuthStateChanged(auth, (u) => finish(u || null));
    } catch (e) {
      console.error(e);
      finish("timeout");
      return;
    }
    setTimeout(() => finish("timeout"), ms);
  });
}

export async function createUser(data, actor) {
  // Admin only (callers check can(); Firestore rules enforce).
  const id = data.uid || undefined;
  const created = await repo.create("users", { ...data, status: "active" }, id);
  await repo.create("auditLogs", {}).catch(() => {});
  void actor;
  return created;
}

/** Self sign-up: makes the Firebase Auth login and a pending request that
 *  HR approves or rejects. No profile exists until HR approves, so the
 *  account cannot use the app before then. */
export async function requestAccount({ username, password, confirm, name, idNumber, sex = "", phone = "", idPhoto }) {
  const u = String(username || "").trim().toLowerCase();
  if (!isUsername(u)) throw new Error("Username: 4-30 letters, numbers, dot or underscore, starting with a letter or number. It cannot be only a phone number.");
  if (String(password || "").length < 8) throw new Error("Password must have at least 8 characters.");
  if (password !== confirm) throw new Error("Passwords do not match.");
  if (!isPersonName(name)) throw new Error("Enter your full name (letters only).");
  const idNo = String(idNumber || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]{0,29}$/.test(idNo)) throw new Error("Enter your ID number (letters, numbers and dashes only).");
  if (phone && !isPhoneNumber(phone)) throw new Error("Mobile number looks wrong, use 09171234567.");
  if (!idPhoto || !String(idPhoto).startsWith("data:image/")) throw new Error("Add a photo of your ID.");
  const email = usernameEmail(u);
  const { auth, mod } = await firebaseAuth();
  let cred;
  try {
    cred = await mod.createUserWithEmailAndPassword(auth, email, password);
  } catch (e) {
    if (e && e.code === "auth/email-already-in-use") throw new Error("That username is taken. Choose another one.");
    if (e && e.code === "auth/weak-password") throw new Error("Password is too weak. Use at least 8 characters.");
    throw new Error(signInErrorMessage(e));
  }
  try {
    await repo.create("accountRequests", {
      username: u, email, name: String(name).trim(), idNumber: idNo, sex, phone: phone ? normalizePhone(phone) : "",
      idPhoto, status: "pending", createdAt: new Date().toISOString(),
    }, cred.user.uid);
  } catch (e) {
    try { await cred.user.delete(); } catch { /* HR can remove the empty login */ }
    throw new Error(`Could not send the request (${e.message || e}). Try again.`);
  }
  await mod.signOut(auth);
  setLocalSession(null);
  return { uid: cred.user.uid, username: u };
}

/** HR decision on a sign-up request. Approve makes the employee profile and
 *  an empty Leave Balance, so the person can sign in right away. */
export async function decideAccountRequest(uid, approve, actor, { reason = "", department = "", position = "" } = {}) {
  const req = await repo.get("accountRequests", uid);
  if (!req || req.status !== "pending") throw new Error("This request was already handled.");
  const stamp = { reviewedBy: actor.uid, reviewedByName: actor.name || actor.email || "", reviewedAt: new Date().toISOString() };
  if (!approve) {
    await repo.update("accountRequests", uid, { status: "rejected", rejectReason: String(reason || "").trim().slice(0, 200), ...stamp });
  } else {
    await repo.update("accountRequests", uid, { status: "approved", ...stamp });
    try {
      await repo.create("users", {
        email: req.email, username: req.username, name: req.name, employeeNo: req.idNumber, sex: req.sex || "",
        phone: req.phone || "", department, position, role: "employee", status: "active",
        dateHired: new Date().toISOString().slice(0, 10), createdAt: new Date().toISOString(),
      }, uid);
    } catch (e) {
      await repo.update("accountRequests", uid, { status: "pending" }).catch(() => {});
      throw e;
    }
    await repo.create("leaveBalances", { uid, leaveTypeCode: LEAVE_TYPE_CODE, used: 0, pending: 0, bonus: 0 }, `${uid}_${LEAVE_TYPE_CODE}`).catch(() => {});
  }
  await repo.create("auditLogs", {
    actorUid: actor.uid, actorEmail: actor.email || "", action: approve ? "account_approved" : "account_rejected",
    entity: "user", entityId: uid, description: `${approve ? "Approved" : "Rejected"} sign-up of ${req.name} (${req.username})`,
    meta: {}, createdAt: new Date().toISOString(),
  }).catch(() => {});
}

export async function sendPasswordReset(email) {
  // Spark plan, no Functions: Auth's own reset email is the only path.
  // Same answer for unknown emails so accounts can't be enumerated.
  try {
    const address = await loginEmail(email);
    if (isUsernameEmail(address)) return { ok: true, message: "Accounts made with a username have no email. Ask HR to help you reset the password." };
    const { auth, mod } = await firebaseAuth();
    if (address) await mod.sendPasswordResetEmail(auth, address);
  } catch (err) {
    if (err && err.code === "auth/network-request-failed") throw new Error("Network error. Check your connection and try again.");
  }
  return { ok: true, message: "If the account exists, a reset email was sent. Check your inbox and spam folder, or ask HR for help." };
}

export async function setPasswordWithInvite(token, newPassword, confirm) {
  if (newPassword !== confirm) throw new Error("Passwords do not match");
  // No-Functions redemption: the invitee creates their own Auth account,
  // claims the waiting profile under their new uid, then burns the invite.
  const inv = await repo.get("invites", token);
  if (inviteStatus(inv) !== "valid") throw new Error("This link is invalid, used, or expired");
  if (!isEmailAddress(inv.email)) {
    throw new Error("This invite has a mobile number instead of an email address. Ask HR to re-add the account with a valid email.");
  }
  const { auth, mod } = await firebaseAuth();
  let cred;
  try {
    cred = await mod.createUserWithEmailAndPassword(auth, inv.email, newPassword);
  } catch (e) {
    if (e && e.code === "auth/email-already-in-use") throw new Error("This link was already used — try signing in instead.");
    if (e && e.code === "auth/invalid-email") throw new Error("That email address is not valid. Ask HR to re-send the invite.");
    throw e;
  }
  const uid = cred.user.uid;
  try {
    const pending = await repo.get("pendingProfiles", token);
    const { status: _s, createdAt: _c, ...profile } = pending || {};
    await repo.create("users", { ...profile, email: inv.email, status: "active", inviteToken: token, createdAt: new Date().toISOString() }, uid);
    try {
      await repo.remove("pendingProfiles", token);
    } catch { /* non-fatal cleanup */ }
    // The single monthly balance starts empty; 3 points accrue every month.
    try {
      await repo.create("leaveBalances", { uid, leaveTypeCode: LEAVE_TYPE_CODE, used: 0, pending: 0, bonus: 0 }, `${uid}_${LEAVE_TYPE_CODE}`);
    } catch { /* non-fatal: the first application creates it */ }
    await repo.consumeInvite({ token, newPassword });
  } catch (e) {
    try {
      await cred.user.delete();
    } catch { /* leave Auth cleanup to HR */
    }
    throw new Error(`Setup failed halfway (${e.message || e}). Ask HR to re-send the invite.`);
  }
  return { uid };
}

export async function inviteDetail(token) {
  return repo.get("invites", token);
}

export async function adminSetPassword(uid, newPassword, actor) {
  // No Functions: HR triggers Auth's reset email; nothing secret is written.
  const u = await repo.get("users", uid);
  if (!u) throw new Error("Account not found");
  const { auth, mod } = await firebaseAuth();
  await mod.sendPasswordResetEmail(auth, u.email);
  await repo.create("auditLogs", {
    actorUid: actor.uid, actorEmail: actor.email || "", action: "password_reset_admin",
    entity: "user", entityId: uid, description: `Reset email sent to ${u.email}`,
    meta: {}, createdAt: new Date().toISOString(),
  });
  return { ok: true, emailed: true };
}
