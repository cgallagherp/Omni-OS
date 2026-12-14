import type { Metadata } from "next";
import { PageHeader } from "@/components/os/page";
import { DefinitionsList } from "@/components/intelligence/panels";
import { COST_DEFS } from "@/components/intelligence/definitions";
import { ENGINE_DEFS } from "@/components/intelligence/engine-definitions";
import { getCompanyContext } from "@/lib/auth";

export const metadata: Metadata = { title: "Cost definitions" };

export default async function CostDefinitions({ params }: { params: Promise<{ slug: string }> }) {
  const ctx = await getCompanyContext((await params).slug);
  // claims-services companies have no ARR: show the fee-income ratios in place of the ARR ones
  const defs = ctx.company.businessKind === "claims_services"
    ? [...COST_DEFS.filter((d) => d.key !== "arr_per_fte" && d.key !== "opex_to_arr"), ...ENGINE_DEFS.filter((d) => d.key === "income_per_fte" || d.key === "opex_to_income")]
    : COST_DEFS;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Cost Intelligence" title="Metric definitions" description="How each figure in this module is calculated from the governed cost ledger, budgets and departmental headcount (integer pence)." />
      <DefinitionsList defs={defs} />
    </div>
  );
}
