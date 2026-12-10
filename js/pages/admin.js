/* Admin console. Sections gated by PERMISSIONS/can() — UI hiding is NOT
 * security: Firestore rules must enforce the same permissions. */
import { requireNonEmployee } from "../core/router.js";
import { esc, qs, qsa, debounce, restrictInput } from "../core/dom.js";
import { csvEscape, downloadTextFile, daysLabel } from "../core/format.js";
import { todayISO, monthGrid, monthLabel, addMonths } from "../core/dates.js";
import { toast, installGlobalHandlers } from "../core/toast.js";
import { can, ROLES, HOLIDAY_KIND_LABELS, STATUS_LABEL, LEAVE_TYPE_CODE, LEAVE_TYPE_NAME, ACCRUAL_PER_MONTH } from "../core/constants.js";
import { isNonWorkingHoliday, reviewActionsFor, reviewStage, isPersonName, isPhoneNumber, isEmailAddress, isEmployeeNo, yearlyLeaveSummary } from "../core/rules.js";
import { signOut, adminSetPassword, decideAccountRequest } from "../services/auth.js";
import { savePushSubscription } from "../services/push.js";
import { listLeaveKinds, addLeaveKind, removeLeaveKind } from "../services/leaveKinds.js";
import { allApplications, applicationDetail, myApplications, deleteApplications } from "../services/leaves.js";
import { allBalances, allTransactions, transactions, adjust, balanceFor, withAccrual } from "../services/balances.js";
import { review, pendingQueue, recommend } from "../services/approvals.js";
import { listEmployees, getEmployee, saveEmployee, setStatus, listDepartments, inviteEmployee, inviteLink, repairInviteEmail } from "../services/employees.js";
import { listHolidays, saveHoliday, removeHoliday } from "../services/holidays.js";
import { listAudit } from "../services/audit.js";
import { getSettings, saveSettings } from "../services/settings.js";
import { emailConfigured, sendInviteEmail } from "../services/email.js";
import { summary } from "../services/reports.js";
import { getUrl } from "../services/files.js";
import { skeletonList, emptyState, errorState, openModal, openSheet, closeOverlays, statusPill, timelineHtml, xIcon, hBars, columns } from "../ui/components.js";
import { mountFooter } from "../ui/footer.js";
import { APP_CONFIG } from "../config.js";
import { initLayoutDebug } from "../ui/layout-debug.js";
import { repo } from "../data/repository.js";

installGlobalHandlers();
initLayoutDebug();

const user = await requireNonEmployee();
if (!user) throw new Error("redirect");

const view = qs("#view");
qs("#who").textContent = `${user.name || user.email} · ${user.role === "sys_admin" ? "Super admin" : user.role} · ${new Date().toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" })}`;
mountFooter(qs(".admin-main"));
qs("#signout").onclick = async () => { await signOut(); location.replace("login.html"); };
// Phone notifications for new applications (sent by push-worker/ even when
// the app is closed). Reviewers only; employees subscribe on their own page.
if (can(user, "leave.review") && "Notification" in window && "serviceWorker" in navigator) {
  const staffSub = () => savePushSubscription(user.uid, "staffPushSubs", { role: user.role });
  if (Notification.permission === "granted") staffSub();
  else if (Notification.permission === "default") {
    const b = document.createElement("button");
    b.className = "btn btn-ghost btn-sm";
    b.textContent = "🔔 Phone notifications";
    b.title = "Get a phone notification when an employee applies";
    b.onclick = async () => {
      const r = await Notification.requestPermission();
      if (r === "granted") { await staffSub(); toast("Phone notifications are on", "success"); }
      else toast("Notifications are blocked. Turn them on in the phone or browser settings.", "error");
      b.remove();
    };
    qs("#signout").before(b);
  }
}
qs("#menu-btn").onclick = () => qs("#sidebar").classList.toggle("open");

// [key, label, permission, group]. The "Super admin" group is sys_admin only.
const SECTIONS = [
  ["dash", "Dashboard", "reports.view"],
  ["apps", "Applications", "leave.review"],
  ["review", "Review queue", "leave.review"],
  ["emps", "Employees", "employees.view"],
  ["bals", "Leave Balances", "balances.view.all"],
  ["cal", "Calendar", "reports.view"],
  ["reports", "Reports", "reports.view"],
  ["audit", "Audit Log", "audit.view"],
  ["hols", "Holidays", null],
  ["types", "Leave Types", null],
  ["signups", "Account requests", "invites.manage"],
  ["invites", "Invites & Resets", "invites.manage"],
  ["settings", "Settings", "settings.manage"],
  ["users", "Users & Roles", "users.manage", "Super admin"],
  ["system", "System", "seed.run", "Super admin"],
];

let section = "dash";
let reviewBadge = 0;
let signupBadge = 0;
// Race guard: a still-running render from an older go() must never write into
// the shared #view after a newer navigation started.
let navSeq = 0;
let unsub = null;
function stopLive() {
  if (unsub) { try { unsub(); } catch { /* ignore */ } unsub = null; }
}

function visibleSections() {
  return SECTIONS.filter(([, , perm]) => !perm || can(user, perm));
}

function renderSide() {
  let group = "";
  qs("#side-nav").innerHTML = visibleSections().map(([k, label, , g = ""]) => {
    const head = g !== group ? `<p class="side-group">${esc(g)}</p>` : "";
    group = g;
    return `${head}<button class="side-link ${section === k ? "on" : ""}" data-sec="${k}"><span>${esc(label)}</span>${k === "review" && reviewBadge ? `<span class="side-count">${reviewBadge}</span>` : ""}${k === "signups" && signupBadge ? `<span class="side-count">${signupBadge}</span>` : ""}</button>`;
  }).join("");
  qsa("#side-nav .side-link").forEach((b) => (b.onclick = () => {
    qs("#sidebar").classList.remove("open");
    go(b.dataset.sec);
  }));
}

async function go(next, arg) {
  const seq = ++navSeq;
  stopLive();
  closeOverlays();
  section = next;
  renderSide();
  qs("#sec-title").textContent = (SECTIONS.find(([k]) => k === next) || [null, next])[1];
  try {
    if (next === "dash") await vDash();
    else if (next === "apps") await vApps();
    else if (next === "review") await vReview(arg);
    else if (next === "emps") await vEmps();
    else if (next === "emp") await vEmpYear(arg);
    else if (next === "bals") await vBals(arg);
    else if (next === "cal") await vCal();
    else if (next === "reports") await vReports();
    else if (next === "audit") await vAudit();
    else if (next === "hols") await vHols();
    else if (next === "types") await vTypes();
    else if (next === "users") await vUsers();
    else if (next === "invites") await vInvites();
    else if (next === "signups") await vSignups();
    else if (next === "settings") await vSettings();
    else if (next === "system") await vSystem();
  } catch (e) {
    if (seq !== navSeq) return;
    console.error(e);
    view.innerHTML = errorState(e.message || "Failed to load");
    const r = qs("[data-retry]", view);
    if (r) r.onclick = () => go(section);
  }
  if (seq !== navSeq) return;
  window.scrollTo(0, 0);
}

const thisMonth = todayISO().slice(0, 7);
/* Recent applications Clear is a per-device display preference: the records
 * stay in Applications, and only the cutoff is remembered here. */
const RECENT_CLEARED_KEY = "lms.recentClearedAt";

function recentCutoff() {
  try { return localStorage.getItem(RECENT_CLEARED_KEY) || ""; } catch { return ""; }
}

async function vDash() {
  const seq = navSeq;
  view.innerHTML = `<div class="stat-grid">${"<div class='skeleton' style='height:100px'></div>".repeat(4)}</div>${skeletonList(3)}`;
  const [pending, apps, emps] = await Promise.all([pendingQueue(), allApplications({ limit: 1000 }), listEmployees()]);
  if (seq !== navSeq) return;
  const approvedMonth = apps.filter((a) => a.status === "APPROVED" && (a.startDate || "").slice(0, 7) === thisMonth).length;
  const today = todayISO();
  const onLeave = apps.filter((a) => a.status === "APPROVED" && a.startDate <= today && a.endDate >= today).length;
  const recentApps = apps.filter((a) => (a.submittedAt || "") > recentCutoff()).slice(0, 10);
  const noRecent = recentCutoff() ? "No new applications since the list was cleared" : "No applications";
  const recentTable = () => `<div class="table-scroll"><table class="data stackable"><thead><tr><th>Employee</th><th>Type</th><th>Dates</th><th>Status</th><th></th></tr></thead>
      <tbody>${recentApps.map((a) => `<tr><td data-th="Employee" class="ow">${esc(a.employeeName || "")}</td><td data-th="Type">${esc(a.leaveTypeName || "")}</td>
        <td data-th="Dates">${esc(a.startDate || "")} → ${esc(a.endDate || "")}</td><td data-th="Status">${statusPill(a.status)}</td>
        <td><button class="btn btn-ghost btn-sm" data-open="${esc(a.id)}">Open</button></td></tr>`).join("") || `<tr><td>${noRecent}</td></tr>`}</tbody></table></div>`;
  const charts = dashCharts(apps);
  view.innerHTML = `
    <div class="stat-grid">
      <div class="card stat-card"><div class="stat-num">${pending.length}</div><div class="stat-lbl">Pending review</div></div>
      <div class="card stat-card"><div class="stat-num">${approvedMonth}</div><div class="stat-lbl">Approved this month</div></div>
      <div class="card stat-card"><div class="stat-num">${onLeave}</div><div class="stat-lbl">On leave today</div></div>
      <div class="card stat-card"><div class="stat-num">${emps.filter((e) => e.status === "active").length}</div><div class="stat-lbl">Total employees</div></div>
    </div>
    <div class="chart-grid">
      <div class="card panel"><h3>Applications per month</h3><p class="muted" style="margin:-8px 0 8px;font-size:13px">Last 12 months, by start date</p>${columns(charts.months)}</div>
      <div class="card panel"><h3>Approved leave days by type</h3><p class="muted" style="margin:-8px 0 8px;font-size:13px">This year</p>${hBars(charts.types, " days")}</div>
      <div class="card panel"><h3>Applications by status</h3>${hBars(charts.status)}</div>
      <div class="card panel"><h3>Applications by office</h3>${hBars(charts.depts)}</div>
    </div>
    <div class="card panel">
      <div class="panel-head"><h3>Recent applications</h3>
        ${recentApps.length ? `<button class="btn btn-ghost btn-sm" id="clear-recent" aria-label="Clear the recent applications list">Clear</button>` : ""}</div>
      <div id="recent-out">${recentTable()}</div>
    </div>`;
  const bindOpen = (root) => qsa("[data-open]", root).forEach((b) => (b.onclick = () => go("review", b.dataset.open)));
  bindOpen(view);
  const clearBtn = qs("#clear-recent");
  if (clearBtn) clearBtn.onclick = () => {
    const newest = (recentApps[0] && recentApps[0].submittedAt) || "";
    const now = new Date().toISOString();
    // Anything filed after this moment shows up again; older entries stay out.
    const cutoff = newest > now ? newest : now;
    try { localStorage.setItem(RECENT_CLEARED_KEY, cutoff); } catch {}
    qs("#recent-out").innerHTML = `<div class="recent-cleared" role="status"><span class="muted">Recent list cleared. New applications will appear here.</span><button class="btn btn-ghost btn-sm" id="recent-all">View all applications</button></div>`;
    clearBtn.hidden = true;
    qs("#recent-all").onclick = () => go("apps");
    qs("#recent-all").focus();
  };
}

