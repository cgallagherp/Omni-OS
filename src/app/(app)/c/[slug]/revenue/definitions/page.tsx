import type { Metadata } from "next";
import { PageHeader } from "@/components/os/page";
import { DefinitionsList } from "@/components/intelligence/panels";
import { REVENUE_DEFS } from "@/components/intelligence/definitions";

export const metadata: Metadata = { title: "Revenue definitions" };

export default function RevenueDefinitions() {
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Revenue Intelligence" title="Metric definitions" description="How each figure in this module is calculated. Every number comes from a deterministic function over the governed tables (integer pence); the function is named with each definition." />
      <DefinitionsList defs={REVENUE_DEFS} />
    </div>
  );
}
