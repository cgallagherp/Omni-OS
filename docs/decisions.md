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
