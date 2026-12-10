/* Employee app: Home, Requests, Request Leave wizard, Calendar,
 * Notifications, Profile. One render(state) per screen; wizard state object
 * + draft autosave so updates never wipe the form. */
import { requireEmployee } from "../core/router.js";
import { esc, qs, qsa, debounce, avatarColor, restrictInput } from "../core/dom.js";
import { initials, daysLabel, displayDateTime } from "../core/format.js";
import { calcWorkingDays, isCancellable, isNonWorkingHoliday, kindAllowed, validateApplication } from "../core/rules.js";
import { todayISO, monthGrid, monthLabel, addMonths, parseISODate } from "../core/dates.js";
import { toast, installGlobalHandlers } from "../core/toast.js";
import { LEAVE_TYPE_CODE, LEAVE_TYPE_NAME, ACCRUAL_PER_MONTH, HOLIDAY_KIND_LABELS } from "../core/constants.js";
import { signOut } from "../services/auth.js";
import { myApplications, applicationDetail, submitLeave, cancelLeave, addDocument } from "../services/leaves.js";
import { myBalances } from "../services/balances.js";
import { holidayDates, listHolidays } from "../services/holidays.js";
import { myNotifications, markRead, markAllRead, subscribeMyNotifications } from "../services/notifications.js";
import { getSettings } from "../services/settings.js";
import { savePushSubscription } from "../services/push.js";
import { listLeaveKinds, BUILT_IN_KINDS } from "../services/leaveKinds.js";
import { upload, getUrl, storagePath } from "../services/files.js";
import { leaveBalanceCard, requestCard, skeletonList, emptyState, errorState, openSheet, openModal, closeOverlays, avatarHtml, timelineHtml, statusPill, xIcon } from "../ui/components.js";
import { initLayoutDebug } from "../ui/layout-debug.js";
import { mountFooter } from "../ui/footer.js";
import * as draftStore from "../data/draft.js";

installGlobalHandlers();
initLayoutDebug();

const user = await requireEmployee();
if (!user) throw new Error("redirect");

const app = qs("#app");
mountFooter(qs(".emp-col"));
let tab = "home";
let filter = "all";
let calYear, calMonth;
{
  const t = parseISODate(todayISO());
  calYear = t.getFullYear();
  calMonth = t.getMonth() + 1;
}
let unsubs = [];
let notifCache = [];
let holidaysCache = [];
let settingsCache = null;

const ICONS = {
  home: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10.5L12 3l9 7.5V21H3z"/></svg>',
  req: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 9h6M9 13h6"/></svg>',
  cal: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  not: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8a6 6 0 10-12 0c0 7-3 8-3 8h18s-3-1-3-8M10 21a2 2 0 004 0"/></svg>',
  me: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>',
};

function cleanupSubs() {
  unsubs.forEach((u) => { try { u(); } catch { /* ignore */ } });
  unsubs = [];
}

function renderNav(unread) {
  const tabs = [["home", "Home"], ["req", "Requests"], ["cal", "Calendar"], ["not", "Notifications"], ["me", "Profile"]];
  const html = tabs.map(([k, label]) =>
    `<button data-tab="${k}" class="${tab === k || (tab === "wizard" && k === "req") ? "on" : ""}">${ICONS[k]}<span>${label}${k === "not" && unread ? ` <span class="nbadge">${unread}</span>` : ""}</span></button>`
  ).join("");
  const onNav = (e) => {
    const b = e.target.closest("[data-tab]");
    if (b) show(b.dataset.tab);
  };
  qs("#nav").innerHTML = html;
  qs("#nav").onclick = onNav;
  const sideNav = qs("#nav-side");
  if (sideNav) {
    sideNav.innerHTML = html;
    sideNav.onclick = onNav;
  }
  qs("#fab").style.display = tab === "wizard" ? "none" : "";
  const sideNew = qs("#side-new");
  if (sideNew) sideNew.style.display = tab === "wizard" ? "none" : "";
}

qs("#fab").addEventListener("click", () => show("wizard"));
const sideNew = qs("#side-new");
if (sideNew) sideNew.addEventListener("click", () => show("wizard"));

async function show(next, arg) {
  cleanupSubs();
  closeOverlays();
  tab = next;
  app.dataset.view = next;
  try {
    if (next === "home") await renderHome();
    else if (next === "req") await renderRequests();
    else if (next === "wizard") renderWizard(arg);
    else if (next === "cal") await renderCalendar();
    else if (next === "not") await renderNotifications();
    else if (next === "me") await renderProfile();
  } catch (e) {
    console.error(e);
    app.innerHTML = errorState(e.message || "Failed to load");
    const r = qs("[data-retry]", app);
    if (r) r.onclick = () => show(tab);
  }
  const unread = notifCache.filter((n) => !n.read).length;
  renderNav(unread);
  window.scrollTo(0, 0);
  const col = qs(".emp-col");
  if (col) col.scrollTop = 0; // desktop frame scrolls the column, not the window
}

