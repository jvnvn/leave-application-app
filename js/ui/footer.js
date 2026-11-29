/* Shared footer: org, app version and today's date. */
import { APP_CONFIG } from "../config.js";

export function mountFooter(parent = document.body) {
  const f = document.createElement("footer");
  f.className = "app-footer";
  const today = new Date().toLocaleDateString("en-PH", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  f.textContent = `© ${new Date().getFullYear()} ${APP_CONFIG.orgName} · ${APP_CONFIG.appName} v${APP_CONFIG.version} · ${today}`;
  parent.appendChild(f);
  return f;
}
