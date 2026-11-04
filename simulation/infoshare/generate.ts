// SIMULATED Infoshare+ business data for development, tests and the acceptance scenarios.
// Every customer, supplier, deal, ticket and figure is invented and flagged synthetic. It is
// loaded through the os_sync role exactly as the real connectors (finance, HubSpot, Pendo,
// Microsoft 365) will load governed data, so nothing above the data layer knows it is simulated
// except through the `synthetic` flags shown in the UI.
//
// Embedded scenarios (anchor: last closed month = ANCHOR):
//  1. Revenue deterioration — policing customers cut Policing Information Sharing scope at
//     renewal (Aug–Oct) and one force churns.
//  2. Retention — six customers renewing in the next 120 days show falling active users and
//     rising P1/P2 tickets.
//  3. Execution — in the Flight Plan config: billing migration blocked by migration tooling.
//  4. Cost — hosting runs ~35% over budget from duplicated environments left by acquisitions,
//     plus billing-migration contractors.
//  5. M&A integration — Fernwood Analytics (completed 1 Sep) with SPA summary, diligence report
//     and management integration objectives.
import type pg from "pg";
import { addMonths, monthsBetween } from "../../src/lib/metrics/revenue";

export const ANCHOR = "2026-10-01";
export const HISTORY_START = "2024-10-01";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLACE_A = ["North", "East", "West", "South", "High", "Long", "Broad", "Kings", "Queens", "Mill", "Ash", "Oak", "Elm", "Wych", "Thorn", "Fair", "Green", "Red", "Black", "Wold", "Brook", "Stone", "Marsh", "Fen"];
const PLACE_B = ["moor", "vale", "field", "ford", "bridge", "ley", "wick", "ham", "bury", "stead", "hurst", "combe", "dale", "mere", "wood", "haven", "worth", "cross", "minster", "gate"];
const LA_KIND = ["County Council", "District Council", "Borough Council", "City Council", "Metropolitan Borough Council"];

interface Cust { id: string; name: string; segment: string; region: string; products: Record<string, number>; start: string; renewal: string; owner: string; csm: string; story?: string }

export interface SimulationIds { personId: Map<string, string> }

