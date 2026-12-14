// Framework definitions of the agents. What each agent is *for* and which tools it may use is
// part of the framework; what it should achieve (objectives), whether it is on, its data
// domains, budget and authority are company configuration managed in the app.
import type { AgentKey } from "../config/schema";

export interface AgentDef {
  key: AgentKey;
  name: string;
  kind: "principal" | "specialist";
  remit: string;
  tools: string[];
  /** domains of observation this agent is normally commissioned for */
  handles: string[];
}

export const AGENTS: Record<AgentKey, AgentDef> = {
  principal: {
    key: "principal", name: "Principal Operating Agent", kind: "principal",
    remit: "Coordinates the operating system. Monitors performance against the North Star and Flight Plan, decides which issues warrant investigation, commissions specialists, challenges weak conclusions, develops and prioritises interventions, acts within delegated authority, escalates consequential decisions, verifies outcomes and learns from them.",
    tools: ["kpi_scorecard", "flight_plan_status", "open_investigations", "lessons_for"],
    handles: [],
  },
  ceo: {
    key: "ceo", name: "CEO Agent", kind: "specialist",
    remit: "Monitors progress against the North Star, Flight Plan and strategic priorities; identifies strategic drift, execution risk, emerging opportunities and inconsistencies between objectives and actual performance.",
    tools: ["kpi_scorecard", "flight_plan_status", "plan_vs_kpi_drift"],
    handles: ["strategy"],
  },
  commercial: {
    key: "commercial", name: "Commercial Agent", kind: "specialist",
    remit: "Monitors revenue, pipeline, pricing, customer concentration, retention, cross-sell and customer performance; investigates deviations and coordinates interventions.",
    tools: ["pipeline_coverage", "stale_deals", "customer_profile", "cross_sell_whitespace", "customer_concentration"],
    handles: ["commercial"],
  },
  execution: {
    key: "execution", name: "Execution Agent", kind: "specialist",
    remit: "Monitors objectives, commitments, milestones, dependencies and outstanding actions; identifies stalled initiatives and coordinates follow-up work.",
    tools: ["milestone_health", "milestone_detail", "flight_plan_status", "open_tasks"],
    handles: ["execution"],
  },
  ma: {
    key: "ma", name: "M&A Agent", kind: "specialist",
    remit: "Monitors the agreed acquisition strategy, target universe, pipeline and market developments; investigates potential targets and maintains the acquisition programme.",
    tools: ["ma_pipeline", "ma_strategy", "search_ma_sources"],
    handles: ["ma"],
  },
  integration: {
    key: "integration", name: "M&A Integration Agent", kind: "specialist",
    remit: "Maintains a company-specific integration plan for each acquisition, constructs initial playbooks from acquisition documents, diligence findings and management objectives, and monitors milestones, dependencies, synergies, risks and unresolved issues.",
    tools: ["acquisition_documents", "search_passages", "integration_status", "synergy_status"],
    handles: ["integration"],
  },
  retention: {
    key: "retention", name: "Retention Agent", kind: "specialist",
    remit: "Investigates customer renewal risk using CRM, support, product usage, contract and financial data; develops interventions and initiates authorised internal actions. Customer communications and concessions remain with management.",
    tools: ["renewal_risk_list", "customer_profile", "ticket_breakdown", "usage_trend"],
    handles: ["retention"],
  },
  revenue: {
    key: "revenue", name: "Revenue Intelligence Agent", kind: "specialist",
    remit: "Maintains a detailed understanding of ARR, recurring revenue movements, GRR, NRR, cohorts, products and pricing; identifies underlying causes of change rather than reporting metrics.",
    tools: ["arr_bridge", "arr_trend", "declining_customers", "retention_12m", "customer_profile"],
    handles: ["revenue"],
  },
  cost: {
    key: "cost", name: "Cost Intelligence Agent", kind: "specialist",
    remit: "Monitors costs, margins, productivity, operating leverage, procurement, headcount economics and budget variances; investigates inefficiencies and identifies actionable improvements.",
    tools: ["cost_variance", "supplier_change", "new_spend_lines", "headcount_trend"],
    handles: ["cost"],
  },
  leadgen: {
    key: "leadgen", name: "Lead Generation Agent", kind: "specialist",
    remit: "Interrogates Google Analytics, media spend and CRM enquiries to assess lead generation by channel, campaign and landing page; separates traffic problems from on-site conversion problems and recommends owned, testable changes. Never changes campaigns or budgets.",
    tools: ["lead_channels", "landing_pages", "enquiry_funnel"],
    handles: ["marketing"],
  },
  conversion: {
    key: "conversion", name: "Conversion Agent", kind: "specialist",
    remit: "Assesses sales-call transcripts against the call script and against what has historically converted, and finds conversion patterns by script step, objection, call type, channel and team. Never scores or names individual advisors.",
    tools: ["enquiry_funnel", "script_adherence", "call_patterns", "winning_calls", "upsell_rates"],
    handles: ["sales"],
  },
  delivery: {
    key: "delivery", name: "Case Delivery Agent", kind: "specialist",
    remit: "Monitors the case pipeline by stage: turnaround against target, what open stages are waiting on, ICB booking delays and team capacity; identifies bottlenecks and coordinates follow-up.",
    tools: ["case_pipeline", "stage_waits", "team_capacity"],
    handles: ["delivery"],
  },
  outcomes: {
    key: "outcomes", name: "Client Outcomes Agent", kind: "specialist",
    remit: "Monitors eligibility outcomes, withdrawals and complaints, and links them to their causes in delivery and sales.",
    tools: ["client_outcomes", "complaints_analysis", "stage_waits"],
    handles: ["clients"],
  },
};

export const SPECIALISTS = Object.values(AGENTS).filter((a) => a.kind === "specialist");

/** Labels for investigation statuses (used across the management interface). */
export const INVESTIGATION_STATUS_LABEL = {
  triaged: "Triaged",
  investigating: "Investigating",
  reviewing: "Principal reviewing",
  deciding: "Deciding interventions",
  awaiting_approval: "Awaiting management decision",
  acting: "Acting",
  monitoring: "Monitoring outcome",
  resolved: "Resolved",
  dismissed: "Dismissed",
  escalated: "Escalated to management",
} as const;
export type InvestigationStatus = keyof typeof INVESTIGATION_STATUS_LABEL;
export const ACTIVE_INVESTIGATION = ["triaged", "investigating", "reviewing", "deciding", "awaiting_approval", "acting", "monitoring"] as const;

/** A link from a finding to a record people can open (company-relative path). */
export interface SourceRef { type: string; id: string; label: string; path?: string }
export interface Finding { kind: "confirmed" | "hypothesis" | "missing"; text: string; sources?: SourceRef[]; data?: Record<string, unknown> }