function dashCharts(apps) {
  const [y, m] = thisMonth.split("-").map(Number);
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    months.push([key, d.toLocaleDateString("en-PH", { month: "short" })]);
  }
  const count = (rows, key) => {
    const out = new Map();
    for (const a of rows) { const k = key(a); out.set(k, (out.get(k) || 0) + (a._n ?? 1)); }
    return [...out.entries()].sort((p, q) => q[1] - p[1]);
  };
  const year = thisMonth.slice(0, 4);
  const approved = apps.filter((a) => a.status === "APPROVED" && (a.startDate || "").startsWith(year)).map((a) => ({ ...a, _n: a.workingDays || 0 }));
  return {
    months: months.map(([key, label]) => [label, apps.filter((a) => (a.startDate || "").startsWith(key)).length]),
    types: count(approved, (a) => a.leaveTypeName || a.leaveTypeCode || "Unknown"),
    status: count(apps, (a) => STATUS_LABEL[a.status] || a.status),
    depts: count(apps, (a) => a.department || "Unknown").slice(0, 8),
  };
}

function openDeleteApps(ids, byId, reload) {
  const picked = ids.map((id) => byId.get(id)).filter(Boolean);
  if (!picked.length) return;
  const n = picked.length;
  openModal(`<h3>Delete ${n} application${n === 1 ? "" : "s"}?</h3>
    <p style="color:var(--muted);font-size:14px">This permanently deletes the selected applications. Leave credits they still hold or have used are returned. This cannot be undone.</p>
    <ul class="del-list">${picked.map((a) => `<li><b class="ow">${esc(a.employeeName || "")}</b> · ${esc(a.leaveTypeName || "")}, ${esc(a.startDate || "")} → ${esc(a.endDate || "")}</li>`).join("")}</ul>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
      <button class="btn btn-ghost" data-close>Cancel</button>
      <button class="btn btn-danger" id="delete-go">Delete ${n}</button>
    </div>`);
  const btn = qs("#delete-go");
  btn.onclick = async () => {
    btn.disabled = true;
    btn.textContent = "Deleting...";
    const res = await deleteApplications(ids, user);
    closeOverlays();
    if (res.failed.length) toast(`Deleted ${res.deleted.length} of ${ids.length}. ${res.failed[0].message}`, "error");
    else toast(`${res.deleted.length} application${res.deleted.length === 1 ? "" : "s"} deleted`, "success");
    reload();
  };
}

async function vApps() {
  const seq = navSeq;
  const canDelete = can(user, "leave.delete");
  view.innerHTML = `<div class="card panel">
    <div class="panel-head"><h3>Applications</h3>
      ${canDelete ? `<div class="bulk-bar" id="bulk-bar" hidden><span id="sel-count" class="muted" aria-live="polite">0 selected</span><button class="btn btn-danger btn-sm" id="delete-selected" disabled>Delete selected</button></div>` : ""}
    </div>
    <div class="filter-row">
      <select class="field" id="f-status"><option value="">All statuses</option>${["PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"].map((s) => `<option>${s}</option>`).join("")}</select>
      <input class="field" id="f-search" placeholder="Search by name" aria-label="Search by name">
      <input class="field" id="f-from" type="date" aria-label="From date">
      <input class="field" id="f-to" type="date" aria-label="To date">
    </div><div id="apps-out">${skeletonList(4)}</div></div>`;
  const reload = debounce(async () => {
    if (seq !== navSeq) return;
    const rows = await allApplications({
      status: qs("#f-status").value || undefined,
      search: qs("#f-search").value.trim(),
      from: qs("#f-from").value || undefined,
      to: qs("#f-to").value || undefined,
    });
    if (seq !== navSeq) return;
    const byId = new Map(rows.map((a) => [a.id, a]));
    qs("#apps-out").innerHTML = `<div class="table-scroll"><table class="data stackable"><thead><tr>${canDelete ? `<th class="sel-cell"><input type="checkbox" id="sel-all" aria-label="Select all applications"></th>` : ""}<th>Employee</th><th>Dept</th><th>Type</th><th>Dates</th><th>Days</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map((a) => `<tr>${canDelete ? `<td class="sel-cell" data-th="Select"><input type="checkbox" class="row-check" data-id="${esc(a.id)}" aria-label="Select ${esc(a.employeeName || "this application")}"></td>` : ""}<td data-th="Employee" class="ow">${esc(a.employeeName || "")}</td><td data-th="Dept" class="ow">${esc(a.department || "")}</td>
        <td data-th="Type">${esc(a.leaveTypeName || "")}</td><td data-th="Dates">${esc(a.startDate || "")} → ${esc(a.endDate || "")}</td>
        <td data-th="Days">${esc(String(a.workingDays || 0))}</td><td data-th="Status">${statusPill(a.status)}</td>
        <td><button class="btn btn-ghost btn-sm" data-open="${esc(a.id)}">Review</button></td></tr>`).join("") || `<tr><td colspan="${canDelete ? 8 : 7}">No matches</td></tr>`}</tbody></table></div>`;
    qsa("[data-open]", view).forEach((b) => (b.onclick = () => go("review", b.dataset.open)));
    if (!canDelete) return;
    const bar = qs("#bulk-bar");
    const count = qs("#sel-count");
    const delBtn = qs("#delete-selected");
    const allBox = qs("#sel-all");
    const boxes = qsa(".row-check", view);
    const sync = () => {
      const n = boxes.filter((b) => b.checked).length;
      bar.hidden = n === 0;
      count.textContent = `${n} selected`;
      delBtn.disabled = n === 0;
      allBox.checked = boxes.length > 0 && n === boxes.length;
      allBox.indeterminate = n > 0 && n < boxes.length;
    };
    allBox.onchange = () => { boxes.forEach((b) => (b.checked = allBox.checked)); sync(); };
    boxes.forEach((b) => (b.onchange = sync));
    sync();
    delBtn.onclick = () => openDeleteApps(boxes.filter((b) => b.checked).map((b) => b.dataset.id), byId, reload);
  }, 250);
  ["#f-status", "#f-search", "#f-from", "#f-to"].forEach((s) => qs(s).addEventListener("input", reload));
  await reload();
}

