/* Sample data: 24 accounts (Auth + profiles), balances, ~60 leave applications
 * spread over the past year, approvals, credit history and audit entries.
 * Admin SDK, so rules are bypassed. Safe to re-run: it upserts by email/id.
 *
 * Emulator (default):
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 node tests/seed-demo.mjs
 * Live project (creates real sign-in accounts — only on purpose):
 *   GOOGLE_APPLICATION_CREDENTIALS=key.json node tests/seed-demo.mjs --live
 */
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { seedBundle } from "../js/data/seed.js";
import { calcWorkingDays, isNonWorkingHoliday, accruedPoints } from "../js/core/rules.js";
import { LEAVE_TYPE_CODE, LEAVE_TYPE_NAME } from "../js/core/constants.js";

const live = process.argv.includes("--live");
if (!live && !process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("Refusing to run: set FIRESTORE_EMULATOR_HOST for the emulator, or pass --live on purpose.");
  process.exit(1);
}
initializeApp({ projectId: "leaveapplication-d9556" });
const db = getFirestore();
const auth = getAuth();
const PASSWORD = "Demo1234!";

// Small fixed-seed random so every run makes the same data.
let seed = 20261129;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const ref = seedBundle();
const holidays = ref.holidays.filter((h) => isNonWorkingHoliday(h.kind)).map((h) => h.date);
const offices = ref.departments.map((d) => d.name);

// [name, sex, role, office index, position]
const PEOPLE = [
  ["Maria Santos", "female", "hr_admin", 3, "HRMO IV"],
  ["Jose Dela Cruz", "male", "hr_staff", 3, "Administrative Aide VI"],
  ["Ricardo Mendoza", "male", "supervisor", 8, "Municipal Engineer"],
  ["Lorna Bautista", "female", "supervisor", 9, "Municipal Health Officer"],
  ["Ana Reyes", "female", "employee", 4, "Revenue Collection Clerk II"],
  ["Mark Villanueva", "male", "employee", 8, "Engineer II"],
  ["Cristina Ramos", "female", "employee", 9, "Nurse II"],
  ["Paolo Garcia", "male", "employee", 9, "Midwife II"],
  ["Jennifer Castillo", "female", "employee", 10, "Social Welfare Officer I"],
  ["Rodel Aquino", "male", "employee", 11, "Agricultural Technologist"],
  ["Shiela Fernandez", "female", "employee", 5, "Accounting Clerk III"],
  ["Noel Pascual", "male", "employee", 6, "Budget Officer II"],
  ["Grace Domingo", "female", "employee", 7, "Assessment Clerk II"],
  ["Arnel Soriano", "male", "employee", 12, "Planning Officer I"],
  ["Rowena Navarro", "female", "employee", 13, "Registration Officer I"],
  ["Elmer Tolentino", "male", "employee", 14, "LDRRMO II"],
  ["Marites Gonzales", "female", "employee", 0, "Executive Assistant I"],
  ["Ramon Salazar", "male", "employee", 1, "Administrative Aide IV"],
  ["Divina Lopez", "female", "employee", 2, "Board Secretary II"],
  ["Jonathan Cruz", "male", "employee", 8, "Draftsman II"],
  ["Imelda Torres", "female", "employee", 10, "Day Care Worker I"],
  ["Ferdinand Agustin", "male", "employee", 4, "Cashier I"],
  ["Lea Marquez", "female", "employee", 9, "Medical Technologist I"],
  ["Ronaldo Ignacio", "male", "employee", 11, "Farm Worker II"],
];

