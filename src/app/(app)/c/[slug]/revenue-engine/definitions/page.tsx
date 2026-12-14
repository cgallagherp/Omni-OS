import type { Metadata } from "next";
import { PageHeader } from "@/components/os/page";
import { DefinitionsList } from "@/components/intelligence/panels";
import { ENGINE_DEFS } from "@/components/intelligence/engine-definitions";

export const metadata: Metadata = { title: "Revenue Engine definitions" };

export default function RevenueEngineDefinitions() {
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Revenue Engine" title="Metric definitions" description="How each figure in this module is calculated. Every number comes from a deterministic function over the governed tables (integer pence, ISO dates); the function is named with each definition. Call patterns are arithmetic over call labels and real outcomes — a model never computes a rate." />
      <DefinitionsList defs={ENGINE_DEFS} />
    </div>
  );
}
