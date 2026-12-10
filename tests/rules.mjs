/* Pure business-rule checks. No emulator, no browser: node tests/rules.mjs */
import assert from "node:assert/strict";
import {
  NON_WORKING_HOLIDAY_KINDS,
  calcWorkingDays,
  isNonWorkingHoliday,
  usesBalance,
  sexAllows,
  isPersonName,
  isPhoneNumber,
  isEmailAddress,
  deletionBalanceEffect,
  isEmployeeNo,
  validateApplication,
  normalizePhone,
  yearlyLeaveSummary,
  monthsBetween,
  accrualStartMonth,
  accruedPoints,
  balancePoints,
  earnedPointsFor,
} from "../js/core/rules.js";
import { HOLIDAY_KIND_LABELS, LEAVE_TYPE_CODE, ACCRUAL_PER_MONTH, BALANCE_START_MONTH } from "../js/core/constants.js";
import * as rules from "../js/core/rules.js";

let n = 0;
const t = (name, fn) => {
  fn();
  n++;
  console.log(`PASS ${name}`);
};

t("regular holiday is non-working", () => assert.equal(isNonWorkingHoliday("regular"), true));
t("special non-working day is non-working", () => assert.equal(isNonWorkingHoliday("special"), true));
t("special working day is working", () => assert.equal(isNonWorkingHoliday("special_working"), false));
t("observance is working", () => assert.equal(isNonWorkingHoliday("observance"), false));
t("missing kind stays non-working (legacy)", () => assert.equal(isNonWorkingHoliday(undefined), true));
t("unknown kind is treated as working", () => assert.equal(isNonWorkingHoliday("mystery"), false));
t("non-working set is exactly regular+special", () =>
  assert.deepEqual([...NON_WORKING_HOLIDAY_KINDS].sort(), ["regular", "special"]));
t("labels cover all four kinds", () =>
  assert.deepEqual(Object.keys(HOLIDAY_KIND_LABELS).sort(), ["observance", "regular", "special", "special_working"]));
t("Holy Week holidays remove all three days", () =>
  assert.equal(calcWorkingDays("2026-04-02", "2026-04-04", ["2026-04-02", "2026-04-03"]), 0));
t("Araw ng Pagbasa stays a working day", () =>
  assert.equal(calcWorkingDays("2026-11-26", "2026-11-27", []), 2));
t("calcWorkingDays trusts its input list, so callers must filter", () =>
  assert.equal(calcWorkingDays("2026-11-26", "2026-11-27", ["2026-11-27"]), 1));
t("yearly summary splits leave by month and skips weekends and holidays", () => {
  const { months, totals } = yearlyLeaveSummary({
    year: 2026,
    fromISO: "2026-01-01",
    toISO: "2026-01-31",
    apps: [
      { status: "APPROVED", leaveTypeCode: "vacation", startDate: "2026-01-05", endDate: "2026-01-06" },
      { status: "APPROVED", leaveTypeCode: "sick", startDate: "2026-01-09", endDate: "2026-01-12" },
      { status: "REJECTED", leaveTypeCode: "vacation", startDate: "2026-01-07", endDate: "2026-01-08" },
    ],
    holidayISOs: ["2026-01-02"],
  });
  assert.deepEqual(months[0].byType, { vacation: 2, sick: 2 });
  assert.equal(months[0].total, 4);
  assert.equal(months[0].worked, 17);
  assert.deepEqual(totals, { byType: { vacation: 2, sick: 2 }, total: 4, worked: 17 });
});
t("the single Leave Balance holds points; retired types still release theirs", () => {
  assert.equal(usesBalance(LEAVE_TYPE_CODE), true);
  assert.equal(usesBalance("vacation"), true);
  assert.equal(usesBalance("sick"), true);
  assert.equal(usesBalance("spl"), true);
  assert.equal(usesBalance("adoption"), false);
  assert.equal(usesBalance("rehab"), false);
});

