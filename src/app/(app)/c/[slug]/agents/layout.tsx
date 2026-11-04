import { getCompanyContext } from "@/lib/auth";
import { pendingCount } from "@/lib/app/queries";
import { PageHeader } from "@/components/os/page";
import { AgentsTabs } from "@/components/agents/agents-tabs";

export default async function AgentsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const p = ctx.viewer.permissions;
  const pending = await pendingCount();
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Agents"
        title="Agent Control Centre"
        description="The Principal Operating Agent watches the North Star, Flight Plan and governed data, opens investigations, commissions specialists, acts within the authority you delegate and verifies the result. What they found, what they did, what needs your decision, and what happened as a result."
      />
      <AgentsTabs base={`/c/${slug}/agents`} pending={pending} configure={p.has("configure_agents") || p.has("configure_authority") || p.has("manage_integrations")} />
      {children}
    </div>
  );
}