async function vReview(id) {
  const seq = navSeq;
  if (!id) {
    const q = await pendingQueue();
    if (seq !== navSeq) return;
    view.innerHTML = `<div class="card panel"><h3>Review queue (${q.length})</h3>
      ${q.length ? q.map((a) => `<div class="card req-card" style="margin-bottom:10px"><div class="req-accent ${esc(a.status)}"></div>
        <div class="req-main"><div class="req-top"><span class="req-type ow">${esc(a.employeeName || "")} — ${esc(a.leaveTypeName || "")}</span>${statusPill(a.status)}
        <span class="req-actions"><button class="btn btn-primary btn-sm" data-open="${esc(a.id)}">Review</button></span></div>
        <div class="req-dates">${esc(a.startDate || "")} → ${esc(a.endDate || "")} · ${esc(String(a.workingDays || 0))} days</div>
        <div class="req-reason clamp-2 ow">“${esc(a.reason || "")}”</div></div></div>`).join("")
        : emptyState("✅", "Queue is clear")}</div>`;
    qsa("[data-open]", view).forEach((b) => (b.onclick = () => go("review", b.dataset.open)));
    return;
  }
  view.innerHTML = skeletonList(4);
  const d = await applicationDetail(id);
  if (seq !== navSeq) return;
  if (!d) { view.innerHTML = emptyState("🔍", "Not found"); return; }
  // Balance snapshot for the balance this application draws from (legacy
  // vacation/sick/spl rows keep their stored credit; new rows use accrual).
  const bal = await balanceFor(d.uid, d.leaveTypeCode).catch(() => null);
  if (seq !== navSeq) return;
  const own = d.uid === user.uid;
  const actions = own ? [] : reviewActionsFor(user.role, d.status);
  const stage = reviewStage(d.status);
  const waiting = own && stage
    ? `<p class="muted">You can't review your own application.</p>`
    : !actions.length && stage
      ? `<p class="muted">${stage === "supervisor" ? "Waiting for supervisor approval" : "Waiting for HR final approval"}</p>`
      : "";
  const rec = d.recommendation;
  const recText = rec ? `For ${esc(rec.decision)}${rec.reason ? ` due to: <span class="ow">${esc(rec.reason)}</span>` : ""} — ${esc(rec.byName || "")}, ${esc((rec.at || "").slice(0, 10))}` : "None yet";
  const mayRecommend = !own && stage && ["hr_staff", "hr_admin", "sys_admin"].includes(user.role);
  const recHtml = `<h4>7.B Recommendation (HR)</h4><p>${recText}</p>${mayRecommend ? `<div class="filter-row">
      <select class="field" id="rec-dec" aria-label="Recommendation"><option value="approval" ${rec && rec.decision === "approval" ? "selected" : ""}>For approval</option><option value="disapproval" ${rec && rec.decision === "disapproval" ? "selected" : ""}>For disapproval</option></select>
      <input class="field ow" id="rec-reason" maxlength="200" placeholder="Reason (required for disapproval)" aria-label="Reason" value="${esc((rec && rec.reason) || "")}">
      <button class="btn btn-ghost btn-sm" id="rec-save">Save recommendation</button></div>` : ""}`;
  const decisionBtns = actions.map((a) => {
    const label = a === "FOR_FINAL_APPROVAL" ? "Approve — send to HR" : a === "APPROVED" ? (d.status === "FOR_FINAL_APPROVAL" ? "Approve (final)" : "Approve") : "Reject";
    return `<button class="${a === "REJECTED" ? "btn btn-danger" : "btn btn-primary"}" data-act="${a}">${label}</button>`;
  }).join("");
  view.innerHTML = `
    <div class="card panel"><button class="btn btn-ghost btn-sm" id="back-q">← Queue</button>
      <h3 class="ow">${esc(d.employeeName || "")} — ${esc(d.leaveTypeName || "")}</h3>
      <p>${statusPill(d.status)} · ${esc(d.startDate || "")} → ${esc(d.endDate || "")} · ${daysLabel(d.workingDays)}</p>
      <dl class="kv"><dt>Department</dt><dd class="ow">${esc(d.department || "")}</dd><dt>Position</dt><dd class="ow">${esc(d.position || "")}</dd>
      <dt>Reason</dt><dd class="ow">${esc(d.reason || "")}</dd><dt>Emergency</dt><dd class="ow">${esc(d.emergencyName || "")} ${esc(d.emergencyPhone || "")}</dd>
      ${Object.entries(d.details || {}).map(([k, v]) => `<dt class="ow">${esc(k)}</dt><dd class="ow">${esc(String(v))}</dd>`).join("")}</dl>
      <h4>Leave Balance</h4><div class="table-scroll"><table class="data"><thead><tr><th>Type</th><th>Earned</th><th>Used</th><th>Pending</th><th>Remaining</th></tr></thead>
      <tbody>${bal ? `<tr><td>${esc(d.leaveTypeName || bal.leaveTypeName || LEAVE_TYPE_NAME)}</td><td>${bal.earned}</td><td>${bal.used}</td><td>${bal.pending}</td><td><b>${bal.remaining}</b></td></tr>` : `<tr><td colspan="5">No balance yet</td></tr>`}</tbody></table></div>
      <h4>Documents</h4><p>${(d.documents || []).map((x) => `<button class="btn btn-ghost btn-sm doc-open" data-path="${esc(x.path || "")}">${esc(x.fileName || "file")}</button>`).join(" ") || "—"}</p>
      <h4>Approval timeline</h4>${timelineHtml(d.approvals)}
      ${recHtml}
      <h4>Decision</h4>
      ${actions.length
        ? `<label class="sec-label" for="rev-comment">Comment (required to reject)</label>
      <textarea class="field ow" id="rev-comment" style="margin-bottom:10px"></textarea>`
        : waiting}
      <div style="display:flex;gap:8px;flex-wrap:wrap">${decisionBtns}
        <a class="btn btn-ghost" href="print.html?id=${esc(d.id)}" target="_blank" rel="noopener">Print form</a>
      </div></div>`;
  qs("#back-q").onclick = () => go("review");
  const recBtn = qs("#rec-save");
  if (recBtn) recBtn.onclick = async () => {
    recBtn.disabled = true;
    try {
      await recommend(id, qs("#rec-dec").value, qs("#rec-reason").value, user);
      toast("Recommendation saved", "success");
      go("review", id);
    } catch (e) { toast(e.message, "error"); recBtn.disabled = false; }
  };
  qsa(".doc-open", view).forEach((b) => (b.onclick = async () => {
    try { window.open(await getUrl(b.dataset.path), "_blank", "noopener"); } catch (e) { toast(e.message, "error"); }
  }));
  qsa("[data-act]", view).forEach((b) => (b.onclick = async () => {
    const action = b.dataset.act;
    const comment = qs("#rev-comment").value;
    if (action === "REJECTED" && !comment.trim()) { toast("A comment is required to reject", "error"); return; }
    const run = async (allowInsufficient = false) => {
      b.disabled = true;
      try {
        await review(id, action, user, comment, { allowInsufficient });
        const doneMsg = action === "FOR_FINAL_APPROVAL" ? "Sent to HR for final approval" : action === "APPROVED" ? "Approved" : "Rejected";
        toast(doneMsg, "success");
        go("review");
        return true;
      } catch (e) {
        b.disabled = false;
        if (action === "APPROVED" && e.message === "Insufficient leave balance for this application") {
          confirmInsufficient();
          return false;
        }
        toast(e.message, "error");
        return false;
      }
    };
    const confirmInsufficient = () => {
      const days = Number(d.workingDays) || 0;
      // bal.remaining already holds this request's pending days, so release
      // the hold to show what the employee actually has available.
      const available = Math.round(((bal ? Number(bal.remaining) || 0 : 0) + days) * 100) / 100;
      const after = Math.round((available - days) * 100) / 100;
      const close = openModal(`<h3>Approve with insufficient balance?</h3>
        <p><b class="ow">${esc(d.employeeName || "")}</b> — ${esc(d.leaveTypeName || "")}</p>
        <p>${esc(d.startDate || "")} → ${esc(d.endDate || "")} · ${esc(daysLabel(days))}</p>
        <dl class="kv"><dt>Available balance</dt><dd><b>${available}</b> points</dd>
        <dt>Points used</dt><dd>${days}</dd><dt>Balance after approval</dt><dd><b>${after}</b> points</dd></dl>
        <p style="color:var(--danger)">Warning: this application uses more points than the employee has available. Approving it will make the balance negative.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="ok-insufficient">Approve anyway</button></div>`);
      qs("#ok-insufficient").onclick = () => { close(); run(true); };
    };
    await run(false);
  }));
}

async function vEmps() {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel" id="del-panel" style="display:none"><h3>Deletion requests — supervisor confirmation needed</h3><div id="del-out"></div></div>
    <div class="card panel"><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><h3 style="flex:1;margin:0">Employees</h3>
    ${can(user, "employees.manage") ? `<button class="btn btn-primary btn-sm" id="add-emp">Add employee</button>` : ""}</div>
    <div id="emps-out" style="margin-top:12px">${skeletonList(4)}</div></div>`;
  const reloadDels = async () => {
    const all = await repo.list("deletionRequests", { orderBy: [["createdAt", "desc"]], limit: 50 });
    if (seq !== navSeq) return;
    const open = all.filter((r) => r.status === "pending");
    const panel = qs("#del-panel");
    if (!panel) return;
    if (!open.length) { panel.style.display = "none"; return; }
    panel.style.display = "";
    qs("#del-out").innerHTML = open.map((r) => `<div class="doc-row">
        <span style="flex:1;min-width:0"><b class="ow">${esc(r.name || r.email || "")}</b><br>
        <span style="font-size:12px;color:var(--muted)">requested by ${esc(r.requestedByName || "")}</span></span>
        ${can(user, "accounts.delete.confirm") && r.requestedBy !== user.uid ? `<button class="btn btn-primary btn-sm" data-confirm="${esc(r.id)}">Confirm delete</button>` : `<span style="font-size:12px;color:var(--muted)">waiting for a supervisor</span>`}
        <button class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}">Reject</button>
      </div>`).join("");
    qsa("[data-confirm]", view).forEach((b) => (b.onclick = async () => {
      openModal(`<h3>Delete this account?</h3><p style="color:var(--muted)">The account, its balances and its invite links are removed permanently. Past applications stay as records. This cannot be undone.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn btn-ghost" data-close>Back</button><button class="btn btn-danger" id="cf-del">Delete account</button></div>`);
      qs("#cf-del").onclick = async () => {
        try {
          await repo.confirmDeletion({ requestId: b.dataset.confirm, actor: user });
          toast("Account deleted", "success");
          closeOverlays();
          reloadDels();
          reload();
        } catch (e) { toast(e.message, "error"); }
      };
    }));
    qsa("[data-reject]", view).forEach((b) => (b.onclick = async () => {
      try {
        await repo.rejectDeletion({ requestId: b.dataset.reject, actor: user });
        toast("Request rejected", "success");
        reloadDels();
      } catch (e) { toast(e.message, "error"); }
    }));
  };
  await reloadDels();
  const reload = async () => {
    const rows = (await listEmployees()).filter((e) => e.role !== "sys_admin");
    if (seq !== navSeq || !qs("#emps-out")) return;
    qs("#emps-out").innerHTML = `<div class="table-scroll"><table class="data stackable"><thead><tr><th>ID no.</th><th>Name</th><th>Email</th><th>Dept</th><th>Role</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map((e) => `<tr><td data-th="ID no.">${esc(e.employeeNo || "—")}</td><td data-th="Name" class="ow"><button class="link-btn ow" data-sum="${esc(e.id)}" title="Show yearly leave summary">${esc(e.name || "")}</button></td><td data-th="Email" class="ow">${esc(e.email || "")}</td>
        <td data-th="Dept" class="ow">${esc(e.department || "")}</td><td data-th="Role">${esc(e.role || "")}</td><td data-th="Status">${esc(e.status || "")}</td>
        <td><span style="display:flex;gap:4px;flex-wrap:wrap">${can(user, "employees.manage") ? `<button class="btn btn-ghost btn-sm" data-edit="${esc(e.id)}">Edit</button>` : ""}
        ${can(user, "accounts.delete.request") && e.id !== user.uid ? `<button class="btn btn-danger btn-sm" data-del="${esc(e.id)}" data-nm="${esc(e.name || e.email || "")}">Delete</button>` : ""}</span></td></tr>`).join("")}</tbody></table></div>`;
    qsa("[data-edit]", view).forEach((b) => (b.onclick = () => empModal(b.dataset.edit, reload)));
    qsa("[data-sum]", view).forEach((b) => (b.onclick = () => go("emp", { uid: b.dataset.sum })));
    qsa("[data-del]", view).forEach((b) => (b.onclick = () => {
      openModal(`<h3>Request deletion?</h3><p style="color:var(--muted)"><b class="ow">${esc(b.dataset.nm)}</b> will NOT be deleted yet — a supervisor must confirm first. Their pending applications must already be resolved.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn btn-ghost" data-close>Back</button><button class="btn btn-danger" id="cf-req">Send for confirmation</button></div>`);
      qs("#cf-req").onclick = async () => {
        try {
          await repo.requestDeletion({ uid: b.dataset.del, actor: user });
          toast("Sent to supervisors for confirmation", "success");
          closeOverlays();
          reloadDels();
        } catch (e) { toast(e.message, "error"); }
      };
    }));
  };
  await reload();
  const add = qs("#add-emp");
  if (add) add.onclick = () => empModal(null, reload);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Yearly leave summary for one employee: totals plus a month-by-month table. */
