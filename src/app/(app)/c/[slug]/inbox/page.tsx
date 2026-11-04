import type { Metadata } from "next";
import Link from "next/link";
import { Inbox, ListChecks } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { messagesFor, tasks } from "@/lib/app/queries";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { agentName } from "@/lib/format";
import type { AgentKey } from "@/lib/config/schema";
import { PageHeader, EmptyState } from "@/components/os/page";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AgentIcon } from "@/components/agents/agent-ui";
import { ReplyForm, TaskStatusButtons } from "@/components/agents/engine-controls";

export const metadata: Metadata = { title: "Requests" };

const KIND_TONE: Record<string, "off" | "risk" | "brand" | "outline"> = { escalation: "off", follow_up: "brand", report: "outline", notification: "outline" };

export default async function InboxPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const [messages, mine] = await Promise.all([
    messagesFor(ctx.viewer.personId, ctx.viewer.roleKey),
    ctx.viewer.personId ? tasks({ personId: ctx.viewer.personId, agentOnly: true }) : Promise.resolve([]),
  ]);
  const canReply = ctx.viewer.permissions.has("update_tasks");
  const open = messages.filter((m) => !m.replied_at && m.kind !== "report" && m.kind !== "notification");
  const reports = messages.filter((m) => m.kind === "report" || m.kind === "notification");
  const answered = messages.filter((m) => m.replied_at);
  const openTasks = mine.filter((t) => t.status === "open");

  return (
    <div className="fade-in max-w-4xl space-y-5">
      <PageHeader
        eyebrow="Mission Control"
        title="Requests from agents"
        description="Follow-ups and escalations addressed to you or your role. Reply here; your reply is recorded on the request and the Principal carries on from it."
      />
      {!messages.length && !openTasks.length && <EmptyState title="Nothing waiting for you" description="When an agent needs an update on one of your commitments, it appears here." />}
      {open.map((m) => (
        <Card key={m.id} className="p-4" data-testid="agent-request">
          <div className="flex items-start gap-3">
            <AgentIcon agent={(m.from_agent ?? "principal") as AgentKey} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold">{m.subject}</p>
                <Badge variant={KIND_TONE[m.kind] ?? "outline"}>{m.kind.replace("_", " ")}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {agentName(m.from_agent)} · {formatDateTime(m.created_at)}
                {!m.to_name && m.to_role ? ` · to ${m.to_role.replace("_", " ")}` : ""}
                {m.investigation_id && (
                  <>
                    {" · "}
                    <Link href={`${base}/agents/investigations/${m.investigation_id}`} className="hover:underline">
                      investigation
                    </Link>
                  </>
                )}
              </p>
              <p className="mt-2 text-[13.5px] whitespace-pre-line">{m.body}</p>
              <div className="mt-3 border-t pt-3">{canReply ? <ReplyForm messageId={m.id} /> : <p className="text-xs text-muted-foreground">Your role cannot reply to agent requests.</p>}</div>
            </div>
          </div>
        </Card>
      ))}
      {openTasks.length > 0 && (
        <Card>
          <div className="flex items-center gap-2 border-b px-4 py-2.5 text-[13px] font-medium">
            <ListChecks className="size-4 text-muted-foreground" /> Your open actions created by agents
          </div>
          <div className="divide-y" data-testid="agent-tasks">
            {openTasks.map((t) => (
              <div key={t.id} className="flex flex-col gap-1 px-4 py-2.5 text-[13px] sm:flex-row sm:items-center sm:gap-3">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{t.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {agentName(t.created_by_agent)} · due {formatDate(t.due_date)}
                    {t.investigation_id && (
                      <>
                        {" · "}
                        <Link href={`${base}/agents/investigations/${t.investigation_id}`} className="hover:underline">
                          why
                        </Link>
                      </>
                    )}
                  </span>
                </span>
                {canReply && <TaskStatusButtons taskId={t.id} status={t.status} />}
              </div>
            ))}
          </div>
        </Card>
      )}
      {reports.length > 0 && (
        <Card>
          <div className="flex items-center gap-2 border-b px-4 py-2.5 text-[13px] font-medium">
            <Inbox className="size-4 text-muted-foreground" /> Reports from agents
          </div>
          <ul className="divide-y">
            {reports.slice(0, 8).map((m) => (
              <li key={m.id} className="px-4 py-3">
                <p className="text-[13px] font-medium">{m.subject}</p>
                <p className="text-xs text-muted-foreground">{agentName(m.from_agent)} · {formatDateTime(m.created_at)}</p>
                <p className="mt-1 text-[13px] whitespace-pre-line text-muted-foreground">{m.body}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {answered.length > 0 && (
        <Card>
          <div className="flex items-center gap-2 border-b px-4 py-2.5 text-[13px] font-medium">
            <Inbox className="size-4 text-muted-foreground" /> Answered
          </div>
          <div className="divide-y">
            {answered.map((m) => (
              <div key={m.id} className="px-4 py-2.5 text-[13px]">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                  <span className="min-w-0 flex-1 truncate">{m.subject}</span>
                  <span className="text-xs text-muted-foreground">{formatDateTime(m.replied_at)}</span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">“{m.reply}”</p>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