export function buildCustomers() {
  const r = rng(20261003);
  const names = new Set<string>();
  const place = () => { let n: string; do { n = PLACE_A[Math.floor(r() * PLACE_A.length)] + PLACE_B[Math.floor(r() * PLACE_B.length)]; } while (names.has(n)); names.add(n); return n; };
  const regions = ["North West", "North East", "Yorkshire", "Midlands", "East", "London", "South East", "South West", "Wales", "Scotland"];
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const between = (lo: number, hi: number) => Math.round((lo + r() * (hi - lo)) / 100) * 100 * 100; // pence, rounded to £100
  const custs: Cust[] = [];
  const add = (segment: string, n: number, mk: () => { name: string; products: Record<string, number>; owner: string }) => {
    for (let i = 0; i < n; i++) {
      const base = mk();
      const startMonth = addMonths("2019-01-01", Math.floor(r() * 66));
      const renewMonth = Math.floor(r() * 12) + 1;
      custs.push({
        id: `C${String(custs.length + 1).padStart(4, "0")}`, segment, region: pick(regions), start: startMonth,
        renewal: "", csm: r() < 0.5 ? "csm_1" : "csm_2", ...base,
      });
      custs[custs.length - 1].renewal = `${renewMonth >= 11 ? 2026 : 2027}-${String(renewMonth).padStart(2, "0")}-${String(1 + Math.floor(r() * 27)).padStart(2, "0")}`;
    }
  };
  add("local_authority", 56, () => {
    const p: Record<string, number> = { data_matching: between(25_000, 120_000) };
    if (r() < 0.55) p.asset_management = between(30_000, 160_000);
    if (r() < 0.45) p.benchmarking = between(12_000, 60_000);
    return { name: `${place()} ${pick(LA_KIND)}`, products: p, owner: "am_public" };
  });
  add("policing", 18, () => {
    const p: Record<string, number> = { policing_share: between(90_000, 260_000) };
    if (r() < 0.5) p.data_matching = between(30_000, 90_000);
    return { name: `${place()} ${r() < 0.5 ? "Police" : "Constabulary"}`, products: p, owner: "am_police" };
  });
  add("social_housing", 26, () => {
    const p: Record<string, number> = { housing: between(40_000, 180_000) };
    if (r() < 0.4) p.asset_management = between(20_000, 90_000);
    return { name: `${place()} ${pick(["Homes", "Housing Group", "Housing Association", "Living"])}`, products: p, owner: "am_housing" };
  });
  add("central_other", 10, () => ({
    name: `${place()} ${pick(["Fire and Rescue Service", "Combined Authority", "Public Health Partnership", "Regional Agency"])}`,
    products: { benchmarking: between(30_000, 120_000), ...(r() < 0.4 ? { data_matching: between(20_000, 60_000) } : {}) },
    owner: "am_public",
  }));
  // Fernwood Analytics customers (acquired 2026-09-01)
  for (let i = 0; i < 14; i++) {
    custs.push({ id: `F${String(i + 1).padStart(4, "0")}`, segment: i < 9 ? "local_authority" : "central_other", region: pick(regions),
      name: `${place()} ${i < 9 ? pick(LA_KIND) : "Combined Authority"}`, products: { analytics: between(20_000, 75_000) },
      start: "2026-09-01", renewal: `2027-${String(1 + (i % 12)).padStart(2, "0")}-15`, owner: i < 9 ? "am_public" : "am_public", csm: "csm_2" });
  }
  // scenario 2 — six at-risk renewals (fixed, so tests can name them)
  const atRisk = [["local_authority", "2026-12-14"], ["local_authority", "2027-01-20"], ["social_housing", "2026-11-28"], ["local_authority", "2027-02-10"], ["social_housing", "2027-01-08"], ["central_other", "2027-02-25"]] as const;
  let k = 0;
  for (const c of custs) {
    if (k >= atRisk.length) break;
    if (c.segment === atRisk[k][0] && !c.id.startsWith("F") && Object.values(c.products).reduce((s, v) => s + v, 0) >= 8_000_000) {
      c.renewal = atRisk[k][1]; c.story = "retention_risk"; k++;
    }
  }
  // scenario 1 — policing contraction at renewal (Aug–Oct) and one churn in October
  const police = custs.filter((c) => c.segment === "policing").sort((a, b) => b.products.policing_share - a.products.policing_share);
  police.slice(0, 5).forEach((c, i) => { c.story = i === 4 ? "police_churn" : "police_contraction"; c.renewal = `2027-${["08", "09", "10", "09", "10"][i]}-0${i + 1}`; });
  // keep the story renewals in the past year (they renewed with reduced scope)
  return custs;
}

