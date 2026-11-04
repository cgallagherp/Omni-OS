"use client";
// Company Settings forms: profile and operating rules, users and roles. Single company — there
// are no memberships, Omni accounts or platform administrators.
import { useState, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormDialog, InlineForm, SubmitButton, useQuickAction } from "@/components/os/forms";
import { addUser, changeUserRole, setUserActive, updateCompanySettings } from "@/lib/actions/settings";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function CompanySettingsForm({ companyId, defaults }: { companyId: string; defaults: { name: string; sector: string | null; description: string | null; headquarters: string | null; currency: string; fiscal_year_start_month: number; max_winning_moves: number; priority_target: number; max_priorities: number } }) {
  return (
    <InlineForm action={(fd) => updateCompanySettings(companyId, fd)} resetOnSuccess={false}>
      {({ pending, errors }) => (
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Company name" error={errors.name}>
            <Input name="name" defaultValue={defaults.name} required />
          </Field>
          <Field label="Sector" error={errors.sector}>
            <Input name="sector" defaultValue={defaults.sector ?? ""} />
          </Field>
          <Field label="Description" error={errors.description} className="md:col-span-2">
            <Textarea name="description" defaultValue={defaults.description ?? ""} rows={2} />
          </Field>
          <Field label="Headquarters" error={errors.headquarters}>
            <Input name="headquarters" defaultValue={defaults.headquarters ?? ""} />
          </Field>
          <Field label="Reporting currency" error={errors.currency}>
            <NativeSelect name="currency" defaultValue={defaults.currency}>
              <option value="GBP">GBP (£)</option>
              <option value="EUR">EUR (€)</option>
              <option value="USD">USD ($)</option>
            </NativeSelect>
          </Field>
          <Field label="Fiscal year starts" error={errors.fiscal_year_start_month}>
            <NativeSelect name="fiscal_year_start_month" defaultValue={String(defaults.fiscal_year_start_month)}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Maximum Three-Year Outcomes" hint="Focus on less — the default is 5." error={errors.max_winning_moves}>
            <Input name="max_winning_moves" type="number" min={1} max={10} defaultValue={defaults.max_winning_moves} />
          </Field>
          <Field label="Target 90-Day Priorities per quarter" hint="About three. A warning shows above this number." error={errors.priority_target}>
            <Input name="priority_target" type="number" min={1} max={10} defaultValue={defaults.priority_target} />
          </Field>
          <Field label="Hard limit on 90-Day Priorities" hint="Stopped priorities don't count." error={errors.max_priorities}>
            <Input name="max_priorities" type="number" min={1} max={12} defaultValue={defaults.max_priorities} />
          </Field>
          <div className="md:col-span-2">
            <SubmitButton pending={pending}>Save settings</SubmitButton>
          </div>
        </div>
      )}
    </InlineForm>
  );
}

function TempPasswordDialog({ password, onClose }: { password: string | null; onClose: () => void }) {
  return (
    <Dialog open={!!password} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Temporary password</DialogTitle>
          <DialogDescription>Share this once, securely. It is not shown again; the person should change it after signing in.</DialogDescription>
        </DialogHeader>
        <code className="rounded-md bg-muted px-3 py-2 text-sm">{password}</code>
        <DialogFooter>
          <Button variant="outline" onClick={() => { navigator.clipboard.writeText(password ?? ""); toast.success("Copied"); }}>
            <Copy /> Copy
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AddUserDialog({ roles, trigger }: { roles: { key: string; name: string; description: string | null }[]; trigger: ReactNode }) {
  const [password, setPassword] = useState<string | null>(null);
  return (
    <>
      <FormDialog
        trigger={trigger}
        title="Add a user"
        description="People sign in with this company's own accounts. If the email matches someone on the accountability chart, the user is linked to them so agent requests reach them."
        action={async (fd) => {
          const r = await addUser(fd);
          const d = r.ok ? (r.data as { tempPassword?: string } | undefined) : undefined;
          if (d?.tempPassword) setPassword(d.tempPassword);
          return r;
        }}
        submitLabel="Add user"
      >
        {(e) => (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Name" error={e.name}>
                <Input name="name" required minLength={2} />
              </Field>
              <Field label="Email" error={e.email}>
                <Input name="email" type="email" required />
              </Field>
            </div>
            <Field label="Role" error={e.role}>
              <NativeSelect name="role" defaultValue="executive">
                {roles.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.name}
                    {r.description ? ` — ${r.description}` : ""}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </>
        )}
      </FormDialog>
      <TempPasswordDialog password={password} onClose={() => setPassword(null)} />
    </>
  );
}

export function UserControls({ userId, role, active, isSelf, roles }: { userId: string; role: string; active: boolean; isSelf: boolean; roles: { key: string; name: string }[] }) {
  const q = useQuickAction();
  if (isSelf) return <span className="text-xs text-muted-foreground">You</span>;
  return (
    <div className="flex items-center gap-2">
      <NativeSelect value={role} disabled={q.pending || !active} aria-label="Role" onChange={(e) => q.run(() => changeUserRole(userId, e.target.value))} className="h-7 w-36 text-xs">
        {roles.map((r) => (
          <option key={r.key} value={r.key}>
            {r.name}
          </option>
        ))}
      </NativeSelect>
      <Button variant="ghost" size="xs" disabled={q.pending} onClick={() => (active ? confirm("Deactivate this user? Their sessions end immediately.") && q.run(() => setUserActive(userId, false)) : q.run(() => setUserActive(userId, true)))}>
        {active ? "Deactivate" : "Reactivate"}
      </Button>
    </div>
  );
}
