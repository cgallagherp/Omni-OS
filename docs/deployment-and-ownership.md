# Deployment and ownership

## Ownership model
* One deployment per company, on infrastructure the company controls. Code is a reusable framework; configuration, data, agents, evidence and history belong to the company.
* There is **no** Omni administrator, privileged login, remote access path, central database, telemetry or call-home. Nothing in the runtime or web app contacts Omni.
* The company's management creates users (`npm run setup:admin`, then Settings → Users), sets agent objectives and authority, and approves integrations.
* External dependencies are the company's own: its Postgres, its hosting, its Anthropic API key (if Claude reasoning is enabled), and its own credentials for HubSpot, Pendo, finance systems and Microsoft 365.
* After an Omni exit nothing changes operationally. The company owns the repository and can continue developing it.

For a hosted demonstration instance on simulated data, see `docs/deploy-railway.md`.

## Steps (reference)
1. Create a repository the company owns (ideally in Infoshare+'s GitHub organisation) and push this history to it.
2. Provision Postgres 16+ and two process hosts (web, runtime) — or use `docker-compose.yml` on one VM.
3. `cp .env.example .env` and set secrets (database role passwords, `OS_ENCRYPTION_KEY`, `ANTHROPIC_API_KEY`).
4. `npm run db:migrate`, then `npm run db:seed -- --no-simulation` to load the company configuration without simulated data.
5. `npm run setup:admin -- --email it@company.example`.
6. Start the web app (`npm run start`) and the runtime (`npm run runtime`). Point the company's monitoring at `/api/health`.
7. Connect data sources in read-only mode (see `docs/integrations.md`). Live write access stays off until management approves it in Settings.

## Production reasoning
Set `OS_REASONER=claude` and an Anthropic API key owned by the company. Personal Claude subscription credentials must not be used for production. Budgets in Settings cap spend (per agent per day, system per day and per month); runs over budget are deferred, not lost.

## Backups and audit
Back up the database like any system of record. `events` is append-only (enforced by trigger). `audit_log` records configuration, authority, strategy and decision changes with the acting user.