/** Monthly ARR rows from HISTORY_START to `through`. */
export function buildArr(custs: Cust[], through: string) {
  const r = rng(7777);
  const rows: { month: string; customer_id: string; product_key: string; arr_pence: number; change_reason: string | null }[] = [];
  const months = monthsBetween(HISTORY_START, through);
  for (const c of custs) {
    const cr = rng(parseInt(c.id.slice(1), 10) * 97 + (c.id.startsWith("F") ? 13 : 0));
    // a few organic churns and new logos across history, deterministic per customer
    const organicChurn = !c.story && !c.id.startsWith("F") && cr() < 0.05 ? addMonths(HISTORY_START, 3 + Math.floor(cr() * 18)) : null;
    const startAt = c.id.startsWith("F") ? "2026-09-01" : c.start > HISTORY_START ? c.start : HISTORY_START;
    const uplift = new Map<string, string>();
    for (const p of Object.keys(c.products)) if (cr() < 0.35) uplift.set(p, addMonths(HISTORY_START, 2 + Math.floor(cr() * 20)));
    for (const m of months) {
      if (m < startAt) continue;
      if (organicChurn && m >= organicChurn) continue;
      if (c.story === "police_churn" && m >= "2026-10-01") continue;
      for (const [p, base] of Object.entries(c.products)) {
        let v = base;
        // annual price uplift each April (CPI-linked contracts)
        const aprils = months.filter((x) => x <= m && x.endsWith("-04-01")).length;
        v = Math.round(v * Math.pow(1.04, aprils));
        if (uplift.has(p) && m >= uplift.get(p)!) v = Math.round(v * 1.18); // organic expansion
        if (c.story === "police_contraction" && p === "policing_share") {
          const cut = { "2026-08-01": 0.62, "2026-09-01": 0.6, "2026-10-01": 0.55 } as Record<string, number>;
          const order = ["2026-08-01", "2026-09-01", "2026-10-01"];
          const idx = police_cut_index(c.id);
          if (m >= order[idx]) v = Math.round(v * cut[order[idx]]);
        }
        if (c.story === "police_churn" && p === "policing_share" && m >= "2026-08-01") v = Math.round(v * 0.8);
        v = Math.round(v / 100) * 100;
        rows.push({ month: m, customer_id: c.id, product_key: p, arr_pence: v, change_reason: c.id.startsWith("F") && m === "2026-09-01" ? "acquisition" : null });
      }
    }
  }
  void r;
  return rows;
}
const policeOrder = new Map<string, number>();
function police_cut_index(id: string) {
  if (!policeOrder.has(id)) policeOrder.set(id, policeOrder.size % 3);
  return policeOrder.get(id)!;
}

export function buildUsageAndTickets(custs: Cust[], through: string) {
  const usage: { month: string; customer_id: string; product_key: string; licensed_users: number; active_users: number; sessions: number }[] = [];
  const tickets: { id: string; customer_id: string; product_key: string; opened_at: string; closed_at: string | null; priority: string; category: string; csat: number | null; escalated: boolean }[] = [];
  const months = monthsBetween(addMonths(through, -11), through);
  let tid = 1;
  for (const c of custs) {
    const r = rng(parseInt(c.id.slice(1), 10) * 31 + 5);
    for (const [p, arr] of Object.entries(c.products)) {
      const licensed = Math.max(10, Math.round(arr / 100 / 900));
      let rate = 0.6 + r() * 0.25;
      for (const m of months) {
        if (c.id.startsWith("F") && m < "2026-09-01") continue;
        let active = Math.round(licensed * rate * (0.95 + r() * 0.1));
        if (c.story === "retention_risk") {
          const drop = { "2026-08-01": 0.82, "2026-09-01": 0.65, "2026-10-01": 0.5, "2026-11-01": 0.48, "2026-12-01": 0.47 }[m] ?? 1;
          active = Math.round(active * drop);
        }
        usage.push({ month: m, customer_id: c.id, product_key: p, licensed_users: licensed, active_users: active, sessions: active * (12 + Math.floor(r() * 10)) });
        rate = Math.min(0.9, Math.max(0.45, rate + (r() - 0.5) * 0.04));
      }
    }
    // tickets: baseline low-severity noise; at-risk customers get P1/P2 spikes Aug–Oct
    for (const m of months) {
      const n = r() < 0.5 ? 1 : r() < 0.2 ? 2 : 0;
      for (let i = 0; i < n; i++) {
        const day = 1 + Math.floor(r() * 27);
        const opened = `${m.slice(0, 8)}${String(day).padStart(2, "0")}T10:00:00Z`;
        tickets.push({ id: `T${tid++}`, customer_id: c.id, product_key: Object.keys(c.products)[0], opened_at: opened,
          closed_at: `${m.slice(0, 8)}${String(Math.min(28, day + 1 + Math.floor(r() * 3))).padStart(2, "0")}T16:00:00Z`,
          priority: r() < 0.05 ? "p2" : r() < 0.5 ? "p3" : "p4", category: "how_to", csat: 4 + Math.round(r()), escalated: false });
      }
      if (c.story === "retention_risk" && m >= "2026-08-01" && m <= "2026-10-01") {
        const spikes = m === "2026-08-01" ? 1 : m === "2026-09-01" ? 2 : 3;
        for (let i = 0; i < spikes; i++) {
          const day = 3 + i * 7;
          tickets.push({ id: `T${tid++}`, customer_id: c.id, product_key: Object.keys(c.products)[0],
            opened_at: `${m.slice(0, 8)}${String(day).padStart(2, "0")}T09:00:00Z`,
            closed_at: i === spikes - 1 && m === "2026-10-01" ? null : `${m.slice(0, 8)}${String(day + 4).padStart(2, "0")}T17:00:00Z`,
            priority: i % 2 === 0 ? "p1" : "p2", category: i % 2 === 0 ? "data_sync_failure" : "performance", csat: i === 0 ? 2 : null, escalated: m === "2026-10-01" && i === 0 });
        }
      }
    }
  }
  return { usage, tickets };
}

