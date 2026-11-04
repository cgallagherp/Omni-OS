// Sessions: an opaque random token in an httpOnly cookie; only its SHA-256 is stored. Users,
// roles and permissions live in the company's own database — no external identity provider and
// no vendor account. (Microsoft Entra SSO can be added as an OIDC sign-in later.)
import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { one, pool, q } from "../db";
import { verifyPassword } from "./password";

export const COOKIE = "os_session";
const TTL_DAYS = 14;
const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

export interface Viewer { id: string; email: string; name: string; role: string; personId: string | null; permissions: Set<string> }

export const getViewer = cache(async (): Promise<Viewer | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const u = await one<{ id: string; email: string; name: string; role: string; person_id: string | null }>(pool("app"),
    `select u.id, u.email, u.name, u.role, u.person_id from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.active`, [hash(token)]);
  if (!u) return null;
  const perms = await q<{ permission: string }>(pool("app"), "select permission from role_permissions where role = $1", [u.role]);
  return { id: u.id, email: u.email, name: u.name, role: u.role, personId: u.person_id, permissions: new Set(perms.map((p) => p.permission)) };
});

export async function requireViewer(permission = "view"): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/login");
  if (!v.permissions.has(permission)) redirect("/?denied=" + permission);
  return v;
}

export async function signIn(email: string, password: string): Promise<boolean> {
  const u = await one<{ id: string; password_hash: string }>(pool("app"), "select id, password_hash from users where lower(email) = lower($1) and active", [email]);
  // constant-ish work whether or not the user exists
  const ok = u ? verifyPassword(password, u.password_hash) : (verifyPassword(password, "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA"), false);
  if (!u || !ok) return false;
  const token = crypto.randomBytes(32).toString("base64url");
  await q(pool("app"), "insert into sessions(token_hash, user_id, expires_at) values ($1, $2, now() + ($3 || ' days')::interval)", [hash(token), u.id, TTL_DAYS]);
  await q(pool("app"), "update users set last_login_at = now() where id = $1", [u.id]);
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: TTL_DAYS * 86400 });
  return true;
}

export async function signOut() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await q(pool("app"), "delete from sessions where token_hash = $1", [hash(token)]);
  jar.delete(COOKIE);
}
