import type { Metadata } from "next";
import Link from "next/link";
import { FileText } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { docKind, loadDocuments } from "@/lib/data/integration";
import { formatDate } from "@/lib/domain/format";
import { EmptyState, PageHeader } from "@/components/os/page";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Synthetic } from "@/components/integration/ui";

export const metadata: Metadata = { title: "Acquisition documents" };

export default async function DocumentsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const { docs, acquisitions, passageCount } = await loadDocuments(ctx.supabase);
  const base = `/c/${slug}/integrations`;
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Integrations"
        title="Acquisition documents"
        description="Documents imported by the document connector, split into passages. The M&A Integration Agent drafts playbooks from them and must cite the exact passage for every stated or inferred item."
      />
      {docs.length ? (
        <Card>
          <table className="w-full text-[13px]">
            <thead className="border-b bg-muted/30 text-left text-xs text-muted-foreground"><tr>{["Document", "Type", "Acquisition", "Passages", "Imported"].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
            <tbody className="divide-y">
              {docs.map((d) => (
                <tr key={d.id} className="hover:bg-muted/30">
                  <td className="px-4 py-2.5"><Link href={`${base}/documents/${d.id}`} className="inline-flex items-center gap-1.5 font-medium hover:underline"><FileText className="size-3.5 text-muted-foreground" /> {d.title}</Link>{d.synthetic && <Synthetic />}</td>
                  <td className="px-4 py-2.5"><Badge variant="outline">{docKind(d.kind)}</Badge></td>
                  <td className="px-4 py-2.5">{d.acquisition_id ? <Link className="hover:underline" href={`${base}/${d.acquisition_id}?tab=documents`}>{acquisitions.get(d.acquisition_id) ?? "—"}</Link> : <span className="text-muted-foreground">—</span>}</td>
                  <td className="px-4 py-2.5 tabular-nums">{passageCount.get(d.id) ?? 0}</td>
                  <td className="px-4 py-2.5 tabular-nums text-muted-foreground">{formatDate(d.imported_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : (
        <EmptyState title="No documents yet" description="Connect the document source to import acquisition documents." />
      )}
    </div>
  );
}
