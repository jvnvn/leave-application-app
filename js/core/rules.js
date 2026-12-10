/* Pure business rules. NO DOM, NO repo, NO imports from data/services.
 * All functions are timezone-safe: dates are "YYYY-MM-DD" strings compared
 * lexicographically or via core/dates.js component constructors. */

import { ACCRUAL_PER_MONTH, BALANCE_START_MONTH, LEAVE_TYPE_CODE } from "./constants.js";

export const TRANSITIONS = {
  DRAFT: ["PENDING", "CANCELLED"],
  PENDING: ["UNDER_REVIEW", "REJECTED", "CANCELLED", "APPROVED"],
  UNDER_REVIEW: ["FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"],
  FOR_SUPERVISOR_REVIEW: ["FOR_FINAL_APPROVAL", "REJECTED", "CANCELLED"],
  FOR_FINAL_APPROVAL: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: [],
  REJECTED: [],
  CANCELLED: [],
};

const CANCELLABLE = new Set(["DRAFT", "PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"]);
/** Which balance figures a deleted application still holds. Pending holds
 *  start at submission; APPROVED days sit in used; rejected/cancelled rows
 *  already released their hold, and legacy DRAFT rows never held one. */
const HOLDS_PENDING = new Set(["PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"]);
export function deletionBalanceEffect(status) {
  return { releasePending: HOLDS_PENDING.has(status), returnUsed: status === "APPROVED" };
}

export function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

export function isCancellable(status) {
  return CANCELLABLE.has(status);
}

/** Which reviewer tier may act on an undecided application right now.
 * Legacy PENDING/UNDER_REVIEW rows are resolved by HR directly (grandfathered). */
export function reviewStage(status) {
  if (status === "FOR_SUPERVISOR_REVIEW") return "supervisor";
  if (status === "FOR_FINAL_APPROVAL") return "hr";
  if (status === "PENDING" || status === "UNDER_REVIEW") return "hr";
  return null;
}

export function canReviewStage(role, status) {
  const stage = reviewStage(status);
  if (!stage) return false;
  if (role === "sys_admin") return true;
  if (stage === "supervisor") return role === "supervisor";
  return role === "hr_staff" || role === "hr_admin";
}

/** Target statuses the role may move the application to (drawer + adapter guard).
 * Filtered through canTransition so drift between the two can't offer dead actions. */
export function reviewActionsFor(role, status) {
  if (!canReviewStage(role, status)) return [];
  const targets = status === "FOR_SUPERVISOR_REVIEW" ? ["FOR_FINAL_APPROVAL", "REJECTED"] : ["APPROVED", "REJECTED"];
  return targets.filter((to) => canTransition(status, to));
}

/** Exclude Saturdays, Sundays and holidays. 0 if end < start or invalid. */
export function calcWorkingDays(startISO, endISO, holidayISOs = []) {
  if (!startISO || !endISO || endISO < startISO) return 0;
  const hol = new Set(holidayISOs || []);
  let n = 0;
  let cur = startISO;
  // String-based day walk avoids all Date/timezone pitfalls.
  while (cur <= endISO) {
    const dow = dayOfWeek(cur);
    if (dow !== 0 && dow !== 6 && !hol.has(cur)) n++;
    cur = nextDay(cur);
  }
  return n;
}

/** One employee's year, month by month: approved leave days per type and
 * worked days (working days in [fromISO, toISO] that were not leave).
 * Leave counts only its working days, so a leave across a month end or a
 * holiday is split exactly like submit counts it. */
