# Decision log (v2)

| # | Decision | Why |
|---|---|---|
| 1 | New codebase, separate history (branch `omni-os-v2` in the existing repository, no shared commits with v1) | v1 must stay intact for comparison and rollback; tenancy is woven through every v1 table. The branch can be pushed to a company-owned repository unchanged. |
| 2 | Plain Postgres + two Node processes, no Supabase | A company-owned instance should depend only on infrastructure the company runs. |
| 3 | Authority enforced by database roles and security-definer functions | An agent (or a model) cannot construct a write that bypasses approvals; tested by acting as `os_agent` directly. |
| 4 | Effective authority = most restrictive agent in the delegation chain | Agents must not circumvent approvals by delegating. |
| 5 | Reasoner interface with Claude (production) and rule-based implementations; every output schema-validated | Claude makes the judgments in production; the system still runs, and is testable, without a model; nothing a model returns is trusted structurally. |
| 6 | Models never compute figures: findings cite evidence; numbers in statements must appear in cited evidence; figures render from evidence | "Do not allow language models to invent financial calculations." |
| 7 | Expected outcomes are deterministic measures with targets and review dates | Verification must be measured from data, not asserted. Activity ≠ result. |
| 8 | Failed interventions reopen the case (twice), then escalate | The loop pursues objectives through multiple steps without being prompted, and hands back to management when its authority is exhausted. |
| 9 | Resolved cases reopen only on new deterioration | Trailing windows would otherwise re-raise solved problems. |
| 10 | Run deferral on budget exhaustion | Cost controls must not lose work. |
| 11 | Simulated Infoshare+ dataset through the `os_sync` role, clearly flagged | No authorised live data was available; read-only/simulated until live permissions are approved. Public case-study text only was used for identity; no deal, financing or cap-table documents were used. |
| 12 | Own email/password auth (scrypt, hashed session tokens) | No external identity dependency. Entra ID SSO can be added via OIDC. |
| 13 | Infoshare+ values, Flight Plan, KPI targets and people are draft placeholders | Must be confirmed by Infoshare+ management; marked in config `provenance` and in the UI. |
| 14 | Monday report: on-track measures in one line; off-track measures with agent findings and agreed actions | Per the v2 brief (changes v1's KPI-only scorecard rule). |
| 15 | Per-day limits on automatic categories fall back to approval when exceeded | Bounds the blast radius of a misbehaving loop. |
| 16 | Adopt Omni OS v1's operating model as v2's schema (generated from v1's operating-system migrations with tenancy removed: no `company_id`, no RLS policies, no Omni roles, memberships or Omni-only tables) and extend it for the engine | Keeps v1's full functionality and interface — Crew, priorities, success criteria, phased metrics, issues, decisions, meetings, Board reports, offsites — as the one model the agents and people both use; no parallel tables. |
| 17 | Port v1's screens through a Supabase-compatible query layer over Postgres (`src/lib/supabase/server.ts`) running as the web role, with v1's auth helpers re-implemented on v2 users and permissions | The original pages and actions run almost unchanged; there is one database role boundary for agents and one for people. |
| 18 | Keep v1's `/c/[slug]/…` routes; only this company's slug resolves | Every v1 link and page works unchanged; it is a URL, not a tenant. |
| 19 | v1 concepts that assumed Omni (Omni recipients of the Monday scorecard, issues escalated to Omni, the Omni confidential panel, portfolio/admin, domain grants for Omni staff) become the company's own leadership and Board, or are removed | The instance belongs to the company; nobody outside it has an account. |
| 20 | Agent markers, evidence panels and Mission Control exceptions read the v2 engine (investigations, agent_actions, interventions) | One connected system: the agents' work appears on the records people already use. |
| 21 | v1's diff-based audit log shape (`changes: {field: {from, to}}`) adopted, with an `actor` text so agents and setup are attributed as well as people | Activity feeds show who changed what; agents' changes are visible as agents'. |
| 22 | Revenue and EBITDA come from a governed monthly P&L (`finance_monthly`: recognised recurring and services revenue, actual and budget) from the finance system; EBITDA = recognised revenue − operating costs in the cost ledger (plan: budgets) | The Blueprint, North Star and Board reporting need P&L figures; ARR is never substituted for revenue. In the demonstration the finance series is simulated, labelled synthetic, with recurring revenue recognised from billing ARR and budgets re-based at the start of each fiscal year. |
