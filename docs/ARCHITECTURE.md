# Architecture

Omni OS v2 is a single-company operating system. One deployment serves one company: one Postgres database, a web app for people, and an autonomous runtime for the agents. There is no tenancy, no vendor account and no central service. The diagrams below are Mermaid; GitHub renders them in place.

Related: `docs/authority.md` (authority rules), `docs/decisions.md` (why things are this way), `docs/integrations.md` (data sources), `docs/deployment-and-ownership.md`, `docs/deploy-render.md`.

---

## 1. System context

```mermaid
flowchart LR
  people(["Management and staff<br/>(browser)"])
  subgraph company["Company-controlled infrastructure"]
    web["Web app<br/>Next.js · role os_app"]
    runtime["Agent runtime<br/>Node worker · role os_agent"]
    sync["Connectors / loaders<br/>role os_sync"]
    db[("Postgres 16<br/>one database = one company")]
  end
  claude["Anthropic API<br/>(company's own key, optional)"]
  sources["Finance · CRM · Service desk ·<br/>Product usage · Documents"]

  people -- "HTTPS, session cookie" --> web
  web -- "reads; writes operating model<br/>and decisions" --> db
  runtime -- "reads; writes own working records;<br/>acts only via authority functions" --> db
  sync -- "writes governed data only" --> db
  sources -. "read-only or simulated" .-> sync
  runtime -. "reasoning calls<br/>(OS_REASONER=claude)" .-> claude
```

* **Nothing calls home.** The app has no Omni account, telemetry or remote access path. Email leaves only if the company configures a provider (`RESEND_API_KEY`).
* **External systems are read-only or simulated** until management grants live write access in the app. The grant is recorded with who approved it; configuration files can't grant it.
* **The rules-based reasoner** runs the whole loop without a model. With `OS_REASONER=claude`, Claude makes the judgments, using the company's own key and within budgets.

### Deployment (demonstration on Render, `render.yaml`)

```mermaid
flowchart LR
  gh["GitHub · branch omni-os-v2"] -- "auto-deploy on push" --> webSvc
  gh -- "auto-deploy on push" --> rtSvc
  subgraph render["Render Blueprint"]
    webSvc["omni-os-web<br/>Docker · next start<br/>pre-deploy: deploy-setup.ts"]
    rtSvc["omni-os-runtime<br/>Docker worker · runtime.ts"]
    pg[("omni-os-db<br/>Postgres 16")]
    env["Env group omni-os-shared<br/>role passwords · encryption key · OS_REASONER"]
  end
  webSvc --> pg
  rtSvc --> pg
  env -.-> webSvc
  env -.-> rtSvc
```

`scripts/deploy-setup.ts` runs before every web deploy:
* it applies pending migrations;
* on an **empty** database with `OS_DEMO_SETUP=true`, it loads the simulated dataset, disables the shared-password demonstration accounts and creates one named CEO account;
* on an existing demonstration instance, it adds simulated data introduced since that instance was created.

The Compass CHC demo is a second, separate instance from `render-compass.yaml`, with its own `omni-compass-*` services and database. Its only configuration difference is `OS_COMPANY_CONFIG=config/compass-chc.json`; both instances deploy from the same branch.

It never reseeds a database and never resets a password. The same image runs on a VM with `docker-compose.yml`, or on Railway (`railway.json`, `railway.runtime.json`).

---

## 2. Database roles: who can write what

Authority is enforced by Postgres roles and security-definer functions, not by application code. An agent, or a model, cannot construct a write that bypasses approval.