export function yearlyLeaveSummary({ year, fromISO, toISO, apps, holidayISOs = [] }) {
  const hol = new Set(holidayISOs);
  const months = Array.from({ length: 12 }, () => ({ byType: {}, total: 0, worked: 0 }));
  const isWork = (d) => { const w = dayOfWeek(d); return w !== 0 && w !== 6 && !hol.has(d); };
  const leaveDay = new Map(); // date -> leave type code (first approved app wins)
  for (const a of apps) {
    if (a.status !== "APPROVED" || !a.startDate || !a.endDate) continue;
    const s = a.startDate > `${year}-01-01` ? a.startDate : `${year}-01-01`;
    const e = a.endDate < `${year}-12-31` ? a.endDate : `${year}-12-31`;
    for (let d = s; d <= e; d = nextDay(d)) if (isWork(d) && !leaveDay.has(d)) leaveDay.set(d, a.leaveTypeCode);
  }
  for (const [d, code] of leaveDay) {
    const m = months[+d.slice(5, 7) - 1];
    m.byType[code] = (m.byType[code] || 0) + 1;
    m.total++;
  }
  for (let d = fromISO; d && toISO && d <= toISO; d = nextDay(d)) {
    if (isWork(d) && !leaveDay.has(d)) months[+d.slice(5, 7) - 1].worked++;
  }
  const totals = { byType: {}, total: 0, worked: 0 };
  for (const m of months) {
    for (const [c, n] of Object.entries(m.byType)) totals.byType[c] = (totals.byType[c] || 0) + n;
    totals.total += m.total;
    totals.worked += m.worked;
  }
  return { months, totals };
}

/** Holiday kinds that suspend work. Everything else counts as a working day. */
export const NON_WORKING_HOLIDAY_KINDS = new Set(["regular", "special"]);

/** Missing kind keeps legacy documents non-working; unknown kinds stay working. */
export function isNonWorkingHoliday(kind) {
  return kind == null || NON_WORKING_HOLIDAY_KINDS.has(kind);
}

// Zeller-free: days-from-civil algorithm (Howard Hinnant), pure integer math.
function daysFromCivil(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function parseParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return null;
  return [+m[1], +m[2], +m[3]];
}

/** 0=Sunday..6=Saturday for a YYYY-MM-DD string, timezone-independent. */
export function dayOfWeek(iso) {
  const p = parseParts(iso);
  if (!p) return NaN;
  return (daysFromCivil(p[0], p[1], p[2]) + 4) % 7 < 0
    ? ((daysFromCivil(p[0], p[1], p[2]) + 4) % 7) + 7
    : (daysFromCivil(p[0], p[1], p[2]) + 4) % 7;
}

function civilFromDays(z) {
  z += 719468;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mth = mp + (mp < 10 ? 3 : -9);
  return [mth <= 2 ? y + 1 : y, mth, d];
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function nextDay(iso) {
  const p = parseParts(iso);
  const [y, m, d] = civilFromDays(daysFromCivil(p[0], p[1], p[2]) + 1);
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Invite / reset tokens (HR-created accounts, password recovery).
 * Pure and timezone-safe: expiry compared as ISO strings. */
export function newInviteToken() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
  }
  return `inv-${Date.now()}-${Math.floor(Math.random() * 1e12)}`;
}

export function inviteExpiry(hours = 48) {
  return new Date(Date.now() + hours * 3600e3).toISOString();
}

/** "valid" | "used" | "expired" | "invalid" */
export function inviteStatus(invite, now = new Date().toISOString()) {
  if (!invite || !invite.token) return "invalid";
  if (invite.used) return "used";
  if (invite.expiresAt && invite.expiresAt < now) return "expired";
  return "valid";
}

export function validPassword(pw) {
  return typeof pw === "string" && pw.length >= 8;
}

/** The single balance every new application draws from. */
export const BALANCE_CODES = [LEAVE_TYPE_CODE];
/** Balances the retired types still hold for their undecided applications. */
export const LEGACY_BALANCE_CODES = ["vacation", "sick", "spl"];
export function usesBalance(leaveTypeCode) {
  return BALANCE_CODES.includes(leaveTypeCode) || LEGACY_BALANCE_CODES.includes(leaveTypeCode);
}