const COST_CENTRES: Record<string, Record<string, number>> = {
  // monthly budget in £ by cost centre × category (non-people)
  Engineering: { hosting: 88_000, software: 21_000, contractors: 30_000, travel: 2_000 },
  "Customer Success": { software: 6_000, travel: 3_000 },
  Sales: { software: 9_000, travel: 9_000, marketing: 22_000 },
  Finance: { software: 7_000, contractors: 8_000, professional_fees: 14_000 },
  Operations: { premises: 38_000, software: 5_000 },
};
const DEPTS: Record<string, { fte: number; cost: number }> = {
  Engineering: { fte: 92, cost: 6_150 }, "Customer Success": { fte: 31, cost: 4_300 }, Sales: { fte: 27, cost: 5_600 },
  Finance: { fte: 16, cost: 5_200 }, Operations: { fte: 22, cost: 4_100 }, Leadership: { fte: 8, cost: 14_500 }, Support: { fte: 34, cost: 3_500 },
};

export function buildCosts(through: string) {
  const ledger: { month: string; cost_centre: string; category: string; supplier: string | null; amount_pence: number; description: string | null }[] = [];
  const budgets: { month: string; cost_centre: string; category: string; amount_pence: number }[] = [];
  const headcount: { month: string; department: string; fte: number; employment_cost_pence: number; open_roles: number }[] = [];
  const r = rng(424242);
  const suppliers: Record<string, string> = { hosting: "Northcloud Hosting", software: "Various SaaS", contractors: "Brightpath Contracting", travel: "Travel", marketing: "Fieldline Events", premises: "Landmark Estates", professional_fees: "Hollis & Grant LLP" };
  for (const m of monthsBetween("2025-10-01", through)) {
    for (const [cc, cats] of Object.entries(COST_CENTRES)) {
      for (const [cat, pounds] of Object.entries(cats)) {
        budgets.push({ month: m, cost_centre: cc, category: cat, amount_pence: pounds * 100 });
        const noise = 0.96 + r() * 0.07;
        ledger.push({ month: m, cost_centre: cc, category: cat, supplier: suppliers[cat], amount_pence: Math.round(pounds * noise) * 100, description: `${cat} — ${cc}` });
      }
    }
    // scenario 4: duplicated environments after acquisitions (from Aug)
    if (m >= "2026-08-01" && m <= through) {
      const dup: [string, string, number][] = [
        ["Northcloud Hosting", "env: fernwood-prod (duplicate of shared analytics cluster)", m >= "2026-09-01" ? 14_500 : 0],
        ["Northcloud Hosting", "env: legacy-asset-staging (retired product line, not decommissioned)", 9_800],
        ["Stratus Legacy Hosting", "env: acquired-housing-dr (second DR site)", 6_200],
      ];
      for (const [sup, desc, pounds] of dup) if (pounds) ledger.push({ month: m, cost_centre: "Engineering", category: "hosting", supplier: sup, amount_pence: pounds * 100, description: desc });
    }
    // billing migration contractors (execution story)
    if (m >= "2026-09-01") ledger.push({ month: m, cost_centre: "Finance", category: "contractors", supplier: "Ledgerline Consulting", amount_pence: 16_500 * 100, description: "billing migration contractors (extension)" });
    for (const [d, s] of Object.entries(DEPTS)) {
      const growth = 1 + monthsBetween("2025-10-01", m).length * 0.004;
      const fte = Math.round(s.fte * growth * 10) / 10;
      headcount.push({ month: m, department: d, fte, employment_cost_pence: Math.round(fte * s.cost) * 100, open_roles: d === "Engineering" ? 4 : 1 });
      budgets.push({ month: m, cost_centre: d, category: "people", amount_pence: Math.round(s.fte * growth * s.cost * 1.01) * 100 });
      ledger.push({ month: m, cost_centre: d, category: "people", supplier: null, amount_pence: Math.round(fte * s.cost) * 100, description: "employment costs (aggregate)" });
    }
  }
  return { ledger, budgets, headcount };
}

