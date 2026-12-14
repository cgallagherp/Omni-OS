import { Suspense } from "react";
import { loadRevenueIntel } from "@/lib/data/intelligence";
import { ModuleTabs } from "@/components/intelligence/tabs";
import { SyntheticBanner } from "@/components/intelligence/status";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/bridge", label: "ARR bridge" },
  { href: "/retention", label: "Retention" },
  { href: "/cohorts", label: "Cohorts" },
  { href: "/segments", label: "Segments" },
  { href: "/customers", label: "Customers" },
  { href: "/quality", label: "Data quality" },
  { href: "/definitions", label: "Definitions" },
];

export default async function RevenueLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = await loadRevenueIntel(slug);
  return (
    <div className="fade-in">
      <Suspense fallback={<div className="mb-4 h-[38px] border-b" />}>
        <ModuleTabs base={`/c/${slug}/revenue`} tabs={TABS} label="Revenue Intelligence" />
      </Suspense>
      {i.b.synthetic && <SyntheticBanner what="Customer, ARR, usage and support records" />}
      {children}
    </div>
  );
}
