import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { UserPlus } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { roles as loadRoles, users as loadUsers } from "@/lib/app/queries";
import { formatDate } from "@/lib/domain/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/os/avatar";
import { AddUserDialog, CompanySettingsForm, UserControls } from "@/components/agents/company-settings-forms";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  if (!ctx.can.admin) redirect(`/c/${slug}`);
  const cid = ctx.company.companyId;
  const [{ data: company }, users, roles] = await Promise.all([ctx.supabase.from("companies").select("*").eq("id", cid).single(), loadUsers(), loadRoles()]);
  if (!company) redirect(`/c/${slug}`);
  const settings = (company.settings ?? {}) as { max_winning_moves?: number; priority_target?: number; max_priorities?: number };
  const roleName = new Map(roles.map((r) => [r.key, r.name]));
  const canManage = ctx.viewer.permissions.has("manage_users");

  return (
    <div className="max-w-5xl space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>Company and operating rules</CardTitle>
          {company.is_demo && <span className="text-xs text-muted-foreground">Demonstration company</span>}
        </CardHeader>
        <CardContent>
          <CompanySettingsForm
            companyId={cid}
            defaults={{
              name: company.name,
              sector: company.sector,
              description: company.description,
              headquarters: company.headquarters,
              currency: company.currency,
              fiscal_year_start_month: company.fiscal_year_start_month,
              max_winning_moves: settings.max_winning_moves ?? 5,
              priority_target: settings.priority_target ?? 3,
              max_priorities: settings.max_priorities ?? 5,
            }}
          />
        </CardContent>
      </Card>
      <Card data-testid="users">
        <CardHeader>
          <CardTitle>Users and roles</CardTitle>
          {canManage ? (
            <AddUserDialog roles={roles} trigger={<Button size="sm"><UserPlus /> Add user</Button>} />
          ) : (
            <span className="text-xs text-muted-foreground">Managed by administrators</span>
          )}
        </CardHeader>
        <div className="divide-y">
          {users.map((u) => (
            <div key={u.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <Avatar name={u.name} size="sm" />
                <div className="min-w-0">
                  <p className="flex items-center gap-2 truncate text-[13px] font-medium">
                    {u.name} {!u.active && <Badge variant="none">Deactivated</Badge>}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {u.email} · {roleName.get(u.role) ?? u.role}
                    {u.title ? ` · ${u.title}` : ""} · {u.last_login_at ? `last signed in ${formatDate(u.last_login_at)}` : "never signed in"}
                    {!u.person_id ? " · not on the accountability chart" : ""}
                  </p>
                </div>
              </div>
              {canManage ? <UserControls userId={u.id} role={u.role} active={u.active} isSelf={u.id === ctx.viewer.id} roles={roles} /> : <Badge variant="outline">{roleName.get(u.role) ?? u.role}</Badge>}
            </div>
          ))}
        </div>
        <div className="border-t px-4 py-2.5">
          <p className="mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Roles</p>
          <ul className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
            {roles.map((r) => (
              <li key={r.key}>
                <span className="font-medium text-foreground">{r.name}</span> — {r.description}
              </li>
            ))}
          </ul>
        </div>
      </Card>
    </div>
  );
}
