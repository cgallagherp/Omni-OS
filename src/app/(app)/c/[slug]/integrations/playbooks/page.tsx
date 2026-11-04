import type { Metadata } from "next";
import Link from "next/link";
import { getCompanyContext } from "@/lib/auth";
import { loadIntegrationHome } from "@/lib/data/integration";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { EmptyState, PageHeader } from "@/components/os/page";
import { Card } from "@/components/ui/card";
import { PlaybookStatus } from "@/components/integration/ui";

export const metadata: Metadata = { title: "Integration playbooks" };

export default async function PlaybooksPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const home = await loadIntegrationHome(ctx.supabase);
  const base = `/c/${slug}/integrations`;
  const withPlaybooks = home.rows.filter((r) => home.playbooks.some((p) => p.acquisition_id === r.a.id));
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Integrations"
        title="Integration playbooks"
        description="Each acquisition's playbook is drafted by the M&A Integration Agent from its documents, with a citation for every stated or inferred item. Approved versions are frozen; a new draft supersedes the approved plan only when management approves it."
      />
      {withPlaybooks.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {withPlaybooks.map((r) => {
            const versions = home.playbooks.filter((p) => p.acquisition_id === r.a.id);
            const lead = r.approved ?? versions[0];
            return (
              <Card key={r.a.id} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`${base}/playbooks/${lead.id}`} className="text-[15px] font-semibold hover:underline">{r.a.name}</Link>
                    <p className="mt-0.5 text-[13px] text-muted-foreground">{r.approved ? `v${r.approved.version} approved ${formatDate(r.approved.approved_at)}` : "Not yet approved"}{r.drafts.length ? ` · ${r.drafts.length} draft awaiting approval` : ""}</p>
                  </div>
                  <PlaybookStatus status={r.drafts.length ? "draft" : lead.status} />
                </div>
                <ul className="mt-3 divide-y border-t text-[12.5px]">
                  {versions.map((v) => (
                    <li key={v.id} className="flex items-center justify-between gap-2 py-1.5">
                      <Link href={`${base}/playbooks/${v.id}`} className="hover:underline">Version {v.version}</Link>
                      <span className="text-muted-foreground">{v.generated_by.endsWith(":claude") ? "AI-drafted" : v.generated_by.endsWith(":rules") ? "Rule-based draft" : v.generated_by} · {v.status === "approved" ? `approved ${formatDate(v.approved_at)}` : `${v.status} · ${formatDateTime(v.created_at)}`}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
      ) : (
        <EmptyState title="No playbooks yet" description="The M&A Integration Agent drafts a playbook when an acquisition has documents and no approved plan." />
      )}
    </div>
  );
}