// Simulated finance system: recognised revenue by month. Recurring revenue is recognised from
// billing (ARR ÷ 12 for the month); services (implementation, data-matching projects, consultancy)
// are lumpy with a March public-sector year-end peak. Each fiscal year's budget (April start) is
// based on ARR in its first month (so it includes acquisitions completed by then) with planned
// growth of 0.55% a month. All values are synthetic.
const SERVICES_SEASON: Record<string, number> = { "03": 1.25, "06": 1.08, "08": 0.86, "09": 1.05, "12": 0.9 };
export function buildFinance(arr: { month: string; arr_pence: number }[], through: string, budgetThrough = through) {
  const arrOf = new Map<string, number>();
  for (const r of arr) arrOf.set(r.month, (arrOf.get(r.month) ?? 0) + r.arr_pence);
  const rows: { month: string; line: "recurring_revenue" | "services_revenue"; scenario: "actual" | "budget"; amount_pence: number }[] = [];
  const r = rng(7171);
  for (const m of monthsBetween("2025-10-01", budgetThrough)) {
    const season = SERVICES_SEASON[m.slice(5, 7)] ?? 1;
    const fyStartYear = Number(m.slice(5, 7)) >= 4 ? Number(m.slice(0, 4)) : Number(m.slice(0, 4)) - 1;
    const baseArr = arrOf.get(`${fyStartYear}-04-01`) ?? 0;
    const monthsIn = monthsBetween(`${fyStartYear}-04-01`, m).length - 1;
    rows.push({ month: m, line: "recurring_revenue", scenario: "budget", amount_pence: Math.round((baseArr * (1 + 0.0055 * monthsIn)) / 12 / 100) * 100 });
    rows.push({ month: m, line: "services_revenue", scenario: "budget", amount_pence: Math.round(470_000 * season) * 100 });
    if (m > through) continue;
    const a = arrOf.get(m);
    if (a !== undefined) rows.push({ month: m, line: "recurring_revenue", scenario: "actual", amount_pence: Math.round(a / 12 / 100) * 100 });
    rows.push({ month: m, line: "services_revenue", scenario: "actual", amount_pence: Math.round(455_000 * season * (0.92 + r() * 0.14)) * 100 });
  }
  return rows;
}