// ---------- HOME ----------
async function renderHome() {
  app.innerHTML = `<header class="emp-head"><div class="emp-head-row">
      <div class="skeleton" style="width:56px;height:56px;border-radius:50%"></div>
      <div><div class="skeleton" style="width:140px"></div></div></div></header>
    <div class="emp-sec"><div class="skeleton" style="height:210px"></div></div>
    <div class="emp-sec">${skeletonList(2)}</div>`;
  const [bals, apps, notifs] = await Promise.all([
    myBalances(user.uid), myApplications(user.uid, "all"), myNotifications(user.uid),
  ]);
  notifCache = notifs;
  const bal = bals[0] || {};
  const pending = apps.filter((a) => ["PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL", "DRAFT"].includes(a.status));
  const recent = apps.slice(0, 3);
  app.innerHTML = `
    <header class="emp-head"><div class="emp-head-row">
      ${avatarHtml(user.name, user.avatarColor || avatarColor(user.name))}
      <div style="flex:1;min-width:0"><span class="staff-pill">STAFF PROFILE</span>
        <h2 class="emp-name ow">${esc(user.name || "Employee")}</h2>
        <div class="emp-sub ow">${esc(user.position || "")}${user.department ? " · " + esc(user.department) : ""}</div>
      </div>
      <button class="logout-btn" id="logout">Logout</button>
    </div></header>
    <section class="emp-sec"><p class="sec-label">Leave Balance</p>
      ${leaveBalanceCard(bal)}</section>
    <section class="emp-sec">
      <div class="emp-sec-head"><p class="sec-label" style="margin:0">My request tracking</p></div>
      <div class="seg" role="tablist">
        <button data-f="all" class="${filter === "all" ? "on" : ""}">All</button>
        <button data-f="pending" class="${filter === "pending" ? "on" : ""}">Pending${pending.length ? '<span class="dot"></span>' : ""}</button>
        <button data-f="history" class="${filter === "history" ? "on" : ""}">History</button>
      </div>
      <div id="req-list" style="margin-top:12px">
        ${recent.length ? recent.map(requestCard).join("") : emptyState("📭", "No requests yet", `<button class="btn btn-primary btn-sm" id="empty-apply">Request Leave</button>`)}
      </div>
      ${apps.length > 3 ? `<button class="btn btn-ghost" id="see-all" style="width:100%">View all requests</button>` : ""}
    </section>`;
  qs("#logout").onclick = async () => { await signOut(); location.replace("login.html"); };
  qsa(".seg button", app).forEach((b) => (b.onclick = () => { filter = b.dataset.f; show("req"); }));
  const sa = qs("#see-all", app);
  if (sa) sa.onclick = () => { filter = "all"; show("req"); };
  const ea = qs("#empty-apply", app);
  if (ea) ea.onclick = () => show("wizard");
  qsa("[data-id]", app).forEach((c) => {
    const v = c.querySelector(".view-btn");
    if (v) v.onclick = (e) => { e.stopPropagation(); openDetail(c.dataset.id); };
    c.onclick = () => openDetail(c.dataset.id);
  });
}

// ---------- REQUESTS ----------
async function renderRequests() {
  app.innerHTML = `<div class="emp-sec"><p class="sec-label">My requests</p>
    <div class="seg">
      ${["all", "pending", "history"].map((f) => `<button data-f="${f}" class="${filter === f ? "on" : ""}">${f[0].toUpperCase() + f.slice(1)}</button>`).join("")}
    </div><div id="req-list" style="margin-top:12px">${skeletonList(3)}</div></div>`;
  qsa(".seg button", app).forEach((b) => (b.onclick = () => { filter = b.dataset.f; renderRequests(); }));
  const apps = await myApplications(user.uid, filter);
  const box = qs("#req-list", app);
  box.innerHTML = apps.length ? apps.map(requestCard).join("") : emptyState("📭", filter === "pending" ? "No pending requests" : "Nothing here");
  qsa("[data-id]", box).forEach((c) => {
    c.onclick = () => openDetail(c.dataset.id);
    const v = c.querySelector(".view-btn");
    if (v) v.onclick = (e) => { e.stopPropagation(); openDetail(c.dataset.id); };
  });
}

