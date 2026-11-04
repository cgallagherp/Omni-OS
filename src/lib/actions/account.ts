"use server";
// The signed-in person changes their own password. Other sessions are signed out.
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { pool, q, one } from "@/lib/db";
import { COOKIE, requireViewer } from "@/lib/auth/session";
import { hashPassword, verifyPassword } from "@/lib/auth/password";

const schema = z.object({
  current: z.string().min(1, "Enter your current password."),
  next: z.string().min(12, "Use at least 12 characters."),
  confirm: z.string(),
}).refine((v) => v.next === v.confirm, { message: "The new passwords don't match.", path: ["confirm"] })
  .refine((v) => v.next !== v.current, { message: "Choose a password different from the current one.", path: ["next"] });

export async function changePassword(_prev: { error?: string; ok?: boolean } | undefined, fd: FormData): Promise<{ error?: string; ok?: boolean }> {
  const viewer = await requireViewer();
  const parsed = schema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const u = await one<{ password_hash: string }>(pool("app"), "select password_hash from users where id = $1 and active", [viewer.id]);
  if (!u || !verifyPassword(parsed.data.current, u.password_hash)) return { error: "Your current password is incorrect." };
  await q(pool("app"), "update users set password_hash = $2 where id = $1", [viewer.id, hashPassword(parsed.data.next)]);
  const token = (await cookies()).get(COOKIE)?.value ?? "";
  const keep = crypto.createHash("sha256").update(token).digest("hex");
  await q(pool("app"), "delete from sessions where user_id = $1 and token_hash <> $2", [viewer.id, keep]);
  return { ok: true };
}
