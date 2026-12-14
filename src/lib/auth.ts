// Omni OS v1's auth helpers, re-implemented on this instance's own users, roles and permissions.
// Single company: every signed-in user belongs to it. There is no Omni or platform-admin role —
// `omni` permission is never granted. The v1 role vocabulary used by the ported screens maps
// onto the company's configured roles:
//   owner_admin → company_admin · ceo → ceo · executive → executive · manager → executive · viewer → observer
import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { createClient, type Supabase } from "@/lib/supabase/server";
import { getViewer as getSessionViewer } from "@/lib/auth/session";
import { one, pool } from "@/lib/db";

export type CompanyRole = "omni" | "ceo" | "company_admin" | "executive" | "observer" | "agent";
export type PlatformRole = never;
export type PermissionLevel = "read" | "write" | "admin" | "omni";

export interface CompanyBranding {
  primary: string | null;
  secondary: string | null;
  accent: string | null;
  /** URL of the company logo (versioned), or null to use the company mark */
  logoUrl: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
}

export interface CompanyAccess {
  companyId: string;
  slug: string;
  name: string;
  sector: string | null;
  brandColor: string;
  isDemo: boolean;
  /** companies.business_model.kind: recurring_software (ARR) or claims_services (stage fees) */
  businessKind: "recurring_software" | "claims_services";
  role: CompanyRole;
  branding: CompanyBranding;
}

export interface Viewer {
  id: string;
  email: string;
  fullName: string;
  title: string | null;
  platformRole: null;
  isOmniStaff: false;
  isPlatformAdmin: false;
  /** v2 permissions of the signed-in user's role (fine-grained, e.g. approve_actions) */
  permissions: Set<string>;
  /** the user's configured role key (owner_admin, ceo, executive, manager, viewer …) */
  roleKey: string;
  personId: string | null;
  companies: CompanyAccess[];
}

export class PermissionError extends Error {
  constructor(message = "You do not have permission to do that.") {
    super(message);
    this.name = "PermissionError";
  }
}

const ROLE_MAP: Record<string, CompanyRole> = { owner_admin: "company_admin", ceo: "ceo", executive: "executive", manager: "executive", viewer: "observer" };
const RANK: Record<CompanyRole, number> = { agent: -1, observer: 0, executive: 1, company_admin: 2, ceo: 2, omni: 3 };

/** The v1 role vocabulary for a configured role key. */
export function companyRoleOf(roleKey: string): CompanyRole { return ROLE_MAP[roleKey] ?? "observer"; }

export function roleAllows(role: CompanyRole, level: PermissionLevel): boolean {
  switch (level) {
    case "read":
      return true;
    case "write":
      return RANK[role] >= RANK.executive;
    case "admin":
      return role === "company_admin" || role === "ceo";
    case "omni":
      return false;
  }
}

export const roleLabel: Record<CompanyRole, string> = {
  omni: "—",
  ceo: "CEO",
  company_admin: "Company administrator",
  executive: "Executive",
  observer: "Chair / Board observer",
  agent: "Agent",
};

/** The single company this instance belongs to. */
export const getCompany = cache(async () => {
  return one<{ id: string; slug: string; name: string; sector: string | null; brand_color: string; is_demo: boolean; business_kind: CompanyAccess["businessKind"] }>(pool("app"),
    "select id, slug, name, sector, brand_color, is_demo, coalesce(business_model->>'kind', 'recurring_software') as business_kind from companies");
});

/** Loads the signed-in user and their company access. Cached per request. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const v = await getSessionViewer();
  if (!v) return null;
  const c = await getCompany();
  const crew = v.personId ? await one<{ title: string }>(pool("app"), "select title from crew_members where id = $1", [v.personId]) : null;
  const b = await one<{ primary_color: string | null; secondary_color: string | null; accent_color: string | null; logo_mime: string | null; logo_updated_at: Date | null; logo_width: number | null; logo_height: number | null }>(pool("app"),
    "select primary_color, secondary_color, accent_color, logo_mime, logo_updated_at, logo_width, logo_height from company_branding");
  const role = ROLE_MAP[v.role] ?? "observer";
  const companies: CompanyAccess[] = c ? [{
    companyId: c.id, slug: c.slug, name: c.name, sector: c.sector, brandColor: b?.primary_color ?? c.brand_color, isDemo: c.is_demo, businessKind: c.business_kind, role,
    branding: {
      primary: b?.primary_color ?? null, secondary: b?.secondary_color ?? null, accent: b?.accent_color ?? null,
      logoUrl: b?.logo_mime ? `/brand/logo/${c.id}?v=${encodeURIComponent(b.logo_updated_at ? new Date(b.logo_updated_at).toISOString() : "1")}` : null,
      logoWidth: b?.logo_width ?? null, logoHeight: b?.logo_height ?? null,
    },
  }] : [];
  return { id: v.id, email: v.email, fullName: v.name, title: crew?.title ?? null, platformRole: null, isOmniStaff: false, isPlatformAdmin: false,
    permissions: v.permissions, roleKey: v.role, personId: v.personId, companies };
});

export async function requireViewer(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  return viewer;
}

export interface CompanyContext {
  viewer: Viewer;
  company: CompanyAccess;
  supabase: Supabase;
  can: Record<PermissionLevel, boolean>;
}

function contextFor(viewer: Viewer, company: CompanyAccess, supabase: Supabase): CompanyContext {
  return { viewer, company, supabase, can: { read: true, write: roleAllows(company.role, "write"), admin: roleAllows(company.role, "admin"), omni: false } };
}

/** For pages: resolves the company by slug or 404s (only this company's slug exists). */
export const getCompanyContext = cache(async (slug: string): Promise<CompanyContext> => {
  const viewer = await requireViewer();
  const company = viewer.companies.find((c) => c.slug === slug);
  if (!company) notFound();
  return contextFor(viewer, company, await createClient());
});

/** For server actions: throws PermissionError when the viewer lacks the required level. */
export async function requireCompanyPermission(companyId: string, level: PermissionLevel): Promise<CompanyContext> {
  const viewer = await getViewer();
  if (!viewer) throw new PermissionError("Your session has expired. Please sign in again.");
  const company = viewer.companies.find((c) => c.companyId === companyId);
  if (!company) throw new PermissionError();
  const ctx = contextFor(viewer, company, await createClient());
  if (!ctx.can[level]) throw new PermissionError();
  return ctx;
}

/** Fine-grained v2 permission check (e.g. approve_actions, configure_authority). */
export async function requirePermission(permission: string): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) throw new PermissionError("Your session has expired. Please sign in again.");
  if (!viewer.permissions.has(permission)) throw new PermissionError();
  return viewer;
}