async function openDetail(id) {
  openSheet(`<div style="padding:8px 4px">${skeletonList(2)}</div>`);
  const d = await applicationDetail(id);
  if (!d) { closeOverlays(); toast("Not found", "error"); return; }
  const cancellable = isCancellable(d.status) && d.uid === user.uid;
  const attachable = ["DRAFT", "PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"].includes(d.status) && d.uid === user.uid;
  openSheet(`
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <h3 class="ow" style="margin:0;flex:1">${esc(d.leaveTypeName || d.leaveTypeCode || "Leave")}</h3>
      ${statusPill(d.status)}
      <button class="icon-btn" data-close aria-label="Close">${xIcon()}</button>
    </div>
    <dl class="kv" style="margin-top:12px">
      <dt>Dates</dt><dd>${esc(d.startDate || "")} → ${esc(d.endDate || "")}</dd>
      <dt>Working days</dt><dd>${esc(String(d.workingDays || 0))}</dd>
      <dt>Reason</dt><dd class="ow">${esc(d.reason || "")}</dd>
      <dt>Emergency</dt><dd class="ow">${esc(d.emergencyName || "")} (${esc(d.emergencyRelationship || "")}) ${esc(d.emergencyPhone || "")}</dd>
      ${Object.entries(d.details || {}).map(([k, v]) => `<dt class="ow">${esc(k)}</dt><dd class="ow">${esc(String(v))}</dd>`).join("")}
      <dt>Documents</dt><dd>${(d.documents || []).map((x) => `<button class="btn btn-ghost btn-sm doc-open" data-path="${esc(x.path || "")}" style="margin:2px">${esc(x.fileName || "file")}</button>`).join("") || "—"}</dd>
    </dl>
    ${attachable ? `<div class="card" style="padding:12px;margin-top:8px">
      <p class="sec-label">Attach a document</p>
      <input type="file" id="attach-input" aria-label="Attach document" accept=".pdf,.jpg,.jpeg,.png" style="width:100%">
      <p id="attach-err" style="display:none;color:var(--danger);font-size:13px"></p>
    </div>` : ""}
    <h4>Approval timeline</h4>${timelineHtml(d.approvals)}
    <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">
      ${cancellable ? `<button class="btn btn-danger" id="cancel-app">Cancel application</button>` : ""}
      <a class="btn btn-ghost" href="print.html?id=${esc(d.id)}" target="_blank" rel="noopener">View / Print Official Form</a>
    </div>`);
  qsa(".doc-open").forEach((b) => (b.onclick = async () => {
    try {
      const url = await getUrl(b.dataset.path);
      window.open(url, "_blank", "noopener");
    } catch (e) { toast(e.message, "error"); }
  }));
  const att = qs("#attach-input");
  if (att) att.onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const errBox = qs("#attach-err");
    errBox.style.display = "none";
    att.disabled = true;
    try {
      const meta = await upload(f, storagePath(user.uid, id, f.name));
      await addDocument(id, { fileName: f.name, path: meta.path, size: meta.size, mimeType: meta.mimeType }, user);
      toast("Document attached", "success");
      openDetail(id);
    } catch (err) {
      errBox.textContent = err.message || "Upload failed";
      errBox.style.display = "block";
      toast(err.message || "Upload failed", "error");
      att.disabled = false;
      att.value = "";
    }
  };
  const c = qs("#cancel-app");
  if (c) c.onclick = () => {
    openModal(`<h3>Cancel this application?</h3><p style="color:var(--muted)">The held balance will be released.</p>
      <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn btn-ghost" data-close>Keep</button><button class="btn btn-danger" id="confirm-cancel">Cancel leave</button></div>`);
    qs("#confirm-cancel").onclick = async () => {
      try {
        await cancelLeave(id, user);
        toast("Cancelled — balance released", "success");
        closeOverlays();
        show(tab === "wizard" ? "home" : tab);
      } catch (e) { toast(e.message, "error"); }
    };
  };
}

// ---------- WIZARD ----------
function loadDraft() {
  const blank = { leaveTypeCode: LEAVE_TYPE_CODE, leaveKind: "", startDate: "", endDate: "", emergencyName: "", emergencyRelationship: "", emergencyPhone: "", reason: "", documents: [] };
  // Drafts saved before the single balance may still name an old type.
  return { ...blank, ...(draftStore.loadDraft(user.uid) || {}), leaveTypeCode: LEAVE_TYPE_CODE };
}
function saveDraft(s) {
  draftStore.saveDraft(user.uid, s);
}

// Built-in types right away; types HR added are loaded when the form opens.
let kindsCache = BUILT_IN_KINDS;
let kindsLoaded = false;
const kindOf = (code) => kindsCache.find((k) => k.code === code) || null;
const kindName = (code) => (kindOf(code) || {}).name || "";

