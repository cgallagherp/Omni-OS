// Company configuration contract. The framework knows nothing about any particular company:
// identity, strategy, KPIs, segments, products, agent objectives, data sources, authority,
// reporting cadence and roles all come from a file like config/infoshare.json, which seeds the
// company's own database at setup. After setup the database is the source of truth and
// management edits it in the app.
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const mode = z.enum(["off", "approval", "auto"]);

export const AGENT_KEYS = ["principal", "ceo", "commercial", "execution", "ma", "integration", "retention", "revenue", "cost", "leadgen", "conversion", "delivery", "outcomes"] as const;
export type AgentKey = (typeof AGENT_KEYS)[number];
export const DOMAINS = ["revenue", "retention", "cost", "people", "execution", "commercial", "ma", "integration", "strategy", "marketing", "sales", "delivery", "clients"] as const;
/** recurring_software: ARR-based (Infoshare+). claims_services: enquiry → case → stage fees (Compass CHC). */
export const BUSINESS_KINDS = ["recurring_software", "claims_services"] as const;
export type BusinessKind = (typeof BUSINESS_KINDS)[number];

const scriptStep = z.object({
  key: z.string(), title: z.string(), guidance: z.string(),
  /** phrases that show the step was covered (rules labeller); a model labeller uses title + guidance */
  cues: z.array(z.string()).min(1),
  required: z.boolean().default(true),
});

/** Claims-services revenue engine: lead channels, paid stages, call scripts. */
export const RevenueEngine = z.object({
  channels: z.array(z.object({ key: z.string(), name: z.string(), ga4Channels: z.array(z.string()).default([]), paid: z.boolean().default(false) })),
  stages: z.array(z.object({
    key: z.string(), name: z.string(), order: z.number().int(), feePence: z.number().int().nonnegative(),
    /** stage that must have been decided (with this outcome) before this one is sold */
    follows: z.object({ stage: z.string(), outcome: z.enum(["eligible", "ineligible", "any"]) }).optional(),
    targetDays: z.number().int().positive().describe("sold → submitted target"),
    description: z.string(),
  })),
  teams: z.array(z.object({ key: z.string(), name: z.string(), stages: z.array(z.string()).default([]) })),
  scripts: z.array(z.object({ key: z.string(), name: z.string(), callType: z.string(), version: z.number().int().default(1), steps: z.array(scriptStep).min(1) })),
  /** objections the client may raise on a call, how to spot them, and how a good response sounds */
  objections: z.array(z.object({ key: z.string(), name: z.string(), cues: z.array(z.string()).min(1), responses: z.array(z.string()).min(1) })).default([]),
  /** days after a call within which signing counts as that call converting */
  conversionWindowDays: z.number().int().positive().default(60),
  ga4: z.object({ propertyId: z.string().nullable(), enquiryEvent: z.string(), callEvent: z.string() }),
});
export type RevenueEngine = z.infer<typeof RevenueEngine>;

const milestone = z.object({
  key: z.string(),
  title: z.string(),
  owner: z.string(),
  due: isoDate,
  status: z.enum(["not_started", "in_progress", "blocked", "done", "cancelled"]).default("not_started"),
  progress: z.number().int().min(0).max(100).default(0),
  blocker: z.string().optional(),
  dependsOn: z.array(z.string()).default([]),
  lastUpdate: isoDate.optional(),
});

const planItem = z.object({
  key: z.string(),
  kind: z.enum(["outcome", "objective", "priority"]),
  parent: z.string().optional(),
  title: z.string(),
  description: z.string().optional(),
  owner: z.string(),
  measure: z.string().optional(),
  kpi: z.string().optional(),
  start: isoDate.optional(),
  due: isoDate.optional(),
  status: z.enum(["not_started", "on_track", "at_risk", "off_track", "done", "stopped"]).default("on_track"),
  milestones: z.array(milestone).default([]),
});

