"use client";
import { useActionState } from "react";
import { Loader2 } from "lucide-react";
import { changePassword } from "@/lib/actions/account";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";

export function PasswordForm() {
  const [state, action, pending] = useActionState(changePassword, undefined);
  return (
    <form action={action} className="grid max-w-sm gap-4">
      <Field label="Current password">
        <Input name="current" type="password" autoComplete="current-password" required className="h-9" />
      </Field>
      <Field label="New password (12+ characters)">
        <Input name="next" type="password" autoComplete="new-password" minLength={12} required className="h-9" />
      </Field>
      <Field label="Confirm new password">
        <Input name="confirm" type="password" autoComplete="new-password" minLength={12} required className="h-9" />
      </Field>
      {state?.error && <p className="text-sm text-destructive" role="alert">{state.error}</p>}
      {state?.ok && <p className="text-sm text-on-ink" role="status">Password changed. Other sessions have been signed out.</p>}
      <Button type="submit" disabled={pending} className="w-fit">
        {pending && <Loader2 className="animate-spin" />} Change password
      </Button>
    </form>
  );
}