function renderWizard() {
  const state = loadDraft();
  const draw = async () => {
    if (holidaysCache.length === 0) {
      holidaysCache = await holidayDates();
      settingsCache = await getSettings();
    }
    if (!kindsLoaded) { kindsCache = await listLeaveKinds().catch(() => BUILT_IN_KINDS); kindsLoaded = true; }
    const bals = await myBalances(user.uid).catch(() => []);
    const bal = bals[0] || {};
    const currentValidation = () => {
      const days = state.startDate && state.endDate ? calcWorkingDays(state.startDate, state.endDate, holidaysCache) : 0;
      const lt = { code: LEAVE_TYPE_CODE, name: LEAVE_TYPE_NAME, requiresDoc: false };
      const draft = {
        startDate: state.startDate, endDate: state.endDate, reason: state.reason,
        emergencyName: state.emergencyName, emergencyPhone: state.emergencyPhone,
        leaveType: lt, documents: state.documents, charLimit: (settingsCache && settingsCache.charLimit) || 500,
        today: todayISO(), holidays: holidaysCache,
      };
      const errs = validateApplication(draft);
      if (!kindName(state.leaveKind)) errs.unshift("Choose the type of leave");
      else if (!kindAllowed(kindOf(state.leaveKind), user.sex)) errs.unshift(`${kindName(state.leaveKind)} is not available for your profile`);
      if (days > 0 && days > (bal.remaining || 0)) errs.push(`Not enough leave balance: ${days} day${days === 1 ? "" : "s"} requested, ${bal.remaining || 0} points left`);
      return { days, lt, errs, valid: errs.length === 0 && days > 0 };
    };
    const { days, lt, errs, valid } = currentValidation();
    const today = todayISO();
    const minDate = `${+today.slice(0, 4) - 1}${today.slice(4)}`;
    const maxDate = `${+today.slice(0, 4) + 1}${today.slice(4)}`;
    const leftAfter = (n) => Math.round(((bal.remaining || 0) - n) * 100) / 100;
    const reviewHtml = ({ valid: ok, lt: type, errs: problems, days: n }) => ok
      ? `<div class="card" style="padding:16px"><dl class="kv"><dt>Type</dt><dd>${esc(kindName(state.leaveKind))}</dd><dt>Dates</dt><dd>${esc(state.startDate)} → ${esc(state.endDate)} (${n} day${n === 1 ? "" : "s"})</dd><dt>Points used</dt><dd>${n}</dd><dt>Balance after</dt><dd><b>${leftAfter(n)}</b> points left</dd></dl></div>`
      : `<div class="card" style="padding:16px"><ul style="margin:0;padding-left:18px;color:var(--muted);font-size:14px">${(n <= 0 && state.startDate && state.endDate ? ["Selected range has 0 working days"] : problems).map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`;
    app.innerHTML = `
    <div class="wiz-head"><button class="icon-btn" id="wiz-back" aria-label="Back">←</button>
      <h2 class="wiz-title">Request Leave</h2><div class="wiz-sub">New Application for Leave</div></div>
    <div class="emp-sec"><p class="sec-label">1. Leave Balance</p>
      ${leaveBalanceCard(bal)}
      <p style="font-size:12px;color:var(--muted);margin:8px 0 0">Every working day requested costs one point. ${esc(String(ACCRUAL_PER_MONTH))} points are added at the start of each month.</p>
    </div>
    <div class="emp-sec"><label class="sec-label" for="kind">2. Type of leave</label><div class="card" style="padding:16px">
      <select class="field" id="kind">
        <option value="" ${state.leaveKind ? "" : "selected"} disabled>Choose the type of leave</option>
        ${kindsCache.filter((k) => kindAllowed(k, user.sex)).map((k) => `<option value="${esc(k.code)}" ${state.leaveKind === k.code ? "selected" : ""}>${esc(k.name)}</option>`).join("")}
      </select>
      <p style="font-size:12px;color:var(--muted);margin:8px 0 0">Every type uses your Leave Balance points.</p>
    </div></div>
    <div class="emp-sec"><p class="sec-label">3. Choose absence interval</p><div class="card" style="padding:16px">
      <div class="date-row">
        <div><label class="sec-label" for="start">Start</label><input class="field" id="start" type="date" min="${esc(minDate)}" max="${esc(maxDate)}" value="${esc(state.startDate)}"></div>
        <div><label class="sec-label" for="end">End</label><input class="field" id="end" type="date" min="${esc(state.startDate || minDate)}" max="${esc(maxDate)}" value="${esc(state.endDate)}"></div>
      </div>
      <div class="days-live">${state.startDate && state.endDate ? `${days} working day${days === 1 ? "" : "s"}` : "Pick start and end dates"}</div>
    </div></div>
    <div class="emp-sec"><p class="sec-label">4. Emergency callback contact</p><div class="card" style="padding:16px">
      <label class="sec-label" for="emg-name">Name</label><input class="field ow" id="emg-name" value="${esc(state.emergencyName)}" style="margin-bottom:10px">
      <label class="sec-label" for="emg-rel">Relationship</label><input class="field ow" id="emg-rel" value="${esc(state.emergencyRelationship)}" style="margin-bottom:10px">
      <label class="sec-label" for="emg-phone">Phone</label><input class="field" id="emg-phone" inputmode="tel" maxlength="18" placeholder="09171234567" value="${esc(state.emergencyPhone)}">
    </div></div>
    <div class="emp-sec"><p class="sec-label">5. Detail reason and cover details</p>
      <textarea class="field ow" id="reason" aria-label="Reason for leave" maxlength="${(settingsCache && settingsCache.charLimit) || 500}">${esc(state.reason)}</textarea>
      <p style="font-size:12px;color:var(--muted)">Min 8 characters • Written: <span id="reason-count">${(state.reason || "").length}</span> letters</p></div>
    <div class="emp-sec"><p class="sec-label">6. Supporting documents ${lt && lt.requiresDoc ? "(required)" : "(optional)"}</p><div class="card" style="padding:16px">
      <p style="font-size:12px;color:var(--muted);margin:0 0 8px">PDF, JPG or PNG · max 700 KB each</p>
      <label class="btn btn-ghost btn-sm file-btn">
        <input type="file" id="doc-input" class="file-input" accept=".pdf,.jpg,.jpeg,.png">
        ${(state.documents || []).length ? "Attach another file" : "Attach file"} <span style="font-weight:500;color:var(--muted)">(optional)</span>
      </label>
      <p id="doc-err" style="display:none;color:var(--danger);font-size:13px"></p>
      <p id="doc-busy" style="display:none;color:var(--indigo);font-size:13px">Uploading…</p>
      ${(state.documents || []).map((d, i) => `<div class="doc-row"><span class="ow" style="flex:1">${esc(d.fileName)}</span><button class="icon-btn danger" data-rmdoc="${i}" aria-label="Remove">${xIcon()}</button></div>`).join("")}
    </div></div>
    <div class="emp-sec"><p class="sec-label">7. Review</p>
      <div id="review-box">${reviewHtml({ valid, lt, errs, days })}</div>
      <div class="submit-wrap"><button class="btn btn-primary submit-btn" id="submit-btn" ${valid ? "" : "disabled"}>Submit Leave Application</button></div>
    </div>`;
    renderNav(notifCache.filter((n) => !n.read).length);
    const syncFields = () => {
      const read = (s) => { const n = qs(s); return n ? n.value : undefined; };
      const start = read("#start"); if (start !== undefined) state.startDate = start;
      const end = read("#end"); if (end !== undefined) state.endDate = end;
      const name = read("#emg-name"); if (name !== undefined) state.emergencyName = name;
      const rel = read("#emg-rel"); if (rel !== undefined) state.emergencyRelationship = rel;
      const phone = read("#emg-phone"); if (phone !== undefined) state.emergencyPhone = phone;
      const reason = read("#reason"); if (reason !== undefined) state.reason = reason;
      const kind = read("#kind"); if (kind !== undefined) state.leaveKind = kind;
    };
    const refreshSummary = () => {
      const v = currentValidation();
      const count = qs("#reason-count");
      if (count) count.textContent = String((state.reason || "").length);
      const live = qs(".days-live");
      if (live) live.textContent = state.startDate && state.endDate ? `${v.days} working day${v.days === 1 ? "" : "s"}` : "Pick start and end dates";
      const box = qs("#review-box");
      if (box) box.innerHTML = reviewHtml(v);
      const btn = qs("#submit-btn");
      if (btn) btn.disabled = !v.valid;
    };
    qs("#wiz-back").onclick = () => show("home");
    restrictInput(qs("#emg-phone"), "digits");
    restrictInput(qs("#emg-name"), "letters");
    const restick = debounce(() => {
      syncFields(); saveDraft(state); refreshSummary();
    }, 250);
    ["#kind", "#start", "#end", "#emg-name", "#emg-rel", "#emg-phone", "#reason"].forEach((s) => {
      const n = qs(s);
      if (n) {
        n.addEventListener("input", restick);
        n.addEventListener("focus", () => setTimeout(() => n.scrollIntoView({ block: "center", behavior: "smooth" }), 300));
      }
    });
    qs("#doc-input").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const errBox = qs("#doc-err");
      const busy = qs("#doc-busy");
      errBox.style.display = "none";
      busy.style.display = "block";
      e.target.disabled = true;
      const fail = (msg) => {
        errBox.textContent = msg;
        errBox.style.display = "block";
        busy.style.display = "none";
        e.target.disabled = false;
        e.target.value = "";
        toast(msg, "error");
      };
      try {
        const tmpId = `draft-${Date.now()}`;
        const path = storagePath(user.uid, tmpId, f.name);
        const meta = await upload(f, path);
        state.documents = [...(state.documents || []), { fileName: f.name, path: meta.path, size: meta.size, mimeType: meta.mimeType, applicationId: tmpId }];
        syncFields(); saveDraft(state);
        toast("Document attached", "success");
        draw();
      } catch (err) { fail(err.message || "Upload failed"); }
    };
    qsa("[data-rmdoc]", app).forEach((b) => (b.onclick = () => { syncFields(); state.documents.splice(+b.dataset.rmdoc, 1); saveDraft(state); draw(); }));
    const sub = qs("#submit-btn");
    if (sub) sub.onclick = async () => {
      syncFields(); saveDraft(state);
      const v = currentValidation();
      if (!v.valid) { refreshSummary(); return; }
      sub.disabled = true;
      sub.innerHTML = `<span class="spin"></span> Submitting…`;
      try {
        const docs = state.documents || [];
        const { id } = await submitLeave({
          uid: user.uid, employeeName: user.name || "", department: user.department || "", position: user.position || "",
          leaveTypeCode: LEAVE_TYPE_CODE, leaveKind: state.leaveKind, leaveKindName: kindName(state.leaveKind),
          startDate: state.startDate, endDate: state.endDate,
          reason: state.reason.trim(), emergencyName: state.emergencyName.trim(),
          emergencyRelationship: state.emergencyRelationship.trim(), emergencyPhone: state.emergencyPhone.trim(),
          details: {},
        }, docs.map((d) => ({ fileName: d.fileName, path: d.path, size: d.size, mimeType: d.mimeType, applicationId: "" })));
        draftStore.clearDraft(user.uid);
        Object.assign(state, loadDraft());
        toast(`Application submitted (${daysLabel(v.days)})`, "success");
        filter = "pending";
        show("home");
        void id;
      } catch (err) {
        toast(err.message, "error");
        sub.disabled = false;
        sub.textContent = "Submit Leave Application";
      }
    };
  };
  app.innerHTML = `<div class="emp-sec">${skeletonList(4)}</div>`;
  draw().catch((e) => {
    console.error(e);
    app.innerHTML = errorState(e.message || "Failed to load");
  });
}

