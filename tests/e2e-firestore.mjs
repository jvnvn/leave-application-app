/* Firestore end-to-end verification (emulator). Drives the REAL app modules
 * in a headless browser through the full role flow and asserts every step.
 * Needs: emulators running, app served at APP_URL, playwright installed.
 *   $env:APP_URL="http://127.0.0.1:8000/index.html?emulator=1"
 *   node tests/e2e-firestore.mjs
 */
import { chromium } from "playwright";

const APP_URL = process.env.APP_URL || "http://127.0.0.1:8000/index.html?emulator=1";
const results = [];
const ok = (name, cond, extra = "") => {
  results.push([cond ? "PASS" : "FAIL", `${name}${extra ? " — " + extra : ""}`]);
  if (!cond) console.log("FAIL:", name, extra);
};

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(APP_URL);
await page.waitForFunction(() => window.location.href.includes("login.html"), null, { timeout: 30000 });
// Blank module playground on the same origin (fresh module state per reload).
await page.goto("http://127.0.0.1:8000/tests/blank.html?emulator=1");

const run = (fn, ...args) => page.evaluate(fn, ...args);

const out = await run(async () => {
  const RUN = Date.now() % 1000000;
  const R = [];
  const t = (n, c, x = "") => R.push([c ? "PASS" : "FAIL", n + (x ? " — " + x : "")]);
  const { repo } = await import("/js/data/repository.js");
  const auth = await import("/js/services/auth.js");
  const leaves = await import("/js/services/leaves.js");
  const balances = await import("/js/services/balances.js");
  const approvals = await import("/js/services/approvals.js");
  const files = await import("/js/services/files.js");
  const audit = await import("/js/services/audit.js");
  const leaveTypes = await import("/js/services/leaveTypes.js");
  const { LEAVE_TYPE_CODE } = await import("/js/core/constants.js");

  try {
    // 1. Admin sign-in (bootstrapped) + seed reference data.
    const admin = await auth.signIn("admin@example.com", "Admin123!");
    t("admin sign-in, role sys_admin", admin.role === "sys_admin", admin.role);
    await repo.seedReferenceData();
    const types = await repo.list("leaveTypes", { limit: 20 });
    t("seed: one active leave type", types.filter((x) => x.active !== false).length === 1 && types.some((x) => (x.code || x.id) === LEAVE_TYPE_CODE), String(types.length));
    const hols = await repo.list("holidays", { limit: 50 });
    t("seed: 33 holidays", hols.length === 33, String(hols.length));
    t("seed: includes observances", hols.some((h) => h.kind === "observance"));
    t(
      "seed: 20 non-working dates",
      hols.filter((h) => h.kind === "regular" || h.kind === "special").length === 20,
      String(hols.filter((h) => h.kind === "regular" || h.kind === "special").length)
    );
    const settings = await repo.get("settings", "app");
    const holidaysSvc = await import("/js/services/holidays.js");
    const rules = await import("/js/core/rules.js");
    const nonWorkingDates = await holidaysSvc.holidayDates();
    t(
      "holidayDates: includes declared holidays",
      nonWorkingDates.includes("2026-04-02") && nonWorkingDates.includes("2026-12-24"),
      String(nonWorkingDates.length)
    );
    t(
      "holidayDates: excludes working kinds",
      !nonWorkingDates.includes("2026-07-27") && !nonWorkingDates.includes("2026-11-17")
    );
    const holyWeek = rules.calcWorkingDays("2026-04-02", "2026-04-04", nonWorkingDates);
    t("working days: Holy Week counts zero", holyWeek === 0, String(holyWeek));
    const pagbasa = rules.calcWorkingDays("2026-11-26", "2026-11-27", nonWorkingDates);
    t("working days: Araw ng Pagbasa counts two", pagbasa === 2, String(pagbasa));
    t("seed: settings/app", !!settings && settings.charLimit === 500);

    const qaType = `qa_type_${RUN}`;
    await leaveTypes.createLeaveType(qaType, { name: "QA Leave", active: true, requiresDoc: false, maxDays: 5, description: "temporary" }, admin);
    const qaCreated = await leaveTypes.getLeaveType(qaType);
    t("hr can create leave type", !!qaCreated && qaCreated.name === "QA Leave" && qaCreated.code === qaType);
    let duplicateType = false;
    try {
      await leaveTypes.createLeaveType(qaType, { name: "Duplicate", maxDays: 1 }, admin);
    } catch { duplicateType = true; }
    t("duplicate leave type code rejected", duplicateType);
    await leaveTypes.saveLeaveType(qaType, { name: "QA Leave Updated", active: false, requiresDoc: true, maxDays: 7, description: "temporary" }, admin);
    const qaEdited = await leaveTypes.getLeaveType(qaType);
    t("leave type update persists", qaEdited.name === "QA Leave Updated" && qaEdited.active === false && qaEdited.maxDays === 7);
    await repo.create("leaveBalances", { uid: admin.uid, leaveTypeCode: qaType, earned: 1, used: 0, pending: 0 }, `${admin.uid}_${qaType}`);
    let usedTypeBlocked = false;
    try { await leaveTypes.removeLeaveType(qaType, admin); } catch { usedTypeBlocked = true; }
    t("leave type with balances cannot be removed", usedTypeBlocked);
    await repo.remove("leaveBalances", `${admin.uid}_${qaType}`);
    await leaveTypes.removeLeaveType(qaType, admin);
    t("unused leave type removed", (await leaveTypes.getLeaveType(qaType)) === null);

    // 2. HR-style invite -> redeem -> login (full Auth account creation).
    const supEmail = `supervisor${RUN}@example.com`;
    const { token } = await repo.inviteUser({ userData: { email: supEmail, name: "Sam Supervisor", role: "supervisor", department: "Engineering", position: "Team Lead" } });
    t("invite created, no users doc yet", (await repo.list("users", { where: [["email", "==", supEmail]], limit: 5 })).length === 0);
    const pub = await repo.get("invites", token);
    t("invite readable pre-auth (link holder)", !!pub && pub.email === supEmail);
    await auth.signOut();
    const { uid: supUid } = await auth.setPasswordWithInvite(token, "Sup12345", "Sup12345");
    t("redeem creates Auth user + profile", !!supUid);
    const supProfile = await repo.get("users", supUid);
    t("users/{uid} === auth uid, role kept", !!supProfile && supProfile.role === "supervisor", supProfile && supProfile.role);
    t("invited profile id is canonical uid", supProfile && supProfile.id === supUid, supProfile && supProfile.id);
    t("invite burned", (await repo.get("invites", token)).used === true);
    t("starter balance seeded", (await repo.list("leaveBalances", { where: [["uid", "==", supUid]] })).length === 1);
    const sup = await auth.signIn(supEmail, "Sup12345");
    t("supervisor login works", sup.role === "supervisor");

    // 3. Submit with attachment (small file, base64 path).
    const file = new File(["hello-leave-doc"], "note.pdf", { type: "application/pdf" });
    const meta = await files.upload(file, `leave-documents/${supUid}/draft-test/note.pdf`);
    t("upload ok (base64, Spark)", !!meta.path);
    const { id: appId, workingDays } = await leaves.submitLeave({
      uid: supUid, employeeName: "Sam Supervisor", department: "Engineering", position: "Team Lead",
      leaveTypeCode: LEAVE_TYPE_CODE, startDate: "2026-11-04", endDate: "2026-11-04",
      reason: "Family trip out of town", emergencyName: "Ana", emergencyRelationship: "Spouse",
      emergencyPhone: "+639170000000", details: {},
    }, [{ fileName: "note.pdf", path: meta.path, size: meta.size, mimeType: meta.mimeType }]);
    t("submit holds 1 day", workingDays === 1, String(workingDays));
    const bal = (await repo.list("leaveBalances", { where: [["uid", "==", supUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("hold in pending", bal.pending === 1 && bal.used === 0, JSON.stringify({ p: bal.pending, u: bal.used }));
    const det = await leaves.applicationDetail(appId);
    t("detail: approval + doc readable", det.approvals.length === 1 && det.documents.length === 1);
    t("doc downloads as data URL", (await files.getUrl(meta.path)).startsWith("data:"));

    // 4. Rules: supervisor cannot write balances or read others' apps.
    await auth.signOut();
    await auth.signIn("admin@example.com", "Admin123!");
    let denied = false;
    try { await repo.update("leaveBalances", `${supUid}_${LEAVE_TYPE_CODE}`, { bonus: 5 }); } catch { denied = true; }
    t("admin CAN adjust the bonus (control)", !denied);
    let earnedLocked = false;
    try { await repo.update("leaveBalances", `${supUid}_${LEAVE_TYPE_CODE}`, { earned: 999 }); } catch { earnedLocked = true; }
    t("stored earned stays locked (derived)", earnedLocked);
    await auth.signOut();
    await auth.signIn(supEmail, "Sup12345");
    denied = false;
    try { await repo.update("leaveBalances", `${supUid}_${LEAVE_TYPE_CODE}`, { bonus: 99 }); } catch { denied = true; }
    t("non-HR balance write denied", denied);

    // 5. Two-stage approval: supervisor stage first, then HR final.
    const adminActs = { uid: admin.uid, name: "System Administrator", role: "sys_admin" };
    const supActs = { uid: supUid, name: "Sam Supervisor", role: "supervisor" };
    // 5a. HR staff cannot act while the app is with the supervisor.
    await auth.signOut();
    await auth.signIn("admin@example.com", "Admin123!");
    const hrEmail = `hr${RUN}@example.com`;
    const hrInv = await repo.inviteUser({ userData: { email: hrEmail, name: "Hera Staff", role: "hr_staff", department: "HR", position: "Officer" } });
    await auth.signOut();
    const { uid: hrUid } = await auth.setPasswordWithInvite(hrInv.token, "Hr123456", "Hr123456");
    await auth.signIn(hrEmail, "Hr123456");
    const hrActs = { uid: hrUid, email: hrEmail, role: "hr_staff" };
    const hrType = `qa_hr_${RUN}`;
    await leaveTypes.createLeaveType(hrType, { name: "HR QA Leave", active: true, requiresDoc: false, maxDays: 2 }, hrActs);
    t("hr_staff can create leave type", (await leaveTypes.getLeaveType(hrType)) !== null);
    await leaveTypes.removeLeaveType(hrType, hrActs);
    t("hr_staff can remove unused leave type", (await leaveTypes.getLeaveType(hrType)) === null);
    let hrClientDenied = false;
    try { await approvals.review(appId, "FOR_FINAL_APPROVAL", { uid: hrUid, role: "hr_staff" }, ""); } catch { hrClientDenied = true; }
    t("hr cannot act at supervisor stage (client guard)", hrClientDenied);
    let hrRulesDenied = false;
    try { await repo.update("leaveApplications", appId, { status: "FOR_FINAL_APPROVAL" }); } catch { hrRulesDenied = true; }
    t("hr cannot act at supervisor stage (rules)", hrRulesDenied);
    let hrProfileEdit = true;
    try { await repo.update("users", supUid, { employeeNo: "2024-0001", sex: "male", dateHired: "2024-01-15", phone: "09171234567" }); } catch { hrProfileEdit = false; }
    t("hr_staff can set ID no., sex, hire date, mobile", hrProfileEdit);
    // Sign-in by mobile number.
    const employees = await import("/js/services/employees.js");
    const supPhone = `0917${String(RUN).padStart(7, "0")}`;
    await employees.saveEmployee({ phone: `+63 ${supPhone.slice(1)}` }, supUid);
    t("saving a mobile number links it for sign-in", ((await repo.get("phoneLogins", supPhone)) || {}).email === supEmail);
    let dupPhone = false;
    try { await employees.saveEmployee({ phone: supPhone }, hrUid); } catch (e) { dupPhone = /already used/.test(e.message); }
    t("one mobile number cannot belong to two accounts", dupPhone);
    await auth.signOut();
    const byPhone = await auth.signIn(supPhone, "Sup12345");
    t("sign in with mobile number + password", byPhone.uid === supUid, byPhone.role);
    await auth.signOut();
    let badPhone = false;
    try { await auth.signIn(supPhone, "wrong-pass"); } catch (e) { badPhone = /Incorrect/.test(e.message); }
    t("wrong password with mobile number refused", badPhone);
    await auth.signIn(hrEmail, "Hr123456");
    // A second supervisor reviews Sam's application: nobody reviews their own.
    const revEmail = `rev${RUN}@example.com`;
    const revInv = await repo.inviteUser({ userData: { email: revEmail, name: "Rita Reviewer", role: "supervisor", department: "Engineering", position: "Lead" } });
    await auth.signOut();
    const { uid: revUid } = await auth.setPasswordWithInvite(revInv.token, "Rev12345", "Rev12345");
    const revActs = { uid: revUid, name: "Rita Reviewer", role: "supervisor" };
    // 5b. Applicant cannot review their own application.
    await auth.signIn(supEmail, "Sup12345");
    let ownClient = false;
    try { await approvals.review(appId, "FOR_FINAL_APPROVAL", supActs, ""); } catch { ownClient = true; }
    t("supervisor cannot review own application (client guard)", ownClient);
    let ownRules = false;
    try { await repo.update("leaveApplications", appId, { status: "FOR_FINAL_APPROVAL" }); } catch { ownRules = true; }
    t("supervisor cannot review own application (rules)", ownRules);
    let ownRec = false;
    try { await repo.update("leaveApplications", appId, { recommendation: { decision: "approval" } }); } catch { ownRec = true; }
    t("applicant cannot write own recommendation (rules)", ownRec);
    // 5c. Reviewer supervisor: stage-skip + rule probes, then forward to HR.
    await auth.signOut();
    await auth.signIn(revEmail, "Rev12345");
    let delAdmin = false;
    try { await repo.remove("users", admin.uid); } catch { delAdmin = true; }
    t("supervisor cannot delete the sys_admin profile (rules)", delAdmin);
    let recreateBal = false;
    try { await repo.create("leaveBalances", { uid: supUid, leaveTypeCode: LEAVE_TYPE_CODE, used: 0, pending: 0, bonus: 5 }, `${supUid}_fake`); } catch { recreateBal = true; }
    t("supervisor cannot create leave credits (rules)", recreateBal);
    let supSkip = false;
    try { await approvals.review(appId, "APPROVED", revActs, "skip"); } catch { supSkip = true; }
    t("supervisor cannot shortcut to APPROVED (client guard)", supSkip);
    let supSelfApprove = false;
    try { await repo.update("leaveApplications", appId, { status: "APPROVED" }); } catch { supSelfApprove = true; }
    t("supervisor cannot skip stage (rules)", supSelfApprove);
    await approvals.review(appId, "FOR_FINAL_APPROVAL", revActs, "");
    t("forwarded to HR for final approval", (await repo.get("leaveApplications", appId)).status === "FOR_FINAL_APPROVAL");
    let supAtHrStage = false;
    try { await approvals.review(appId, "APPROVED", revActs, "x"); } catch { supAtHrStage = true; }
    t("supervisor cannot act at HR stage (client guard)", supAtHrStage);
    let supRulesAtHr = false;
    try { await repo.update("leaveApplications", appId, { status: "APPROVED" }); } catch { supRulesAtHr = true; }
    t("supervisor cannot act at HR stage (rules)", supRulesAtHr);
    let supRec = false;
    try { await approvals.recommend(appId, "approval", "", revActs); } catch { supRec = true; }
    t("supervisor cannot write the HR recommendation (rules)", supRec);
    // 5d. HR final approval + reject-requires-comment.
    await auth.signOut();
    await auth.signIn("admin@example.com", "Admin123!");
    let needComment = false;
    try { await approvals.review(appId, "REJECTED", adminActs, ""); } catch { needComment = true; }
    t("reject without comment refused", needComment);
    let noReason = false;
    try { await approvals.recommend(appId, "disapproval", "", adminActs); } catch { noReason = true; }
    t("disapproval recommendation needs a reason", noReason);
    await approvals.recommend(appId, "approval", "", adminActs);
    const recd = await repo.get("leaveApplications", appId);
    t("HR recommendation saved, status unchanged", recd.recommendation && recd.recommendation.decision === "approval" && recd.status === "FOR_FINAL_APPROVAL");
    await approvals.review(appId, "APPROVED", adminActs, "Enjoy!");
    const bal2 = (await repo.list("leaveBalances", { where: [["uid", "==", supUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("approve moves pending->used", bal2.used === 1 && bal2.pending === 0, JSON.stringify({ p: bal2.pending, u: bal2.used }));

    // 6. Second app: reject releases hold; third: cancel releases hold.
    await auth.signOut();
    await auth.signIn(supEmail, "Sup12345");
    const r2 = await leaves.submitLeave({
      uid: supUid, employeeName: "Sam Supervisor", department: "Engineering", position: "Team Lead",
      leaveTypeCode: LEAVE_TYPE_CODE, startDate: "2026-11-09", endDate: "2026-11-09",
      reason: "Flu, need one day rest", emergencyName: "Ana", emergencyRelationship: "Spouse",
      emergencyPhone: "+639170000000", details: {},
    }, [{ fileName: "x.pdf", path: meta.path, size: 1, mimeType: "application/pdf" }]);
    await auth.signOut();
    await auth.signIn("admin@example.com", "Admin123!");
    await approvals.review(r2.id, "REJECTED", adminActs, "Need med cert");
    const bal3 = (await repo.list("leaveBalances", { where: [["uid", "==", supUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("reject releases hold", bal3.pending === 0 && bal3.used === 1);
    await auth.signOut();
    await auth.signIn(supEmail, "Sup12345");
    const r3 = await leaves.submitLeave({
      uid: supUid, employeeName: "Sam Supervisor", department: "Engineering", position: "Team Lead",
      leaveTypeCode: LEAVE_TYPE_CODE, startDate: "2026-11-16", endDate: "2026-11-16",
      reason: "Personal errand day off", emergencyName: "Ana", emergencyRelationship: "Spouse",
      emergencyPhone: "+639170000000", details: {},
    }, []);
    const splHeld = (await repo.list("leaveBalances", { where: [["uid", "==", supUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("single balance holds the request", splHeld.pending === 1, String(splHeld.pending));
    await leaves.cancelLeave(r3.id, { uid: supUid });
    const bal4 = (await repo.list("leaveBalances", { where: [["uid", "==", supUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("cancel releases hold", bal4.pending === 0);

    // 7. Password reset email (emulator logs it) + deletion four-eyes.
    const pr = await auth.sendPasswordReset(supEmail);
    t("reset flow ok", !!pr.ok);
    await auth.signOut();
    await auth.signIn("admin@example.com", "Admin123!");
    const { requestId } = await repo.requestDeletion({ uid: supUid, actor: { uid: admin.uid, role: "sys_admin" } });
    let selfNo = false;
    try { await repo.confirmDeletion({ requestId, actor: { uid: admin.uid, role: "sys_admin" } }); } catch { selfNo = true; }
    t("requester cannot self-confirm", selfNo);
    const sup2Email = `sup2-${RUN}@example.com`;
    const inv2 = await repo.inviteUser({ userData: { email: sup2Email, name: "Sup Two", role: "supervisor", department: "Engineering", position: "Lead" } });
    await auth.signOut();
    await auth.setPasswordWithInvite(inv2.token, "Sup23456", "Sup23456");
    const sup2 = await auth.signIn(sup2Email, "Sup23456");
    await repo.confirmDeletion({ requestId, actor: { uid: sup2.uid, role: "supervisor" } });
    t("supervisor confirm deletes account", (await repo.get("users", supUid)) === null);
    t("deleting an account frees its mobile number", (await repo.get("phoneLogins", supPhone)) === null);

    // 8. Audit trail (as admin — audit is HR-admin-only) + persistence.
    await auth.signOut();
    await auth.signIn("admin@example.com", "Admin123!");
    // Admin files a private app so privacy probes have a target. The fixed
    // emulator admin keeps unused holds across reruns, so top up first.
    await balances.adjust(admin.uid, LEAVE_TYPE_CODE, 10, "E2E privacy fixture headroom", admin, "adjust");
    const privApp = await leaves.submitLeave({
      uid: admin.uid, employeeName: "System Administrator", department: "HR", position: "A",
      leaveTypeCode: LEAVE_TYPE_CODE, startDate: "2026-12-01", endDate: "2026-12-01",
      reason: "Private admin leave case", emergencyName: "A", emergencyPhone: "+63917", details: {},
    }, []);
    // A plain employee must not read others' apps, touch earned credits, or list users.
    const empEmail = `emp${RUN}@example.com`;
    const empInv = await repo.inviteUser({ userData: { email: empEmail, name: "Emp Loyee", role: "employee", department: "Ops", position: "Staff", sex: "male" } });
    // An invitee must not pick a higher role than HR gave them.
    const rogueEmail = `rogue${RUN}@example.com`;
    const rogueInv = await repo.inviteUser({ userData: { email: rogueEmail, name: "Rogue", role: "employee", department: "Ops", position: "Staff" } });
    await auth.signOut();
    const { firebaseCtx } = await import("/js/data/firebase-app.js");
    const fb = await firebaseCtx();
    const rogue = await fb.authMod.createUserWithEmailAndPassword(fb.auth, rogueEmail, "Rogue1234");
    let roleDenied = false;
    try { await repo.create("users", { email: rogueEmail, name: "Rogue", role: "hr_admin", status: "active", inviteToken: rogueInv.token }, rogue.user.uid); } catch { roleDenied = true; }
    t("invitee cannot pick a higher role (rules)", roleDenied);
    await rogue.user.delete();
    await auth.signOut();
    const { uid: empUid } = await auth.setPasswordWithInvite(empInv.token, "Emp12345", "Emp12345");
    await auth.signIn(empEmail, "Emp12345");
    let p1 = false, p2 = false, p3 = false;
    try { await repo.get("leaveApplications", privApp.id); } catch { p1 = true; }
    t("employee cannot read another's application", p1);
    try { await repo.update("leaveBalances", `${admin.uid}_${LEAVE_TYPE_CODE}`, { bonus: 999 }); } catch { p2 = true; }
    t("employee cannot add their own credits", p2);
    try { await repo.list("users", { limit: 5 }); } catch { p3 = true; }
    t("employee cannot list users", p3);
    let p4 = false;
    try { await repo.update("leaveApplications", privApp.id, { status: "APPROVED" }); } catch { p4 = true; }
    t("employee cannot approve an application (rules)", p4);
    const qaEmpType = `qa_emp_${RUN}`;
    let empTypeDenied = false;
    try { await leaveTypes.createLeaveType(qaEmpType, { name: "Employee QA Leave", maxDays: 1 }, { uid: empUid, email: empEmail, role: "employee" }); } catch { empTypeDenied = true; }
    t("employee cannot create leave type (rules)", empTypeDenied);
    let skipSup = false, fakeNotice = false, fakeAudit = false;
    try {
      await repo.create("leaveApplications", { uid: empUid, leaveTypeCode: LEAVE_TYPE_CODE, startDate: "2026-12-14", endDate: "2026-12-18", workingDays: 0, status: "PENDING" });
    } catch { skipSup = true; }
    t("employee cannot file straight to HR (rules)", skipSup);
    let phoneHijack = false, phoneList = false;
    try { await repo.create("phoneLogins", { email: empEmail }, "09990000000"); } catch { phoneHijack = true; }
    t("employee cannot link a mobile number (rules)", phoneHijack);
    try { await repo.list("phoneLogins", { limit: 5 }); } catch { phoneList = true; }
    t("nobody can list mobile numbers (rules)", phoneList);
    try { await repo.create("notifications", { uid: admin.uid, title: "Leave approved", body: "", type: "leave", read: false }); } catch { fakeNotice = true; }
    t("employee cannot notify other users (rules)", fakeNotice);
    try { await repo.create("auditLogs", { actorUid: admin.uid, action: "fake", entity: "user", entityId: "x" }); } catch { fakeAudit = true; }
    t("employee cannot write audit entries as someone else (rules)", fakeAudit);
    // Regression: employee submit must be allowed end-to-end (hold ledger row
    // is owned by the employee; rules previously demanded reviewer on create).
    const empApp = await leaves.submitLeave({
      uid: empUid, employeeName: "Emp Loyee", department: "Ops", position: "Staff",
      leaveTypeCode: LEAVE_TYPE_CODE, leaveKind: "sick", leaveKindName: "Sick Leave", startDate: "2026-12-10", endDate: "2026-12-10",
      reason: "Personal errand day off", emergencyName: "Ana", emergencyRelationship: "Sibling",
      emergencyPhone: "+639170000000", details: {},
    }, []);
    t("employee submit works (ledger hold owned by employee)", (await repo.get("leaveApplications", empApp.id)).status === "FOR_SUPERVISOR_REVIEW");
    const empBal = (await repo.list("leaveBalances", { where: [["uid", "==", empUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("employee hold recorded in own balance", empBal.pending === 1);
    const empAppDoc = await repo.get("leaveApplications", empApp.id);
    t("chosen leave type saved and shown, points from the one balance", empAppDoc.leaveKind === "sick" && empAppDoc.leaveTypeName === "Sick Leave" && empAppDoc.leaveTypeCode === LEAVE_TYPE_CODE, JSON.stringify({ k: empAppDoc.leaveKind, n: empAppDoc.leaveTypeName }));
    await auth.signOut();
    // Supervisors give points to employees (monthly accrual still applies), never to themselves.
    await auth.signIn(sup2Email, "Sup23456");
    const sup2Acts = { uid: sup2.uid, name: "Sup Two", role: "supervisor" };
    const adj = await balances.adjust(empUid, LEAVE_TYPE_CODE, 1.5, "E2E supervisor credit", sup2Acts, "adjust");
    t("giving points returns the notice id for the phone push", !!(adj && adj.notificationId));
    const empBal2 = (await repo.list("leaveBalances", { where: [["uid", "==", empUid], ["leaveTypeCode", "==", LEAVE_TYPE_CODE]] }))[0];
    t("supervisor can give an employee points", (empBal2.bonus || 0) === (empBal.bonus || 0) + 1.5, JSON.stringify(empBal2));
    const ptsNote = (await repo.list("notifications", { where: [["uid", "==", empUid]], limit: 100 })).find((n) => n.title === "Points received" && n.type === "points");
    t("employee is notified of points received", !!ptsNote && /\+1\.5 points/.test(ptsNote.body), ptsNote && ptsNote.body);
    let selfCredit = false;
    try { await balances.adjust(sup2.uid, LEAVE_TYPE_CODE, 5, "self", sup2Acts, "adjust"); } catch { selfCredit = true; }
    t("supervisor cannot give themselves points (rules)", selfCredit);
    const kinds = await import("/js/services/leaveKinds.js");
    const kName = `Wellness Leave ${RUN}`;
    const kCode = await kinds.addLeaveKind({ name: kName, who: "female" }, sup2Acts);
    const kList = await kinds.listLeaveKinds();
    t("supervisor can add a leave type", kList.some((k) => k.code === kCode && k.name === kName && k.who === "female" && !k.builtIn), kCode);
    let kDup = "";
    try { await kinds.addLeaveKind({ name: kName.toUpperCase() }, sup2Acts); } catch (e) { kDup = e.message; }
    t("duplicate leave type refused", /already exists/.test(kDup), kDup);
    let kOverwrite = false;
    try { await repo.create("leaveKinds", { name: "Hacked", who: "all", active: true, createdBy: sup2.uid, createdAt: new Date().toISOString() }, kCode); } catch { kOverwrite = true; }
    t("added leave type cannot be overwritten (rules)", kOverwrite);
    await auth.signOut();

    // Self sign-up: request, wait for HR, approve or reject.
    const fbc = await (await import("/js/data/firebase-app.js")).firebaseCtx();
    const bigPhoto = "data:image/jpeg;base64," + "A".repeat(600000);
    const suName = `${RUN}ana`, suBad = `bad${RUN}`; // suName starts with digits
    const suReq = { username: suName, password: "Signup123", confirm: "Signup123", name: "Ana Signup", idNumber: "ID-77", sex: "female", phone: "09170001111", idPhoto: bigPhoto };
    const su = await auth.requestAccount(suReq);
    t("sign-up request sent (600 KB photo)", su.username === suName);
    let taken = "";
    try { await auth.requestAccount(suReq); } catch (e) { taken = e.message; }
    t("sign-up: taken username refused", /taken/.test(taken), taken);
    let waitMsg = "";
    try { await auth.signIn(suName, "Signup123"); } catch (e) { waitMsg = e.message; }
    t("sign-up: cannot sign in before approval", /waiting for HR/.test(waitMsg), waitMsg);
    await fbc.authMod.signInWithEmailAndPassword(fbc.auth, rules.usernameEmail(suName), "Signup123");
    let selfApprove = false, selfProfile = false, selfList = false;
    try { await repo.update("accountRequests", su.uid, { status: "approved" }); } catch { selfApprove = true; }
    try { await repo.create("users", { email: rules.usernameEmail(suName), role: "employee", status: "active" }, su.uid); } catch { selfProfile = true; }
    try { await repo.list("accountRequests", { limit: 5 }); } catch { selfList = true; }
    t("sign-up: applicant cannot approve, make a profile, or list requests (rules)", selfApprove && selfProfile && selfList, JSON.stringify({ selfApprove, selfProfile, selfList }));
    await fbc.authMod.signOut(fbc.auth);
    const bad = await auth.requestAccount({ ...suReq, username: suBad, name: "Bad Signup" });
    const hr = await auth.signIn("admin@example.com", "Admin123!");
    const pendingSu = await repo.list("accountRequests", { where: [["status", "==", "pending"]], limit: 50 });
    t("HR sees pending sign-ups with ID photo", pendingSu.some((r) => r.id === su.uid && r.idPhoto === bigPhoto && r.idNumber === "ID-77"));
    await auth.decideAccountRequest(su.uid, true, hr, { department: "Ops", position: "Clerk" });
    await auth.decideAccountRequest(bad.uid, false, hr, { reason: "ID photo is not clear" });
    const suProf = await repo.get("users", su.uid);
    t("approve makes an employee profile", suProf && suProf.role === "employee" && suProf.employeeNo === "ID-77" && suProf.department === "Ops", JSON.stringify(suProf && { role: suProf.role, no: suProf.employeeNo }));
    let again = "";
    try { await auth.decideAccountRequest(su.uid, false, hr); } catch (e) { again = e.message; }
    t("a handled request cannot be decided twice", /already handled/.test(again), again);
    await auth.signOut();
    const suIn = await auth.signIn(suName.toUpperCase(), "Signup123");
    t("approved sign-up signs in with username (any case)", suIn.role === "employee" && suIn.name === "Ana Signup", suIn.role);
    const subDoc = { endpoint: "https://fcm.googleapis.com/fcm/send/e2e", p256dh: "BKey", auth: "auth1", updatedAt: new Date().toISOString() };
    let ownSub = true, otherSub = false, badSub = false;
    try { await repo.create("pushSubs", subDoc, su.uid); } catch { ownSub = false; }
    try { await repo.create("pushSubs", subDoc, empUid); } catch { otherSub = true; }
    try { await repo.create("pushSubs", { ...subDoc, endpoint: "http://evil.test/x" }, su.uid); } catch { badSub = true; }
    t("push subscription: own saves, others' and non-https refused (rules)", ownSub && otherSub && badSub, JSON.stringify({ ownSub, otherSub, badSub }));
    let empStaffSub = false, empListStaff = true;
    try { await repo.create("staffPushSubs", { ...subDoc, role: "employee" }, su.uid); } catch { empStaffSub = true; }
    try { await repo.list("staffPushSubs", { limit: 5 }); } catch { empListStaff = false; }
    t("staff phones: employees cannot register as staff but can list for the sender (rules)", empStaffSub && empListStaff, JSON.stringify({ empStaffSub, empListStaff }));
    const kindsSvc = await import("/js/services/leaveKinds.js");
    let empAddKind = false;
    try { await repo.create("leaveKinds", { name: "Employee Leave", who: "all", active: true, createdBy: su.uid, createdAt: new Date().toISOString() }, "custom_employee_leave"); } catch { empAddKind = true; }
    const empSees = (await kindsSvc.listLeaveKinds()).filter((k) => !k.builtIn);
    t("employees see added leave types but cannot add one (rules)", empAddKind && empSees.length >= 1, JSON.stringify({ empAddKind, added: empSees.length }));
    const suBal = await repo.get("leaveBalances", `${su.uid}_${LEAVE_TYPE_CODE}`);
    t("approved sign-up has a Leave Balance", !!suBal && suBal.used === 0);
    await auth.signOut();
    let rejMsg = "";
    try { await auth.signIn(suBad, "Signup123"); } catch (e) { rejMsg = e.message; }
    t("rejected sign-up sees the reason", /did not approve.*not clear/.test(rejMsg), rejMsg);

    await auth.signIn("admin@example.com", "Admin123!");
    const subAsHr = await repo.get("pushSubs", su.uid).catch(() => null);
    const adminNow = auth.currentUser();
    let staffOwn = true, staffFakeRole = false;
    try { await repo.create("staffPushSubs", { ...subDoc, role: "sys_admin" }, adminNow.uid); } catch { staffOwn = false; }
    try { await repo.create("staffPushSubs", { ...subDoc, role: "hr_staff" }, adminNow.uid); } catch { staffFakeRole = true; }
    t("staff phones: reviewer saves own with their real role only (rules)", staffOwn && staffFakeRole, JSON.stringify({ staffOwn, staffFakeRole }));
    t("push subscription readable by reviewers (for the sender)", !!subAsHr && subAsHr.endpoint === "https://fcm.googleapis.com/fcm/send/e2e");
    await leaveTypes.removeLeaveType(qaEmpType, admin).catch(() => {});
    const logs = await repo.list("auditLogs", { limit: 100 });
    const acts = new Set(logs.map((l) => l.action));
    for (const a of ["application_submitted", "application_for_final_approval", "application_approved", "application_rejected", "application_cancelled", "user_deleted", "leave_type_created", "leave_type_updated", "leave_type_removed", "account_approved", "account_rejected", "leave_kind_added"]) {
      t("audit has " + a, acts.has(a));
    }
  } catch (e) {
    R.push(["FAIL", `EXCEPTION after "${(R[R.length - 1] || [])[1] || "start"}" — ${e.message || e}`]);
  }
  return R;
});

for (const [s, n] of out) results.push([s, n]);
const fails = results.filter(([s]) => s === "FAIL");
console.log(`\n==== ${results.length - fails.length}/${results.length} passed ====`);
for (const [s, n] of results) if (s === "FAIL") console.log(s, n);

// Persistence: reload, admin reads everything back.
await page.reload();
await page.goto("http://127.0.0.1:8000/tests/blank.html?emulator=1");
const apps = await run(async () => {
  const { repo } = await import("/js/data/repository.js");
  const auth = await import("/js/services/auth.js");
  await auth.signIn("admin@example.com", "Admin123!");
  return (await repo.list("leaveApplications", { limit: 50 })).length;
});
ok("data survives reload", apps >= 3, `${apps} applications`);

// Regression (2026-10): the emulator choice must survive in-app redirects
// that drop the query string — otherwise a bare page silently falls back to
// the real project and shows "Missing or insufficient permissions.".
await page.goto("http://127.0.0.1:8000/tests/blank.html?emulator=1");
await run(async () => {
  const auth = await import("/js/services/auth.js");
  await auth.signOut();
});
await page.goto(APP_URL);
await page.waitForFunction(() => window.location.href.includes("login.html"), null, { timeout: 30000 });
const modeAfterRedirect = await run(async () => {
  const { APP_CONFIG } = await import("/js/config.js");
  return { useEmulator: APP_CONFIG.useEmulator };
});
ok("emulator mode survives redirect", modeAfterRedirect.useEmulator === true, JSON.stringify(modeAfterRedirect));

// Regression (2026-10): the retired ?backend=local demo switch must be inert —
// the app is Firestore-only and never falls back to browser storage.
await page.goto("http://127.0.0.1:8000/index.html?backend=local");
await page.waitForFunction(() => window.location.href.includes("login.html"), null, { timeout: 30000 });
const legacyParam = await run(async () => {
  const { APP_CONFIG } = await import("/js/config.js");
  const adapter = await (await import("/js/data/repository.js")).resolveAdapter();
  return { dataSource: APP_CONFIG.dataSource, adapterKind: adapter.kind };
});
ok("retired ?backend=local is inert", legacyParam.dataSource === undefined && legacyParam.adapterKind === "firestore", JSON.stringify(legacyParam));

// Regression (2026-10): a stale cached session (signed out in another tab, or
// a leftover cache from the retired demo mode) must be cleared on page boot.
await page.goto("http://127.0.0.1:8000/tests/blank.html?emulator=1");
const stale = await run(async () => {
  const auth = await import("/js/services/auth.js");
  const key = "lms.v1.session";
  localStorage.setItem(key, JSON.stringify({ uid: "ghost-uid", email: "ghost@example.com", name: "Ghost", role: "supervisor" }));
  const user = await auth.activeSession();
  return { user, raw: localStorage.getItem(key) };
});
ok("stale cached session cleared on firestore boot", stale.user === null && stale.raw === null, JSON.stringify(stale));

const finalFails = results.filter(([s]) => s === "FAIL");
console.log(`\n==== TOTAL ${results.length - finalFails.length}/${results.length} ====`);
await browser.close();
process.exit(finalFails.length ? 1 : 0);
