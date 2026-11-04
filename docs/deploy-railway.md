# Demonstration deployment on Railway

A private, password-protected demonstration instance on simulated Infoshare+ data, for the Infoshare+ CEO to explore. It is **not** the production deployment. Production runs on infrastructure Infoshare+ controls (`docs/deployment-and-ownership.md`).

**Plan:** Railway **Hobby** ($5 a month, including $5 of usage). The Free plan's $1 a month credit can't keep three always-on services running: the web app, the agent runtime and Postgres. Expect roughly $5–15 a month.

## What runs
| Service | Source | What it does |
|---|---|---|
| `web` | this repo, branch `omni-os-v2`, config `railway.json` | The app. Before each deploy, `scripts/deploy-setup.ts` applies migrations. On the **first** deploy it also loads the simulated dataset and creates the CEO's account. |
| `runtime` | same repo and branch, config `railway.runtime.json` | The agents' worker: monitors, investigates and acts within authority. Uses the rule-based reasoner unless a company Anthropic key is added. |
| `Postgres` | Railway's PostgreSQL | The instance's only database. |

## Steps (about 20 minutes)
1. **Create the project.** In Railway (Hobby plan), choose **New Project → Deploy from GitHub repo → `cgallagherp/Omni-OS`**. Then, in the service's **Settings → Source**, set the branch to **`omni-os-v2`** and rename the service to `web`.
2. **Add the database.** In the project, choose **+ New → Database → PostgreSQL**.
3. **Add shared variables.** Under **Project Settings → Shared Variables**, add these and share them with both services. For each secret, use Railway's generate button or `openssl rand -hex 32`.
   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   OS_APP_PASSWORD=<random>
   OS_AGENT_PASSWORD=<random>
   OS_SYNC_PASSWORD=<random>
   OS_ENCRYPTION_KEY=<random 64 hex>
   OS_REASONER=rules
   ```
4. **Add the variables that create the CEO's account** on the `web` service only:
   ```
   OS_DEMO_SETUP=true
   OS_DEMO_CEO_EMAIL=<the CEO's email>
   OS_DEMO_CEO_NAME=<the CEO's name>
   OS_DEMO_CEO_PASSWORD=<a temporary password, 12+ characters>
   ```
5. **Give the app a web address.** In `web` → **Settings → Networking**, choose **Generate Domain**. Railway sets `PORT`, and the app listens on it. You can add a custom domain here later.
6. **Deploy `web`.** The deploy log's pre-deploy step should show:
   - `loaded the simulated Infoshare+ dataset`
   - `disabled 6 demonstration accounts`
   - `CEO account ready`
7. **Add the runtime.** Choose **+ New → GitHub repo → `cgallagherp/Omni-OS`** again, and name the service `runtime`. Set:
   - branch `omni-os-v2`;
   - **Settings → Config-as-code → Railway config file:** `/railway.runtime.json`;
   - no domain.

   If it starts before `web` has migrated the database, it restarts until the database is ready.
8. **Check it.** Sign in at the generated address with the CEO's email and temporary password. Then delete `OS_DEMO_CEO_PASSWORD` from `web`. Redeploys never reset a password, but there's no reason to keep it.
9. **Send the CEO** the address, their email and the temporary password, the password through a separate channel. Use the welcome note in `docs/demo-welcome.md`. They change the password from the menu at the bottom left (**Change password**).

## Safety properties of this setup
- **No shared logins.** The demo accounts are disabled, and the login page never offers them in production (unless `OS_DEMO_LOGINS=true`, which you should not set).
- **No external effects.**
  - No connectors to live systems.
  - No email: `RESEND_API_KEY` is not set, so the Monday scorecard and messages stay inside the app.
  - Agent "external communications" go to an outbox that nothing sends.
- **Data.** Everything is simulated and labelled as such on every page. The values, Flight Plan, KPI targets and people are drafts.
- **Redeploys keep data.** `deploy-setup` loads data only into an empty database. To start again from scratch, delete the Postgres service's data, or the whole project, and redeploy.
- **Claude reasoning (optional).** Set `OS_REASONER=claude` and `ANTHROPIC_API_KEY` on `runtime`, using a key owned by Omni or Infoshare+, never a personal subscription. Budgets in Agent Control Centre → Configuration cap spend.

## Turning it off
Remove the project in Railway (**Settings → Danger → Delete project**). This deletes the database and the CEO's account with it.