// ---------- CALENDAR ----------
async function renderCalendar() {
  app.innerHTML = `<div class="emp-sec"><div class="emp-sec-head">
      <button class="icon-btn" id="cal-prev" aria-label="Previous month">←</button>
      <h3 style="margin:0">${esc(monthLabel(calYear, calMonth))}</h3>
      <button class="icon-btn" id="cal-next" aria-label="Next month">→</button></div>
    <div class="card" style="padding:12px"><div class="cal-grid" id="cal-grid"></div>
    <div class="cal-legend" style="margin-top:8px"><span>🟩 Approved</span><span>🟨 Pending</span><span>🟧 Holiday</span><span>⬜ Observance</span></div></div></div>`;
  qs("#cal-prev").onclick = () => { [calYear, calMonth] = addMonths(calYear, calMonth, -1); renderCalendar(); };
  qs("#cal-next").onclick = () => { [calYear, calMonth] = addMonths(calYear, calMonth, 1); renderCalendar(); };
  const [apps, hols] = await Promise.all([myApplications(user.uid, "all", 500), listHolidays()]);
  const holSet = new Map(hols.map((h) => [h.date || h.id, { name: h.name, kind: h.kind }]));
  const leaveByDate = new Map();
  const stepDay = (iso) => {
    const d = parseISODate(iso);
    if (!d) return null;
    const n = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  };
  for (const a of apps) {
    if (["REJECTED", "CANCELLED"].includes(a.status)) continue;
    let cur = a.startDate;
    let guard = 0;
    while (cur && cur <= a.endDate && guard++ < 370) {
      if (!leaveByDate.has(cur)) leaveByDate.set(cur, []);
      leaveByDate.get(cur).push(a);
      cur = stepDay(cur);
    }
  }
  const weeks = monthGrid(calYear, calMonth);
  const grid = qs("#cal-grid");
  grid.innerHTML =
    ["S", "M", "T", "W", "T", "F", "S"].map((d) => `<div class="cal-dow">${d}</div>`).join("") +
    weeks.map((w) => w.map((iso) => {
      if (!iso) return `<div class="cal-day dim"></div>`;
      const mine = (leaveByDate.get(iso) || []);
      const st = mine.find((a) => a.status === "APPROVED") ? "APPROVED" : mine.length ? mine[0].status : null;
      const hol = holSet.get(iso);
      const cls = st === "APPROVED" ? "has-APPROVED" : st ? "has-PENDING" : "";
      const holCls = hol ? (isNonWorkingHoliday(hol.kind) ? "is-holiday" : "is-observance") : "";
      const title = `${iso}${hol ? " - " + hol.name : ""}${st ? " - " + st : ""}`;
      return `<button class="cal-day ${cls} ${holCls}" data-day="${esc(iso)}" title="${esc(title)}" aria-label="${esc(title)}">${+iso.slice(8)}</button>`;
    }).join("")).join("");
  qsa("#cal-grid [data-day]").forEach((b) => (b.onclick = () => {
    const iso = b.dataset.day;
    const mine = leaveByDate.get(iso) || [];
    const hol = holSet.get(iso);
    openSheet(`
      <div style="display:flex;align-items:center;gap:8px"><h3 style="margin:0;flex:1">${esc(iso)}</h3><button class="icon-btn" data-close aria-label="Close">${xIcon()}</button></div>
      ${hol ? `<p style="color:var(--muted)">${isNonWorkingHoliday(hol.kind) ? "🎉 " : ""}${esc(hol.name)} <i>(${esc(HOLIDAY_KIND_LABELS[hol.kind] || hol.kind)})</i></p>` : ""}
      ${mine.length ? mine.map((a) => `<div class="doc-row">
        <span style="flex:1;min-width:0"><b class="ow">${esc(a.leaveTypeName || a.leaveTypeCode || "")}</b><br>
        <span style="font-size:12px;color:var(--muted)">${esc(a.startDate || "")} → ${esc(a.endDate || "")}</span></span>
        ${statusPill(a.status)}
        <button class="btn btn-ghost btn-sm" data-open-req="${esc(a.id)}">View</button>
      </div>`).join("") : `<p style="color:var(--muted)">Nothing on this day.</p>`}`);
    qsa("[data-open-req]").forEach((o) => (o.onclick = () => openDetail(o.dataset.openReq)));
  }));
}

