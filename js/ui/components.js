/* Reusable render helpers. All user text MUST pass through esc(). */
import { esc } from "../core/dom.js";
import { initials } from "../core/format.js";
import { STATUS_LABEL, ACCRUAL_PER_MONTH } from "../core/constants.js";

export function xIcon() {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
}

export function statusPill(status) {
  const cls = STATUS_LABEL[status] ? `pill-${status.toLowerCase()}` : "pill-neutral";
  const label = STATUS_LABEL[status] || "Unknown";
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}

const points = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
};

/** The single leave balance: points left, earned/used/pending, monthly rate. */
export function leaveBalanceCard(bal = {}) {
  const earned = Number(bal.earned) || 0;
  const used = Number(bal.used) || 0;
  const pending = Number(bal.pending) || 0;
  const rem = Number.isFinite(bal.remaining) ? bal.remaining : earned - used - pending;
  const pct = earned > 0 ? Math.max(0, Math.min(100, (rem / earned) * 100)) : 0;
  const perMonth = (bal.accrual && bal.accrual.perMonth) || ACCRUAL_PER_MONTH;
  const month = bal.accrual && bal.accrual.months;
  return `<div class="card bal-hero">
    <div class="bal-hero-top"><span class="bal-hero-name">Leave Balance</span>
      <span class="bal-rate">+${points(perMonth)} / month</span></div>
    <div class="bal-hero-num">${points(rem)} <small>points left</small></div>
    <div class="bal-hero-sub">${points(earned)} earned${month ? ` over ${month} month${month === 1 ? "" : "s"}` : ""}</div>
    <div class="bal-bar" role="img" aria-label="${points(rem)} of ${points(earned)} points left"><div class="bal-fill" style="--bar-color:var(--indigo);--bar-w:${pct}%"></div></div>
    <div class="bal-split">
      <div><span>Earned</span><b>${points(earned)}</b></div>
      <div><span>Used</span><b>${points(used)}</b></div>
      <div><span>Pending</span><b>${points(pending)}</b></div>
    </div>
    <p class="bal-hero-foot">${points(perMonth)} points are added at the start of every month.</p>
  </div>`;
}

export function requestCard(app) {
  const st = app.status || "UNKNOWN";
  return `<article class="card req-card" data-id="${esc(app.id)}">
    <div class="req-accent ${esc(st)}"></div>
    <div class="req-main">
      <div class="req-top">
        <span class="req-type ow">${esc((app.leaveTypeName || app.leaveTypeCode || "Leave"))}</span>
        ${statusPill(st)}
        <span class="req-actions">
          <button class="icon-btn view-btn" data-id="${esc(app.id)}" aria-label="View details">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
          </button>
        </span>
      </div>
      <div class="req-dates">${esc(app.startDate || "")} → ${esc(app.endDate || "")} · ${esc(String(app.workingDays || 0))} days</div>
      <div class="req-reason clamp-2 ow">“${esc(app.reason || "")}”</div>
    </div>
  </article>`;
}

export function skeletonList(n = 3) {
  return Array.from({ length: n }, () => `<div class="skeleton" style="height:96px;margin-bottom:12px"></div>`).join("");
}

export function emptyState(icon, title, action = "") {
  return `<div class="state-box"><div class="big">${icon}</div><p><b>${esc(title)}</b></p>${action}</div>`;
}

export function errorState(msg) {
  return `<div class="state-box"><div class="big">⚠️</div><p>${esc(msg)}</p><button class="btn btn-ghost btn-sm" data-retry="1">Retry</button></div>`;
}

