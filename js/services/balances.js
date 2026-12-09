import { repo } from "../data/repository.js";
import { accruedPoints, balancePoints, remaining } from "../core/rules.js";
import { LEAVE_TYPE_CODE, LEAVE_TYPE_NAME } from "../core/constants.js";
import { sendPush } from "./push.js";
import { todayISO } from "../core/dates.js";

const blank = (uid) => ({ uid, leaveTypeCode: LEAVE_TYPE_CODE, used: 0, pending: 0, bonus: 0 });

/** Add the month-by-month accrual to a stored row. `earned` is never stored:
 *  it is 3 points for every month since the balance started. */
export function withAccrual(row, employee = {}, asOf = todayISO()) {
  const bal = { ...blank((row && row.uid) || employee.id), ...(row || {}) };
  const accrual = accruedPoints({ dateHired: employee.dateHired, asOf });
  return {
    ...bal,
    leaveTypeCode: LEAVE_TYPE_CODE,
    leaveTypeName: LEAVE_TYPE_NAME,
    bonus: bal.bonus || 0,
    earned: accrual.earned,
    accrual,
    remaining: balancePoints(bal, accrual.earned),
  };
}

async function rowFor(uid, leaveTypeCode) {
  const rows = await repo.list("leaveBalances", {
    where: [["uid", "==", uid], ["leaveTypeCode", "==", leaveTypeCode]],
    limit: 1,
  });
  return rows[0] || null;
}

export async function myBalances(uid) {
  const [row, user] = await Promise.all([
    rowFor(uid, LEAVE_TYPE_CODE).catch(() => null),
    repo.get("users", uid).catch(() => null),
  ]);
  return [withAccrual(row, user || { id: uid })];
}

export async function balanceFor(uid, leaveTypeCode = LEAVE_TYPE_CODE) {
  const row = await rowFor(uid, leaveTypeCode);
  if (leaveTypeCode === LEAVE_TYPE_CODE) {
    const user = await repo.get("users", uid).catch(() => null);
    return withAccrual(row, user || { id: uid });
  }
  const b = row || { uid, leaveTypeCode, earned: 0, used: 0, pending: 0 };
  return { ...b, leaveTypeName: leaveTypeCode, remaining: remaining(b.earned, b.used, b.pending) };
}

export async function adjust(uid, leaveTypeCode, delta, reason, actor, type) {
  const r = await repo.adjustBalance({ uid, leaveTypeCode, delta, reason, actor, type });
  sendPush(r && r.notificationId);
  return r;
}

export async function transactions(uid, leaveTypeCode, limit = 100) {
  const where = [["uid", "==", uid]];
  if (leaveTypeCode) where.push(["leaveTypeCode", "==", leaveTypeCode]);
  return repo.list("leaveBalanceTransactions", { where, orderBy: [["createdAt", "desc"]], limit });
}

export async function allTransactions(limit = 100) {
  return repo.list("leaveBalanceTransactions", { orderBy: [["createdAt", "desc"]], limit });
}

export async function allBalances(limit = 500) {
  return repo.list("leaveBalances", { limit });
}
