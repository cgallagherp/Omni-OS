"use server";
// Server actions: every one resolves the signed-in user from the database session and calls the
// operations layer, which re-checks permission and runs as the os_app role.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getViewer, signOut } from "@/lib/auth/session";
import * as ops from "@/lib/app/operations";

export type ActionResult = { ok: true } | { ok: false; error: string };

async function run(fn: (userId: string) => Promise<unknown>): Promise<ActionResult> {
  const v = await getViewer();
  if (!v) return { ok: false, error: "Your session has expired. Sign in again." };
  try {
    await fn(v.id);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    const msg = (e as Error).message ?? "Something went wrong";
    return { ok: false, error: msg.replace(/^.*?:\s(?=[A-Z])/, "") };
  }
}

const s = (f: FormData, k: string) => String(f.get(k) ?? "");

export async function decide(_: ActionResult | null, f: FormData) {
  return run((u) => ops.decideAction(u, { actionId: s(f, "actionId"), decision: s(f, "decision") as "approved" | "rejected", note: s(f, "note") || undefined, payloadHash: s(f, "hash") }));
}
export async function setTask(_: ActionResult | null, f: FormData) {
  return run((u) => ops.updateTask(u, { taskId: s(f, "taskId"), status: s(f, "status") as "done", note: s(f, "note") || undefined }));
}
export async function reply(_: ActionResult | null, f: FormData) {
  return run((u) => ops.replyToMessage(u, { messageId: s(f, "messageId"), reply: s(f, "reply") }));
}
export async function setMilestone(_: ActionResult | null, f: FormData) {
  return run((u) => ops.updateMilestone(u, { milestoneId: s(f, "milestoneId"), status: s(f, "status") || undefined, progress: f.get("progress") ? Number(f.get("progress")) : undefined, blocker: f.has("blocker") ? (s(f, "blocker") || null) : undefined }));
}
export async function approvePlaybook(_: ActionResult | null, f: FormData) { return run((u) => ops.approvePlaybook(u, s(f, "playbookId"))); }
export async function setIntegrationItem(_: ActionResult | null, f: FormData) {
  return run((u) => ops.updateIntegrationItem(u, { itemId: s(f, "itemId"), status: s(f, "status") || undefined, criteriaVerified: f.has("verified") ? s(f, "verified") === "true" : undefined }));
}
export async function saveAgent(_: ActionResult | null, f: FormData) {
  return run((u) => ops.updateAgent(u, { key: s(f, "key"), enabled: f.has("enabled") ? s(f, "enabled") === "true" : undefined, objectives: f.has("objectives") ? s(f, "objectives").split("\n").map((x) => x.trim()).filter(Boolean) : undefined, dailyBudgetPence: f.get("budget") ? Math.round(Number(f.get("budget")) * 100) : undefined }));
}
export async function setAuthority(_: ActionResult | null, f: FormData) {
  return run((u) => ops.setAuthority(u, { agent: s(f, "agent"), category: s(f, "category"), mode: s(f, "mode") as "auto" }));
}
export async function setRuntime(_: ActionResult | null, f: FormData) {
  return run((u) => ops.setRuntime(u, { paused: f.has("paused") ? s(f, "paused") === "true" : undefined, dailyBudgetPence: f.get("daily") ? Math.round(Number(f.get("daily")) * 100) : undefined, monthlyBudgetPence: f.get("monthly") ? Math.round(Number(f.get("monthly")) * 100) : undefined }));
}
export async function setSourceMode(_: ActionResult | null, f: FormData) { return run((u) => ops.setDataSourceMode(u, { key: s(f, "key"), mode: s(f, "mode") as "read_only" })); }
export async function dismiss(_: ActionResult | null, f: FormData) { return run((u) => ops.dismissInvestigation(u, { investigationId: s(f, "investigationId"), reason: s(f, "reason") })); }
export async function askToInvestigate(_: ActionResult | null, f: FormData) { return run((u) => ops.requestInvestigation(u, { question: s(f, "question") })); }
export async function createUser(_: ActionResult | null, f: FormData) {
  return run((u) => ops.createUser(u, { email: s(f, "email"), name: s(f, "name"), role: s(f, "role"), password: s(f, "password") }));
}
export async function logout() { await signOut(); redirect("/login"); }
