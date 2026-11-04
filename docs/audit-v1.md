# Audit of the original Omni OS (v1)

Audited from `cgallagherp/Omni-OS`, branch `omni-os-mvp` at `d62946a` (3 Nov 2026). v1 is untouched by this work: v2 is a separate project with its own history (branch `omni-os-v2`, no shared commits), configuration, database and deployment.

## What v1 is
A multi-tenant SaaS for Omni's portfolio companies and Omni's investment team: Next.js 16 + Supabase (Postgres 17, Auth, PostgREST). Tenant isolation lives in Postgres RLS (`company_id` on every table, `app.has_company_access`, composite FKs). Around 60 tables in 9 migrations.

| Area | v1 implementation | Assessment for v2 |
|---|---|---|
| Strategy model | North Star (versioned), Flight Plan (outcomes → objectives → priorities → milestones), Crew, Mission Control, meetings, Monday scorecard, Board reporting, quarterly reset | **Reused as concepts.** v2 keeps North Star and Flight Plan with milestones and dependencies. Crew, meetings, Board packs and the quarterly reset were not re-implemented yet: see “Not carried over”. |
| Agents | Five agents (Execution, CEO, Commercial, M&A, M&A Integration) as **deterministic playbooks** on a Postgres step machine; per-company agent principal under RLS; security-definer functions for writes; proposals with payload hashes; Level 1–5 authority with database ceilings | **The strongest part of v1, and its design carried over**: Postgres queue with leases, idempotent side effects, append-only ledger, payload-hash approvals, database-enforced ceilings. **Gap v1 → v2:** v1 has no reasoning engine. Workflows are fixed scripts per trigger; there is no Principal that decides what to investigate, no review of findings, no learning, and no verification loop beyond per-workflow monitoring. |
| Revenue & Cost Intelligence | Governed `an_*/ri_*/ci_*` tables, integer-pence reference calculations, ARR bridge, NRR/GRR, cost variance, exceptions engine | **Calculations ported** (movement classification, bridge, retention) and simplified to one company. The governed-table layer was reduced to the facts the agents need (ARR, usage, tickets, ledger, budgets, headcount aggregates). |
| M&A integration | Knowledge sources, AI/rule-based playbook drafting with citation checks, approval materialises plans, “done ≠ complete”, verified synergies | **Principles carried over** (citations must quote the passage; human-only rules; approval-only activation; verification). v2 re-implements a smaller playbook model. |
| Connectors | HubSpot, Companies House, Resend, Microsoft Graph implemented against official APIs but **untested** without credentials; sandbox CRM/market datasets | **Not yet ported.** v2 runs on a simulated Infoshare+ dataset loaded through a dedicated `os_sync` role; real read-only connectors are the next step (see `docs/integrations.md`). |
| Multi-tenancy, Omni roles | `omni`/`platform_admin` roles, portfolio views, Omni-only tables (`investment_cases`, `omni_notes`), platform provisioning with the service role | **Deliberately removed.** v2 is single-company: no `company_id`, no portfolio layer, no Omni/vendor account, no privileged login, no central database. |
| Tests | Vitest unit + RLS integration, Playwright E2E | Same approach in v2 (unit, DB-level authority, runtime recovery, acceptance scenarios). |

## Why v2 is a new codebase rather than a fork
* Every v1 table, policy and query is shaped by tenancy (`company_id`, RLS, composite FKs, Omni roles). Stripping it would touch all of it and still leave a SaaS architecture.
* v1 depends on Supabase services (Auth, PostgREST, JWT minting for agent principals). A company-owned instance should run on plain Postgres plus two processes it controls.
* The core gap is architectural: v1's agents are scripts, while v2 needs a reasoning loop (observe → detect → triage → investigate → review → decide → act → verify → learn) coordinated by a Principal.

## Reused from v1
UI primitives (`src/components/ui`), design tokens and brand derivation (`globals.css`, `src/lib/brand.ts`), revenue reference calculations (adapted), and the authority, ledger and queue designs (re-implemented). Agent instructions were carried over as remits in `src/lib/agents/registry.ts`.

## Not carried over (yet)
Crew and accountability chart, meetings and agendas, Board reporting packs, quarterly reset, listening rounds, calendar and governance tracker, onboarding (first 100 days), CSV import, the assistant, real connectors, email delivery. Each can be ported as a single-company module when Infoshare+ needs it.