t("sex limits maternity, magna carta and paternity", () => {
  assert.equal(sexAllows("maternity", "male"), false);
  assert.equal(sexAllows("magna_carta", "male"), false);
  assert.equal(sexAllows("paternity", "female"), false);
  assert.equal(sexAllows("paternity", "male"), true);
  assert.equal(sexAllows("maternity", ""), true);
});
t("names take no digits, numbers take no letters", () => {
  assert.equal(isPersonName("Ma. Niño Dela Cruz-Reyes"), true);
  assert.equal(isPersonName("Juan2"), false);
  assert.equal(isPhoneNumber("+63 917 123 4567"), true);
  assert.equal(isPhoneNumber("0917abc1234"), false);
  assert.equal(isEmployeeNo("2024-0012"), true);
  assert.equal(isEmployeeNo("EMP12"), false);
});
const base = {
  startDate: "2026-12-01", endDate: "2026-12-02", reason: "Family trip home", emergencyName: "Ana Cruz",
  emergencyPhone: "09171234567", leaveType: { code: LEAVE_TYPE_CODE }, today: "2026-11-29", holidays: ["2026-12-08"],
};
t("valid future dates pass", () => assert.deepEqual(validateApplication(base), []));
t("usernames: start with a letter or number, 4-30 chars, never a phone number", () => {
  assert.ok(rules.isUsername("juan.delacruz") && rules.isUsername("Ana_01"));
  assert.ok(rules.isUsername("2024juan") && rules.isUsername("123456") && rules.isUsername("09.juan"));
  assert.ok(!rules.isUsername("1234567") && !rules.isUsername("639171234567") && !rules.isUsername("_juan"));
  assert.ok(!rules.isUsername("09171234567") && !rules.isUsername("abc") && !rules.isUsername("juan dela") && !rules.isUsername("a@b.co"));
  assert.equal(rules.usernameEmail(" Ana_01 "), "ana_01@users.aurora-leave.invalid");
  assert.ok(rules.isUsernameEmail("ana_01@users.aurora-leave.invalid") && !rules.isUsernameEmail("ana@gmail.com"));
});
t("installed app version: ?apk= wins, old app counts as 0, browser is null", () => {
  assert.equal(rules.installedApkCode("?apk=7", "", null), 7);
  assert.equal(rules.installedApkCode("", "android-app://io.github.jvnvn.leaveapp/", null), 0);
  assert.equal(rules.installedApkCode("", "https://jvnvn.github.io/x", "7"), 7);
  assert.equal(rules.installedApkCode("", "https://google.com/", null), null);
  assert.equal(rules.installedApkCode("?apk=abc", "", null), null);
});
t("added leave types: code from name, who-can-choose check", () => {
  assert.equal(rules.customKindCode(" Wellness  Leave! "), "custom_wellness_leave");
  assert.equal(rules.customKindCode("!!!"), "");
  assert.ok(rules.kindAllowed({ who: "female" }, "female") && !rules.kindAllowed({ who: "female" }, "male") && rules.kindAllowed({ who: "female" }, ""));
  assert.ok(rules.kindAllowed({ who: "male" }, "male") && !rules.kindAllowed({ who: "male" }, "female") && rules.kindAllowed(null, "male"));
});
t("past leave can be logged, up to one year back", () => {
  assert.deepEqual(validateApplication({ ...base, startDate: "2026-11-24", endDate: "2026-11-25" }), []);
  assert.ok(validateApplication({ ...base, startDate: "2025-11-27", endDate: "2025-11-27" }).includes("Dates must be within one year from today"));
});
t("weekend, holiday and far-off dates are refused", () => {
  assert.ok(validateApplication({ ...base, startDate: "2026-12-05", endDate: "2026-12-07" }).includes("Start date falls on a weekend or holiday"));
  assert.ok(validateApplication({ ...base, endDate: "2026-12-08" }).includes("End date falls on a weekend or holiday"));
  assert.ok(validateApplication({ ...base, endDate: "2027-12-01" }).includes("Dates must be within one year from today"));
});

