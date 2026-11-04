# Architecture

```
            ┌──────────────── company infrastructure ────────────────┐
 people ──► │ web (Next.js, os_app role)        runtime (Node, os_agent role)│
            │   pages + server actions            tick: signals → schedule → claim runs
            │          │                                  │  Principal + 8 specialists
            │          ▼                                  ▼  reasoner: Claude API | rules
            │      Postgres 16+ (one database = one company) ◄── connectors (os_sync role)
            └─────────────────────────────────────────────────────────────┘
```

* **One deployment per company.** No `company_id`, no tenancy, no portfolio, no vendor account. All configuration, evidence, decisions and history live in the company's database.
* **Three database roles.** `os_app` (people, via the web app), `os_agent` (the runtime), `os_sync` (data loaders). The agent role can read business data and write only its own working records (observations, investigations, commissions, evidence, findings, interventions, outcomes, lessons, runs, events). It cannot write tasks, messages, the outbox, milestones, authority, governed data or the `actions` table. Those change only through security-definer functions.

## The operating loop (`src/lib/runtime`)
| Step | Who | What |
|---|---|---|
| **Monitor** (schedule or change signal) | Principal | Load governed data, recompute KPIs deterministically, run detectors (`agents/detectors.ts`). Observations already under investigation update its baseline; repeats of an ignored observation are suppressed unless it worsens. |
| **Triage** | Principal (reasoner) | For each new observation: open / attach to an open case with the same root cause / ignore with a reason / reopen a resolved case (only if it has worsened since resolution). Commission only the specialists the question needs. Capacity-limited. Detector track records adjust severity. |
| **Investigate** | Specialist (reasoner) | Uses only its permitted, domain-scoped tools (`agents/tools.ts`); every tool result is stored as evidence. Findings are confirmed / hypothesis / missing and must cite evidence. A specialist may *request* other specialists; only the Principal commissions them. |
| **Review** | Principal (reasoner) | Grounding checks run first (`agents/grounding.ts`): unknown citations are dropped, figures must resolve inside the evidence, and any money, percentage or large number in a statement must appear in the cited evidence, otherwise "confirmed" is downgraded. The Principal accepts, challenges (re-commissions with the challenge, up to 3 rounds) or rejects findings, and decides on specialists' requests. |
| **Decide** | Principal (reasoner) | Up to five interventions, each with an owner, rationale, actions and an **expected outcome expressed as a deterministic measure** (`agents/measures.ts`) with target and review date. Payloads are validated per category, people must exist, evidence must belong to the case, and text that reads as an assessment of an individual is rejected. |
| **Act** | Principal | Every action goes through `request_action` → `begin_action` → `effect_*` → `complete_action` (database). Effects are keyed and idempotent (`side_effects`), so resumed runs never duplicate them. |
| **Verify** | Principal | Chases overdue tasks (internal follow-up). At the review date it measures the outcome from governed data: achieved, improving (one extension), no change or worse. Activity (tasks done) is recorded but never counted as a result. |
| **Learn / reopen** | Principal (reasoner) | All succeeded → resolved, lessons recorded. Any failed → re-investigate with current data (up to 2 reopens), then escalate to management. Detector statistics (confirmed, dismissed by management, succeeded, failed) adjust future triage. |

Runs are rows in `runs` (a Postgres queue): `FOR UPDATE SKIP LOCKED`, leases (a crashed worker's run is reclaimed), dedupe keys, exponential back-off, `max_attempts`. Exhausted runs become failures, which the Principal detects as an `ops` observation and escalates to administrators. `/api/health` reports database, worker heartbeat and failed runs for the company's monitoring.

## Reasoning (`src/lib/agents/reasoners`)
* `claude` (production): Anthropic API with the company's own key; structured outputs for triage, review, decide and reflect, and a manual tool-use loop for investigations; server-side refusal fallback; usage and cost recorded per call.
* `rules`: transparent rule-based judgments over the same tools and evidence. Used offline, in tests and for the acceptance scenarios; its decisions are labelled `rules`.
* `claude_code`: local development only (headless Claude Code under the developer's own access where permitted). Refused when `NODE_ENV=production`.

Every reasoner's output is parsed against the zod schemas in `agents/types.ts`. A model is never trusted to produce valid structure, permissions, people or numbers.

## Cost controls
Per-agent daily budgets, a system daily budget and a monthly budget (`runtime_settings`). Before each model call the runtime sums `usage`; if a budget is spent the run is **deferred** (not dropped) to the next day or month and a `budget` event is recorded. Investigations have per-agent step limits.

## Data (`src/lib/data`, `src/lib/metrics`)
Governed tables (`customers`, `arr_monthly`, `usage_monthly`, `support_tickets`, `deals`, `cost_ledger`, `budgets`, `headcount_monthly`, `documents`) are written only by connectors (`os_sync`). All financial and operating figures come from pure functions in integer pence (`metrics/revenue.ts`, `metrics/operating.ts`, `metrics/kpis.ts`), so no model computes them. People data is department × month aggregates only.

## Management interface (`src/app/(os)`)
Overview (discovered / done / to decide), North Star, Flight Plan, Performance with the Monday report (on-track measures in brief; off-track measures with the agents' findings and required actions), Agent activity, the investigation detail (why, commissions, findings with figures rendered from evidence, interventions, actions with authority mode and delegation chain, outcomes, timeline, raw evidence), Decisions, Actions (interventions, tasks, agent requests and replies), Outcomes and lessons, Integration (playbooks with citations, approval, verification), and Settings (agent objectives and enablement, authority matrix, budgets and pause, data-source modes, users).
