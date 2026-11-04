import type { Metadata } from "next";
import { PageHeader } from "@/components/os/page";
import { DefinitionsList } from "@/components/intelligence/panels";
import { COST_DEFS } from "@/components/intelligence/definitions";

export const metadata: Metadata = { title: "Cost definitions" };

export default function CostDefinitions() {
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Cost Intelligence" title="Metric definitions" description="How each figure in this module is calculated from the governed cost ledger, budgets and departmental headcount (integer pence)." />
      <DefinitionsList defs={COST_DEFS} />
    </div>
  );
}
