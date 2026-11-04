"use server";
// Integration actions people take: progress and verify plan items, approve a drafted playbook.
// Both go through the v2 operations layer, which checks the user's fine-grained permission
// (update_tasks / approve_integration) inside the transaction and records the user as actor;
// approve_playbook re-checks the approver's role in the database and materialises the items.
import { z } from "zod";
import { requireCompanyPermission, PermissionError } from "@/lib/auth";
import * as ops from "@/lib/app/operations";
import { ActionError, run, type ActionResult } from "./result";
import { revalidateCompany } from "./common";

const ItemChange = z.object({
  itemId: z.string().uuid(),
  change: z.enum(["start", "block", "done", "verify", "unverify", "reopen"]),
});

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ops.PermissionError) throw new PermissionError(e.message);
    if (e instanceof z.ZodError) throw e;
    const msg = (e as { message?: string })?.message ?? "";
    if (/playbook is|only the CEO|raise|check constraint/i.test(msg)) throw new ActionError(msg.replace(/^error:\s*/i, ""));
    throw e;
  }
}

export async function updateIntegrationItem(companyId: string, input: { itemId: string; change: string }): Promise<ActionResult> {
  return run(async () => {
    const ctx = await requireCompanyPermission(companyId, "read");
    if (!ctx.viewer.permissions.has("update_tasks")) throw new PermissionError("You do not have permission to update integration items.");
    const i = ItemChange.parse(input);
    const { data: item } = await ctx.supabase.from("integration_items").select("id, status, criteria_verified, completion_criteria").eq("id", i.itemId).maybeSingle();
    if (!item) throw new ActionError("That integration item no longer exists.");
    // Done is not complete: criteria are verified only on finished work, and reopening clears verification.
    const patch: { status?: string; criteriaVerified?: boolean } =
      i.change === "start" ? { status: "in_progress" }
      : i.change === "block" ? { status: "blocked", criteriaVerified: false }
      : i.change === "done" ? { status: "done" }
      : i.change === "reopen" ? { status: "in_progress", criteriaVerified: false }
      : i.change === "unverify" ? { criteriaVerified: false }
      : { criteriaVerified: true };
    if (i.change === "verify" && item.status !== "done") throw new ActionError("Mark the item done before verifying its completion criteria.");
    if (i.change === "verify" && !item.completion_criteria) throw new ActionError("This item has no completion criteria to verify.");
    await guard(() => ops.updateIntegrationItem(ctx.viewer.id, { itemId: i.itemId, ...patch }));
    revalidateCompany(ctx);
    const message = { start: "Marked in progress", block: "Marked blocked", done: "Marked done — verify the completion criteria to count it complete", verify: "Completion criteria verified", unverify: "Verification withdrawn", reopen: "Reopened" }[i.change];
    return { ok: true, message };
  });
}

export async function approvePlaybook(companyId: string, playbookId: string): Promise<ActionResult<{ items: number }>> {
  return run(async () => {
    const ctx = await requireCompanyPermission(companyId, "read");
    if (!ctx.viewer.permissions.has("approve_integration")) throw new PermissionError("Only the CEO or an administrator can approve an integration playbook.");
    const id = z.string().uuid().parse(playbookId);
    const n = await guard(() => ops.approvePlaybook(ctx.viewer.id, id));
    revalidateCompany(ctx);
    return { ok: true, message: `Playbook approved — ${n} plan item${n === 1 ? "" : "s"} materialised`, data: { items: n } };
  });
}