async function vEmpYear({ uid, year = +todayISO().slice(0, 4) }) {
  const seq = navSeq;
  qs("#sec-title").textContent = "Employee leave summary";
  view.innerHTML = `<div class="card panel">${skeletonList(4)}</div>`;
  const [emp, apps, holidays] = await Promise.all([
    getEmployee(uid), myApplications(uid, "history", 1000), listHolidays(1000),
  ]);
  if (seq !== navSeq) return;
  const today = todayISO();
  const hired = emp.dateHired || "";
  // Worked days run from the later of Jan 1 / hire date to the earlier of Dec 31 / today.
  const fromISO = hired > `${year}-01-01` ? hired : `${year}-01-01`;
  const toISO = today < `${year}-12-31` ? today : `${year}-12-31`;
  const { months, totals } = yearlyLeaveSummary({
    year, fromISO, toISO, apps,
    holidayISOs: holidays.filter((h) => isNonWorkingHoliday(h.kind)).map((h) => h.date || h.id),
  });
  const thisYear = +today.slice(0, 4);
  const firstYear = Math.max(2000, Math.min(+hired.slice(0, 4) || thisYear - 5, year));
  const years = [];
  for (let y = thisYear; y >= firstYear; y--) years.push(y);
  const cell = (n) => `<td style="text-align:center">${n || 0}</td>`;
  view.innerHTML = `<div class="card panel">
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px">
      <button class="btn btn-ghost btn-sm" id="back-emps">← Employees</button>
      <h3 style="flex:1;margin:0" class="ow">${esc(emp.name || emp.email || "")}</h3>
      <label for="sum-year" class="sec-label" style="margin:0">Year</label>
      <select class="field" id="sum-year" style="width:auto">${years.map((y) => `<option ${y === year ? "selected" : ""}>${y}</option>`).join("")}</select>
    </div>
    <dl class="kv" style="margin-bottom:16px">
      <dt>Department</dt><dd class="ow">${esc(emp.department || "-")}</dd>
      <dt>Start date</dt><dd>${esc(hired || "-")}</dd>
      <dt>Counted</dt><dd>${fromISO <= toISO ? `${esc(fromISO)} to ${esc(toISO)}` : "Not started in this year"}</dd>
    </dl>
    <div class="stat-grid">
      <div class="card stat-card"><div class="stat-num">${totals.total}</div><div class="stat-lbl">Leave taken</div></div>
      <div class="card stat-card"><div class="stat-num">${totals.worked}</div><div class="stat-lbl">Worked days</div></div>
    </div>
    <div class="table-scroll"><table class="data"><thead><tr><th>Month</th>
      <th style="text-align:center">Leave taken</th><th style="text-align:center">Worked days</th></tr></thead>
      <tbody>${months.map((m, i) => `<tr><th scope="row">${MONTHS[i]}</th>${cell(m.total)}${cell(m.worked)}</tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row">Total</th>${cell(totals.total)}${cell(totals.worked)}</tr></tfoot>
    </table></div>
    <p style="color:var(--muted);font-size:13px;margin-top:8px">Only approved leave counts. Worked days are Monday-Friday working days from the start date up to today, minus holidays and leave.</p>
  </div>`;
  qs("#back-emps").onclick = () => go("emps");
  qs("#sum-year").onchange = (e) => go("emp", { uid, year: +e.target.value });
}

async function empModal(id, reload) {
  const e = id ? await getEmployee(id) : { name: "", email: "", role: "employee", department: "", position: "", status: "active", employeeNo: "", phone: "", sex: "", dateHired: "" };
  const depts = await listDepartments().catch(() => []);
  const mayRole = can(user, "users.manage");
  const mayPw = id && can(user, "accounts.setPassword");
  openModal(`<h3>${id ? "Edit" : "Add"} employee</h3>
    <div class="form-grid">
    <div><label class="sec-label">Name</label><input class="field ow" id="e-name" value="${esc(e.name || "")}"></div>
    <div><label class="sec-label">Email</label><input class="field ow" id="e-email" type="email" inputmode="email" autocomplete="email" placeholder="name@example.com" value="${esc(e.email || "")}" ${id ? "disabled" : ""}></div>
    <div><label class="sec-label">Department</label><input class="field ow" id="e-dept" list="dept-list" value="${esc(e.department || "")}"><datalist id="dept-list">${depts.map((d) => `<option value="${esc(d.name)}">`).join("")}</datalist></div>
    <div><label class="sec-label">Position</label><input class="field ow" id="e-pos" value="${esc(e.position || "")}"></div>
    <div><label class="sec-label">Employee ID no.</label><input class="field" id="e-no" inputmode="numeric" maxlength="20" placeholder="e.g. 2024-0012" value="${esc(e.employeeNo || "")}"></div>
    <div><label class="sec-label">Mobile number</label><input class="field" id="e-phone" inputmode="tel" maxlength="18" placeholder="e.g. 09171234567" value="${esc(e.phone || "")}"></div>
    <div><label class="sec-label">Sex</label><select class="field" id="e-sex"><option value="">— select —</option>${["female", "male"].map((x) => `<option value="${x}" ${e.sex === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
    <div><label class="sec-label">Date hired</label><input class="field" id="e-hired" type="date" max="${esc(todayISO())}" value="${esc(e.dateHired || "")}"></div>
    <div><label class="sec-label">Role${mayRole ? "" : " (sys admin only)"}</label><select class="field" id="e-role" ${mayRole ? "" : "disabled"}>${ROLES.map((r) => `<option ${e.role === r ? "selected" : ""}>${r}</option>`).join("")}</select></div>
    <div><label class="sec-label">Status</label><select class="field" id="e-status">${["active", "inactive"].map((s) => `<option ${e.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></div>
    ${mayPw ? `<div><label class="sec-label">New password (optional, min 8)</label><input class="field" id="e-pw1" type="password" autocomplete="new-password"></div>
    <div><label class="sec-label">Confirm new password</label><input class="field" id="e-pw2" type="password" autocomplete="new-password"></div>` : ""}
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="e-save">Save</button></div>`);
  restrictInput(qs("#e-name"), "letters");
  restrictInput(qs("#e-no"), "digits");
  restrictInput(qs("#e-phone"), "digits");
  const extra = () => ({
    employeeNo: qs("#e-no").value.trim(), phone: qs("#e-phone").value.replace(/[\s-]/g, ""),
    sex: qs("#e-sex").value, dateHired: qs("#e-hired").value,
  });
  const fieldError = () => {
    const x = extra();
    if (!isPersonName(qs("#e-name").value)) return "Name must have letters only";
    if (!id && !isEmailAddress(qs("#e-email").value)) return "Email must be an address like name@example.com, not a mobile number";
    if (x.employeeNo && !isEmployeeNo(x.employeeNo)) return "Employee ID takes numbers and dashes only (e.g. 2024-0012)";
    if (x.phone && !isPhoneNumber(x.phone)) return "Mobile number must be 7 to 15 digits, numbers only";
    if (x.dateHired && x.dateHired > todayISO()) return "Date hired cannot be in the future";
    return "";
  };
  qs("#e-save").onclick = async () => {
    try {
      const bad = fieldError();
      if (bad) { toast(bad, "error"); return; }
      if (!id) {
        if (!qs("#e-name").value.trim()) { toast("Name required", "error"); return; }
        const email = qs("#e-email").value.trim().toLowerCase();
        const name = qs("#e-name").value.trim();
        const { token } = await inviteEmployee({
          email, name,
          department: qs("#e-dept").value.trim(), position: qs("#e-pos").value.trim(),
          role: qs("#e-role").value, ...extra(),
        }, user);
        const link = inviteLink(token);
        const canEmail = emailConfigured();
        openModal(`<h3>Account created</h3>
          <p id="inv-status" style="color:var(--muted);font-size:14px">${canEmail
            ? `Sending the invite email to <b class="ow">${esc(email)}</b>…`
            : `The employee has <b>no password yet</b>. Copy this link and send it to them (valid 48 hours, one use).`}</p>
          <input class="field ow" id="inv-link" readonly value="${esc(link)}" style="margin-bottom:12px">
          <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn btn-ghost" id="inv-done">Done</button><button class="btn btn-primary" id="inv-copy">Copy link</button></div>`);
        if (canEmail) {
          sendInviteEmail({ to: email, name, link }).then(() => {
            const st = qs("#inv-status");
            if (st) st.innerHTML = `Emailed to <b class="ow">${esc(email)}</b> — valid 48 hours, one use. A copy is below just in case.`;
          }).catch((err) => {
            const st = qs("#inv-status");
            if (st) st.textContent = `Couldn't email automatically (${err.message || "send failed"}). Copy the link below and send it yourself — it stays valid 48 hours.`;
            toast("Email failed — copy the link instead", "error");
          });
        }
        qs("#inv-copy").onclick = async () => {
          try { await navigator.clipboard.writeText(link); toast("Link copied", "success"); }
          catch { qs("#inv-link").select(); toast("Copy the link manually", "error"); }
        };
        qs("#inv-done").onclick = () => { closeOverlays(); reload(); };
        toast("Invite created", "success");
        return;
      }
      await saveEmployee({ name: qs("#e-name").value.trim(), department: qs("#e-dept").value.trim(), position: qs("#e-pos").value.trim(), role: mayRole ? qs("#e-role").value : e.role, status: qs("#e-status").value, ...extra() }, id);
      const pw1 = qs("#e-pw1");
      if (pw1 && pw1.value) {
        if (pw1.value !== qs("#e-pw2").value) { toast("Passwords do not match", "error"); return; }
        const res = await adminSetPassword(id, pw1.value, user);
        toast(res && res.emailed ? "Saved — password reset email sent" : "Saved — password updated", "success");
      } else {
        toast("Saved", "success");
      }
      closeOverlays();
      reload();
    } catch (err) { toast(err.message, "error"); }
  };
}