const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const isWorkday = (s) => { const w = new Date(`${s}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6 && !holidays.includes(s); };
const nextWorkday = (s) => { while (!isWorkday(s)) s = addDays(s, 1); return s; };
const TODAY = iso(new Date());

async function upsertAuth(email, name) {
  try { return (await auth.getUserByEmail(email)).uid; } catch { /* create */ }
  return (await auth.createUser({ email, password: PASSWORD, displayName: name })).uid;
}

// Reference data first (leave types, holidays, settings, offices).
for (const t of ref.leaveTypes) await db.doc(`leaveTypes/${t.code}`).set(t);
for (const h of ref.holidays) await db.doc(`holidays/${h.date}`).set(h);
for (const d of ref.departments) await db.doc(`departments/${d.id}`).set(d);
await db.doc("settings/app").set({ ...ref.settings, signatories: { hrmo: "Maria Santos", supervisor: "Ricardo Mendoza", mayor: "Hon. Municipal Mayor" } }, { merge: true });

const users = [];
for (const [i, [name, sex, role, off, position]] of PEOPLE.entries()) {
  const email = `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@aurora-demo.test`;
  const uid = await upsertAuth(email, name);
  const year = 2008 + (i % 17);
  const u = {
    email, name, role, sex, position, department: offices[off], status: "active",
    employeeNo: `${year}-${String(100 + i * 7).padStart(4, "0")}`,
    phone: `09${String(170000000 + i * 1234567).slice(0, 9)}`,
    dateHired: `${year}-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 27)).padStart(2, "0")}`,
    avatarColor: pick(["#4F46E5", "#0EA5E9", "#10B981", "#F59E0B", "#F43F5E", "#8B5CF6"]),
    supervisorUid: "", createdAt: new Date().toISOString(),
  };
  await db.doc(`users/${uid}`).set(u);
  await db.doc(`phoneLogins/${u.phone}`).set({ email, updatedAt: new Date() });
  users.push({ uid, ...u });
}

const TYPE_NAME = Object.fromEntries(ref.leaveTypes.map((t) => [t.code, t.name]));
const REASONS = {
  vacation: ["Family vacation in Baguio", "Attend my sister's wedding", "Personal errands in Manila", "Rest and recreation with family"],
  sick: ["Fever and flu, advised rest", "Dental surgery recovery", "Check-up and laboratory tests", "Migraine, doctor advised rest"],
  spl: ["Child's school graduation", "Enrollment of my children", "Personal milestone", "Funeral of a relative"],
  calamity: ["House damaged by Typhoon, repairs needed"],
  [LEAVE_TYPE_CODE]: ["Family matter to attend to", "Personal errand", "Medical appointment", "Rest and recovery"],
};

let apps = 0;
for (const u of users) {
  // Historical applications from the retired types. Approved ones drew from
  // the old per-type credits, kept only so this history still displays.
  const earned = { vacation: 25, sick: 15, spl: 5 };
  const used = { vacation: 0, sick: 0, spl: 0 };
  const pending = { vacation: 0, sick: 0, spl: 0 };
  const n = 2 + Math.floor(rnd() * 2);
  for (let k = 0; k < n; k++) {
    const code = pick(["vacation", "vacation", "sick", "sick", "spl", "calamity"]);
    const start = nextWorkday(addDays(TODAY, -330 + Math.floor(rnd() * 320)));
    const len = code === "spl" ? 1 + Math.floor(rnd() * 2) : 1 + Math.floor(rnd() * 3);
    let end = start;
    for (let d = 1; d < len; d++) end = nextWorkday(addDays(end, 1));
    const days = calcWorkingDays(start, end, holidays);
    const status = pick(["APPROVED", "APPROVED", "APPROVED", "APPROVED", "REJECTED", "CANCELLED"]);
    const bal = code in earned;
    if (bal && earned[code] - used[code] - pending[code] < days) continue;
    if (bal && status === "APPROVED") used[code] += days;
    const wanted = addDays(start, code === "sick" ? 2 : -7 - Math.floor(rnd() * 10));
    const filed = wanted > TODAY ? TODAY : wanted;
    const details = code === "sick" ? { care_type: pick(["outpatient", "hospital"]), illness: "As stated" }
      : ["vacation", "spl"].includes(code) ? { location: "within", where: pick(["Baguio City", "Manila", "Santiago City", "Cauayan City"]) } : {};
    const id = `demo-${u.employeeNo}-${k}`;
    const a = {
      uid: u.uid, employeeName: u.name, department: u.department, position: u.position,
      leaveTypeCode: code, leaveTypeName: TYPE_NAME[code], startDate: start, endDate: end, workingDays: days,
      reason: pick(REASONS[code]), emergencyName: "Juana Dela Paz", emergencyRelationship: "Spouse", emergencyPhone: "09181234567",
      details, status, submittedAt: new Date(`${filed}T08:30:00.000Z`), updatedAt: new Date(`${filed}T09:00:00.000Z`),
    };
    if (status === "APPROVED") a.recommendation = { decision: "approval", reason: "", byUid: users[0].uid, byName: users[0].name, at: `${filed}T10:00:00.000Z` };
    await db.doc(`leaveApplications/${id}`).set(a);
    const steps = [["SUBMISSION", u.uid, u.name, "SUBMITTED", "Application submitted"]];
    if (status === "APPROVED") steps.push(["FINAL", users[0].uid, users[0].name, "APPROVED", "Approved"]);
    if (status === "REJECTED") steps.push(["SUPERVISOR", users[2].uid, users[2].name, "REJECTED", "Office needs full staff on these dates"]);
    if (status === "CANCELLED") steps.push(["CANCELLATION", u.uid, u.name, "CANCELLED", "Cancelled"]);
    for (const [j, [step, by, byName, action, comment]] of steps.entries()) {
      await db.doc(`leaveApplications/${id}/approvals/s${j}`).set({ applicationId: id, step, approverUid: by, approverName: byName, action, comment, timestamp: new Date(`${filed}T${String(8 + j).padStart(2, "0")}:00:00.000Z`) });
    }
    if (bal && status === "APPROVED") await db.doc(`leaveBalanceTransactions/${id}-debit`).set({ uid: u.uid, leaveTypeCode: code, type: "debit", days, applicationId: id, actorUid: users[0].uid, createdAt: new Date(`${start}T09:00:00.000Z`) });
    await db.doc(`auditLogs/${id}-sub`).set({ actorUid: u.uid, action: "application_submitted", entity: "leave_application", entityId: id, createdAt: new Date(`${filed}T08:30:00.000Z`) });
    apps++;
  }
  // The current single balance: 1.5 points this month, minus one application.
  const lbStatus = pick(["FOR_SUPERVISOR_REVIEW", "APPROVED"]);
  const lbStart = nextWorkday(addDays(TODAY, 3 + Math.floor(rnd() * 20)));
  const lbId = `demo-${u.employeeNo}-balance`;
  await db.doc(`leaveApplications/${lbId}`).set({
    uid: u.uid, employeeName: u.name, department: u.department, position: u.position,
    leaveTypeCode: LEAVE_TYPE_CODE, leaveTypeName: LEAVE_TYPE_NAME, startDate: lbStart, endDate: lbStart, workingDays: 1,
    reason: pick(REASONS[LEAVE_TYPE_CODE]), emergencyName: "Juana Dela Paz", emergencyRelationship: "Spouse", emergencyPhone: "09181234567",
    details: {}, status: lbStatus, submittedAt: new Date(), updatedAt: new Date(),
  });
  await db.doc(`leaveApplications/${lbId}/approvals/s0`).set({ applicationId: lbId, step: "SUBMISSION", approverUid: u.uid, approverName: u.name, action: "SUBMITTED", comment: "Application submitted", timestamp: new Date() });
  const lbBal = { uid: u.uid, leaveTypeCode: LEAVE_TYPE_CODE, used: lbStatus === "APPROVED" ? 1 : 0, pending: lbStatus === "FOR_SUPERVISOR_REVIEW" ? 1 : 0, bonus: 0 };
  await db.doc(`leaveBalanceTransactions/${lbId}-hold`).set({ uid: u.uid, leaveTypeCode: LEAVE_TYPE_CODE, type: lbStatus === "APPROVED" ? "debit" : "hold", days: 1, applicationId: lbId, actorUid: u.uid, createdAt: new Date() });
  // A few people earned extra credits for weekend work.
  if (rnd() < 0.3) {
    const date = addDays(TODAY, -60 - Math.floor(rnd() * 100));
    lbBal.bonus += 1;
    await db.doc(`leaveBalanceTransactions/extra-${u.employeeNo}`).set({ uid: u.uid, leaveTypeCode: LEAVE_TYPE_CODE, type: "extra_work", days: 1, reason: `Extra work on ${date}: weekend relief operations`, actorUid: users[0].uid, createdAt: new Date(`${date}T17:00:00.000Z`) });
  }
  await db.doc(`leaveBalances/${u.uid}_${LEAVE_TYPE_CODE}`).set(lbBal);
  for (const code of Object.keys(earned)) {
    await db.doc(`leaveBalances/${u.uid}_${code}`).set({ uid: u.uid, leaveTypeCode: code, earned: earned[code], used: used[code], pending: pending[code] });
  }
  apps++;
  const accrual = accruedPoints({ dateHired: u.dateHired, asOf: TODAY });
  if (accrual.earned < 1) console.warn(`Check accrual for ${u.email}`);
}

console.log(`Seeded ${users.length} accounts and ${apps} applications. Password for every account: ${PASSWORD}`);
console.log(users.map((u) => `  ${u.role.padEnd(10)} ${u.email}`).join("\n"));