export function buildDeals(custs: Cust[], today: string) {
  const r = rng(9090);
  const deals: { id: string; customer_id: string | null; name: string; kind: string; stage: string; amount_pence: number; close_date: string; owner: string; last_activity_at: string; created_at: string; closed: boolean; won: boolean | null }[] = [];
  const add = (d: Omit<(typeof deals)[number], "id">) => deals.push({ id: `D${deals.length + 1}`, ...d });
  const t = new Date(today).getTime();
  const day = (n: number) => new Date(t + n * 86_400_000).toISOString().slice(0, 10);
  // cross-sell / new business pipeline (thin — scenario for the Commercial Agent)
  const la = custs.filter((c) => c.segment === "local_authority" && !c.products.asset_management && !c.story).slice(0, 7);
  la.forEach((c, i) => add({ customer_id: c.id, name: `${c.name} — Asset Management`, kind: "cross_sell", stage: ["qualified", "proposal", "negotiation"][i % 3],
    amount_pence: (45_000 + Math.round(r() * 40_000)) * 100, close_date: day(20 + i * 9), owner: "am_public",
    last_activity_at: day(i < 3 ? -(30 + i * 6) : -(2 + i)) + "T10:00:00Z", created_at: day(-90) + "T09:00:00Z", closed: false, won: null }));
  for (let i = 0; i < 4; i++) add({ customer_id: null, name: `New logo ${i + 1} — Data Quality & Matching`, kind: "new", stage: "qualified", amount_pence: (35_000 + Math.round(r() * 30_000)) * 100,
    close_date: day(35 + i * 12), owner: i % 2 ? "am_housing" : "am_public", last_activity_at: day(-(4 + i * 3)) + "T10:00:00Z", created_at: day(-60) + "T09:00:00Z", closed: false, won: null });
  // renewals for upcoming renewal dates
  for (const c of custs.filter((x) => x.renewal >= today && x.renewal <= day(150))) {
    const total = Object.values(c.products).reduce((s, v) => s + v, 0);
    add({ customer_id: c.id, name: `${c.name} — renewal`, kind: "renewal", stage: c.story === "retention_risk" ? "at_risk" : "in_progress", amount_pence: total,
      close_date: c.renewal, owner: c.owner, last_activity_at: day(c.story === "retention_risk" ? -38 : -6) + "T10:00:00Z", created_at: day(-120) + "T09:00:00Z", closed: false, won: null });
  }
  return deals;
}

export const FERNWOOD_DOCS = [
  {
    title: "Fernwood Analytics — SPA key terms summary (SIMULATED)", kind: "spa",
    passages: [
      ["Completion", "Completion of the acquisition of Fernwood Analytics Ltd by Infoshare+ took place on 1 September 2026."],
      ["Transitional services", "The seller will provide finance, payroll and hosting services under a Transitional Services Agreement until 30 November 2026. The TSA can be extended once by one month at a cost of £18,000."],
      ["Customer contracts", "Four customer contracts require the customer's written consent to assignment. Consent must be obtained within 120 days of completion."],
      ["Earn-out", "An earn-out is payable on Fernwood ARR at 31 August 2027. Any change to Fernwood pricing requires the agreement of the sellers' representative."],
    ],
  },
  {
    title: "Fernwood Analytics — commercial and technical due diligence report (SIMULATED)", kind: "diligence",
    passages: [
      ["Hosting", "Fernwood's production platform runs on a separate cloud tenancy. Migration onto the Infoshare+ shared analytics cluster is feasible within four months and would remove an estimated £120,000 of annual hosting cost."],
      ["Data", "Customer data is held in a legacy schema. A data migration and reconciliation exercise is required before billing can be moved onto the unified platform."],
      ["Customers", "Fernwood serves 14 public-sector customers. Nine are local authorities that already buy Data Quality & Matching or Asset Management from Infoshare+, creating a cross-sell opportunity estimated at £250,000 ARR."],
      ["People", "Fernwood employs 11 staff whose terms differ from Infoshare+ terms. Harmonisation must follow consultation and is a management decision."],
      ["Security", "Fernwood holds Cyber Essentials but not ISO 27001. Bringing Fernwood within the Infoshare+ ISMS scope is required before customer re-procurement in 2027."],
    ],
  },
  {
    title: "Fernwood integration objectives — management (SIMULATED)", kind: "integration_objectives",
    passages: [
      ["Objective 1", "Exit the finance and payroll TSA by 30 November 2026 by moving Fernwood onto Infoshare+ finance and payroll. Owner: Group Financial Controller."],
      ["Objective 2", "Migrate Fernwood hosting to the shared analytics cluster by 31 January 2027 and decommission the separate tenancy. Owner: Head of Platform Engineering."],
      ["Objective 3", "Obtain consent to assignment for the four customer contracts by 29 December 2026. Owner: Integration Director."],
      ["Objective 4", "Launch a joint offer to the nine overlapping local authorities by 15 January 2027. Owner: Account Director, Local Government."],
      ["Objective 5", "Extend ISMS scope to Fernwood by 31 March 2027. Owner: Chief Technology Officer."],
      ["Synergies", "Target synergies: hosting £120,000 a year; back office £90,000 a year; cross-sell £250,000 ARR. Synergies count only when verified by Finance."],
    ],
  },
];