t("accrual counts whole months, including the first one", () => {
  assert.equal(monthsBetween("2026-12", "2026-12"), 1);
  assert.equal(monthsBetween("2026-12", "2027-02"), 3);
  assert.equal(monthsBetween("2027-02", "2027-01"), 0);
  assert.equal(monthsBetween("", "2027-01"), 0);
});
t("accrual starts at rollout or the hire month, whichever is later", () => {
  assert.equal(accrualStartMonth("2024-03-15"), BALANCE_START_MONTH);
  assert.equal(accrualStartMonth("2027-01-05"), "2027-01");
  assert.equal(accrualStartMonth(""), BALANCE_START_MONTH);
});
t("3 points accrue every month from the start month", () => {
  assert.equal(ACCRUAL_PER_MONTH, 3);
  assert.deepEqual(accruedPoints({ dateHired: "2026-12-01", asOf: "2027-02-10" }), {
    startMonth: "2026-12", months: 3, earned: 9, perMonth: 3,
  });
  assert.equal(accruedPoints({ dateHired: "2027-02-01", asOf: "2027-02-20" }).earned, 3);
  assert.equal(accruedPoints({ dateHired: "2027-05-01", asOf: "2027-04-20" }).earned, 0);
});
t("remaining adds the bonus and subtracts used and pending", () => {
  assert.equal(balancePoints({ bonus: 1, used: 2, pending: 0.5 }, 3), 1.5);
  assert.equal(balancePoints({}, 0), 0);
});
t("legacy rows keep their stored credit so old applications can be settled", () => {
  assert.equal(earnedPointsFor("vacation", { earned: 25 }, "2024-01-01", "2026-12-09"), 25);
  assert.equal(earnedPointsFor("sick", { earned: 15 }, "2024-01-01", "2026-12-09"), 15);
  assert.equal(earnedPointsFor("vacation", {}, "2024-01-01", "2026-12-09"), 3);
});
t("the single balance always derives its credit from accrual", () => {
  assert.equal(earnedPointsFor(LEAVE_TYPE_CODE, { earned: 25 }, "", "2026-12-09"), 3);
  assert.equal(earnedPointsFor(LEAVE_TYPE_CODE, { earned: 25 }, "", "2027-02-01"), 9);
});

t("mobile numbers normalize to one key", () => {
  for (const v of ["09171234567", "+63 917 123 4567", "639171234567", "917-123-4567"]) assert.equal(normalizePhone(v), "09171234567", v);
});

t("email check accepts a normal address", () => {
  assert.equal(isEmailAddress("ana@example.gov.ph"), true);
  assert.equal(isEmailAddress(" ANA@EXAMPLE.PH "), true);
});

t("email check rejects a mobile number typed as email", () => {
  assert.equal(isEmailAddress("09066788317"), false);
  assert.equal(isEmailAddress("name@example"), false);
  assert.equal(isEmailAddress("name@.com"), false);
  assert.equal(isEmailAddress(""), false);
});

t("deleting an application returns only the credits it still holds", () => {
  for (const status of ["PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"]) {
    assert.deepEqual(deletionBalanceEffect(status), { releasePending: true, returnUsed: false }, status);
  }
  assert.deepEqual(deletionBalanceEffect("APPROVED"), { releasePending: false, returnUsed: true });
  assert.deepEqual(deletionBalanceEffect("REJECTED"), { releasePending: false, returnUsed: false });
  assert.deepEqual(deletionBalanceEffect("CANCELLED"), { releasePending: false, returnUsed: false });
  assert.deepEqual(deletionBalanceEffect("DRAFT"), { releasePending: false, returnUsed: false });
});

console.log(`\n${n} passed`);