// ---------- NOTIFICATIONS ----------
async function renderNotifications() {
  app.innerHTML = `<div class="emp-sec"><div class="emp-sec-head"><p class="sec-label" style="margin:0">Notifications</p>
    <span style="display:flex;gap:8px;flex-wrap:wrap">${notifOnBtn()}<button class="btn btn-ghost btn-sm" id="mark-all">Mark all read</button></span></div>
    <div id="not-list">${skeletonList(3)}</div></div>`;
  qsa("[data-notif-on]").forEach((b) => (b.onclick = askPhoneNotify));
  qs("#mark-all").onclick = async () => { await markAllRead(user.uid); notifCache = await myNotifications(user.uid); renderNotifications(); renderNav(0); };
  cleanupSubs();
  unsubs.push(subscribeMyNotifications(user.uid, (rows) => {
    notifCache = rows;
    const box = qs("#not-list");
    if (!box) return;
    box.innerHTML = rows.length ? rows.map((n) => `<div class="card req-card" data-nid="${esc(n.id)}" style="${n.read ? "opacity:.65" : ""}">
        <div class="req-accent ${n.read ? "CANCELLED" : "PENDING"}"></div>
        <div class="req-main"><b class="ow">${esc(n.title)}</b><p class="ow" style="margin:4px 0;font-size:14px">${esc(n.body || "")}</p>
        <span style="font-size:12px;color:var(--muted)">${esc(displayDateTime(n.createdAt))}</span></div></div>`).join("")
      : emptyState("🔔", "No notifications");
    qsa("[data-nid]", box).forEach((c) => (c.onclick = async () => { await markRead(c.dataset.nid); }));
    renderNav(rows.filter((n) => !n.read).length);
  }));
}

