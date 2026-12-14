"use server";
// Settings → Data sources. Each action resolves the signed-in user and calls the operations in
// src/lib/app/data-sources.ts, which re-check the user's permission (manage_integrations), validate
// input and run as the os_app role. Credentials are never returned to the browser.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getViewer } from "@/lib/auth/session";
import * as ds from "@/lib/app/data-sources";
import { PermissionError } from "@/lib/app/operations";
import { ConnectorError } from "@/lib/connectors/http";
import { SecretError } from "@/lib/connectors/crypto";
import type { ClientActionResult } from "./agents";

async function run(fn: (userId: string) => Promise<unknown>, message: string): Promise<ClientActionResult> {
  const v = await getViewer();
  if (!v) return { ok: false, error: "Your session has expired. Please sign in again." };
  try {
    await fn(v.id);
    revalidatePath("/c", "layout");
    return { ok: true, message };
  } catch (e) {
    if (e instanceof z.ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of e.issues) fieldErrors[issue.path.join(".")] ??= issue.message;
      return { ok: false, error: e.issues[0]?.message ?? "Please check the form.", fieldErrors };
    }
    if (e && typeof e === "object" && "digest" in e) throw e;
    if (e instanceof PermissionError || e instanceof ConnectorError || e instanceof SecretError) return { ok: false, error: e.message };
    const msg = (e as Error)?.message ?? "";
    if (/permission denied/i.test(msg)) return { ok: false, error: "The database refused this change for your role." };
    if (/manage_integrations|read-only access must be approved/.test(msg)) return { ok: false, error: msg.replace(/^.*?:\s*/, "") };
    // never echo unknown errors: they could quote the submitted key
    console.error("data source action failed:", (e as Error)?.name);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

/** Saves the GA4 property id and/or service-account key (pasted or uploaded). Does not switch the source to live. */
export async function saveGa4Settings(fd: FormData): Promise<ClientActionResult> {
  const file = fd.get("keyFile");
  const pasted = String(fd.get("keyJson") ?? "").trim();
  const uploaded = file && typeof file === "object" && "text" in file && (file as File).size > 0 ? (await (file as File).text()).trim() : "";
  if ((file as File | null)?.size && (file as File).size > 20_000) return { ok: false, error: "The key file is too large to be a service-account key" };
  return run((u) => ds.saveGa4Settings(u, { propertyId: String(fd.get("propertyId") ?? "").trim() || undefined, keyJson: uploaded || pasted || undefined }),
    "Saved. Live read-only access still requires explicit approval");
}

export async function requestReadOnlyAccess(key: string) {
  return run((u) => ds.requestReadOnly(u, { key }), "Request recorded — a person who manages integrations must confirm it");
}

export async function cancelReadOnlyRequest(key: string) {
  return run((u) => ds.cancelReadOnlyRequest(u, { key }), "Request withdrawn");
}

export async function approveReadOnlyAccess(key: string) {
  return run((u) => ds.approveReadOnly(u, { key }), "Live read-only access approved and recorded");
}

export async function returnSourceToSimulated(key: string) {
  return run((u) => ds.returnToSimulated(u, { key }), "Back to simulated data; the approval was withdrawn");
}

export async function testSourceConnection(key: string): Promise<ClientActionResult> {
  const v = await getViewer();
  if (!v) return { ok: false, error: "Your session has expired. Please sign in again." };
  try {
    const r = await ds.testConnection(v.id, { key });
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error };
  } catch (e) {
    if (e instanceof PermissionError || e instanceof z.ZodError) return { ok: false, error: e instanceof z.ZodError ? (e.issues[0]?.message ?? "Invalid request") : e.message };
    console.error("connection test failed:", (e as Error)?.name);
    return { ok: false, error: "The connection test could not run." };
  }
}
