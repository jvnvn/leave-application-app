/* print.html?id=... — CSC Form No. 6, APPLICATION FOR LEAVE (Revised 2020),
 * laid out like the original paper form, A4. Data comes from services only. */
import { activeSession } from "../services/auth.js";
import { getSettings } from "../services/settings.js";
import { balanceFor } from "../services/balances.js";
import { applicationDetail } from "../services/leaves.js";
import { APP_CONFIG } from "../config.js";
import { esc, qs } from "../core/dom.js";
import { toast, installGlobalHandlers } from "../core/toast.js";
import { initLayoutDebug } from "../ui/layout-debug.js";

installGlobalHandlers();
initLayoutDebug();

const box = (yes) => `<span class="check">${yes ? "✓" : ""}</span>`;
const line = (v, w = "") => `<span class="fill ${w}">${esc(v || "")}</span>`;

// Type list and legal basis exactly as printed on the Revised 2020 form.
const TYPES = [
  ["vacation", "Vacation Leave", "Sec. 51, Rule XVI, Omnibus Rules Implementing E.O. No. 292"],
  ["mandatory", "Mandatory/Forced Leave", "Sec. 25, Rule XVI, Omnibus Rules Implementing E.O. No. 292"],
  ["sick", "Sick Leave", "Sec. 43, Rule XVI, Omnibus Rules Implementing E.O. No. 292"],
  ["maternity", "Maternity Leave", "R.A. No. 11210 / IRR issued by CSC, DOLE and SSS"],
  ["paternity", "Paternity Leave", "R.A. No. 8187 / CSC MC No. 71, s. 1998, as amended"],
  ["spl", "Special Privilege Leave", "Sec. 21, Rule XVI, Omnibus Rules Implementing E.O. No. 292"],
  ["solo_parent", "Solo Parent Leave", "RA No. 8972 / CSC MC No. 8, s. 2004"],
  ["study", "Study Leave", "Sec. 68, Rule XVI, Omnibus Rules Implementing E.O. No. 292"],
  ["vawc", "10-Day VAWC Leave", "RA No. 9262 / CSC MC No. 15, s. 2005"],
  ["rehab", "Rehabilitation Privilege", "Sec. 55, Rule XVI, Omnibus Rules Implementing E.O. No. 292"],
  ["magna_carta", "Special Leave Benefits for Women", "RA No. 9710 / CSC MC No. 25, s. 2010"],
  ["calamity", "Special Emergency (Calamity) Leave", "CSC MC No. 2, s. 2012, as amended"],
  ["adoption", "Adoption Leave", "R.A. No. 8552"],
];

/** 7.A columns: before / this application / after, for VL and SL. */
function credit(bal, code, app) {
  const counted = app.leaveTypeCode === code && ["FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL", "PENDING", "UNDER_REVIEW", "APPROVED"].includes(app.status);
  const less = counted ? app.workingDays || 0 : 0;
  return { earned: bal.remaining + less, less, balance: bal.remaining };
}

