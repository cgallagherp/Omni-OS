import { Suspense } from "react";
import { loadEngine } from "@/lib/data/revenue-engine";
import { ModuleTabs } from "@/components/intelligence/tabs";
import { SyntheticBanner } from "@/components/intelligence/status";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/leads", label: "Lead generation" },
  { href: "/calls", label: "Calls & conversion" },
  { href: "/pipeline", label: "Case pipeline" },
  { href: "/fees", label: "Fee income" },
  { href: "/definitions", label: "Definitions" },
];

/** Revenue Engine (claims-services companies). Other business models are redirected to Revenue Intelligence by loadEngine. */
export default async function RevenueEngineLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const e = await loadEngine(slug);
  return (
    <div className="fade-in">
      <Suspense fallback={<div className="mb-4 h-[38px] border-b" />}>
        <ModuleTabs base={e.path} tabs={TABS} label="Revenue Engine" />
      </Suspense>
      {e.synthetic && <SyntheticBanner what="Web analytics, marketing spend, enquiry, call, case and fee records" />}
      {children}
    </div>
  );
}