/** "YYYY-MM-DD" or "YYYY-MM" -> "YYYY-MM"; empty when unreadable. */
export function monthOf(iso) {
  const s = String(iso || "").slice(0, 7);
  return /^\d{4}-\d{2}$/.test(s) ? s : "";
}

/** Inclusive month count: Dec -> Dec is 1, Dec -> Feb is 3. */
export function monthsBetween(fromMonth, toMonth) {
  const from = monthOf(fromMonth);
  const to = monthOf(toMonth);
  if (!from || !to) return 0;
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return Math.max(0, (ty - fy) * 12 + (tm - fm) + 1);
}

/** Accrual starts with the rollout month, or the hire month for later hires. */
export function accrualStartMonth(dateHired) {
  const hired = monthOf(dateHired);
  return hired && hired > BALANCE_START_MONTH ? hired : BALANCE_START_MONTH;
}

/** Points earned so far. ACCRUAL_PER_MONTH per month, the first month included.
 *  `asOf` is a "YYYY-MM-DD" date; the month is what matters. */
export function accruedPoints({ dateHired, asOf } = {}) {
  const startMonth = accrualStartMonth(dateHired);
  const months = monthsBetween(startMonth, asOf);
  return { startMonth, months, earned: months * ACCRUAL_PER_MONTH, perMonth: ACCRUAL_PER_MONTH };
}

/** remaining = monthly accrual + HR bonus - used - pending */
export function balancePoints(bal = {}, earned = 0) {
  return (earned || 0) + (bal.bonus || 0) - (bal.used || 0) - (bal.pending || 0);
}

/** Earned points to settle an application against. Legacy vacation/sick/spl
 *  rows keep their stored credit so historical applications can still be
 *  approved or rejected; the single balance derives ACCRUAL_PER_MONTH per month instead. */
export function earnedPointsFor(leaveTypeCode, bal = {}, dateHired = "", asOf = "") {
  if (LEGACY_BALANCE_CODES.includes(leaveTypeCode) && typeof bal.earned === "number") {
    return bal.earned;
  }
  return accruedPoints({ dateHired, asOf }).earned;
}

/** Leftover sex rules for the retired types; the single balance allows all. */
export const FEMALE_ONLY = ["maternity", "magna_carta"];
export const MALE_ONLY = ["paternity"];
export function sexAllows(leaveTypeCode, sex) {
  if (sex === "male") return !FEMALE_ONLY.includes(leaveTypeCode);
  if (sex === "female") return !MALE_ONLY.includes(leaveTypeCode);
  return true;
}

/** Leave types HR or a supervisor adds: who may pick one ("all", "female",
 *  "male"; unset sex allows all, like sexAllows). */
export function kindAllowed(kind, sex) {
  const who = (kind && kind.who) || "all";
  if (who === "female") return sex !== "male";
  if (who === "male") return sex !== "female";
  return true;
}
/** Database id for an added leave type, from its name. */
export function customKindCode(name) {
  const slug = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return slug ? `custom_${slug}` : "";
}

