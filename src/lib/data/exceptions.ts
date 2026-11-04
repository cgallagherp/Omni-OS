// Exceptions for Mission Control, from the v2 engine: integration plans needing attention, and
// material revenue/cost/retention/commercial deviations the agents are investigating.
import "server-only";
import { pool, q } from "@/lib/db";

export interface IntegrationException { id: string; name: string; detail: string; health: "off_track" | "at_risk" }
export interface FinancialException { key: string; title: string; href: string; domain: string; status: string }

export async function integrationExceptions(today = new Date().toISOString().slice(0, 10)): Promise<IntegrationException[]> {
  const rows = await q<{ id: string; name: string; overdue: number; unverified: number; drafts: number; approved: number }>(pool("app"), `
    select a.id, a.name,
      (select count(*)::int from integration_items i where i.acquisition_id = a.id and i.status not in ('done','cancelled') and i.due_date < $1) overdue,
      (select count(*)::int from integration_items i where i.acquisition_id = a.id and i.status = 'done' and not i.criteria_verified) unverified,
      (select count(*)::int from integration_playbooks p where p.acquisition_id = a.id and p.status = 'draft') drafts,
      (select count(*)::int from integration_playbooks p where p.acquisition_id = a.id and p.status = 'approved') approved
    from acquisitions a where a.status <> 'integrated' order by a.name`, [today]);
  return rows.flatMap((r) => {
    const parts = [
      !r.approved && r.drafts ? "integration plan awaiting approval" : !r.approved ? "no approved integration plan" : "",
      r.overdue ? `${r.overdue} item${r.overdue === 1 ? "" : "s"} overdue` : "",
      r.unverified ? `${r.unverified} done but not verified` : "",
    ].filter(Boolean);
    if (!parts.length) return [];
    return [{ id: r.id, name: r.name, detail: parts.join(" · "), health: r.overdue >= 2 || !r.approved ? "off_track" : "at_risk" }];
  });
}

export async function financialExceptions(slug: string): Promise<FinancialException[]> {
  const rows = await q<{ id: string; title: string; domain: string; status: string }>(pool("app"),
    `select id, title, domain, status from investigations where domain in ('revenue','cost','retention','commercial') and status not in ('resolved','dismissed') order by severity desc, opened_at`);
  return rows.map((r) => ({ key: r.id, title: r.title, href: `/c/${slug}/agents/investigations/${r.id}`, domain: r.domain, status: r.status }));
}