export async function loadSimulation(db: pg.ClientBase, personId: Map<string, string>, opts: { through?: string; today?: string } = {}) {
  const through = opts.through ?? ANCHOR;
  const today = opts.today ?? "2026-11-03";
  const pid = (k: string) => personId.get(k) ?? null;
  const custs = buildCustomers();
  const sync = await db.query("insert into sync_runs(source_key, status, synthetic) values ('finance','running',true) returning id");
  const products = [["data_matching", "Data Quality & Matching", "Data"], ["asset_management", "Asset Management", "Systems of record"], ["benchmarking", "Benchmarking & Statistics", "Data"], ["housing", "Housing Management", "Systems of record"], ["policing_share", "Policing Information Sharing", "End-point"], ["analytics", "Analytics (acquired)", "Data"]];
  for (const [k, n, f] of products) await db.query("insert into products(key,name,family) values ($1,$2,$3) on conflict (key) do nothing", [k, n, f]);
  for (const c of custs) {
    await db.query(
      `insert into customers(id,name,segment,region,account_owner_id,csm_id,renewal_date,contract_start,synthetic) values ($1,$2,$3,$4,$5,$6,$7,$8,true)
       on conflict (id) do update set renewal_date = excluded.renewal_date`,
      [c.id, c.name, c.segment, c.region, pid(c.owner), pid(c.csm), c.renewal, c.start]);
  }
  const arr = buildArr(custs, through);
  await bulk(db, "arr_monthly", ["month", "customer_id", "product_key", "arr_pence", "change_reason"], arr.map((r) => [r.month, r.customer_id, r.product_key, r.arr_pence, r.change_reason]));
  const { usage, tickets } = buildUsageAndTickets(custs, through);
  await bulk(db, "usage_monthly", ["month", "customer_id", "product_key", "licensed_users", "active_users", "sessions"], usage.map((u) => [u.month, u.customer_id, u.product_key, u.licensed_users, u.active_users, u.sessions]));
  await bulk(db, "support_tickets", ["id", "customer_id", "product_key", "opened_at", "closed_at", "priority", "category", "csat", "escalated"], tickets.map((t) => [t.id, t.customer_id, t.product_key, t.opened_at, t.closed_at, t.priority, t.category, t.csat, t.escalated]));
  const { ledger, budgets, headcount } = buildCosts(through);
  await bulk(db, "cost_ledger", ["month", "cost_centre", "category", "supplier", "amount_pence", "description"], ledger.map((l) => [l.month, l.cost_centre, l.category, l.supplier, l.amount_pence, l.description]));
  await bulk(db, "budgets", ["month", "cost_centre", "category", "amount_pence"], budgets.map((b) => [b.month, b.cost_centre, b.category, b.amount_pence]));
  // budgets for the next quarter too (so future months can be compared)
  const future = buildCosts(addMonths(through, 3)).budgets.filter((b) => b.month > through);
  await bulk(db, "budgets", ["month", "cost_centre", "category", "amount_pence"], future.map((b) => [b.month, b.cost_centre, b.category, b.amount_pence]));
  await bulk(db, "headcount_monthly", ["month", "department", "fte", "employment_cost_pence", "open_roles"], headcount.map((h) => [h.month, h.department, h.fte, h.employment_cost_pence, h.open_roles]));
  const finance = buildFinance(arr, through, addMonths(through, 3));
  await bulk(db, "finance_monthly", ["month", "line", "scenario", "amount_pence"], finance.map((f) => [f.month, f.line, f.scenario, f.amount_pence]));
  const deals = buildDeals(custs, today);
  await bulk(db, "deals", ["id", "customer_id", "name", "kind", "stage", "amount_pence", "close_date", "owner_id", "last_activity_at", "created_at", "closed", "won"],
    deals.map((d) => [d.id, d.customer_id, d.name, d.kind, d.stage, d.amount_pence, d.close_date, pid(d.owner), d.last_activity_at, d.created_at, d.closed, d.won]));
  await db.query("update sync_runs set status='done', finished_at=now(), rows_loaded=$2 where id=$1", [sync.rows[0].id, arr.length + usage.length + tickets.length + ledger.length + finance.length]);
  for (const s of ["finance", "hubspot_crm", "hubspot_service", "pendo", "warehouse"]) await db.query("update data_sources set last_sync_at = now(), status = 'simulated' where key = $1", [s]);
  return { customers: custs };
}

