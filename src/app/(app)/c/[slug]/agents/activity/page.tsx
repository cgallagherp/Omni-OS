import type { Metadata } from "next";
import { Search } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { eventTypes, recentActivity } from "@/lib/app/queries";
import { AGENT_KEYS } from "@/lib/config/schema";
import { agentName } from "@/lib/format";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import { EventTimeline, words } from "@/components/agents/engine-ui";

export const metadata: Metadata = { title: "Agent activity" };

export default async function ActivityPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; agent?: string; type?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  await getCompanyContext(slug);
  const types = await eventTypes();
  const q = (sp.q ?? "").trim().slice(0, 100);
  const agent = sp.agent && ([...AGENT_KEYS, "management"] as string[]).includes(sp.agent) ? sp.agent : undefined;
  const type = sp.type && types.includes(sp.type) ? sp.type : undefined;
  const events = await recentActivity({ limit: 200, search: q || undefined, agent, type, includeTools: !!q });
  return (
    <div className="space-y-5">
      <form className="flex flex-col gap-2 sm:flex-row" role="search">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
          <Input name="q" defaultValue={q} placeholder="Search findings, actions, replies, approvals, investigations…" aria-label="Search agent activity" className="pl-8" />
        </div>
        <NativeSelect name="agent" defaultValue={agent ?? ""} aria-label="Agent" className="sm:w-48">
          <option value="">All agents</option>
          {AGENT_KEYS.map((k) => (
            <option key={k} value={k}>
              {agentName(k)}
            </option>
          ))}
          <option value="management">Management (people)</option>
        </NativeSelect>
        <NativeSelect name="type" defaultValue={type ?? ""} aria-label="Type" className="sm:w-40">
          <option value="">All types</option>
          {types.map((k) => (
            <option key={k} value={k}>
              {words(k)}
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>
      <Card>
        <CardHeader>
          <CardTitle>Events ledger</CardTitle>
          <span className="text-xs text-muted-foreground">
            {events.length} entries{!q && !type ? " (tool calls hidden)" : ""} · append-only
          </span>
        </CardHeader>
        <EventTimeline events={events} base={`/c/${slug}`} linkInvestigation empty="No matching activity." />
      </Card>
    </div>
  );
}
