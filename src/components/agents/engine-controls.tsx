"use client";
// Client controls for the Agent Control Centre and agent requests (v2 engine).
import { useState } from "react";
import { Check, Pause, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { InlineForm, SubmitButton, useQuickAction } from "@/components/os/forms";
import {
  askToInvestigate, decideAgentAction, dismissInvestigation, replyToAgent, saveAgent, saveRuntime, setAuthorityMode, setRuntimePaused, setSourceMode, setTaskStatus, toggleAgent,
} from "@/lib/actions/agents";
import { cn } from "@/lib/utils";

/** Approve, or reject with a reason, exactly the proposal shown (bound to its payload hash). */
export function DecisionActions({ actionId, payloadHash, canDecide, approvers }: { actionId: string; payloadHash: string; canDecide: boolean; approvers: string }) {
  const q = useQuickAction();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  if (!canDecide) return <p className="text-xs text-muted-foreground">Awaiting a decision by {approvers}.</p>;
  return (
    <div className="space-y-2" data-testid="approval-actions">
      {rejecting ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why not? (the agent is told)" aria-label="Reason for rejecting" className="h-8 flex-1" />
          <Button size="sm" variant="destructive" disabled={q.pending || note.trim().length < 3} onClick={() => q.run(() => decideAgentAction(actionId, "rejected", payloadHash, note))}>
            Reject
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="brand" disabled={q.pending} onClick={() => q.run(() => decideAgentAction(actionId, "approved", payloadHash))}>
            <Check /> Approve this action
          </Button>
          <Button size="sm" variant="ghost" disabled={q.pending} onClick={() => setRejecting(true)}>
            <X /> Reject
          </Button>
        </div>
      )}
    </div>
  );
}

/** The recipient's reply to an agent request. */
export function ReplyForm({ messageId }: { messageId: string }) {
  return (
    <InlineForm action={(fd) => replyToAgent(messageId, fd)} className="space-y-2">
      {({ pending, errors }) => (
        <>
          <Field label="Your reply" error={errors.reply}>
            <Textarea name="reply" rows={2} required maxLength={4000} placeholder="e.g. Done — plan agreed with the customer on Tuesday; or: blocked until legal confirms the notice period" />
          </Field>
          <SubmitButton pending={pending} size="sm" variant="brand">
            Send reply
          </SubmitButton>
        </>
      )}
    </InlineForm>
  );
}

export function TaskStatusButtons({ taskId, status }: { taskId: string; status: string }) {
  const q = useQuickAction();
  if (status !== "open") return null;
  return (
    <div className="flex gap-1.5">
      <Button size="xs" variant="outline" disabled={q.pending} onClick={() => q.run(() => setTaskStatus(taskId, "done"))}>
        <Check /> Done
      </Button>
    </div>
  );
}

export function DismissForm({ investigationId }: { investigationId: string }) {
  return (
    <InlineForm action={(fd) => dismissInvestigation(investigationId, fd)} className="flex flex-col gap-2 sm:flex-row">
      {({ pending }) => (
        <>
          <Input name="reason" required minLength={5} maxLength={1000} placeholder="Why this is not worth pursuing (the Principal learns from it)" aria-label="Reason for dismissing" className="flex-1" />
          <SubmitButton pending={pending} variant="outline">
            Dismiss investigation
          </SubmitButton>
        </>
      )}
    </InlineForm>
  );
}

export function AskInvestigateForm() {
  return (
    <InlineForm action={askToInvestigate} className="space-y-2">
      {({ pending, errors }) => (
        <>
          <Field label="What should the Principal look into?" error={errors.question}>
            <Textarea name="question" required minLength={10} maxLength={1000} rows={3} placeholder="e.g. Check whether housing renewals are showing the same pattern as policing" />
          </Field>
          <SubmitButton pending={pending} size="sm" variant="brand">
            <Play /> Ask to investigate
          </SubmitButton>
          <p className="text-[11px] text-muted-foreground">The Principal triages the question on its next pass and commissions only the specialists it needs.</p>
        </>
      )}
    </InlineForm>
  );
}

export function AgentToggle({ agentKey, enabled, disabled }: { agentKey: string; enabled: boolean; disabled?: boolean }) {
  const q = useQuickAction();
  return (
    <label className="flex items-center gap-2 text-[13px]">
      <input type="checkbox" checked={enabled} disabled={disabled || q.pending} onChange={(e) => q.run(() => toggleAgent(agentKey, e.target.checked))} className="size-4 accent-brand" aria-label="Enabled" />
      {enabled ? "On" : "Off"}
    </label>
  );
}