/** Field checks: names take no digits, numbers take no letters. */
export function isPersonName(s) {
  return /^[\p{L}][\p{L} .'-]*$/u.test(String(s || "").trim());
}
export function isPhoneNumber(s) {
  return /^\+?\d{7,15}$/.test(String(s || "").replace(/[\s-]/g, ""));
}
/** Shape Firebase Auth accepts as an email. Also catches a mobile number
 *  typed into the email field of an invite. */
export function isEmailAddress(s) {
  const v = String(s || "").trim();
  return v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}
/** One spelling per PH mobile number: "+63 917 123 4567" -> "09171234567". */
export function normalizePhone(s) {
  const d = String(s || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("63")) return "0" + d.slice(2);
  if (d.length === 10 && d.startsWith("9")) return "0" + d;
  return d;
}
/** Version code of the installed Android app, or null in a plain browser.
 *  From 1.0.6 the app opens employee.html?apk=<versionCode>; older builds
 *  only show up as an android-app:// referrer and count as 0. The first page
 *  of the session decides; later pages keep the saved value. */
export const APK_PACKAGE = "io.github.jvnvn.leaveapp";
export function installedApkCode(search, referrer, saved) {
  const q = new URLSearchParams(search || "").get("apk");
  if (q && /^\d{1,6}$/.test(q)) return Number(q);
  if (saved !== null && saved !== undefined && saved !== "") return Number(saved);
  if (String(referrer || "").startsWith(`android-app://${APK_PACKAGE}`)) return 0;
  return null;
}

/** Self-made sign-in names: 4-30 characters, lowercase letters, digits, dot
 *  or underscore, starting with a letter or digit. A name that reads as a
 *  mobile number (7-15 digits) is refused, since sign-in treats it as one. Firebase Auth needs an email, so a username signs in with a
 *  stand-in address on the reserved .invalid domain, which can never receive mail. */
export const USERNAME_DOMAIN = "users.aurora-leave.invalid";
export function isUsername(s) {
  const v = String(s || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._]{3,29}$/.test(v) && !isPhoneNumber(v);
}
export function usernameEmail(s) {
  return `${String(s || "").trim().toLowerCase()}@${USERNAME_DOMAIN}`;
}
export function isUsernameEmail(email) {
  return String(email || "").toLowerCase().endsWith(`@${USERNAME_DOMAIN}`);
}

export function isEmployeeNo(s) {
  return /^\d[\d-]{0,19}$/.test(String(s || "").trim());
}

/** remaining = earned - used - pending */
export function remaining(earned, used, pending) {
  return (earned || 0) - (used || 0) - (pending || 0);
}

export function workflowFor(leaveTypeCode, settings) {
  void leaveTypeCode;
  return (settings && settings.workflowDefault) || "hr_supervisor_final";
}

/**
 * Validate a leave application draft. Returns an array of error strings.
 * draft: { startDate, endDate, reason, emergencyName, emergencyPhone,
 *          leaveType: {code, requiresDoc}, documents, charLimit, today, holidays }
 */
export function validateApplication(draft) {
  const errs = [];
  if (!draft.startDate || !draft.endDate) errs.push("Start and end dates required");
  else if (draft.endDate < draft.startDate) errs.push("End date cannot be before start date");
  else if (draft.today) {
    // Past leave may be logged, up to one year back (same window as ahead).
    const [y, m, d] = draft.today.split("-");
    if (draft.startDate < `${+y - 1}-${m}-${d}` || draft.endDate > `${+y + 1}-${m}-${d}`) errs.push("Dates must be within one year from today");
    const off = (iso) => { const w = dayOfWeek(iso); return w === 0 || w === 6 || (draft.holidays || []).includes(iso); };
    if (off(draft.startDate)) errs.push("Start date falls on a weekend or holiday");
    if (off(draft.endDate)) errs.push("End date falls on a weekend or holiday");
  }
  if (draft.emergencyName && !isPersonName(draft.emergencyName)) errs.push("Emergency contact name must have letters only");
  const reason = (draft.reason || "").trim();
  if (!reason) errs.push("Reason is required");
  else {
    if (reason.length < 8) errs.push("Reason must be at least 8 characters");
    const lim = draft.charLimit || 500;
    if (reason.length > lim) errs.push(`Reason exceeds ${lim} characters`);
  }
  if (!draft.emergencyName || !draft.emergencyName.trim()) errs.push("Emergency contact name required");
  if (!isPhoneNumber(draft.emergencyPhone)) errs.push("Emergency phone must be 7 to 15 digits, numbers only");
  if (draft.leaveType && draft.leaveType.requiresDoc && !(draft.documents && draft.documents.length))
    errs.push("Supporting document is required for this leave type");
  return errs;
}
