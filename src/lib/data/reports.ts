import "server-only";
import { buildReportFigures, type ReportFigures } from "@/lib/domain/report-figures";
import type { ReportKind } from "@/lib/domain/reporting";
import type { CompanySnapshot } from "./snapshot";

export type { FigureRow, ReportFigures } from "@/lib/domain/report-figures";

/**
 * Figures for a report period, taken from the operating data (the same KPIs and
 * plan as everywhere else). Published reports store these figures as a snapshot.
 */
export function reportFigures(s: CompanySnapshot, kind: ReportKind, periodStart: string): ReportFigures {
  return buildReportFigures(
    {
      currency: s.company.currency,
      metrics: s.metrics.map((v) => ({ ...v, metric: { ...v.metric, tolerance_pct: Number(v.metric.tolerance_pct) } })),
      priorities: s.priorities,
      ownerName: (id) => s.crewById.get(id)?.full_name,
      orgActions: s.orgActions,
      openSeats: s.crew.filter((c) => c.is_open_seat).length,
      escalatedIssues: s.escalatedIssues.map((i) => ({ title: i.title, priority: i.priority })),
    },
    kind,
    periodStart,
  );
}