```mermaid
flowchart TB
  subgraph roles["Database roles"]
    app["os_app<br/>(web app, acting as a signed-in person)"]
    agent["os_agent<br/>(runtime)"]
    syncr["os_sync<br/>(connectors)"]
  end

  subgraph model["Operating model — v1 schema, tenancy removed"]
    om["North Star · Flight Plan (outcomes, objectives, priorities, milestones) ·<br/>Crew · metrics and values · issues · decisions · actions ·<br/>meetings · scorecards · Board reports · offsites · governance"]
  end
  subgraph config["Configuration"]
    cfg["users · roles · agents · authority_policies ·<br/>data_sources · runtime_settings"]
  end
  subgraph working["Agent working records"]
    wr["observations · investigations · commissions · evidence ·<br/>findings · interventions · outcomes · lessons · runs · usage · events"]
  end
  subgraph governed["Governed data (from source systems)"]
    gd["customers · arr_monthly · finance_monthly · usage_monthly ·<br/>support_tickets · deals · cost_ledger · budgets · headcount_monthly · documents"]
  end
  subgraph gate["Security-definer functions (the only way to act)"]
    fn["request_action · decide_action · begin_action · complete_action ·<br/>effect_create_task · effect_internal_message · effect_external_message ·<br/>effect_crm_task · effect_change_milestone · effect_add_ma_target ·<br/>effect_handover · record_calculated_metric · approve_playbook"]
  end

  app -- "insert / update" --> om
  app -- "insert / update" --> cfg
  app -- "decide, approve, dismiss" --> gate
  agent -- "insert / update" --> wr
  agent -- "execute" --> gate
  gate -- "writes tasks, messages, milestones,<br/>outbox, calculated KPI values" --> om
  syncr -- "insert / update / delete" --> gd
  agent -. "select only" .-> gd
  agent -. "select only" .-> om
  app -. "select" .-> gd
```

* `os_agent` has **no** direct write access to `actions`, `messages`, the outbox, `priority_milestones`, authority, configuration or governed data.
* `os_app` can't write governed data or agent working records. The one exception is that management can dismiss an investigation; a column-level grant allows `status`, `resolution` and the timestamps only.
* Every significant table carries an `audit()` trigger, which writes a diff to `audit_log` with an `actor` (a person, an agent or setup). `events` is append-only and enforced by a trigger.

---

## 3. The operating loop

Runs are rows in `runs`. Each run kind is a step in `src/lib/runtime/steps.ts`, executed by the Principal or a specialist.

```mermaid
flowchart TB
  sched(["Schedule<br/>every N minutes"]) --> monitor
  sig(["Change signals<br/>governed data · milestones ·<br/>tasks · replies · decisions"]) --> monitor

  subgraph principal["Principal Operating Agent"]
    monitor["monitor<br/>recompute KPIs · run detectors ·<br/>triage observations"]
    review["review<br/>grounding checks · accept /<br/>challenge / reject findings"]
    decide["decide<br/>≤5 interventions, each with an<br/>expected outcome as a measure"]
    act["act<br/>request actions through<br/>the authority gateway"]
    verify["verify<br/>chase overdue tasks · measure<br/>outcome at review date"]
    learn["learn<br/>lessons · detector track record"]
  end
  subgraph specialists["Specialists (commissioned)"]
    inv["investigate<br/>CEO · Commercial · Execution · M&A ·<br/>Integration · Retention · Revenue · Cost"]
  end

  monitor -- "open / attach / reopen" --> inv
  monitor -- "nothing to commission" --> decide
  inv --> review
  review -- "challenge (≤3 rounds)" --> inv
  review --> decide
  decide --> act
  act -- "Level 5" --> approvals{{"Management<br/>approval queue"}}
  approvals -- "decided signal" --> act
  act --> verify
  verify -- "achieved" --> learn
  verify -- "improving: one extension" --> verify
  verify -- "no change / worse:<br/>reopen (≤2)" --> inv
  verify -- "reopens exhausted" --> esc(["Escalated to management"])
  learn --> resolved(["Resolved"])
```

| Step | What is deterministic | What the reasoner judges |
|---|---|---|
| monitor | KPI calculation (`metrics/*`), detectors (`agents/detectors.ts`), materiality, suppression of repeats unless worse | open / attach / ignore / reopen, which specialists to commission |
| investigate | tools are domain-scoped (`agents/tools.ts`); every tool result is stored as evidence | which tools to call; findings as confirmed / hypothesis / missing, citing evidence |
| review | grounding (`agents/grounding.ts`): unknown citations dropped, figures must resolve in the cited evidence, otherwise downgraded | accept, challenge or reject; specialists' requests for other specialists |
| decide | payload validation per category, people must exist, evidence must belong to the case, assessments of individuals rejected | interventions, owners, actions, expected outcome (from `agents/measures.ts`) |
| act | authority evaluated in the database; effects idempotent | — |
| verify | outcome measured from governed data; tasks done are recorded but never counted as a result | — |
| learn | detector statistics | lessons |