export const CompanyConfig = z.object({
  provenance: z.string().describe("Where this configuration came from and what still needs management confirmation"),
  company: z.object({
    name: z.string(),
    legalName: z.string().optional(),
    sector: z.string(),
    description: z.string(),
    currency: z.string().default("GBP"),
    fiscalYearStartMonth: z.number().int().min(1).max(12).default(1),
    timezone: z.string().default("Europe/London"),
  }),
  branding: z.object({ primary: hex, secondary: hex, accent: hex, logoText: z.string() }),
  northStar: z.object({
    vision: z.string(),
    mission: z.string(),
    values: z.array(z.object({ name: z.string(), description: z.string() })),
    destination: z.string(),
    horizon: z.string(),
    financialObjectives: z.array(z.object({ kpi: z.string(), label: z.string(), target: z.number(), by: isoDate })),
    operatingModel: z.string(),
    strategicPositioning: z.string().optional(),
    marketOpportunity: z.string().optional(),
    strategicValue: z.string().optional(),
    assumptions: z.array(z.string()).default([]),
    targetYear: z.number().int().optional(),
    targetRevenue: z.number().optional(),
    baselineRevenue: z.number().optional(),
  }),
  businessModel: z.object({
    kind: z.enum(BUSINESS_KINDS).default("recurring_software"),
    model: z.string(),
    revenueStreams: z.array(z.string()),
    segments: z.array(z.object({ key: z.string(), name: z.string(), description: z.string().optional() })),
    products: z.array(z.object({ key: z.string(), name: z.string(), family: z.string() })),
  }),
  people: z.array(z.object({
    key: z.string(), name: z.string(), title: z.string(), email: z.string().email(),
    department: z.string(), management: z.boolean().default(false),
    seat: z.string().optional(), responsibilities: z.array(z.string()).default([]), reportsTo: z.string().optional(), avatarColor: z.string().optional(),
  })),
  roles: z.array(z.object({ key: z.string(), name: z.string(), description: z.string(), permissions: z.array(z.string()) })),
  flightPlan: z.array(planItem),
  kpis: z.array(z.object({
    key: z.string(), name: z.string(), domain: z.enum(DOMAINS), unit: z.enum(["gbp", "pct", "count", "ratio", "days"]),
    direction: z.enum(["higher", "lower"]), calc: z.string(), frequency: z.enum(["weekly", "monthly"]).default("monthly"),
    target: z.number().nullable(), tolerancePct: z.number().default(5), owner: z.string(), onScorecard: z.boolean().default(true),
    /** "revenue" / "ebitda": the monthly P&L measure behind the Blueprint's year-to-date tiles. */
    comparable: z.enum(["revenue", "ebitda"]).optional(),
    definition: z.string(),
  })),
  agents: z.array(z.object({
    key: z.enum(AGENT_KEYS),
    enabled: z.boolean().default(true),
    objectives: z.array(z.string()).min(1),
    dataDomains: z.array(z.enum(DOMAINS)),
    model: z.string().optional(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
    dailyBudgetPence: z.number().int().positive().default(2000),
    maxSteps: z.number().int().min(2).max(40).default(12),
  })),
  authority: z.array(z.object({
    agent: z.union([z.literal("*"), z.enum(AGENT_KEYS)]),
    category: z.string(),
    mode,
    limits: z.object({ maxPerDay: z.number().int().positive().optional() }).default({}),
  })),
  dataSources: z.array(z.object({
    key: z.string(), name: z.string(), provider: z.string(), domains: z.array(z.string()),
    mode: z.enum(["disabled", "simulated", "read_only"]).describe("live_write can only be granted by management in the app"),
    config: z.record(z.string(), z.unknown()).default({}),
  })),
  revenueEngine: RevenueEngine.optional(),
  reporting: z.object({
    mondayReport: z.object({ weekday: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23) }),
    monitorIntervalMinutes: z.number().int().min(5).default(60),
  }),
  thresholds: z.object({
    arrMonthlyDeclinePct: z.number().default(1),        // segment/product ARR decline that is material
    arrMinMovementPence: z.number().default(5_000_000),  // £50k
    renewalWindowDays: z.number().default(120),
    renewalRiskScore: z.number().default(60),
    costVariancePct: z.number().default(10),
    costMinVariancePence: z.number().default(2_500_000), // £25k over the window
    milestoneSlipDays: z.number().default(7),
    staleUpdateDays: z.number().default(21),
    pipelineCoverageMin: z.number().default(3),
    maStaleDays: z.number().default(45),
    // claims services
    costPerLeadRisePct: z.number().default(20),       // paid channel cost per enquiry vs prior 3 months
    leadConversionDropPts: z.number().default(3),      // enquiry → signed, percentage points vs prior 3 months
    minSample: z.number().int().default(30),           // smallest group a conversion rate is reported for
    upsellDropPts: z.number().default(5),              // stage 1 → advocacy upsell, points vs prior 3 months
    stageOverdueSharePct: z.number().default(25),      // share of open stages past target days
    complaintsPer100Cases: z.number().default(2),      // per month, per 100 active cases
    scriptStepDriftPts: z.number().default(10),        // fall in a script step's coverage (points) vs its historical level
  }),
  maStrategy: z.object({
    thesis: z.string(),
    criteria: z.object({
      sectors: z.array(z.string()), geographies: z.array(z.string()),
      minRevenuePence: z.number().nullable(), maxRevenuePence: z.number().nullable(), mustHave: z.array(z.string()),
    }),
  }),
  /** demonstration sign-ins created when the simulation is seeded (never in production setup) */
  demo: z.object({ users: z.array(z.object({ email: z.string().email(), role: z.string(), person: z.string().nullable() })) }).optional(),
  runtime: z.object({
    reasoner: z.enum(["rules", "claude", "claude_code"]).default("rules"),
    defaultModel: z.string().default("claude-opus-5-5"),
    dailyBudgetPence: z.number().int().default(10000),
    monthlyBudgetPence: z.number().int().default(200000),
  }),
});
export type CompanyConfig = z.infer<typeof CompanyConfig>;
