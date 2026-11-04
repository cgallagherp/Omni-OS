import Link from "next/link";
import { formatDateTime } from "@/lib/domain/format";
import { agentName } from "@/lib/format";
import type { InvestigationRow } from "@/lib/app/queries";
import { CardContent } from "@/components/ui/card";
import { InvestigationStatus } from "./agent-ui";

export function InvestigationTable({ rows, base }: { rows: InvestigationRow[]; base: string }) {
  return (
    <CardContent className="overflow-x-auto p-0">
      <table className="w-full min-w-[720px] text-[13px]" data-testid="active-investigations">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b">
            <th className="px-4 py-2 font-medium">Investigation</th>
            <th className="px-2 py-2 font-medium">Specialists</th>
            <th className="px-2 py-2 font-medium">Status</th>
            <th className="px-2 py-2 text-right font-medium">Actions</th>
            <th className="px-4 py-2 text-right font-medium">Next review</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((i) => (
            <tr key={i.id} className="hover:bg-accent/40">
              <td className="max-w-[460px] px-4 py-2">
                <Link href={`${base}/agents/investigations/${i.id}`} className="font-medium hover:underline">
                  {i.title}
                </Link>
                <span className="block truncate text-xs text-muted-foreground">{i.summary ?? i.why}</span>
              </td>
              <td className="px-2 py-2 text-xs">{i.agents.length ? i.agents.map(agentName).join(", ") : "Principal only"}</td>
              <td className="px-2 py-2">
                <InvestigationStatus status={i.status} />
              </td>
              <td className="px-2 py-2 text-right text-xs tabular">
                {i.actions}
                {i.awaiting ? <span className="text-risk-ink"> ({i.awaiting} awaiting)</span> : null}
              </td>
              <td className="px-4 py-2 text-right text-xs text-muted-foreground">{i.next_review_at ? formatDateTime(i.next_review_at) : "—"}</td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={5} className="px-4 py-4 text-sm text-muted-foreground">
                No investigations.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </CardContent>
  );
}

