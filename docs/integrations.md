# Data sources and integrations

Status in this build (honest):

| Source | Domains | Status |
|---|---|---|
| Finance & billing (ARR, ledger, budgets, headcount aggregates) | revenue, cost, people | **Simulated.** Contract = the governed tables in `001_foundation.sql`; load via the `os_sync` role. |
| HubSpot CRM (companies, deals, tasks) | commercial, retention | **Simulated.** v1 has an official-API HubSpot client to port. It is untested against a live portal. |
| HubSpot Service Hub (tickets) | retention | **Simulated.** |
| Pendo (usage) | retention | **Simulated.** |
| Data warehouse | revenue, cost, retention | **Simulated.** Recommended production route: sync governed tables from the warehouse (dbt models) into the company database. |
| Microsoft 365 documents | integration, ma, strategy | **Simulated** (three synthetic Fernwood documents). v1 has a Graph import to port. |
| Approved M&A sources | ma | **Simulated** (search returns nothing). |

Every simulated record is flagged `synthetic`. The UI shows a banner and evidence is labelled "simulated data". The simulation (`simulation/infoshare/`) generates fictional customers and figures. Generated names may coincide with real places.

## Connecting a real source
Connectors that exist today, and the approval flow, are described in `docs/connectors.md` (GA4 read-only connector, call and transcript import).

1. Implement a loader that reads the source **read-only** and writes the governed tables through the `os_sync` role (see `simulation/infoshare/generate.ts` for the shape). Record each run in `sync_runs`.
2. Store the credential in Settings → Data sources (encrypted into `source_secrets` with `OS_ENCRYPTION_KEY`), request live read-only access, and have a person with `manage_integrations` confirm it (recorded by the database). Register the connector in `src/lib/connectors/index.ts`.
3. Change signals fire automatically (statement triggers on the governed tables), so the runtime re-monitors as data lands.
4. **Write access** (e.g. creating HubSpot tasks) needs a `live_write` grant by the CEO or an administrator. Until then the CRM-task effect creates an internal Omni OS task labelled as such.