// ---------- PROFILE ----------
async function renderProfile() {
  app.innerHTML = `<div class="emp-sec">${skeletonList(3)}</div>`;
  const [bals, apps] = await Promise.all([myBalances(user.uid), myApplications(user.uid, "all")]);
  app.innerHTML = `
    <header class="emp-head"><div class="emp-head-row">
      ${avatarHtml(user.name, user.avatarColor || avatarColor(user.name))}
      <div style="flex:1;min-width:0"><span class="staff-pill">STAFF PROFILE</span>
        <h2 class="emp-name ow">${esc(user.name || "")}</h2>
        <div class="emp-sub ow">${esc(user.position || "")} · ${esc(user.department || "")}</div></div>
    </div></header>
    <div class="emp-sec"><div class="card" style="padding:16px"><dl class="kv">
      <dt>Email</dt><dd class="ow">${esc(user.email || "")}</dd>
      <dt>Employee No</dt><dd class="ow">${esc(user.employeeNo || "")}</dd>
      <dt>Date hired</dt><dd>${esc(user.dateHired || "")}</dd>
      <dt>Mobile</dt><dd>${esc(user.phone || "—")}</dd>
      <dt>Sex</dt><dd>${esc(user.sex || "—")}</dd>
      <dt>Applications</dt><dd>${apps.length}</dd>
    </dl></div></div>
    <div class="emp-sec">${leaveBalanceCard(bals[0] || {})}</div>
    <div class="emp-sec profile-signout"><button class="btn btn-danger signout-btn" id="signout">Sign out</button></div>`;
  qs("#signout").onclick = async () => { await signOut(); location.replace("login.html"); };
}