try {
  const me = await activeSession();
  if (!me) location.replace("login.html");
  const id = new URLSearchParams(location.search).get("id");
  if (!id) throw new Error("Missing application id");
  const app = await applicationDetail(id);
  if (!app) throw new Error("Application not found");
  if (me.role === "employee" && app.uid !== me.uid) throw new Error("Not found");
  const settings = await getSettings();
  const none = { earned: 0, used: 0, pending: 0, remaining: 0 };
  const [vl, sl] = await Promise.all(["vacation", "sick"].map((c) => balanceFor(app.uid, c).catch(() => none)));
  const v = credit(vl, "vacation", app);
  const s = credit(sl, "sick", app);
  const sig = settings.signatories || {};
  const lt = app.leaveTypeCode;
  const det = app.details || {};
  const listed = TYPES.some(([c]) => c === lt);
  const rec = app.recommendation;
  const rejected = app.status === "REJECTED";
  const rejectNote = rejected ? ((app.approvals || []).filter((a) => a.action === "REJECTED").pop() || {}).comment || "" : "";
  const approved = app.status === "APPROVED";
  const withPay = approved && lt !== "unpaid" ? app.workingDays : "";
  const withoutPay = approved && lt === "unpaid" ? app.workingDays : "";
  const [town, province] = APP_CONFIG.orgName.replace(/^Municipality of /, "").split(/,\s*/);

  qs("#form").innerHTML = `
  <div class="pf-top"><span><i>Civil Service Form No. 6<br>Revised 2020</i></span><span><b>ANNEX A</b></span></div>
  <div class="pf-head">
    <p>Republic of the Philippines</p>
    <p><b>Municipality of ${esc(town || "")}</b></p>
    <p>${esc(province ? `Province of ${province}` : "")}</p>
    <h2>APPLICATION FOR LEAVE</h2>
  </div>
  <table class="pf">
    <tr><td style="width:38%"><b>1. OFFICE/DEPARTMENT</b><div class="val">${esc(app.department || settings.office || "")}</div></td>
      <td colspan="2"><b>2. NAME :</b> <span class="sub">(Last) (First) (Middle)</span><div class="val">${esc(app.employeeName || "")}</div></td></tr>
    <tr><td><b>3. DATE OF FILING</b> ${line((app.submittedAt || "").slice(0, 10))}</td>
      <td><b>4. POSITION</b> ${line(app.position)}</td>
      <td><b>5. SALARY</b> ${line(settings.salaryVisible ? app.salary : "")}</td></tr>
    <tr><th colspan="3">6. DETAILS OF APPLICATION</th></tr>
    <tr><td class="col-a"><b>6.A TYPE OF LEAVE TO BE AVAILED OF</b>
        ${TYPES.map(([c, name, ref]) => `<div class="opt">${box(lt === c)} ${name} <span class="ref">(${ref})</span></div>`).join("")}
        <div class="opt" style="margin-top:6px"><i>Others:</i> ${line(!listed ? app.leaveTypeName || lt : "", "wide")}</div></td>
      <td colspan="2" class="col-b"><b>6.B DETAILS OF LEAVE</b>
        <p class="case">In case of Vacation/Special Privilege Leave:</p>
        <div class="opt">${box(["vacation", "spl"].includes(lt) && det.location === "within")} Within the Philippines ${line(det.location === "within" ? det.where : "", "wide")}</div>
        <div class="opt">${box(["vacation", "spl"].includes(lt) && det.location === "abroad")} Abroad (Specify) ${line(det.location === "abroad" ? det.country || det.where : "", "wide")}</div>
        <p class="case">In case of Sick Leave:</p>
        <div class="opt">${box(lt === "sick" && det.care_type === "hospital")} In Hospital (Specify Illness) ${line(lt === "sick" && det.care_type === "hospital" ? det.illness : "", "wide")}</div>
        <div class="opt">${box(lt === "sick" && det.care_type === "outpatient")} Out Patient (Specify Illness) ${line(lt === "sick" && det.care_type === "outpatient" ? det.illness : "", "wide")}</div>
        <p class="case">In case of Special Leave Benefits for Women:</p>
        <div class="opt">(Specify Illness) ${line(lt === "magna_carta" ? det.illness : "", "wide")}</div>
        <p class="case">In case of Study Leave:</p>
        <div class="opt">${box(lt === "study" && det.purpose === "masters")} Completion of Master's Degree</div>
        <div class="opt">${box(lt === "study" && det.purpose === "bar_board")} BAR/Board Examination Review</div>
        <p class="case">Other purpose:</p>
        <div class="opt">${box(false)} Monetization of Leave Credits</div>
        <div class="opt">${box(false)} Terminal Leave</div>
        ${lt === "other" && det.specify ? `<div class="opt">Specify: ${line(det.specify, "wide")}</div>` : ""}</td></tr>
    <tr><td><b>6.C NUMBER OF WORKING DAYS APPLIED FOR</b><div class="val">${esc(String(app.workingDays || 0))}</div>
        <b>INCLUSIVE DATES</b><div class="val">${esc(app.startDate || "")} to ${esc(app.endDate || "")}</div></td>
      <td colspan="2"><b>6.D COMMUTATION</b>
        <div class="opt">${box(true)} Not Requested</div><div class="opt">${box(false)} Requested</div>
        <div class="sig"><div class="sig-name">${esc(app.employeeName || "")}</div>(Signature of Applicant)</div></td></tr>
    <tr><th colspan="3">7. DETAILS OF ACTION ON APPLICATION</th></tr>
    <tr><td><b>7.A CERTIFICATION OF LEAVE CREDITS</b>
        <div style="text-align:center;margin:4px 0">As of ${line(new Date().toISOString().slice(0, 10))}</div>
        <table class="credits"><tr><th></th><th>Vacation Leave</th><th>Sick Leave</th></tr>
          <tr><td><i>Total Earned</i></td><td>${v.earned}</td><td>${s.earned}</td></tr>
          <tr><td><i>Less this application</i></td><td>${v.less || ""}</td><td>${s.less || ""}</td></tr>
          <tr><td><i>Balance</i></td><td>${v.balance}</td><td>${s.balance}</td></tr></table>
        <div class="sig"><div class="sig-name">${esc(sig.hrmo || "")}</div>(Authorized Officer)</div></td>
      <td colspan="2"><b>7.B RECOMMENDATION</b>
        <div class="opt">${box(rec ? rec.decision === "approval" : approved)} For approval</div>
        <div class="opt">${box(rec ? rec.decision === "disapproval" : rejected)} For disapproval due to ${line(rec && rec.decision === "disapproval" ? rec.reason : "", "wide")}</div>
        <div class="sig"><div class="sig-name">${esc((rec && rec.byName) || sig.supervisor || "")}</div>(Authorized Officer)</div></td></tr>
    <tr><td><b>7.C APPROVED FOR:</b>
        <div class="opt">${line(String(withPay), "short")} days with pay</div>
        <div class="opt">${line(String(withoutPay), "short")} days without pay</div>
        <div class="opt">${line("", "short")} others (Specify)</div></td>
      <td colspan="2"><b>7.D DISAPPROVED DUE TO:</b><div class="val">${esc(rejectNote)}</div></td></tr>
    <tr><td colspan="3" class="final"><div class="sig" style="max-width:50%;margin:0 auto"><div class="sig-name">${esc(sig.mayor || "")}</div>(Authorized Official)</div></td></tr>
  </table>`;

  qs("#print-btn").addEventListener("click", () => window.print());
} catch (e) {
  console.error(e);
  qs("#print-error").textContent = e.message || "Failed to load";
  toast(e.message || "Failed to load", "error");
}
