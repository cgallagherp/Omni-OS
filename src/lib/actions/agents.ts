"use server";
// Agent Control Centre and agent requests. Every action resolves the signed-in user and calls the
// operations layer (src/lib/app/operations.ts), which re-checks the user's permission, validates
// input and runs as the os_app role. Authority decisions are made by database functions
// (decide_action re-checks the approver role and the payload hash).
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getViewer } from "@/lib/auth/session";
import * as ops from "@/lib/app/operations";

export type ClientActionResult = { ok: true; message?: string; data?: unknown } | { ok: false; error: string; fieldErrors?: Record<string, string> };

async function run(fn: (userId: string) => Promise<unknown>, message?: string): Promise<ClientActionResult> {
  const v = await getViewer();
  if (!v) return { ok: false, error: "Your session has expired. Please sign in again." };
  try {
    const data = await fn(v.id);
    revalidatePath("/c", "layout");
    return { ok: true, message, data: data ?? undefined };
  } catch (e) {
    if (e instanceof z.ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of e.issues) fieldErrors[issue.path.join(".")] ??= issue.message;
      return { ok: false, error: e.issues[0]?.message ? `Please check the form: ${e.issues[0].message}` : "Please check the form.", fieldErrors };
    }
    if (e && typeof e === "object" && "digest" in e) throw e;
    const msg = (e as Error)?.message ?? "Something went wrong";
    if (/permission denied/i.test(msg)) return { ok: false, error: "The database refused this change for your role." };
    if (!(e instanceof ops.PermissionError)) console.error(e);
    return { ok: false, error: msg.replace(/^authority:\s*/, "").replace(/^./, (c) => c.toUpperCase()) };
  }
}

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const pence = (v: string) => Math.round(Number(v.replace(/[£,\s]/g, "")) * 100);

/** Approve or reject exactly the proposal that was shown (its payload hash). */
export async function decideAgentAction(actionId: string, decision: "approved" | "rejected", payloadHash: string, note?: string) {
  return run((u) => ops.decideAction(u, { actionId, decision, payloadHash, note: note?.trim() || undefined }), decision === "approved" ? "Approved — the agent carries it out next" : "Rejected — the agent has been told why");
}

export async function replyToAgent(messageId: string, fd: FormData) {
  return run((u) => ops.replyToMessage(u, { messageId, reply: s(fd, "reply") }), "Reply sent — the agent carries on from it");
}

export async function setTaskStatus(taskId: string, status: "open" | "done" | "cancelled", note?: string) {
  return run((u) => ops.updateTask(u, { taskId, status, note: note?.trim() || undefined }), status === "done" ? "Marked done" : "Updated");
}

export async function dismissInvestigation(investigationId: string, fd: FormData) {
  return run((u) => ops.dismissInvestigation(u, { investigationId, reason: s(fd, "reason") }), "Investigation dismissed — the Principal learns from the reason");
}

export async function askToInvestigate(fd: FormData) {
  return run((u) => ops.requestInvestigation(u, { question: s(fd, "question") }), "Queued — the Principal triages it on the next pass");
}

export async function saveAgent(key: string, fd: FormData) {
  return run((u) => ops.updateAgent(u, {
    key,
    enabled: fd.has("enabled_present") ? fd.get("enabled") === "on" : undefined,
    objectives: fd.has("objectives") ? s(fd, "objectives").split("\n").map((x) => x.trim()).filter(Boolean) : undefined,
    dailyBudgetPence: s(fd, "budget") ? pence(s(fd, "budget")) : undefined,
  }), "Agent configuration saved");
}

export async function toggleAgent(key: string, enabled: boolean) {
  return run((u) => ops.updateAgent(u, { key, enabled }), enabled ? "Agent switched on" : "Agent switched off");
}

export async function setAuthorityMode(agent: string, category: string, mode: "off" | "approval" | "auto") {
  return run((u) => ops.setAuthority(u, { agent, category, mode }), "Authority updated");
}

export async function setRuntimePaused(paused: boolean) {
  return run((u) => ops.setRuntime(u, { paused }), paused ? "Agents paused" : "Agents resumed");
}

export async function saveRuntime(fd: FormData) {
  return run((u) => ops.setRuntime(u, {
    dailyBudgetPence: s(fd, "daily") ? pence(s(fd, "daily")) : undefined,
    monthlyBudgetPence: s(fd, "monthly") ? pence(s(fd, "monthly")) : undefined,
    reasoner: (s(fd, "reasoner") || undefined) as "rules" | "claude" | undefined,
  }), "Runtime settings saved");
}

export async function setSourceMode(key: string, mode: "disabled" | "simulated" | "read_only" | "live_write") {
  return run((u) => ops.setDataSourceMode(u, { key, mode }), mode === "live_write" ? "Live write access approved and recorded" : "Data source updated");
}
