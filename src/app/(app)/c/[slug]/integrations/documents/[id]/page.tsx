import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { docKind, loadDocument } from "@/lib/data/integration";
import { formatDate } from "@/lib/domain/format";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Synthetic } from "@/components/integration/ui";

export const metadata: Metadata = { title: "Source document" };

/** The passages of a document: citations link here, to the exact passage (#p-<id>). */
export default async function DocumentPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await getCompanyContext(slug);
  const d = await loadDocument(ctx.supabase, id);
  if (!d) notFound();
  const { doc, passages, acquisition } = d;
  return (
    <div className="max-w-4xl space-y-4">
      <Link href={acquisition ? `/c/${slug}/integrations/${acquisition.id}?tab=documents` : `/c/${slug}/integrations/documents`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" /> {acquisition?.name ?? "Documents"}</Link>
      <div>
        <div className="flex items-center gap-2"><Badge variant="outline">{docKind(doc.kind)}</Badge>{doc.synthetic && <Synthetic />}</div>
        <h1 className="mt-1.5 text-xl font-semibold tracking-tight">{doc.title}</h1>
        <p className="text-sm text-muted-foreground">{passages.length} passages · imported {formatDate(doc.imported_at)}{doc.source_key ? ` from ${doc.source_key}` : ""}</p>
      </div>
      <Card className="divide-y">
        {passages.map((p) => (
          <section key={p.id} id={`p-${p.id}`} className="scroll-mt-20 px-4 py-3 target:bg-brand-subtle">
            {p.heading && <p className="mb-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">{p.heading}</p>}
            <p className="text-[13px] leading-relaxed whitespace-pre-line">{p.text}</p>
          </section>
        ))}
        {!passages.length && <p className="px-4 py-3 text-[13px] text-muted-foreground">This document has no passages.</p>}
      </Card>
    </div>
  );
}
