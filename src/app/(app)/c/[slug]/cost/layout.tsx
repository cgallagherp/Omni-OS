import { Suspense } from "react";
import { loadIntel } from "@/lib/data/intelligence";
import { ModuleTabs } from "@/components/intelligence/tabs";
import { SyntheticBanner } from "@/components/intelligence/status";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/trends", label: "Trends" },
  { href: "/analysis", label: "Budget vs actual" },
  { href: "/suppliers", label: "Suppliers" },
  { href: "/bridges", label: "Cost bridges" },
  { href: "/people", label: "People & productivity" },
  { href: "/quality", label: "Data quality" },
  { href: "/definitions", label: "Definitions" },
];

export default async function CostLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = await loadIntel(slug);
  return (
    <div className="fade-in">
      <Suspense fallback={<div className="mb-4 h-[38px] border-b" />}>
        <ModuleTabs base={`/c/${slug}/cost`} tabs={TABS} label="Cost Intelligence" />
      </Suspense>
      {i.b.synthetic && <SyntheticBanner what="Cost ledger, budget and headcount records" />}
      {children}
    </div>
  );
}