/** Management-side records for the simulation (owner role): acquisition, documents, M&A pipeline. */
export async function loadSimulationRecords(db: pg.ClientBase, personId: Map<string, string>) {
  const pid = (k: string) => personId.get(k) ?? null;
  const acq = await db.query(
    `insert into acquisitions(name, completion_date, status, deal_lead_id, integration_lead_id, objectives) values ($1,$2,'integrating',$3,$4,$5) returning id`,
    ["Fernwood Analytics Ltd (SIMULATED)", "2026-09-01", pid("ma_head"), pid("integration_lead"), JSON.stringify(["Exit TSA by 30 Nov 2026", "Hosting migration by 31 Jan 2027", "Cross-sell to overlapping councils"])]);
  const acqId = acq.rows[0].id;
  for (const d of FERNWOOD_DOCS) {
    const doc = await db.query(`insert into documents(source_key, title, kind, acquisition_id, content, synthetic) values ('m365',$1,$2,$3,$4,true) returning id`,
      [d.title, d.kind, acqId, d.passages.map(([h, t]) => `${h}\n${t}`).join("\n\n")]);
    for (const [i, [h, t]] of d.passages.entries()) await db.query(`insert into document_passages(document_id, seq, heading, text) values ($1,$2,$3,$4)`, [doc.rows[0].id, i + 1, h, t]);
  }
  await db.query(`insert into synergies(acquisition_id, title, kind, target_pence, due_date) values
    ($1,'Hosting consolidation','cost',12000000,'2027-03-31'), ($1,'Back-office consolidation','cost',9000000,'2027-03-31'), ($1,'Cross-sell to overlapping councils','revenue',25000000,'2027-08-31')`, [acqId]);
  const targets: [string, string, string, number | null, string, number][] = [
    ["Harbourline Housing Systems (SIMULATED)", "social housing software", "researching", 420_000_00, "Companies House + management meeting notes", 20],
    ["Civica-like Licensing Co (SIMULATED)", "local government software", "approach_planned", null, "Conference introduction", 64],
    ["Beaconfield Data (SIMULATED)", "public-sector data", "in_discussion", 610_000_00, "Inbound adviser", 12],
    ["Kestrelgate Policing Tools (SIMULATED)", "policing software", "identified", null, "Companies House search", 75],
    ["Meridian Parking Systems (SIMULATED)", "parking enforcement software (EU)", "researching", 900_000_00, "Adviser list", 90],
  ];
  for (const [n, s, st, rev, src, ageDays] of targets) {
    await db.query(`insert into ma_targets(name, sector, stage, revenue_pence, source, owner_id, last_activity_at) values ($1,$2,$3,$4,$5,$6, now() - ($7 || ' days')::interval)`,
      [n, s, st, rev, src, pid("ma_head"), ageDays]);
  }
  return { acquisitionId: acqId };
}

async function bulk(db: pg.ClientBase, table: string, cols: string[], rows: unknown[][]) {
  const size = 500;
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`).join(",");
    await db.query(`insert into ${table}(${cols.join(",")}) values ${values} on conflict do nothing`, params);
  }
}
