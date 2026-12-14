"use client";
// Client controls for Settings → Data sources. Credentials go to the server once and are never
// sent back: after saving, the page shows only the service-account email and when it was added.
import { Check, PlugZap, Send, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { InlineForm, SubmitButton, useQuickAction } from "@/components/os/forms";
import {
  approveReadOnlyAccess, cancelReadOnlyRequest, requestReadOnlyAccess, returnSourceToSimulated, saveGa4Settings, testSourceConnection,
} from "@/lib/actions/data-sources";

export function Ga4SettingsForm({ propertyId, hasCredential, disabled }: { propertyId: string | null; hasCredential: boolean; disabled?: boolean }) {
  return (
    <InlineForm action={saveGa4Settings} className="space-y-3" resetOnSuccess>
      {({ pending, errors }) => (
        <>
          <Field label="GA4 property id" hint="The numeric property id (Admin → Property details), not the G- measurement id." error={errors.propertyId}>
            <Input name="propertyId" defaultValue={propertyId ?? ""} placeholder="e.g. 312345678" inputMode="numeric" autoComplete="off" disabled={disabled} className="max-w-xs" />
          </Field>
          <Field label={hasCredential ? "Replace service-account key (JSON)" : "Service-account key (JSON)"} hint="Upload the key file, or paste its contents. It is encrypted before it is stored and is never shown again." error={errors.keyJson}>
            <Input type="file" name="keyFile" accept="application/json,.json" disabled={disabled} className="max-w-md" />
          </Field>
          <Textarea name="keyJson" rows={3} autoComplete="off" spellCheck={false} placeholder='…or paste: { "type": "service_account", … }' aria-label="Paste service-account key JSON" disabled={disabled} className="font-mono text-xs" />
          <SubmitButton pending={pending} size="sm" variant="brand">
            Save
          </SubmitButton>
        </>
      )}
    </InlineForm>
  );
}

export function RequestReadOnlyButton({ sourceKey, disabled }: { sourceKey: string; disabled?: boolean }) {
  const q = useQuickAction();
  return (
    <Button size="sm" variant="outline" disabled={disabled || q.pending} onClick={() => q.run(() => requestReadOnlyAccess(sourceKey))}>
      <Send /> Request live read-only access
    </Button>
  );
}

export function ApproveReadOnlyButtons({ sourceKey, name, canConfirm }: { sourceKey: string; name: string; canConfirm: boolean }) {
  const q = useQuickAction();
  if (!canConfirm) return <p className="text-xs text-muted-foreground">Awaiting confirmation by a person who manages integrations.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        variant="brand"
        disabled={q.pending}
        onClick={() => {
          if (!confirm(`Approve live read-only access to ${name}? The connector will read the real system with read-only permissions and replace simulated data for this source. Your approval is recorded.`)) return;
          q.run(() => approveReadOnlyAccess(sourceKey));
        }}
      >
        <Check /> Confirm live read-only access
      </Button>
      <Button size="sm" variant="ghost" disabled={q.pending} onClick={() => q.run(() => cancelReadOnlyRequest(sourceKey))}>
        <X /> Withdraw request
      </Button>
    </div>
  );
}

export function LiveSourceButtons({ sourceKey, canTest, canManage }: { sourceKey: string; canTest: boolean; canManage: boolean }) {
  const q = useQuickAction();
  if (!canManage) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {canTest && (
        <Button size="sm" variant="outline" disabled={q.pending} onClick={() => q.run(() => testSourceConnection(sourceKey))}>
          <PlugZap /> Test connection
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={q.pending}
        onClick={() => {
          if (!confirm("Withdraw live access and return this source to simulated data? Data already loaded from the live system stays in place.")) return;
          q.run(() => returnSourceToSimulated(sourceKey));
        }}
      >
        <Undo2 /> Return to simulated
      </Button>
    </div>
  );
}
