# Omni OS v2 — single-company autonomous operating system

An AI-native operating system owned by **one** company. It monitors the business continuously, decides what is material, investigates causes with specialist agents, acts within delegated authority, asks management for anything beyond it, measures whether interventions worked, and learns. First configuration: **Infoshare+** (`config/infoshare.json`). The framework is company-agnostic.

> This build runs on **simulated** Infoshare+ data. Values, Flight Plan, KPI targets and people in the configuration are drafts for management to confirm.

## The loop
Observe → Detect → (Principal) Triage → Investigate (specialists) → Review → Decide → Act → Verify → Learn, with reopening and escalation. See `docs/architecture.md`.

**Agents:** Principal Operating Agent; CEO, Commercial, Execution, M&A, M&A Integration, Retention, Revenue Intelligence and Cost Intelligence specialists (`src/lib/agents/registry.ts`). **Authority:** `docs/authority.md`.

## Quick start (local)
```bash
npm install
./scripts/dev-db.sh                 # local Postgres 16 on :54329 (no Docker needed)
cp .env.example .env.local          # DATABASE_URL=postgres://postgres@127.0.0.1:54329/omni_os
npm run db:reset                    # migrate + seed config + simulated Infoshare+ data
npm run runtime:tick                # one autonomous pass (or `npm run runtime` to keep running)
npm run dev                         # http://localhost:3000 — ceo@infoshare.example / omni-os-demo-2026
npm run scenarios                   # the five acceptance scenarios over three simulated months
                                    #   (rebuilds the local database in simulated Dec 2026–Jan 2027; run db:reset + runtime:tick after)
npm test                            # unit + database authority + runtime + acceptance (uses omni_os_test)
```

## Layout
`db/migrations` schema, roles and authority · `config/` company configuration · `src/lib/agents` registry, tools, detectors, measures, grounding, playbooks, reasoners · `src/lib/runtime` engine and loop steps · `src/lib/metrics` deterministic calculations · `src/lib/app` operations (os_app) and queries · `src/app/(app)/c/[slug]` management interface (Omni OS v1's screens on v2: pillars, rhythm, Agent Control Centre, Revenue and Cost Intelligence, Integrations) · `simulation/infoshare` simulated data and world response · `scripts` migrate, seed, runtime, scenarios, admin bootstrap · `docs/`.

## Docs
`docs/audit-v1.md` (audit of the original Omni OS) · `docs/architecture.md` · `docs/authority.md` · `docs/integrations.md` · `docs/deployment-and-ownership.md` · `docs/deploy-railway.md` / `docs/deploy-render.md` (demonstration instance) · `docs/demo-welcome.md` · `docs/decisions.md` · `docs/acceptance.md`.
