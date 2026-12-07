import { repo } from "../data/repository.js";
import { normalizePhone, isEmailAddress } from "../core/rules.js";

export async function listEmployees(limit = 500) {
  return repo.list("users", { orderBy: [["name", "asc"]], limit });
}

export async function getEmployee(uid) {
  return repo.get("users", uid);
}

/* Sign-in by mobile number: phoneLogins/{number} -> { email }. One number
 * belongs to one account; it is checked before anything is saved. */
async function phoneOwner(phone) {
  return phone ? repo.get("phoneLogins", phone).catch(() => null) : null;
}
/** A phone link written for an invite that used a mobile number as the email
 *  can never belong to a real account, so a corrected invite may replace it. */
function isDeadPhoneLink(owner) {
  return Boolean(owner) && !isEmailAddress(owner.email);
}
async function assertPhoneFree(phone, email) {
  const owner = await phoneOwner(phone);
  if (owner && owner.email !== email && !isDeadPhoneLink(owner)) {
    throw new Error("This mobile number is already used by another account");
  }
}
async function linkPhone(phone, email, oldPhone) {
  if (phone) {
    const owner = await phoneOwner(phone);
    if (!owner) {
      await repo.create("phoneLogins", { email, updatedAt: new Date() }, phone);
    } else if (isDeadPhoneLink(owner)) {
      // Updates cannot change the email, so replace the dead link.
      await repo.remove("phoneLogins", phone);
      await repo.create("phoneLogins", { email, updatedAt: new Date() }, phone);
    }
  }
  if (oldPhone && oldPhone !== phone) {
    const old = await phoneOwner(oldPhone);
    if (old && old.email === email) await repo.remove("phoneLogins", oldPhone);
  }
}

export async function saveEmployee(data, id) {
  if (id) {
    const before = data.phone !== undefined ? await repo.get("users", id) : null;
    const patch = before ? { ...data, phone: normalizePhone(data.phone) } : data;
    if (before) await assertPhoneFree(patch.phone, before.email);
    await repo.update("users", id, patch);
    if (before) await linkPhone(patch.phone, before.email, normalizePhone(before.phone));
    return id;
  }
  return repo.create("users", { status: "active", ...(data || {}) });
}

/** HR creates an account: user has NO password until the invite link is used. */
export async function inviteEmployee(data, createdBy) {
  const email = String(data.email || "").toLowerCase().trim();
  if (!isEmailAddress(email)) {
    throw new Error("Email must be an address like name@example.com, not a mobile number");
  }
  const phone = normalizePhone(data.phone);
  await assertPhoneFree(phone, email);
  const res = await repo.inviteUser({ userData: { ...data, phone, createdBy: (createdBy && createdBy.uid) || "" } });
  await linkPhone(phone, email, "");
  return res;
}

export function inviteLink(token) {
  const base = location.pathname.replace(/[^/]*$/, "");
  return `${location.origin}${base}invite.html?token=${token}`;
}

export async function setStatus(uid, status) {
  await repo.update("users", uid, { status });
}

export async function listDepartments() {
  return repo.list("departments", { limit: 50 });
}