Every reasoner output is parsed against the zod schemas in `agents/types.ts`, so a model is never trusted for structure, permissions, people or numbers.

---

## 4. Investigation lifecycle

```mermaid
stateDiagram-v2
  [*] --> investigating: triage opens a case and commissions specialists
  [*] --> deciding: triage opens a case, no specialist needed
  investigating --> reviewing: all commissions done
  reviewing --> investigating: Principal challenges (≤3 rounds)
  reviewing --> deciding: findings accepted
  deciding --> acting: actions requested
  deciding --> monitoring: no action needed
  acting --> awaiting_approval: a Level 5 action awaits a decision
  awaiting_approval --> acting: decided
  acting --> monitoring: effects executed
  monitoring --> monitoring: outcome improving (one extension)
  monitoring --> resolved: every outcome achieved
  monitoring --> investigating: outcome failed, reopen (≤2)
  monitoring --> escalated: failed after 2 reopens
  resolved --> investigating: re-raised only if it has worsened since resolution
  investigating --> dismissed: management dismisses
  monitoring --> dismissed: management dismisses
  awaiting_approval --> dismissed: management dismisses
  resolved --> [*]
  dismissed --> [*]
  escalated --> [*]
```

Management can dismiss a case from any open state; the diagram shows the common ones. The dismissal is recorded against the detector that raised the case. Once a detector has been dismissed at least 3 times, and more often than its findings were confirmed, its future observations are triaged one severity lower. A detector whose interventions keep failing (at least 2 failures, more than successes) is raised one level.

---

## 5. Authority gateway

```mermaid
sequenceDiagram
  autonumber
  participant P as Principal (os_agent)
  participant G as request_action
  participant M as Management (os_app)
  participant B as begin_action
  participant E as effect_*
  participant L as events ledger

  P->>G: category, delegation chain, payload, evidence, rationale
  G->>G: effective mode = most restrictive of<br/>category ceiling and every agent in the chain
  G->>G: hash payload (immutable)
  alt mode = off, or an agent in the chain is disabled
    G-->>P: blocked
  else mode = approval (all Level 5), or a daily limit is exceeded
    G-->>M: awaiting_approval
    M->>G: decide_action(approve / reject + reason, payload hash)
    Note over M,G: decider must hold an approver role for the category,<br/>and must present the hash they were shown
  else mode = auto
    G-->>P: authorised
  end
  P->>B: begin (approved or authorised)
  B->>B: re-check authority now
  Note over B: auto policy tightened → back to approval<br/>approver lost their role → stale
  B->>E: executing
  E->>E: read the authorised payload itself ·<br/>once per side_effects key (idempotent)
  E-->>P: complete_action → executed / failed
  G-)L: every request, decision, effect and result
```

```mermaid
stateDiagram-v2
  [*] --> blocked: mode off / agent disabled
  [*] --> awaiting_approval: approval required
  [*] --> authorised: automatic within limits
  awaiting_approval --> approved: approver decides, hash matches
  awaiting_approval --> rejected: with a reason
  approved --> stale: approver no longer authorised
  authorised --> awaiting_approval: policy tightened before execution
  approved --> executing: begin_action
  authorised --> executing: begin_action
  executing --> executed
  executing --> failed
  blocked --> [*]
  rejected --> [*]
  stale --> [*]
  executed --> [*]
  failed --> [*]
```

Agents never act externally or commercially themselves. Approved external messages, concessions, pricing, contracts, financial commitments, strategy and personnel decisions become a hand-over task for the accountable person (`effect_handover`). The full category table is in `docs/authority.md`.

---

## 6. Runtime: the durable queue

