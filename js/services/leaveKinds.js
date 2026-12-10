/* Types of leave employees choose from: the built-in CSC list plus types HR
 * or a supervisor added (leaveKinds/{custom_*}). A label only: every type
 * draws from the one Leave Balance. */
import { repo } from "../data/repository.js";
import { LEAVE_KINDS } from "../core/constants.js";
import { FEMALE_ONLY, MALE_ONLY, customKindCode } from "../core/rules.js";

export const BUILT_IN_KINDS = LEAVE_KINDS.map(([code, name]) => ({
  code, name, builtIn: true,
  who: FEMALE_ONLY.includes(code) ? "female" : MALE_ONLY.includes(code) ? "male" : "all",
}));

export async function listLeaveKinds() {
  const added = await repo.list("leaveKinds", { limit: 200 }).catch(() => []);
  return [
    ...BUILT_IN_KINDS,
    ...added.filter((k) => k.active !== false)
      .map((k) => ({ code: k.id, name: k.name, who: k.who || "all", builtIn: false, createdByName: k.createdByName || "" }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
}

export async function addLeaveKind({ name, who = "all" }, actor) {
  const n = String(name || "").trim().replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 60) throw new Error("Name must be 2 to 60 characters");
  if (!["all", "female", "male"].includes(who)) throw new Error("Choose who can use it");
  const code = customKindCode(n);
  if (!code) throw new Error("Use letters or numbers in the name");
  const all = await listLeaveKinds();
  if (all.some((k) => k.code === code || k.name.toLowerCase() === n.toLowerCase())) throw new Error(`"${n}" already exists`);
  await repo.create("leaveKinds", {
    name: n, who, active: true, createdBy: actor.uid, createdByName: actor.name || actor.email || "", createdAt: new Date().toISOString(),
  }, code);
  await repo.create("auditLogs", {
    actorUid: actor.uid, actorEmail: actor.email || "", action: "leave_kind_added", entity: "leave_kind", entityId: code,
    description: `Added leave type ${n}`, meta: { who }, createdAt: new Date().toISOString(),
  }).catch(() => {});
  return code;
}

export async function removeLeaveKind(code, actor) {
  if (BUILT_IN_KINDS.some((k) => k.code === code)) throw new Error("Built-in leave types cannot be removed");
  await repo.remove("leaveKinds", code);
  await repo.create("auditLogs", {
    actorUid: actor.uid, actorEmail: actor.email || "", action: "leave_kind_removed", entity: "leave_kind", entityId: code,
    description: `Removed leave type ${code}`, meta: {}, createdAt: new Date().toISOString(),
  }).catch(() => {});
}