export function openSheet(html) {
  closeOverlays();
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  scrim.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grip"></div>${html}</div>`;
  // A sheet belongs to the app view, not the whole browser window.
  (document.querySelector(".emp-col") || document.body).appendChild(scrim);
  document.body.style.overflow = "hidden";
  const sheet = scrim.firstElementChild;
  const prevFocus = document.activeElement;
  let keyHandler = null;
  const close = () => {
    document.removeEventListener("keydown", keyHandler);
    scrim.remove();
    document.body.style.overflow = "";
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  };
  keyHandler = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key === "Tab") {
      const f = Array.from(sheet.querySelectorAll("button,input,select,textarea,a[href]")).filter((x) => !x.disabled);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      const outside = !sheet.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || outside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || outside)) { e.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener("keydown", keyHandler);
  scrim.addEventListener("click", (e) => { if (e.target === scrim) close(); });
  const cbtn = sheet.querySelector("[data-close]");
  if (cbtn) cbtn.addEventListener("click", close);
  const firstField = sheet.querySelector("button,input,select,textarea,a[href]");
  if (firstField) firstField.focus();
  scrim._close = close;
  return close;
}

export function openModal(html) {
  closeOverlays();
  const wrap = document.createElement("div");
  wrap.className = "modal-wrap";
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  (document.querySelector(".emp-col") || document.body).appendChild(wrap);
  document.body.style.overflow = "hidden";
  const prevFocus = document.activeElement;
  let keyHandler = null;
  const close = () => {
    document.removeEventListener("keydown", keyHandler);
    wrap.remove();
    document.body.style.overflow = "";
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  };
  keyHandler = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key === "Tab") {
      const f = Array.from(wrap.querySelectorAll("button,input,select,textarea,a[href]")).filter((x) => !x.disabled);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      const outside = !wrap.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || outside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || outside)) { e.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener("keydown", keyHandler);
  wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
  wrap.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
  const firstField = wrap.querySelector("button,input,select,textarea,a[href]");
  if (firstField) firstField.focus();
  wrap._close = close;
  return close;
}

export function closeOverlays() {
  document.querySelectorAll(".scrim,.modal-wrap").forEach((x) => {
    if (typeof x._close === "function") x._close();
    else x.remove();
  });
  document.body.style.overflow = "";
}

export function avatarHtml(name, color) {
  return `<div class="avatar" style="background:${esc(color || "#4F46E5")}">${esc(initials(name))}</div>`;
}

export function timelineHtml(history) {
  if (!history || !history.length) return `<p style="color:var(--muted)">No history yet.</p>`;
  return `<ul class="timeline">${history.map((h) => `<li>
    <b class="ow">${esc(STATUS_LABEL[h.action] || h.action || "")}</b> <span style="color:var(--muted)">· ${esc(h.step || "")}</span><br>
    <span class="ow" style="font-size:13px">${esc(h.comment || "")}</span><br>
    <span style="font-size:12px;color:var(--muted)">${esc(h.approverName || "")} · ${esc(h.timestamp || "")}</span>
  </li>`).join("")}</ul>`;
}

/** Single-series bar charts (one hue, no legend; the card title names it).
 * entries: [[label, value], ...]. Hover/focus shows the exact value. */
export function hBars(entries, unit = "") {
  const max = Math.max(1, ...entries.map(([, v]) => v));
  if (!entries.length) return `<p class="muted">No data yet.</p>`;
  return `<div class="hbars">${entries.map(([k, v]) => `<div class="hbar" tabindex="0" title="${esc(k)}: ${v}${unit}">
    <span class="hbar-lbl ow">${esc(k)}</span><span class="hbar-track"><span class="hbar-fill" style="width:${(v / max) * 100}%"></span></span><span class="hbar-val">${v}</span></div>`).join("")}</div>`;
}

export function columns(entries, unit = "") {
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return `<div class="cols" role="img" aria-label="${esc(entries.map(([k, v]) => `${k}: ${v}${unit}`).join(", "))}">${entries.map(([k, v]) => `<div class="col" tabindex="0" title="${esc(k)}: ${v}${unit}">
    <span class="col-val">${v || ""}</span><span class="col-bar" style="height:${(v / max) * 100}%"></span><span class="col-lbl">${esc(k)}</span></div>`).join("")}</div>`;
}
