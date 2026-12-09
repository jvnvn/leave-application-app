import { repo } from "../data/repository.js";
import { sendPush } from "./push.js";

export async function review(applicationId, action, actor, comment = "", options = {}) {
  const r = await repo.reviewApplication({ applicationId, action, actor, comment, ...options });
  if (action === "APPROVED" || action === "REJECTED") sendPush(r && r.notificationId);
  return r;
}

export async function pendingQueue(limit = 200) {
  return repo.list("leaveApplications", {
    where: [["status", "in", ["PENDING", "UNDER_REVIEW", "FOR_SUPERVISOR_REVIEW", "FOR_FINAL_APPROVAL"]]],
    orderBy: [["submittedAt", "asc"]],
    limit,
  });
}

/** HR's 7.B recommendation, printed on the form. Status does not change. */
export async function recommend(applicationId, decision, reason, actor) {
  if (!["approval", "disapproval"].includes(decision)) throw new Error("Choose For approval or For disapproval");
  if (decision === "disapproval" && !String(reason || "").trim()) throw new Error("Give the reason for disapproval");
  const at = new Date().toISOString();
  await repo.update("leaveApplications", applicationId, {
    recommendation: { decision, reason: String(reason || "").trim(), byUid: actor.uid, byName: actor.name || actor.email || "", at },
    updatedAt: at,
  });
  await repo.create("auditLogs", { actorUid: actor.uid, actorEmail: actor.email || "", action: "recommendation_saved", entity: "leave_application", entityId: applicationId, description: `For ${decision}`, createdAt: at }).catch(() => {});
}
