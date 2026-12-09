/* Roles, permissions, statuses. UI hiding is NOT security:
 * Firestore rules (firestore.rules.draft) MUST enforce the same permissions. */

export const ROLES = [
  "employee",
  "supervisor",
  "hr_staff",
  "hr_admin",
  "sys_admin",
];

export const HR_ROLES = ["hr_staff", "hr_admin", "sys_admin"];
export const REVIEWER_ROLES = ["hr_staff", "hr_admin", "supervisor", "sys_admin"];

// permission -> roles allowed (sys_admin bypasses all checks in can()).
export const PERMISSIONS = {
  "leave.apply": ["employee", "supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "leave.review": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "leave.forward": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "leave.delete": ["hr_admin", "sys_admin"],
  "balances.view.own": ["employee", "supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "balances.view.all": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "balances.adjust": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "employees.view": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "employees.manage": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "accounts.setPassword": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "accounts.delete.request": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "accounts.delete.confirm": ["supervisor", "hr_admin", "sys_admin"],
  "users.manage": ["sys_admin"],
  "invites.manage": ["hr_staff", "hr_admin", "sys_admin"],
  "holidays.manage": ["hr_admin", "sys_admin"],
  "leaveTypes.manage": ["hr_staff", "hr_admin", "sys_admin"],
  "settings.manage": ["hr_admin", "sys_admin"],
  "reports.view": ["supervisor", "hr_staff", "hr_admin", "sys_admin"],
  "audit.view": ["hr_admin", "sys_admin"],
  "seed.run": ["sys_admin"],
};

export function can(user, permission) {
  if (!user || !user.role) return false;
  if (user.role === "sys_admin") return true;
  return (PERMISSIONS[permission] || []).includes(user.role);
}

export const STATUSES = [
  "DRAFT",
  "PENDING",
  "UNDER_REVIEW",
  "FOR_SUPERVISOR_REVIEW",
  "FOR_FINAL_APPROVAL",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
];

export const STATUS_LABEL = {
  DRAFT: "Draft",
  PENDING: "Pending",
  UNDER_REVIEW: "Under review",
  FOR_SUPERVISOR_REVIEW: "With supervisor",
  FOR_FINAL_APPROVAL: "Final approval",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
};

// One leave balance for everyone. A leave day costs one point and every
// employee earns ACCRUAL_PER_MONTH points per month from the later of their hire month and
// the month the single balance started. Change BALANCE_START_MONTH when the
// policy is rolled out for a different period.
export const LEAVE_TYPE_CODE = "leave_balance";
export const LEAVE_TYPE_NAME = "Leave Balance";
export const ACCRUAL_PER_MONTH = 3;
export const BALANCE_START_MONTH = "2026-12";

export const RETIRED_LEAVE_TYPES = [
  ["vacation", "Vacation Leave"],
  ["sick", "Sick Leave"],
  ["maternity", "Maternity Leave"],
  ["paternity", "Paternity Leave"],
  ["spl", "Special Privilege Leave"],
  ["solo_parent", "Solo Parent Leave"],
  ["study", "Study Leave"],
  ["vawc", "10-Day VAWC Leave"],
  ["rehab", "Rehabilitation Privilege"],
  ["magna_carta", "Special Leave Benefits for Women"],
  ["calamity", "Special Emergency / Calamity Leave"],
  ["adoption", "Adoption Leave"],
  ["unpaid", "Unpaid Leave"],
  ["other", "Other"],
];

// What kind of leave the employee is taking. A label only: every kind draws
// from the one Leave Balance, so "Unpaid" is not offered.
export const LEAVE_KINDS = RETIRED_LEAVE_TYPES.filter(([code]) => code !== "unpaid");

// Holiday kinds. Only regular/special suspend work; the rest are display-only.
export const HOLIDAY_KIND_LABELS = {
  regular: "Regular holiday",
  special: "Special non-working",
  special_working: "Special working day",
  observance: "Observance",
};
