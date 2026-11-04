import { describe, expect, it } from "vitest";
import { costMonth, ebitdaMonth, revenueMonth, type FinanceRow } from "../../src/lib/metrics/finance";

const fin: FinanceRow[] = [
  { month: "2026-10-01", line: "recurring_revenue", scenario: "actual", amount_pence: 136_700_000 },
  { month: "2026-10-01", line: "services_revenue", scenario: "actual", amount_pence: 44_600_000 },
  { month: "2026-10-01", line: "recurring_revenue", scenario: "budget", amount_pence: 139_800_000 },
  { month: "2026-10-01", line: "services_revenue", scenario: "budget", amount_pence: 47_000_000 },
];
const ledger = [{ month: "2026-10-01", amount_pence: 100_000_000 }, { month: "2026-10-01", amount_pence: 63_200_000 }];
const budgets = [{ month: "2026-10-01", amount_pence: 159_900_000 }];

describe("finance (P&L)", () => {
  it("sums recognised revenue by scenario", () => {
    expect(revenueMonth(fin, "2026-10-01", "actual")).toBe(181_300_000);
    expect(revenueMonth(fin, "2026-10-01", "budget")).toBe(186_800_000);
  });
  it("EBITDA is revenue less operating costs, actual against ledger and plan against budgets", () => {
    expect(costMonth(ledger, "2026-10-01")).toBe(163_200_000);
    expect(ebitdaMonth(fin, ledger, "2026-10-01", "actual")).toBe(18_100_000);
    expect(ebitdaMonth(fin, budgets, "2026-10-01", "budget")).toBe(26_900_000);
  });
  it("missing data is null, never zero", () => {
    expect(revenueMonth(fin, "2026-11-01", "actual")).toBeNull();
    expect(ebitdaMonth(fin, [], "2026-10-01", "actual")).toBeNull();
    expect(ebitdaMonth([], ledger, "2026-10-01", "actual")).toBeNull();
  });
});
