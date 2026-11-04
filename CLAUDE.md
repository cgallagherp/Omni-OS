# Omni OS v2 — project instructions

Single-company autonomous operating system. One deployment = one company's database; no tenancy, no vendor/Omni account. Read `docs/architecture.md`, `docs/authority.md` and `docs/decisions.md` before structural changes. This is separate from Omni OS v1 (do not import from or modify v1).

## Commands
`./scripts/dev-db.sh` (local Postgres :54329) · `npm run db:reset` · `npm run runtime:tick` / `npm run runtime` · `npm run dev` · `npm run scenarios` · `npm test` (uses `omni_os_test`) · `npm run typecheck` · `npm run lint` · `npx next build`.

## Non-negotiable rules
1. **Authority lives in the database.** The runtime uses the `os_agent` role, which cannot write tasks, messages, outbox, milestones, authority, governed data or `actions`. Every consequential effect goes `request_action` → `begin_action` → `effect_*` → `complete_action`. Never grant the agent role direct writes; add a category + effect function instead, and a test in `tests/integration/authority.test.ts`.
2. Level 5 is never automatic; effective authority is the most restrictive agent in the chain. Agents never send external communications or apply commercial, contractual, financial, strategic or personnel decisions — approval hands them to a person.
3. **No model arithmetic.** Figures come from `src/lib/metrics/*` (integer pence) via tools; findings cite evidence; `grounding.ts` downgrades statements whose numbers are not in the evidence. Expected outcomes are deterministic measures (`measures.ts`).
4. Every reasoner output is parsed with the zod schemas in `agents/types.ts`; never trust model structure, people ids or evidence ids.
5. Governed tables are written only by connectors (`os_sync`). Simulated data stays flagged `synthetic` and labelled in the UI.
6. No individual assessments (performance, pay, psychometrics, succession). People data is aggregated.
7. The framework is company-agnostic: company specifics belong in `config/*.json` or the database, not in `src/`.
8. Next.js 16: `src/proxy.ts` (not middleware), async `cookies()`/`params`; read `node_modules/next/dist/docs/` before using unfamiliar APIs.
