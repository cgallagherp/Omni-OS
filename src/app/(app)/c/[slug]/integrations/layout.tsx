import { getCompanyContext } from "@/lib/auth";
import { EmptyState, PageHeader } from "@/components/os/page";
import { IntegrationTabs } from "@/components/integration/controls";

export default async function IntegrationsLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  if (ctx.company.role === "observer") {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Integrations" title="M&A integration" />
        <EmptyState title="Restricted" description="Integrations are available to company leadership. Transaction information is not shared more widely." />
      </div>
    );
  }
  return (
    <div className="fade-in">
      <IntegrationTabs base={`/c/${slug}/integrations`} />
      {children}
    </div>
  );
}