async function vBals(uidFilter) {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><h3 style="flex:1;margin:0">Leave Balances</h3>
      ${can(user, "balances.adjust") ? `<button class="btn btn-primary btn-sm" id="extra-btn">Add credits for extra work</button>` : ""}</div>
    <p class="muted" style="font-size:13px;margin:6px 0 0">Every employee earns ${ACCRUAL_PER_MONTH} points at the start of each month. One point is one working day.</p>
    <div class="filter-row" style="margin-top:12px">
      <input class="field" id="b-search" placeholder="Search employee or ID no." aria-label="Search employee">
      <select class="field" id="b-left" aria-label="Remaining"><option value="">Any remaining</option><option value="none">No points left</option><option value="low">5 points or fewer</option></select>
    </div><div id="bals-out">${skeletonList(3)}</div></div>
    <div class="card panel"><div id="tx-head"><h3>Transaction history</h3></div><div id="tx-out">${skeletonList(2)}</div></div>`;
  const [stored, emps] = await Promise.all([allBalances(), listEmployees()]);
  if (seq !== navSeq) return;
  const names = new Map(emps.map((e) => [e.id, e.name]));
  const empNo = new Map(emps.map((e) => [e.id, e.employeeNo || ""]));
  const raw = new Map(stored.filter((b) => b.leaveTypeCode === LEAVE_TYPE_CODE).map((b) => [b.uid, b]));
  const bals = emps.map((e) => withAccrual(raw.get(e.id), e)).sort((a, b) => (names.get(a.uid) || "").localeCompare(names.get(b.uid) || ""));
  const txUidOf = (b) => b.uid;
  const drawBals = () => {
    const q = qs("#b-search").value.trim().toLowerCase();
    const left = qs("#b-left").value;
    const rows = (uidFilter ? bals.filter((b) => b.uid === uidFilter) : bals).filter((b) => {
      const rem = b.remaining;
      return (!q || `${names.get(b.uid) || ""} ${empNo.get(b.uid)}`.toLowerCase().includes(q))
        && (left !== "none" || rem <= 0) && (left !== "low" || rem <= 5);
    });
    qs("#bals-out").innerHTML = rows.length ? `<div class="table-scroll"><table class="data stackable"><thead><tr><th>Employee</th><th>Earned</th><th>Used</th><th>Pending</th><th>Remaining</th><th></th></tr></thead>
      <tbody>${rows.map((b) => `<tr><td data-th="Employee" class="ow">${esc(names.get(b.uid) || b.uid)}</td>
        <td data-th="Earned">${b.earned}</td><td data-th="Used">${b.used}</td><td data-th="Pending">${b.pending}</td>
        <td data-th="Remaining"><b>${b.remaining}</b></td>
        <td>${can(user, "balances.adjust") ? `<button class="btn btn-ghost btn-sm" data-adj="${esc(b.uid)}">Adjust</button>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No balances match.</p>`;
    qsa("[data-adj]", view).forEach((btn) => (btn.onclick = () => {
      const uid = btn.dataset.adj;
      openModal(`<h3>Adjust Leave Balance</h3><p class="muted" style="font-size:13px">${esc(names.get(uid) || uid)}</p>
        <label class="sec-label">Change in points (e.g. 2 or -1)</label>
        <input class="field" id="adj-d" type="number" step="0.5" style="margin-bottom:8px"><label class="sec-label">Reason (required)</label>
        <input class="field ow" id="adj-r" style="margin-bottom:12px">
        <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="adj-go">Apply</button></div>`);
      qs("#adj-go").onclick = async () => {
        try {
          await adjust(uid, LEAVE_TYPE_CODE, Number(qs("#adj-d").value), qs("#adj-r").value, user);
          toast("Balance adjusted", "success");
          closeOverlays();
          vBals(uidFilter);
        } catch (err) { toast(err.message, "error"); }
      };
    }));
  };
  ["#b-search", "#b-left"].forEach((sel) => qs(sel).addEventListener("input", debounce(drawBals, 200)));
  drawBals();
  const extraBtn = qs("#extra-btn");
  if (extraBtn) extraBtn.onclick = () => {
    const people = emps.filter((e) => e.status === "active").sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    openModal(`<h3>Add credits for extra work</h3>
      <p class="muted" style="font-size:13px">Credits earned for work on weekends, holidays or overtime. They are added to the leave balance and logged.</p>
      <label class="sec-label">Employee</label><select class="field" id="x-uid" style="margin-bottom:8px">${people.map((e) => `<option value="${esc(e.id)}">${esc(e.name || e.email)}${e.employeeNo ? ` (${esc(e.employeeNo)})` : ""}</option>`).join("")}</select>
      <label class="sec-label">Date of extra work</label><input class="field" id="x-date" type="date" max="${esc(todayISO())}" style="margin-bottom:8px">
      <label class="sec-label">Points earned (0.5 to 10)</label><input class="field" id="x-days" type="number" min="0.5" max="10" step="0.5" value="1" style="margin-bottom:8px">
      <label class="sec-label">What work was done (required)</label><input class="field ow" id="x-why" maxlength="200" style="margin-bottom:12px">
      <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="x-go">Add credits</button></div>`);
    qs("#x-go").onclick = async () => {
      const days = Number(qs("#x-days").value);
      const date = qs("#x-date").value;
      if (!date || date > todayISO()) { toast("Pick the date the work was done (not in the future)", "error"); return; }
      if (!(days >= 0.5 && days <= 10)) { toast("Points must be between 0.5 and 10", "error"); return; }
      if (!qs("#x-why").value.trim()) { toast("Describe the extra work", "error"); return; }
      try {
        await adjust(qs("#x-uid").value, LEAVE_TYPE_CODE, days, `Extra work on ${date}: ${qs("#x-why").value.trim()}`, user, "extra_work");
        toast(`${days} point(s) added`, "success");
        closeOverlays();
        vBals(uidFilter);
      } catch (err) { toast(err.message, "error"); }
    };
  };
  const txUids = bals.map(txUidOf).sort((a, b) => (names.get(a) || a).localeCompare(names.get(b) || b));
  qs("#tx-head").innerHTML = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><h3 style="margin:0;flex:1">Transaction history</h3>
    <select class="field" id="tx-uid" aria-label="Employee for transaction history" style="max-width:260px"><option value="">All employees</option>
      ${txUids.map((uid) => `<option value="${esc(uid)}" ${uid === uidFilter ? "selected" : ""}>${esc(names.get(uid) || uid)}</option>`).join("")}</select></div>`;
  const loadTx = async (uid) => {
    qs("#tx-out").innerHTML = skeletonList(2);
    const tx = await (uid ? transactions(uid, undefined, 100) : allTransactions(100)).catch(() => []);
    if (seq !== navSeq) return;
    qs("#tx-out").innerHTML = tx.length ? `<div class="table-scroll"><table class="data"><thead><tr><th>When</th><th>Days</th><th>Kind</th><th>Reason</th></tr></thead>
      <tbody>${tx.map((t) => `<tr><td>${esc((t.createdAt || "").slice(0, 16))}</td><td>${esc(String(t.days))}</td><td>${esc(t.type)}</td><td class="ow">${esc(t.reason || "")}</td></tr>`).join("")}</tbody></table></div>`
      : `<p style="color:var(--muted)">No transactions.</p>`;
  };
  qs("#tx-uid").onchange = () => loadTx(qs("#tx-uid").value);
  await loadTx(uidFilter || "");
}

async function vCal() {
  const seq = navSeq;
  let y = +todayISO().slice(0, 4), m = +todayISO().slice(5, 7);
  view.innerHTML = `<div class="card panel"><div style="display:flex;gap:8px;align-items:center"><button class="icon-btn" id="c-p">←</button>
    <h3 id="c-t" style="flex:1;margin:0"></h3><button class="icon-btn" id="c-n">→</button></div><div id="c-g" style="margin-top:12px"></div></div>`;
  const draw = async () => {
    qs("#c-t").textContent = monthLabel(y, m);
    const apps = await allApplications({ limit: 500 });
    const hols = await listHolidays();
    if (seq !== navSeq) return;
    const holSet = new Map(hols.map((h) => [h.date || h.id, { name: h.name, kind: h.kind }]));
    const byDate = new Map();
    for (const a of apps) {
      if (!["APPROVED", "PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"].includes(a.status)) continue;
      let cur = a.startDate, g = 0;
      while (cur && cur <= a.endDate && g++ < 370) {
        if (!byDate.has(cur)) byDate.set(cur, []);
        byDate.get(cur).push(a);
        const p = cur.split("-").map(Number);
        const n = new Date(p[0], p[1] - 1, p[2] + 1);
        cur = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
      }
    }
    qs("#c-g").innerHTML = `<div class="cal-grid" style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px">${monthGrid(y, m).map((w) => w.map((iso) => {
      if (!iso) return `<div class="cal-day dim"></div>`;
      const list = byDate.get(iso) || [];
      const st = list.some((a) => a.status === "APPROVED") ? "APPROVED" : list.length ? list[0].status : null;
      const hol = holSet.get(iso);
      const holCls = hol ? (isNonWorkingHoliday(hol.kind) ? "is-holiday" : "is-observance") : "";
      return `<button class="cal-day ${st === "APPROVED" ? "has-APPROVED" : st ? "has-PENDING" : ""} ${holCls}" data-day="${esc(iso)}" title="${esc(iso)}${hol ? ` - ${esc(hol.name)}` : ""}" aria-label="${esc(iso)}${list.length ? `, ${list.length} on leave` : ""}">${+iso.slice(8)}</button>`;
    }).join("")).join("")}</div><link rel="stylesheet" href="css/employee.css">`;
    qsa("#c-g [data-day]").forEach((b) => (b.onclick = () => {
      const iso = b.dataset.day;
      const list = byDate.get(iso) || [];
      const hol = holSet.get(iso);
      openSheet(`
        <div style="display:flex;align-items:center;gap:8px"><h3 style="margin:0;flex:1">On leave — ${esc(iso)}</h3><button class="icon-btn" data-close aria-label="Close">${xIcon()}</button></div>
        ${hol ? `<p style="color:var(--muted)">${isNonWorkingHoliday(hol.kind) ? "🎉 " : ""}${esc(hol.name)} <i>(${esc(HOLIDAY_KIND_LABELS[hol.kind] || hol.kind)})</i></p>` : ""}
        ${list.length ? list.map((a) => `<div class="doc-row">
          <span style="flex:1;min-width:0"><b class="ow">${esc(a.employeeName || "")}</b><br>
          <span style="font-size:12px;color:var(--muted)">${esc(a.leaveTypeName || a.leaveTypeCode || "")} · ${esc(a.startDate || "")} → ${esc(a.endDate || "")}</span></span>
          ${statusPill(a.status)}
          <button class="btn btn-ghost btn-sm" data-open-app="${esc(a.id)}">Open</button>
        </div>`).join("") : `<p style="color:var(--muted)">Nobody on leave this day.</p>`}`);
      qsa("[data-open-app]").forEach((o) => (o.onclick = () => go("review", o.dataset.openApp)));
    }));
  };
  qs("#c-p").onclick = () => { [y, m] = addMonths(y, m, -1); draw(); };
  qs("#c-n").onclick = () => { [y, m] = addMonths(y, m, 1); draw(); };
  await draw();
}

async function vReports() {
  const seq = navSeq;
  const emps = (await listEmployees()).filter((e) => e.role !== "sys_admin");
  if (seq !== navSeq) return;
  view.innerHTML = `<div class="card panel"><h3>Individual record</h3>
    <p class="muted" style="font-size:13px;margin-top:-6px">Every application of one employee, from the first one up to today, with balances and credit history.</p>
    <div class="filter-row"><select class="field" id="i-uid" aria-label="Employee"><option value="">Choose an employee…</option>
      ${emps.map((e) => `<option value="${esc(e.id)}">${esc(e.name || e.email)}${e.employeeNo ? ` (${esc(e.employeeNo)})` : ""}</option>`).join("")}</select>
      <button class="btn btn-ghost btn-sm" id="i-print">Print</button><button class="btn btn-ghost btn-sm" id="i-csv">Export CSV</button></div>
    <div id="i-out"></div></div>
    <div class="card panel"><h3>Detailed report</h3>
    <div class="filter-row"><input class="field" id="r-from" type="month" value="${esc(thisMonth.slice(0, 4))}-01" aria-label="From month"><input class="field" id="r-to" type="month" value="${esc(thisMonth)}" aria-label="To month">
    <select class="field" id="r-status" aria-label="Status"><option value="">All statuses</option>${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>
    <button class="btn btn-primary btn-sm" id="r-go">Run</button><button class="btn btn-ghost btn-sm" id="r-print">Print</button><button class="btn btn-ghost btn-sm" id="r-csv">Export CSV</button></div>
    <div id="r-out">${skeletonList(2)}</div></div>`;
  const appRows = (rows, withName) => `<div class="table-scroll"><table class="data stackable"><thead><tr>${withName ? "<th>Employee</th><th>Office</th>" : ""}<th>Filed</th><th>Type</th><th>Dates</th><th>Days</th><th>Status</th><th>Reason</th></tr></thead>
    <tbody>${rows.map((a) => `<tr>${withName ? `<td data-th="Employee" class="ow">${esc(a.employeeName || "")}</td><td data-th="Office" class="ow">${esc(a.department || "")}</td>` : ""}
      <td data-th="Filed">${esc((a.submittedAt || "").slice(0, 10))}</td><td data-th="Type">${esc(a.leaveTypeName || a.leaveTypeCode || "")}</td>
      <td data-th="Dates">${esc(a.startDate || "")} → ${esc(a.endDate || "")}</td><td data-th="Days">${esc(String(a.workingDays || 0))}</td>
      <td data-th="Status">${statusPill(a.status)}</td><td data-th="Reason" class="ow">${esc(a.reason || "")}</td></tr>`).join("") || `<tr><td>No applications</td></tr>`}</tbody></table></div>`;
  const csvOf = (rows) => ["filed,employee,office,type,start,end,days,status,reason",
    ...rows.map((a) => [(a.submittedAt || "").slice(0, 10), a.employeeName, a.department, a.leaveTypeName || a.leaveTypeCode, a.startDate, a.endDate, a.workingDays, a.status, a.reason].map(csvEscape).join(","))].join("\n");
  // Prints only the chosen card (see the print rules in css/admin.css).
  const printPart = (id) => { document.body.dataset.printOnly = id; window.print(); delete document.body.dataset.printOnly; };

  let person = null;
  qs("#i-uid").onchange = async () => {
    const uid = qs("#i-uid").value;
    person = null;
    if (!uid) { qs("#i-out").innerHTML = ""; return; }
    qs("#i-out").innerHTML = skeletonList(3);
    const e = emps.find((x) => x.id === uid) || {};
    const [apps, bal, tx] = await Promise.all([
      myApplications(uid, "all", 500),
      balanceFor(uid).catch(() => null),
      transactions(uid, undefined, 200).catch(() => []),
    ]);
    if (seq !== navSeq || qs("#i-uid").value !== uid) return;
    const sorted = [...apps].sort((p, q) => (p.startDate || "").localeCompare(q.startDate || ""));
    person = { e, apps: sorted };
    const taken = sorted.filter((a) => a.status === "APPROVED").reduce((n, a) => n + (a.workingDays || 0), 0);
    qs("#i-out").innerHTML = `<div id="print-person">
      <h3 class="ow" style="margin-top:8px">${esc(e.name || "")} ${e.employeeNo ? `· ID ${esc(e.employeeNo)}` : ""}</h3>
      <dl class="kv"><dt>Office</dt><dd class="ow">${esc(e.department || "")}</dd><dt>Position</dt><dd class="ow">${esc(e.position || "")}</dd>
        <dt>Date hired</dt><dd>${esc(e.dateHired || "—")}</dd><dt>Record period</dt><dd>${esc((sorted[0] || {}).startDate || "—")} to ${esc(todayISO())}</dd>
        <dt>Applications</dt><dd>${sorted.length} (${sorted.filter((a) => a.status === "APPROVED").length} approved)</dd></dl>
      <h4>Leave Balance</h4><div class="table-scroll"><table class="data"><thead><tr><th>Type</th><th>Earned</th><th>Used</th><th>Pending</th><th>Remaining</th><th>Approved days</th></tr></thead>
        <tbody>${bal ? `<tr><td>${esc(LEAVE_TYPE_NAME)}</td><td>${bal.earned}</td><td>${bal.used}</td><td>${bal.pending}</td><td><b>${bal.remaining}</b></td><td>${taken}</td></tr>` : `<tr><td>No balance</td></tr>`}</tbody></table></div>
      <h4>Leave history</h4>${appRows(sorted, false)}
      <h4>Credit history</h4>${tx.length ? `<div class="table-scroll"><table class="data"><thead><tr><th>When</th><th>Type</th><th>Days</th><th>Kind</th><th>Reason</th></tr></thead>
        <tbody>${tx.map((t) => `<tr><td>${esc((t.createdAt || "").slice(0, 10))}</td><td>${esc(t.leaveTypeCode)}</td><td>${esc(String(t.days))}</td><td>${esc(t.type)}</td><td class="ow">${esc(t.reason || "")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No credit changes.</p>`}
    </div>`;
  };
  qs("#i-print").onclick = () => (person ? printPart("print-person") : toast("Choose an employee first", "error"));
  qs("#i-csv").onclick = () => (person ? downloadTextFile(`leave-record-${(person.e.name || "employee").replace(/\W+/g, "-")}.csv`, csvOf(person.apps)) : toast("Choose an employee first", "error"));

  let last = null;
  const run = async () => {
    const from = qs("#r-from").value ? qs("#r-from").value + "-01" : undefined;
    const to = qs("#r-to").value ? qs("#r-to").value + "-31" : undefined;
    last = await summary({ from, to });
    if (seq !== navSeq) return;
    const st = qs("#r-status").value;
    const rows = st ? last.rows.filter((a) => a.status === st) : last.rows;
    last.shown = [...rows].sort((p, q) => (p.startDate || "").localeCompare(q.startDate || ""));
    const days = rows.reduce((n, a) => n + (a.workingDays || 0), 0);
    const tbl = (obj) => Object.entries(obj).map(([k, v]) => `<tr><td class="ow">${esc(STATUS_LABEL[k] || k)}</td><td>${esc(String(v))}</td></tr>`).join("") || `<tr><td>—</td></tr>`;
    qs("#r-out").innerHTML = `<div id="print-report"><p>Period <b>${esc(from || "start")}</b> to <b>${esc((to || "").slice(0, 7) || "today")}</b> · <b>${rows.length}</b> applications · <b>${days}</b> working days</p>
      <div class="chart-grid">
        <div class="table-scroll"><table class="data"><thead><tr><th>By type</th><th>Days</th></tr></thead><tbody>${tbl(last.byType)}</tbody></table></div>
        <div class="table-scroll"><table class="data"><thead><tr><th>By office</th><th>Count</th></tr></thead><tbody>${tbl(last.byDept)}</tbody></table></div>
        <div class="table-scroll"><table class="data"><thead><tr><th>By month</th><th>Count</th></tr></thead><tbody>${tbl(last.byMonth)}</tbody></table></div>
        <div class="table-scroll"><table class="data"><thead><tr><th>By status</th><th>Count</th></tr></thead><tbody>${tbl(last.byStatus)}</tbody></table></div>
      </div>
      <h4>All applications in this period</h4>${appRows(last.shown, true)}</div>`;
  };
  qs("#r-go").onclick = run;
  qs("#r-status").onchange = run;
  qs("#r-print").onclick = () => (last ? printPart("print-report") : toast("Run the report first", "error"));
  qs("#r-csv").onclick = () => (last ? downloadTextFile("leave-report.csv", csvOf(last.shown)) : toast("Run the report first", "error"));
  await run();
}

const ACTION_LABEL = {
  user_invited: "Invited a new user",
  application_submitted: "Filed a leave application",
  application_for_final_approval: "Approved and sent to HR",
  application_approved: "Gave final approval",
  application_rejected: "Rejected an application",
  user_deleted: "Deleted an account",
  settings_updated: "Changed settings",
  application_cancelled: "Cancelled an application",
  recommendation_saved: "Saved a recommendation",
  password_reset_admin: "Sent a password reset",
  balance_adjusted: "Adjusted a balance",
};

async function vAudit() {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel"><h3>Audit log</h3>
    <div class="filter-row"><input class="field" id="a-q" placeholder="Search person or action" aria-label="Search audit log"></div>
    <div id="a-out">${skeletonList(3)}</div></div>`;
  const [rows, emps] = await Promise.all([listAudit({ limit: 300 }), listEmployees()]);
  if (seq !== navSeq) return;
  const people = new Map(emps.map((e) => [e.id, e]));
  // Show who did it by name and role; ids and entity codes stay in the database.
  const who = (r) => {
    const p = people.get(r.actorUid);
    return p ? `${p.name || p.email} (${p.role === "sys_admin" ? "super admin" : p.role})` : r.actorEmail || "Removed account";
  };
  const target = (r) => {
    if (r.entity === "user") { const p = people.get(r.entityId); return p ? p.name || p.email : r.entityId && r.entityId.includes("@") ? r.entityId : ""; }
    return "";
  };
  const human = (a) => ACTION_LABEL[a] || String(a || "").replace(/_/g, " ");
  const draw = () => {
    const q = qs("#a-q").value.trim().toLowerCase();
    const list = rows.filter((r) => !q || `${who(r)} ${human(r.action)} ${r.description || ""} ${target(r)}`.toLowerCase().includes(q));
    qs("#a-out").innerHTML = `<div class="table-scroll"><table class="data stackable"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
    <tbody>${list.map((r) => `<tr><td data-th="When">${esc((r.createdAt || "").slice(0, 16).replace("T", " "))}</td><td data-th="Who" class="ow">${esc(who(r))}</td>
      <td data-th="What" class="ow">${esc(human(r.action))}</td><td data-th="Details" class="ow">${esc([target(r), r.description].filter(Boolean).join(" · "))}</td></tr>`).join("") || `<tr><td>No entries</td></tr>`}</tbody></table></div>`;
  };
  qs("#a-q").addEventListener("input", debounce(draw, 200));
  draw();
}

async function vHols() {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><h3 style="flex:1;margin:0">Holidays</h3>
    ${can(user, "holidays.manage") ? `<button class="btn btn-primary btn-sm" id="add-h">Add</button>` : ""}</div>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 0">Only regular and special non-working days reduce leave days. Special working days and observances are display only.</p>
    <div id="h-out" style="margin-top:12px"></div></div>`;
  const reload = async () => {
    const rows = await listHolidays();
    if (seq !== navSeq) return;
    qs("#h-out").innerHTML = rows.map((h) => `<div class="doc-row"><span><b>${esc(h.date || h.id)}</b> · <span class="ow">${esc(h.name)}</span> <i>(${esc(HOLIDAY_KIND_LABELS[h.kind] || h.kind)})</i></span>
      ${can(user, "holidays.manage") ? `<button class="icon-btn danger" data-del="${esc(h.date || h.id)}" aria-label="Delete">${xIcon()}</button>` : ""}</div>`).join("") || emptyState("📅", "No holidays");
    qsa("[data-del]", view).forEach((b) => (b.onclick = async () => { await removeHoliday(b.dataset.del); toast("Deleted", "success"); reload(); }));
  };
  await reload();
  const add = qs("#add-h");
  if (add) add.onclick = () => {
    openModal(`<h3>Add holiday</h3><label class="sec-label">Date</label><input class="field" id="h-d" type="date" style="margin-bottom:8px">
      <label class="sec-label">Name</label><input class="field ow" id="h-n" style="margin-bottom:8px">
      <label class="sec-label">Kind</label><select class="field" id="h-k"><option value="regular">Regular holiday (non-working)</option><option value="special">Special non-working day</option><option value="special_working">Special working day</option><option value="observance">Observance (working)</option></select>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="h-go">Save</button></div>`);
    qs("#h-go").onclick = async () => {
      try {
        await saveHoliday(qs("#h-d").value, { name: qs("#h-n").value.trim(), kind: qs("#h-k").value });
        closeOverlays(); reload();
      } catch (e) { toast(e.message, "error"); }
    };
  };
}

const WHO_LABEL = { all: "Everyone", female: "Women only", male: "Men only" };
async function vTypes() {
  const seq = navSeq;
  const mayAdd = can(user, "leave.review"); // supervisors, HR and super admin
  view.innerHTML = `<div class="card panel"><h3 style="margin:0">Leave types</h3>
    <p class="muted" style="font-size:13px;margin:6px 0 0">These are the types employees choose from when they request leave. Every type uses the single ${esc(LEAVE_TYPE_NAME)}, which earns ${ACCRUAL_PER_MONTH} points at the start of each month; one working day costs one point.</p>
    ${mayAdd ? `<form id="kind-form" class="form-grid" style="margin-top:14px;align-items:end">
      <div><label class="sec-label" for="kind-name">New leave type</label><input class="field ow" id="kind-name" maxlength="60" placeholder="e.g. Wellness Leave" required></div>
      <div><label class="sec-label" for="kind-who">Who can choose it</label><select class="field" id="kind-who">
        <option value="all">Everyone</option><option value="female">Women only</option><option value="male">Men only</option></select></div>
      <div><button class="btn btn-primary" id="kind-add" type="submit">Add leave type</button></div>
    </form>` : ""}
    <div id="kind-out" style="margin-top:12px">${skeletonList(3)}</div></div>`;
  const draw = async () => {
    const kinds = await listLeaveKinds();
    if (seq !== navSeq) return;
    qs("#kind-out").innerHTML = `<div class="table-scroll"><table class="data stackable"><thead><tr><th>Type of leave</th><th>Code</th><th>Who can choose it</th><th></th></tr></thead><tbody>
      ${kinds.map((k) => `<tr><td data-th="Type of leave" class="ow"><b>${esc(k.name)}</b></td><td data-th="Code">${esc(k.code)}</td>
        <td data-th="Who can choose it">${WHO_LABEL[k.who] || "Everyone"}</td>
        <td>${!k.builtIn && mayAdd ? `<button class="btn btn-ghost btn-sm" data-rmkind="${esc(k.code)}" data-nm="${esc(k.name)}" style="color:var(--danger)">Remove</button>` : ""}</td></tr>`).join("")}
    </tbody></table></div>`;
    qsa("[data-rmkind]", view).forEach((b) => (b.onclick = () => {
      openModal(`<h3>Remove ${esc(b.dataset.nm)}?</h3>
        <p style="color:var(--muted);font-size:14px">Employees can no longer choose it. Applications that already use it keep their type.</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="rmkind-yes" style="background:var(--danger)">Remove</button></div>`);
      qs("#rmkind-yes").onclick = async () => {
        try { await removeLeaveKind(b.dataset.rmkind, user); closeOverlays(); toast("Leave type removed", "success"); draw(); }
        catch (e) { toast(e.message || "Remove failed", "error"); }
      };
    }));
  };
  const form = qs("#kind-form");
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = qs("#kind-add");
    btn.disabled = true;
    try {
      await addLeaveKind({ name: qs("#kind-name").value, who: qs("#kind-who").value }, user);
      toast("Leave type added", "success");
      qs("#kind-name").value = "";
      await draw();
    } catch (err) { toast(err.message || "Could not add", "error"); }
    btn.disabled = false;
  };
  await draw();
}

function fixInviteModal(inv, reload) {
  openModal(`<h3>Fix invite email</h3>
    <p style="color:var(--muted);font-size:14px">This invite was saved with <b class="ow">${esc(inv.email || "")}</b>, which is not an email address. Enter the employee's email and the same link will start working.</p>
    <label class="sec-label" for="fix-email">Email</label>
    <input class="field" id="fix-email" type="email" inputmode="email" autocomplete="email" placeholder="name@example.com">
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="fix-go">Save email</button></div>`);
  qs("#fix-go").onclick = async () => {
    const email = qs("#fix-email").value.trim().toLowerCase();
    if (!isEmailAddress(email)) { toast("Email must be an address like name@example.com", "error"); return; }
    const btn = qs("#fix-go");
    btn.disabled = true;
    try {
      await repairInviteEmail(inv.token, email);
      toast("Invite fixed. The same link now works.", "success");
      closeOverlays();
      reload();
    } catch (e) {
      toast(e.message || "Could not fix the invite", "error");
      btn.disabled = false;
    }
  };
}

async function vInvites() {
  const seq = navSeq;
  const canEmail = emailConfigured();
  view.innerHTML = `<div class="card panel"><h3>Pending invites & password resets</h3>
    <p style="color:var(--muted);font-size:14px">${canEmail ? "Invite emails go out automatically — use Email to send one again." : "Copy the link and send it to them."} Forgotten passwords are reset by email from the sign-in page, or with Edit → New password on the Employees page.</p>
    <div id="inv-out">${skeletonList(2)}</div></div>`;
  const reloadInv = async () => {
    const all = await repo.list("invites", { orderBy: [["createdAt", "desc"]], limit: 100 });
    if (seq !== navSeq) return;
    const open = all.filter((i) => !i.used);
    qs("#inv-out").innerHTML = open.length ? open.map((i) => {
      const badEmail = !isEmailAddress(i.email);
      return `<div class="doc-row">
        <span style="flex:1;min-width:0"><b class="ow">${esc(i.email || "")}</b>${badEmail
          ? ` <span style="color:var(--danger);font-size:12px;font-weight:700">not an email</span>` : ""}<br>
        <span style="font-size:12px;color:var(--muted)">${esc(i.kind)} · ${esc(i.status)} · expires ${esc((i.expiresAt || "").slice(0, 16))}</span></span>
        ${badEmail ? `<button class="btn btn-primary btn-sm" data-fix="${esc(i.token)}">Fix email</button>` : ""}
        <button class="btn btn-ghost btn-sm" data-copy="${esc(i.token)}">Copy link</button>
        ${canEmail && i.kind === "invite" && !badEmail ? `<button class="btn btn-ghost btn-sm" data-email="${esc(i.token)}">Email</button>` : ""}
        <button class="icon-btn danger" data-revoke="${esc(i.token)}" aria-label="Revoke">${xIcon()}</button>
      </div>`;
    }).join("")
      : `<p style="color:var(--muted)">Nothing pending.</p>`;
    qsa("[data-fix]", view).forEach((b) => (b.onclick = () => {
      const row = open.find((i) => i.token === b.dataset.fix);
      if (row) fixInviteModal(row, reloadInv);
    }));
    qsa("[data-copy]", view).forEach((b) => (b.onclick = async () => {
      try { await navigator.clipboard.writeText(inviteLink(b.dataset.copy)); toast("Link copied", "success"); }
      catch { toast("Copy failed", "error"); }
    }));
    qsa("[data-email]", view).forEach((b) => (b.onclick = async () => {
      const token = b.dataset.email;
      const row = open.find((i) => i.token === token) || {};
      b.disabled = true;
      const prof = await repo.get("pendingProfiles", token).catch(() => null);
      try {
        await sendInviteEmail({ to: row.email || "", name: (prof && prof.name) || "", link: inviteLink(token) });
        toast(`Invite emailed to ${row.email || "the employee"}`, "success");
      } catch (e) { toast(e.message || "Email failed", "error"); }
      b.disabled = false;
    }));
    qsa("[data-revoke]", view).forEach((b) => (b.onclick = async () => {
      await repo.remove("invites", b.dataset.revoke);
      toast("Link revoked", "success");
      reloadInv();
    }));
  };
  await reloadInv();
}

// Self-made accounts wait here until HR checks the ID and approves.
async function vSignups() {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel"><h3>Account requests</h3>
    <p style="color:var(--muted);font-size:14px">People who made their own account. Check the ID photo and number, then approve or reject. Approved accounts can sign in with their username right away.</p>
    <div id="su-out">${skeletonList(2)}</div></div>`;
  const all = await repo.list("accountRequests", { where: [["status", "==", "pending"]], limit: 100 });
  if (seq !== navSeq) return;
  all.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  signupBadge = all.length; renderSide();
  qs("#su-out").innerHTML = all.length ? all.map((r) => `<div class="card" style="padding:14px;margin:0 0 12px;display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start">
      <button class="btn-plain" data-photo="${esc(r.id)}" aria-label="Open ID photo of ${esc(r.name || "")}" style="padding:0;border:0;background:none;cursor:zoom-in">
        <img src="${esc(r.idPhoto || "")}" alt="ID photo" style="width:160px;max-height:120px;object-fit:cover;border-radius:10px;border:1px solid var(--line,#e2e8f0)"></button>
      <dl class="kv" style="flex:1;min-width:200px;margin:0">
        <dt>Name</dt><dd class="ow"><b>${esc(r.name || "")}</b></dd>
        <dt>Username</dt><dd class="ow">${esc(r.username || "")}</dd>
        <dt>ID number</dt><dd class="ow">${esc(r.idNumber || "")}</dd>
        <dt>Sex · Mobile</dt><dd>${esc(r.sex || "—")} · ${esc(r.phone || "—")}</dd>
        <dt>Requested</dt><dd>${esc(String(r.createdAt || "").slice(0, 16).replace("T", " "))}</dd>
      </dl>
      <div style="display:flex;gap:8px;align-self:center">
        <button class="btn btn-primary btn-sm" data-approve="${esc(r.id)}">Approve</button>
        <button class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}" style="color:var(--danger)">Reject</button>
      </div></div>`).join("")
    : `<p style="color:var(--muted)">No account requests waiting.</p>`;
  const find = (id) => all.find((r) => r.id === id) || {};
  qsa("[data-photo]", view).forEach((b) => (b.onclick = () => {
    const r = find(b.dataset.photo);
    openModal(`<h3 class="ow">${esc(r.name || "")} · ID ${esc(r.idNumber || "")}</h3>
      <img src="${esc(r.idPhoto || "")}" alt="ID photo" style="width:100%;border-radius:10px">
      <div style="text-align:right;margin-top:12px"><button class="btn btn-ghost" data-close>Close</button></div>`);
  }));
  qsa("[data-approve]", view).forEach((b) => (b.onclick = async () => {
    const r = find(b.dataset.approve);
    const depts = await listDepartments().catch(() => []);
    openModal(`<h3>Approve ${esc(r.name || "")}?</h3>
      <p style="color:var(--muted);font-size:14px">They become an employee and can sign in as <b class="ow">${esc(r.username || "")}</b>. You can change the role later on Users &amp; Roles.</p>
      <div class="form-grid">
        <div><label class="sec-label" for="su-dept">Department</label><input class="field ow" id="su-dept" list="su-dept-list"><datalist id="su-dept-list">${depts.map((d) => `<option value="${esc(d.name)}">`).join("")}</datalist></div>
        <div><label class="sec-label" for="su-pos">Position</label><input class="field ow" id="su-pos"></div>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="su-yes">Approve</button></div>`);
    qs("#su-yes").onclick = async () => {
      qs("#su-yes").disabled = true;
      try {
        await decideAccountRequest(r.id, true, user, { department: qs("#su-dept").value.trim(), position: qs("#su-pos").value.trim() });
        closeOverlays(); toast(`${r.name} approved`, "success"); vSignups();
      } catch (e) { toast(e.message || "Approve failed", "error"); qs("#su-yes").disabled = false; }
    };
  }));
  qsa("[data-reject]", view).forEach((b) => (b.onclick = () => {
    const r = find(b.dataset.reject);
    openModal(`<h3>Reject ${esc(r.name || "")}?</h3>
      <label class="sec-label" for="su-why">Reason (they see this when they try to sign in)</label>
      <input class="field" id="su-why" maxlength="200" placeholder="ID photo is not clear">
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="su-no" style="background:var(--danger)">Reject</button></div>`);
    qs("#su-no").onclick = async () => {
      qs("#su-no").disabled = true;
      try {
        await decideAccountRequest(r.id, false, user, { reason: qs("#su-why").value });
        closeOverlays(); toast(`${r.name} rejected`, "success"); vSignups();
      } catch (e) { toast(e.message || "Reject failed", "error"); qs("#su-no").disabled = false; }
    };
  }));
}

async function vUsers() {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel"><h3>Users & roles (sys_admin)</h3><div id="u-out">${skeletonList(3)}</div></div>`;
  const rows = await listEmployees();
  if (seq !== navSeq) return;
  qs("#u-out").innerHTML = `<div class="table-scroll"><table class="data stackable"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((e) => `<tr><td data-th="Name" class="ow">${esc(e.name || "")}</td><td data-th="Email" class="ow">${esc(e.email || "")}</td>
      <td data-th="Role"><select class="field" data-role="${esc(e.id)}" style="max-width:180px">${ROLES.map((r) => `<option ${e.role === r ? "selected" : ""}>${r}</option>`).join("")}</select></td>
      <td data-th="Status">${esc(e.status || "")}</td>
      <td><button class="btn btn-ghost btn-sm" data-toggle="${esc(e.id)}" data-st="${esc(e.status || "active")}">${e.status === "active" ? "Deactivate" : "Activate"}</button></td></tr>`).join("")}</tbody></table></div>`;
  qsa("[data-role]", view).forEach((s) => (s.onchange = async () => {
    try { await saveEmployee({ role: s.value }, s.dataset.role); toast("Role updated", "success"); }
    catch (e) { toast(e.message, "error"); }
  }));
  qsa("[data-toggle]", view).forEach((b) => (b.onclick = async () => {
    await setStatus(b.dataset.toggle, b.dataset.st === "active" ? "inactive" : "active");
    vUsers();
  }));
}

async function vSettings() {
  const seq = navSeq;
  view.innerHTML = `<div class="card panel"><h3>Settings</h3><div id="s-out">${skeletonList(3)}</div></div>`;
  const s = await getSettings();
  if (seq !== navSeq) return;
  qs("#s-out").innerHTML = `<div class="form-grid">
    <div><label class="sec-label">Organization</label><input class="field ow" id="s-org" value="${esc(s.orgName || "")}"></div>
    <div><label class="sec-label">Office</label><input class="field ow" id="s-office" value="${esc(s.office || "")}"></div>
    <div><label class="sec-label">Reason char limit</label><input class="field" id="s-char" type="number" value="${esc(String(s.charLimit || 500))}"></div>
    <div><label class="sec-label">Upload max MB</label><input class="field" id="s-mb" type="number" value="${esc(String(s.uploadMaxMb || 5))}"></div>
    <div><label class="sec-label">Default workflow</label><select class="field" id="s-wd"><option value="hr_only" ${s.workflowDefault === "hr_only" ? "selected" : ""}>hr_only</option><option value="hr_supervisor_final" ${s.workflowDefault !== "hr_only" ? "selected" : ""}>hr_supervisor_final</option></select></div>
    <div class="full"><label class="sec-label">Cancellation policy</label><textarea class="field ow" id="s-cancel">${esc(s.cancellationPolicy || "")}</textarea></div>
    <div><label class="sec-label">HRMO name (print form)</label><input class="field ow" id="s-hrmo" value="${esc((s.signatories || {}).hrmo || "")}"></div>
    <div><label class="sec-label">Supervisor name (print form)</label><input class="field ow" id="s-sup" value="${esc((s.signatories || {}).supervisor || "")}"></div>
    <div><label class="sec-label">Mayor / head name (print form)</label><input class="field ow" id="s-mayor" value="${esc((s.signatories || {}).mayor || "")}"></div>
    <div><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="s-sal" ${s.salaryVisible ? "checked" : ""} style="width:24px;height:24px"> Show salary on print form</label></div>
    </div>
    <div style="margin-top:12px"><button class="btn btn-primary" id="s-save">Save settings</button></div>`;
  qs("#s-save").onclick = async () => {
    try {
      await saveSettings({
        orgName: qs("#s-org").value.trim(), office: qs("#s-office").value.trim(),
        charLimit: Number(qs("#s-char").value) || 500, uploadMaxMb: Number(qs("#s-mb").value) || 5,
        workflowDefault: qs("#s-wd").value,
        cancellationPolicy: qs("#s-cancel").value.trim(), salaryVisible: qs("#s-sal").checked,
        signatories: { hrmo: qs("#s-hrmo").value.trim(), supervisor: qs("#s-sup").value.trim(), mayor: qs("#s-mayor").value.trim() },
      }, user);
      toast("Settings saved", "success");
    } catch (e) { toast(e.message, "error"); }
  };
}

// Super admin only: system facts and maintenance.
async function vSystem() {
  const seq = navSeq;
  view.innerHTML = skeletonList(3);
  const [emps, apps, bals] = await Promise.all([listEmployees(), allApplications({ limit: 1000 }), allBalances()]);
  if (seq !== navSeq) return;
  const byRole = ROLES.map((r) => [r === "sys_admin" ? "super admin" : r, emps.filter((e) => e.role === r).length]);
  view.innerHTML = `<div class="card panel"><h3>System</h3><dl class="kv">
      <dt>App</dt><dd>${esc(APP_CONFIG.appName)} v${esc(APP_CONFIG.version)}</dd>
      <dt>Organization</dt><dd>${esc(APP_CONFIG.orgName)}</dd>
      <dt>Database</dt><dd>${esc(APP_CONFIG.useEmulator ? "Local emulator" : APP_CONFIG.firebaseConfig.projectId)}</dd>
      <dt>Accounts</dt><dd>${emps.length} (${emps.filter((e) => e.status !== "active").length} inactive)</dd>
      <dt>Applications</dt><dd>${apps.length}</dd><dt>Balance rows</dt><dd>${bals.length}</dd></dl></div>
    <div class="card panel"><h3>Accounts by role</h3>${hBars(byRole)}</div>
    <div class="card panel"><h3>Reference data</h3>
      <p style="color:var(--muted);font-size:14px">Re-seeds leave types, holidays, settings and offices without touching accounts or applications.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-ghost" id="seed-ref">Seed reference data</button></div></div>`;
  qs("#seed-ref").onclick = async () => {
    try { await repo.seedReferenceData(); toast("Reference data seeded", "success"); }
    catch (e) { toast(e.message, "error"); }
  };
}

// Reviewers get a badge and a chime when a new application reaches their queue.
let audioCtx = null;
function armSound() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  audioCtx = audioCtx || new Ctx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
}
["pointerdown", "keydown"].forEach((ev) => document.addEventListener(ev, armSound, { once: true, passive: true }));
function chime() {
  if (!audioCtx || audioCtx.state !== "running") return;
  const t = audioCtx.currentTime;
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.4);
  gain.connect(audioCtx.destination);
  [880, 1175].forEach((hz, i) => {
    const osc = audioCtx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = hz;
    osc.connect(gain);
    osc.start(t + i * 0.12);
    osc.stop(t + 0.4);
  });
}

function watchQueue() {
  let seen = null;
  try {
    repo.subscribe("leaveApplications", { where: [["status", "in", ["PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"]]], limit: 200 }, (rows) => {
      const mine = rows.filter((a) => a.uid !== user.uid && reviewActionsFor(user.role, a.status).length);
      // Count only what this reviewer can act on now, not their own or another stage's.
      if (mine.length !== reviewBadge) { reviewBadge = mine.length; renderSide(); }
      if (seen) mine.filter((a) => !seen.has(`${a.id}:${a.status}`)).forEach((a) => {
        chime();
        toast(`🔔 New for your review: ${a.employeeName || "An employee"} — ${a.leaveTypeName || a.leaveTypeCode || "leave"}`, "info");
      });
      seen = new Set(mine.map((a) => `${a.id}:${a.status}`));
    });
  } catch (e) { console.error(e); }
}

renderSide();
go("dash");
if (can(user, "leave.review")) watchQueue();
// Sidebar count of sign-ups waiting for HR, kept live.
// shortcut: downloads each pending request with its photo; fine for a few dozen, move the count to a small counter doc if requests pile up.
if (can(user, "invites.manage")) {
  try {
    repo.subscribe("accountRequests", { where: [["status", "==", "pending"]], limit: 100 }, (rows) => {
      if (rows.length !== signupBadge) { signupBadge = rows.length; renderSide(); }
    });
  } catch (e) { console.error(e); }
}