// Phone notifications (the system pop-up, like a chat app). The service
// worker shows them, which Android needs. They show while the app is open or
// running in the background; with the app fully closed they show on next open.
const canPhoneNotify = () => "Notification" in window && "serviceWorker" in navigator;
async function phoneNotify(n) {
  if (!canPhoneNotify() || Notification.permission !== "granted") return;
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(n.title, { body: n.body || "", icon: "icons/icon-192.png", tag: n.id, renotify: false, data: { url: "employee.html" } });
  } catch (e) { console.warn("phone notification failed", e); }
}
async function askPhoneNotify() {
  if (!canPhoneNotify()) { toast("This phone or browser does not support notifications", "error"); return; }
  const r = await Notification.requestPermission();
  if (r === "granted") savePushSubscription(user.uid);
  toast(r === "granted" ? "Phone notifications are on" : "Notifications are blocked. Turn them on in the phone settings for Aurora Leave.", r === "granted" ? "success" : "error");
  qsa("[data-notif-on]").forEach((b) => { b.hidden = Notification.permission !== "default"; });
}
const notifOnBtn = () => canPhoneNotify() && Notification.permission === "default"
  ? `<button class="btn btn-ghost btn-sm" data-notif-on>🔔 Turn on phone notifications</button>` : "";

// Keep this phone's push subscription fresh (it can change or expire).
savePushSubscription(user.uid);

// Live badge + a one-time pop-up (in the app and on the phone) for approved
// and rejected leave and for points received, even when it happened while
// the app was closed.
const POP_KINDS = { "Leave approved": "✅", "Leave rejected": "❌", "Points received": "🎁" };
const POPPED_KEY = `lms.poppedNotifs.${user.uid}`;
const poppedIds = () => { try { return new Set(JSON.parse(localStorage.getItem(POPPED_KEY) || "[]")); } catch { return new Set(); } };
try {
  let seen = null;
  const popped = poppedIds();
  subscribeMyNotifications(user.uid, (rows) => {
    notifCache = rows;
    const fresh = rows.filter((n) => !n.read && !popped.has(n.id));
    const pops = fresh.filter((n) => POP_KINDS[n.title]);
    if (pops.length) {
      pops.forEach((n) => { popped.add(n.id); phoneNotify(n); });
      try { localStorage.setItem(POPPED_KEY, JSON.stringify([...popped].slice(-100))); } catch { /* ignore */ }
      const n = pops[0];
      openModal(`<h3>${POP_KINDS[n.title]} ${esc(n.title)}</h3>
        <p class="ow" style="font-size:15px">${esc(n.body || "")}</p>
        <p style="font-size:12px;color:var(--muted)">${esc(displayDateTime(n.createdAt))}${pops.length > 1 ? ` · ${pops.length - 1} more in Notifications` : ""}</p>
        <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:12px">${notifOnBtn()}<button class="btn btn-primary" id="notif-ok">OK</button></div>`);
      qs("#notif-ok").onclick = () => closeOverlays();
      qsa("[data-notif-on]").forEach((b) => (b.onclick = askPhoneNotify));
      // Points and decisions change the balance: redraw pages that show it.
      // The pop-up sits outside #app, so it stays open.
      if (seen && tab === "home") renderHome().catch(() => {});
      else if (seen && tab === "me") renderProfile().catch(() => {});
    }
    if (seen) fresh.filter((n) => !POP_KINDS[n.title]).forEach((n) => toast(`🔔 ${n.title}${n.body ? " — " + n.body : ""}`, "info"));
    seen = new Set(rows.map((n) => n.id));
    renderNav(rows.filter((n) => !n.read).length);
  });
} catch { /* ignore */ }

show("home");
