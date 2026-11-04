// One proposal in the authorised-action ledger: exactly what will happen (the payload), why,
// who proposed it (delegation chain) and — while it awaits a decision — Approve / Reject.
import Link from "next/link";
import { formatDateTime } from "@/lib/domain/format";
import type { AgentKey } from "@/lib/config/schema";
import type { DecisionRow } from "@/lib/app/queries";
import { AgentIcon } from "./agent-ui";
import { ActionStatus, Chain, ModeLabel, PayloadView, words } from "./engine-ui";
import { DecisionActions } from "./engine-controls";

const ROLE_LABEL: Record<string, string> = { ceo: "the CEO", owner_admin: "an administrator", executive: "an executive", manager: "a manager", viewer: "a viewer" };
export const approverText = (roles: string[]) => roles.map((r) => ROLE_LABEL[r] ?? words(r)).join(" or ");

export function DecisionCard({ a, base, viewerRole, canApprove, people, showInvestigation = true, compact = false }: {
  a: DecisionRow; base: string; viewerRole: string; canApprove: boolean; people?: Map<string, string>; showInvestigation?: boolean; compact?: boolean;
}) {
  const pending = a.status === "awaiting_approval";
  const mayDecide = canApprove && a.approver_roles.includes(viewerRole);
  return (
    <div className="space-y-3 p-4" data-testid="approval-card">
      <div className="flex items-start gap-3">
        <AgentIcon agent={a.agent as AgentKey} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">{a.summary}</p>
            <ActionStatus status={a.status} />
          </div>
          <p className="text-xs text-muted-foreground">
            {a.category_name} (Level {a.level}) · proposed by <Chain chain={a.chain} /> · {formatDateTime(a.created_at)}
            {showInvestigation && a.investigation_id && (
              <>
                {" · "}
                <Link href={`${base}/agents/investigations/${a.investigation_id}`} className="hover:underline">
                  {a.investigation ?? "investigation"}
                </Link>
              </>
            )}
          </p>
          {a.intervention && <p className="text-xs text-muted-foreground">Intervention: {a.intervention}</p>}
        </div>
      </div>
      {!compact && (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Why</p>
              <p className="text-[13px] whitespace-pre-line">{a.rationale}</p>
            </div>
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              Authority applied: <ModeLabel mode={a.mode_applied} />
              {a.evidence_ids.length > 0 && <span>· cites {a.evidence_ids.length} evidence record{a.evidence_ids.length === 1 ? "" : "s"}</span>}
            </p>
          </div>
          <div>
            <p className="mb-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Exactly what will happen</p>
            <PayloadView payload={a.payload} people={people} />
          </div>
        </div>
      )}
      {pending ? (
        <div className="flex flex-col gap-1.5 border-t pt-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">Decided by {approverText(a.approver_roles)}. Approval authorises this payload only; authority is re-checked before it runs.</p>
          <DecisionActions actionId={a.id} payloadHash={a.payload_hash} canDecide={mayDecide} approvers={approverText(a.approver_roles)} />
        </div>
      ) : (
        <p className="border-t pt-2 text-xs text-muted-foreground">
          {a.decided_at ? `${a.status === "rejected" ? "Rejected" : "Approved"} by ${a.decided_by_name ?? "management"}${a.decided_role ? ` (${words(a.decided_role)})` : ""} · ${formatDateTime(a.decided_at)}` : a.status === "blocked" ? "Not permitted under current authority — no one was asked to approve it" : ""}
          {a.decision_note ? ` — “${a.decision_note}”` : ""}
          {a.executed_at ? ` · carried out ${formatDateTime(a.executed_at)}` : ""}
          {a.status === "stale" ? " · not carried out: authority or circumstances changed after it was proposed" : ""}
        </p>
      )}
    </div>
  );
}
