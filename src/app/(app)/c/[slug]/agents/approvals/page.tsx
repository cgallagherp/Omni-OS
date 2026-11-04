import type { Metadata } from "next";
import { getCompanyContext } from "@/lib/auth";
import { decidedRecently, pendingDecisions, people } from "@/lib/app/queries";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/os/page";
import { DecisionCard } from "@/components/agents/decision-card";

export const metadata: Metadata = { title: "Agent approvals" };

export default async function ApprovalsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const [pend, done, crew] = await Promise.all([pendingDecisions(), decidedRecently(40), people()]);
  const names = new Map(crew.map((p) => [p.id, p.name]));
  const canApprove = ctx.viewer.permissions.has("approve_actions");
  const role = ctx.viewer.roleKey;
  const mine = pend.filter((a) => canApprove && a.approver_roles.includes(role));
  const others = pend.filter((a) => !(canApprove && a.approver_roles.includes(role)));
  const card = (a: (typeof pend)[number]) => <DecisionCard key={a.id} a={a} base={base} viewerRole={role} canApprove={canApprove} people={names} />;
  return (
    <div className="space-y-5">
      <Card data-testid="approval-queue">
        <CardHeader>
          <CardTitle>Awaiting your decision</CardTitle>
          <span className="text-xs text-muted-foreground">Each approval authorises one specific payload — never blanket authority</span>
        </CardHeader>
        {mine.length ? <div className="divide-y">{mine.map(card)}</div> : <EmptyState className="m-4" title="Nothing awaiting your decision" description="Proposals outside the agents' delegated authority that your role may decide appear here." />}
      </Card>
      {others.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Awaiting other approvers</CardTitle>
            <span className="text-xs text-muted-foreground">your role cannot decide these categories</span>
          </CardHeader>
          <div className="divide-y">{others.map(card)}</div>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Recent decisions and blocked proposals</CardTitle>
          <span className="text-xs text-muted-foreground">{done.length} recent</span>
        </CardHeader>
        <div className="divide-y">
          {done.map((a) => <DecisionCard key={a.id} a={a} base={base} viewerRole={role} canApprove={false} people={names} compact />)}
          {!done.length && <p className="px-4 py-3 text-sm text-muted-foreground">No decisions yet.</p>}
        </div>
        <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">Agents never send external communications or apply commercial, contractual, financial, strategic or personnel decisions themselves — approved items are handed to the accountable person as an action.</p>
      </Card>
    </div>
  );
}