export function AgentConfigForm({ agentKey, objectives, budgetPence, enabled }: { agentKey: string; objectives: string[]; budgetPence: number; enabled: boolean }) {
  return (
    <InlineForm action={(fd) => saveAgent(agentKey, fd)} resetOnSuccess={false} className="space-y-3">
      {({ pending, errors }) => (
        <>
          <input type="hidden" name="enabled_present" value="1" />
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="enabled" defaultChecked={enabled} className="size-4 accent-brand" /> Enabled
          </label>
          <Field label="Objectives (one per line)" hint="What management wants this agent to achieve. Objectives never widen its authority." error={errors.objectives ?? Object.entries(errors).find(([k]) => k.startsWith("objectives"))?.[1]}>
            <Textarea name="objectives" defaultValue={objectives.join("\n")} rows={Math.max(3, objectives.length + 1)} />
          </Field>
          <Field label="Daily model budget (£)" error={errors.dailyBudgetPence}>
            <Input name="budget" type="number" min={0} step="0.01" defaultValue={(budgetPence / 100).toFixed(2)} className="w-40" />
          </Field>
          <SubmitButton pending={pending} size="sm" variant="brand">
            Save
          </SubmitButton>
        </>
      )}
    </InlineForm>
  );
}

const MODE_LABEL = { off: "Off", approval: "Needs approval", auto: "Automatic" } as const;
const RANK = { off: 0, approval: 1, auto: 2 } as const;

/** One cell of the authority matrix. Options above the category ceiling are never offered (the database refuses them too). */
export function AuthoritySelect({ agent, category, mode, maxMode, inherited, label, disabled }: { agent: string; category: string; mode: string | null; maxMode: string; inherited?: string; label: string; disabled?: boolean }) {
  const q = useQuickAction();
  const options = (["off", "approval", "auto"] as const).filter((m) => RANK[m] <= RANK[maxMode as keyof typeof RANK]);
  return (
    <NativeSelect
      value={mode ?? ""}
      aria-label={label}
      disabled={disabled || q.pending}
      className={cn("h-7 w-[118px] text-xs", !mode && "text-muted-foreground", mode === "auto" && "text-brand-ink", mode === "off" && "text-off-ink")}
      onChange={(e) => e.target.value && q.run(() => setAuthorityMode(agent, category, e.target.value as "off"))}
    >
      {agent !== "*" && <option value="">{inherited ? `Default (${MODE_LABEL[inherited as keyof typeof MODE_LABEL] ?? inherited})` : "Default"}</option>}
      {options.map((m) => (
        <option key={m} value={m}>
          {MODE_LABEL[m]}
        </option>
      ))}
    </NativeSelect>
  );
}

export function RuntimePauseButton({ paused, disabled }: { paused: boolean; disabled?: boolean }) {
  const q = useQuickAction();
  return (
    <Button size="sm" variant={paused ? "brand" : "outline"} disabled={disabled || q.pending} onClick={() => (paused || confirm("Pause all agents? Queued work waits until you resume.")) && q.run(() => setRuntimePaused(!paused))}>
      {paused ? <Play /> : <Pause />} {paused ? "Resume agents" : "Pause all agents"}
    </Button>
  );
}

export function RuntimeForm({ daily, monthly, reasoner }: { daily: number; monthly: number; reasoner: string }) {
  return (
    <InlineForm action={saveRuntime} resetOnSuccess={false} className="grid gap-3 sm:grid-cols-3">
      {({ pending, errors }) => (
        <>
          <Field label="System daily budget (£)" error={errors.dailyBudgetPence}>
            <Input name="daily" type="number" min={0} step="0.01" defaultValue={(daily / 100).toFixed(2)} />
          </Field>
          <Field label="Monthly budget (£)" error={errors.monthlyBudgetPence}>
            <Input name="monthly" type="number" min={0} step="0.01" defaultValue={(monthly / 100).toFixed(2)} />
          </Field>
          <Field label="Reasoner" error={errors.reasoner}>
            <NativeSelect name="reasoner" defaultValue={reasoner === "claude_code" ? "" : reasoner}>
              {reasoner === "claude_code" && <option value="">Claude Code (development)</option>}
              <option value="claude">Claude API</option>
              <option value="rules">Rules (transparent, offline)</option>
            </NativeSelect>
          </Field>
          <div className="sm:col-span-3">
            <SubmitButton pending={pending} size="sm">
              Save runtime settings
            </SubmitButton>
          </div>
        </>
      )}
    </InlineForm>
  );
}

const SOURCE_MODES = [
  ["disabled", "Disabled"],
  ["simulated", "Simulated data"],
  ["read_only", "Read only"],
  ["live_write", "Live write"],
] as const;

export function SourceModeSelect({ sourceKey, mode, canLiveWrite, disabled, label }: { sourceKey: string; mode: string; canLiveWrite: boolean; disabled?: boolean; label: string }) {
  const q = useQuickAction();
  return (
    <NativeSelect
      value={mode}
      aria-label={label}
      disabled={disabled || q.pending}
      className="h-7 w-36 text-xs"
      onChange={(e) => {
        const m = e.target.value as "disabled" | "simulated" | "read_only" | "live_write";
        if (m === "read_only" && !confirm("Approve live read-only access? Connectors will read the real system and replace simulated data for this source. Your approval is recorded. (Credentials and the request flow are in Settings → Data sources.)")) return;
        if (m === "live_write" && !confirm("Grant live write access? Approved actions may then be queued for this system. Your approval is recorded.")) return;
        q.run(() => setSourceMode(sourceKey, m));
      }}
    >
      {SOURCE_MODES.filter(([k]) => k !== "live_write" || canLiveWrite || mode === "live_write").map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </NativeSelect>
  );
}
