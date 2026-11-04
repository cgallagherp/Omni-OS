import type { Metadata } from "next";
import Link from "next/link";
import { getCompanyContext } from "@/lib/auth";
import { investigations } from "@/lib/app/queries";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InvestigationTable } from "@/components/agents/investigation-table";
import { AskInvestigateForm } from "@/components/agents/engine-controls";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Investigations" };

export default async function InvestigationsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ show?: string }> }) {
  const { slug } = await params;
  const { show } = await searchParams;
  const ctx = await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const filter = show === "all" ? "all" : "open";
  const rows = await investigations(filter);
  return (
    <div className="grid gap-5 [&>*]:min-w-0 xl:grid-cols-[1fr_320px]">
      <Card>
        <CardHeader>
          <CardTitle>{filter === "open" ? "Open investigations" : "All investigations"}</CardTitle>
          <div className="flex gap-1 text-xs">
            {(["open", "all"] as const).map((f) => (
              <Link key={f} href={`${base}/agents/investigations${f === "all" ? "?show=all" : ""}`} className={cn("rounded-md px-2 py-1", filter === f ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
                {f === "open" ? "Open" : "All"}
              </Link>
            ))}
          </div>
        </CardHeader>
        <InvestigationTable rows={rows} base={base} />
      </Card>
      <div className="space-y-5">
        {ctx.viewer.permissions.has("run_investigation") && (
          <Card>
            <CardHeader>
              <CardTitle>Ask the system to investigate</CardTitle>
            </CardHeader>
            <CardContent>
              <AskInvestigateForm />
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle>How cases are opened</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs text-muted-foreground">
            <p>The Principal runs deterministic detectors over governed data on every monitoring pass. Each new observation is triaged: open a case, attach it to an open case with the same root cause, ignore it with a reason, or reopen a resolved case that has worsened.</p>
            <p>Only the specialists a question needs are commissioned. Findings must cite evidence; figures are rendered from the evidence record, never from model text.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