```mermaid
flowchart TB
  subgraph tick["Runtime.tick() — every OS_TICK_SECONDS"]
    paused{"runtime paused?"}
    ps["processSignals<br/>governed change → monitor<br/>decision → act · task/reply → verify<br/>dismissal → detector_stats"]
    sch["schedule<br/>monitor every interval ·<br/>verify where review is due"]
    claim["claim ready runs<br/>FOR UPDATE SKIP LOCKED · lease"]
    budget{"budget left?<br/>agent / day / month"}
    exec["execute step"]
  end
  triggers(["Table triggers → signals"]) --> ps
  paused -- no --> ps --> sch --> claim --> budget
  budget -- yes --> exec
  budget -- no --> deferred["deferred to next day / month<br/>(budget event; never dropped)"]
  exec -- success --> done["done"]
  exec -- error --> retry{"attempts < max?"}
  retry -- yes --> backoff["queued with exponential back-off"]
  retry -- no --> failed["failed"]
  failed --> ops["ops observation →<br/>Principal escalates to administrators"]
  hb["worker_heartbeats"] --- health["/api/health<br/>database · heartbeat · failed runs"]
```

* **Dedupe keys** stop the same monitor or verify run being queued twice.
* **Leases** let another worker reclaim a run from a worker that crashed.
* **Side effects** are keyed in `side_effects`, so a resumed run never repeats one.
* **Budgets** are checked against recorded `usage` (tokens and cost) before each model call.

---

## 7. Data and calculations

```mermaid
flowchart LR
  subgraph governedData["Governed data (os_sync)"]
    arr["arr_monthly"]
    fin["finance_monthly"]
    led["cost_ledger · budgets"]
    ops2["usage · tickets · deals ·<br/>headcount · documents"]
  end
  subgraph calc["Pure functions in integer pence (unit-tested)"]
    rev["metrics/revenue.ts<br/>ARR, bridges, retention, cohorts"]
    pnl["metrics/finance.ts<br/>revenue, EBITDA = revenue − costs"]
    opx["metrics/operating.ts<br/>cost variance, risk, pipeline, milestones"]
    kpis["metrics/kpis.ts<br/>CALCS + PLAN_TARGETS"]
  end
  rcm["record_calculated_metric()<br/>never overwrites values people entered"]
  mv[("metrics · metric_values")]
  snap["data/snapshot.ts → domain/*<br/>status, exceptions, YTD, health"]
  ui["Blueprint · Mission Control · KPIs ·<br/>Monday scorecard · Reporting"]
  intel["Revenue and Cost Intelligence<br/>(read governed data directly)"]
  agents["Detectors, tools, measures"]

  arr --> rev
  fin --> pnl
  led --> pnl
  led --> opx
  ops2 --> opx
  rev --> kpis
  pnl --> kpis
  opx --> kpis
  kpis --> rcm --> mv --> snap --> ui
  governedData --> intel
  calc --> intel
  calc --> agents
```

* **Models never compute figures.** A number in a finding must appear in the evidence it cites, and the figures on screen are rendered from that evidence, not from the model's text.
* **Revenue is never derived from ARR.** It comes from the finance system; EBITDA ties exactly to the cost ledger.
* **Missing data is "not reported", never zero or on track.**
* **People data is aggregated.** It is department × month; no individual assessments are held.

### Two business models

`businessModel.kind` in the company configuration selects the model. One codebase serves both: each deployment is one company, and its configuration decides which governed data, metrics, detectors, agents and screens are active.

| | `recurring_software` (Infoshare+) | `claims_services` (Compass CHC) |
|---|---|---|
| Revenue source | ARR by customer and product, renewals | Fixed fees per stage of a claim, recognised when the work is delivered |
| Governed data | `arr_monthly`, usage, tickets, deals | `web_analytics_daily` (GA4), `marketing_spend_monthly`, `enquiries`, `cases`, `case_stages`, `complaints`, `capacity_monthly`, `calls`, `call_transcripts` |
| Metrics | `metrics/revenue.ts`, `operating.ts` | `metrics/claims.ts`, `calls.ts`, `claims-kpis.ts` |
| Specialist agents | Revenue, Retention, Commercial, Integration | Lead Generation, Conversion, Case Delivery, Client Outcomes |
| Shared by both | Finance P&L, cost ledger, Flight Plan, execution, M&A, CEO, Principal |

