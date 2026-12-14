// Monthly P&L from governed finance data (integer pence). Revenue is recognised revenue as the
// finance system reports it (recurring + services); it is never derived from ARR here.
// EBITDA = recognised revenue − operating costs (the cost ledger for actuals, budgets for plan),
// so it ties exactly to Cost Intelligence. Missing data gives null, never zero.

/** revenue line as the finance system reports it (recurring_revenue, services_revenue, stage1_fees …) */
export type FinanceLine = string;
export type Scenario = "actual" | "budget";
export interface FinanceRow { month: string; line: FinanceLine; scenario: Scenario; amount_pence: number }
export interface CostRow { month: string; amount_pence: number }

export function revenueMonth(fin: FinanceRow[], month: string, scenario: Scenario): number | null {
  const rows = fin.filter((r) => r.month === month && r.scenario === scenario);
  return rows.length ? rows.reduce((s, r) => s + r.amount_pence, 0) : null;
}

export function costMonth(costs: CostRow[], month: string): number | null {
  const rows = costs.filter((r) => r.month === month);
  return rows.length ? rows.reduce((s, r) => s + r.amount_pence, 0) : null;
}

/** EBITDA for a month: actual (ledger) or plan (budgets). */
export function ebitdaMonth(fin: FinanceRow[], costs: CostRow[], month: string, scenario: Scenario): number | null {
  const rev = revenueMonth(fin, month, scenario);
  const cost = costMonth(costs, month);
  return rev === null || cost === null ? null : rev - cost;
}
