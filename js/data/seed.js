/* Seed: reference data. Idempotent — safe to re-run. One leave balance
 * (1.5 points a month) replaces the old per-type leave credits; the retired
 * types stay as inactive rows so historical applications keep their names. */
import { ACCRUAL_PER_MONTH, BALANCE_START_MONTH, LEAVE_TYPE_CODE, LEAVE_TYPE_NAME, RETIRED_LEAVE_TYPES } from "../core/constants.js";

export function seedBundle() {
  return {
    departments: [
      { id: "mayor", name: "Office of the Mayor" },
      { id: "vice_mayor", name: "Office of the Vice Mayor" },
      { id: "sb", name: "Sangguniang Bayan" },
      { id: "hrmo", name: "Human Resource Management Office" },
      { id: "treasury", name: "Municipal Treasurer's Office" },
      { id: "accounting", name: "Municipal Accounting Office" },
      { id: "budget", name: "Municipal Budget Office" },
      { id: "assessor", name: "Municipal Assessor's Office" },
      { id: "engineering", name: "Municipal Engineering Office" },
      { id: "health", name: "Municipal Health Office" },
      { id: "mswdo", name: "Municipal Social Welfare and Development Office" },
      { id: "agriculture", name: "Municipal Agriculture Office" },
      { id: "mpdo", name: "Municipal Planning and Development Office" },
      { id: "civil_registry", name: "Municipal Civil Registrar's Office" },
      { id: "mdrrmo", name: "Municipal Disaster Risk Reduction and Management Office" },
    ],
    leaveTypes: [
      {
        code: LEAVE_TYPE_CODE,
        name: LEAVE_TYPE_NAME,
        active: true,
        requiresDoc: false,
        maxDays: 0,
        description: `${ACCRUAL_PER_MONTH} points earned every month starting ${BALANCE_START_MONTH}. One point is one working day.`,
      },
      ...RETIRED_LEAVE_TYPES.map(([code, name]) => ({ code, name, active: false, requiresDoc: false, maxDays: 0, description: "Retired: replaced by Leave Balance" })),
    ],
    holidays: [
      // Regular holidays (non-working): Proclamation 1006 + Eid proclamations
      { date: "2026-01-01", name: "New Year's Day", kind: "regular" },
      { date: "2026-03-20", name: "Eid'l Fitr", kind: "regular" },
      { date: "2026-04-02", name: "Maundy Thursday", kind: "regular" },
      { date: "2026-04-03", name: "Good Friday", kind: "regular" },
      { date: "2026-04-09", name: "Araw ng Kagitingan", kind: "regular" },
      { date: "2026-05-01", name: "Labor Day", kind: "regular" },
      { date: "2026-05-27", name: "Eid'l Adha", kind: "regular" },
      { date: "2026-06-12", name: "Independence Day", kind: "regular" },
      { date: "2026-08-31", name: "National Heroes Day", kind: "regular" },
      { date: "2026-11-30", name: "Bonifacio Day", kind: "regular" },
      { date: "2026-12-25", name: "Christmas Day", kind: "regular" },
      { date: "2026-12-30", name: "Rizal Day", kind: "regular" },
      // Special non-working days: Proclamation 1006
      { date: "2026-02-17", name: "Chinese New Year", kind: "special" },
      { date: "2026-04-04", name: "Black Saturday", kind: "special" },
      { date: "2026-08-21", name: "Ninoy Aquino Day", kind: "special" },
      { date: "2026-11-01", name: "All Saints' Day", kind: "special" },
      { date: "2026-11-02", name: "All Souls' Day", kind: "special" },
      { date: "2026-12-08", name: "Feast of the Immaculate Conception", kind: "special" },
      { date: "2026-12-24", name: "Christmas Eve", kind: "special" },
      { date: "2026-12-31", name: "Last Day of the Year", kind: "special" },
      // Permanent statutory working days (do NOT reduce leave)
      { date: "2026-01-23", name: "First Philippine Republic Day", kind: "special_working" },
      { date: "2026-02-25", name: "EDSA People Power Revolution Anniversary", kind: "special_working" },
      { date: "2026-04-27", name: "Lapu-Lapu Day", kind: "special_working" },
      { date: "2026-07-27", name: "Iglesia ni Cristo Day", kind: "special_working" },
      { date: "2026-09-08", name: "Feast of the Nativity of Mary", kind: "special_working" },
      { date: "2026-11-07", name: "Sheikh Karim'ul Makhdum Day", kind: "special_working" },
      { date: "2026-11-27", name: "Araw ng Pagbasa", kind: "special_working" },
      // Observances (working days, display only)
      { date: "2026-01-16", name: "Lailatul Isra wal Mi'raj", kind: "observance" },
      { date: "2026-02-19", name: "Start of Ramadan", kind: "observance" },
      { date: "2026-04-05", name: "Easter Sunday", kind: "observance" },
      { date: "2026-06-16", name: "Amun Jadid (Islamic New Year)", kind: "observance" },
      { date: "2026-08-26", name: "Maulid un-Nabi", kind: "observance" },
      { date: "2026-11-17", name: "National Students' Day", kind: "observance" },
    ],
    settings: {
      id: "app",
      orgName: "Municipality of Aurora, Isabela",
      office: "Human Resource Management Office",
      salaryVisible: false,
      charLimit: 500,
      cancellationPolicy: "Employees may cancel DRAFT, PENDING or UNDER_REVIEW applications.",
      workflowDefault: "hr_supervisor_final",
      uploadMaxMb: 5,
      notifEnabled: true,
      signatories: { hrmo: "", supervisor: "", mayor: "" },
    },
  };
}