```mermaid
flowchart LR
  ga4["GA4 Data API<br/>(read-only service account)"] --> web["web_analytics_daily"]
  ads["Media spend"] --> spend["marketing_spend_monthly"]
  crm["CRM"] --> enq["enquiries → cases → case_stages"]
  tel["Telephony export<br/>(redacted at import)"] --> calls["calls · call_transcripts"]
  scripts["call_scripts<br/>(management)"] --> label
  calls --> label["Labeller: rules or model<br/>steps covered / missed, objections"]
  label --> ca["call_assessments<br/>(os_agent)"]
  web & spend & enq --> lead["Lead generation by channel,<br/>campaign, landing page"]
  ca & enq --> conv["Step conversion (two-proportion test),<br/>historical winning profile, objections"]
  enq --> pipe["Funnel, stage pipeline,<br/>attach, outcomes, complaints"]
  lead & conv & pipe --> out["KPIs · detectors · agent tools · Revenue Engine screens"]
```

* **A model may label a call, but it never computes a rate.** It marks which script steps were covered and which objections came up. Conversion rates, lift and significance are computed in code from those labels plus the family's real outcome (did they sign within the conversion window).
* **No individual advisor is assessed.** No table holds an advisor identity, and findings are by script step, objection, channel, call type and team.
* **Small groups are not reported.** Any group smaller than `thresholds.minSample` shows "too few" instead of a rate.
* **Cohorts are honest.** Enquiry conversion is measured on the latest cohort that has had the conversion window to mature; newer cohorts are flagged as immature, not shown as falls.

---

## 8. Interface

All screens live under `src/app/(app)/c/[slug]/…`. The slug is a URL, not a tenant: only this company's slug resolves.

```mermaid
flowchart LR
  shell["App shell<br/>company branding · simulated-data banner"]
  shell --> pillars["Pillars<br/>Blueprint · North Star · Flight Plan ·<br/>Crew · Mission Control"]
  shell --> rhythm["Mission Control<br/>Monday scorecard · KPIs · Meetings ·<br/>Issues and Actions · Reporting · Agent requests"]
  shell --> intelUI["Intelligence<br/>Revenue: bridge, retention, cohorts, segments, customers<br/>Cost: budget vs actual, trends, suppliers, bridges, people"]
  shell --> cycles["Cycles<br/>Quarterly offsite · Listening ·<br/>Calendar and governance · First 100 days"]
  shell --> ma["M&A<br/>Integrations: acquisitions, plans,<br/>playbooks, documents"]
  shell --> agentsUI["Agent Control Centre<br/>overview · investigations · approvals ·<br/>outcomes · activity · configuration"]
  shell --> misc["Assistant · Settings (company, users,<br/>branding) · Account (password)"]
```

* **One connected system.** Agent work appears on the records people already use: marker badges and evidence panels on priorities and KPIs, agent cases among the exceptions in Mission Control, and agent-created tasks in Issues and Actions and Agent requests.
* **Queries.** Pages and server actions use a Supabase-compatible query builder over Postgres (`src/lib/supabase/server.ts`), running as `os_app` with the signed-in person set as `os.actor`.
* **Permissions** come from `role_permissions` (`src/lib/auth.ts`). Sign-in uses scrypt-hashed passwords with hashed session tokens (`src/lib/auth/*`).

---

## 9. Repository map

| Path | Contents |
|---|---|
| `db/migrations` | `001` identity · `002` operating model (from v1) · `003` engine tables · `004` authority functions and triggers · `005` grants and reference data · `006` finance |
| `config/infoshare.json` | company configuration: identity, draft North Star and Flight Plan, people, KPIs, agents, authority, data sources, thresholds |
| `src/lib/agents` | registry, tools, detectors, measures, grounding, playbooks, reasoners (`rules`, `claude`, `claude_code` dev only) |
| `src/lib/runtime` | `engine.ts` (queue, signals, schedule, budgets) and `steps.ts` (the loop) |
| `src/lib/metrics` | deterministic calculations in pence |
| `src/lib/connectors` | read-only connectors (GA4) and the call/transcript import, run as `os_sync`; credential encryption; redaction (`docs/connectors.md`) |
| `src/lib/app` | operations (people's writes) and queries for the agent views |
| `src/lib/actions` | server actions behind the screens |
| `src/app/(app)/c/[slug]` | the management interface |
| `simulation/infoshare` | simulated dataset and the simulated "world response" used by the acceptance scenarios |
| `scripts` | migrate, seed, deploy-setup, runtime, scenarios, create-admin, gen-types |
| `tests` | unit, database integration (authority, runtime, query layer) and acceptance scenarios |
