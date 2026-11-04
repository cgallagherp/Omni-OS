"use server";
// Company settings: profile and operating rules (CEO / administrators), and users & roles
// (manage_users). One company per deployment: no memberships, no vendor accounts.
import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCompanyPermission } from "@/lib/auth";
import { getViewer } from "@/lib/auth/session";
import * as ops from "@/lib/app/operations";
import { dbError, run as runAction } from "./result";
import type { ClientActionResult } from "./agents";

const n = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const companySchema = z
  .object({
    name: z.string().trim().min(2, "Company name is required").max(200),
    sector: z.string().trim().max(200).transform((v) => v || null),
    description: z.string().trim().max(2000).transform((v) => v || null),
    headquarters: z.string().trim().max(200).transform((v) => v || null),
    currency: z.enum(["GBP", "EUR", "USD"]),
    fiscal_year_start_month: n(1, 12),
    max_winning_moves: n(1, 10),
    priority_target: n(1, 10),
    max_priorities: n(1, 12),
  })
  .refine((v) => v.priority_target <= v.max_priorities, { path: ["priority_target"], message: "The target cannot exceed the hard limit" });

/** Saves the company profile and operating rules (companies.settings). */
export async function updateCompanySettings(companyId: string, fd: FormData): Promise<ClientActionResult> {
  return runAction(async () => {
    const ctx = await requireCompanyPermission(companyId, "admin");
    const v = companySchema.parse(Object.fromEntries(["name", "sector", "description", "headquarters", "currency", "fiscal_year_start_month", "max_winning_moves", "priority_target", "max_priorities"].map((k) => [k, String(fd.get(k) ?? "")])));
    const { data: cur, error: e1 } = await ctx.supabase.from("companies").select("settings").eq("id", companyId).single();
    dbError(e1);
    const settings = { ...((cur?.settings ?? {}) as Record<string, unknown>), max_winning_moves: v.max_winning_moves, priority_target: v.priority_target, max_priorities: v.max_priorities };
    const { error } = await ctx.supabase
      .from("companies")
      .update({ name: v.name, sector: v.sector, description: v.description, headquarters: v.headquarters, currency: v.currency, fiscal_year_start_month: v.fiscal_year_start_month, settings, updated_at: new Date().toISOString() })
      .eq("id", companyId);
    dbError(error);
    revalidatePath(`/c/${ctx.company.slug}`, "layout");
    return { ok: true, message: "Settings saved" };
  });
}

async function asUser(fn: (userId: string) => Promise<unknown>, message: string): Promise<ClientActionResult> {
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
      return { ok: false, error: "Please check the highlighted fields.", fieldErrors };
    }
    const msg = (e as { code?: string; message?: string })?.code === "23505" ? "A user with that email already exists." : ((e as Error)?.message ?? "Something went wrong");
    return { ok: false, error: msg };
  }
}

/** Adds a user with a one-time temporary password (shown once to the administrator). */
export async function addUser(fd: FormData): Promise<ClientActionResult> {
  const password = crypto.randomBytes(12).toString("base64url");
  const r = await asUser((u) => ops.createUser(u, { email: String(fd.get("email") ?? "").trim(), name: String(fd.get("name") ?? "").trim(), role: String(fd.get("role") ?? ""), password }), "User added");
  return r.ok ? { ...r, data: { tempPassword: password } } : r;
}

export async function changeUserRole(targetId: string, role: string): Promise<ClientActionResult> {
  return asUser((u) => ops.setUserRole(u, { targetId, role }), "Role changed");
}

export async function setUserActive(targetId: string, active: boolean): Promise<ClientActionResult> {
  return asUser((u) => ops.setUserActive(u, { targetId, active }), active ? "User reactivated" : "User deactivated — their sessions have ended");
}
