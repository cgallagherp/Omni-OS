-- Omni OS v2 — foundation schema.
-- One database per company. There is no company_id, no tenant layer, no portfolio, and no
-- privileged vendor account: every row belongs to the company that runs this instance.
--
-- Database roles (created by scripts/migrate.ts; passwords come from the deployment's env):
--   os_app    the management web application (signed-in people)
--   os_agent  the autonomous runtime (Principal + specialist agents)
--   os_sync   data connectors that load governed business data (read-only towards sources)
-- The migration owner owns every object. Security-definer functions are the only way the
-- agent role can create consequential side effects (tasks, messages, record changes).

create extension if not exists pgcrypto;
create schema if not exists os;
set search_path = os, public;

-- ---------------------------------------------------------------------------
-- Company, people, users and permissions
-- ---------------------------------------------------------------------------
create table company (
  id            boolean primary key default true check (id), -- exactly one row
  name          text not null,
  legal_name    text,
  sector        text,
  description   text,
  currency      text not null default 'GBP',
  fiscal_year_start_month int not null default 1 check (fiscal_year_start_month between 1 and 12),
  timezone      text not null default 'Europe/London',
  branding      jsonb not null default '{}',     -- {primary, secondary, accent, logoText}
  business_model jsonb not null default '{}',    -- {model, revenueStreams[], segments[], products[]}
  reporting     jsonb not null default '{}',     -- {mondayReport: {day, hour}, monthlyClose: {...}}
  config_version text,
  updated_at    timestamptz not null default now()
);

create table people (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  title       text,
  email       text unique,
  department  text,
  is_management boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table roles (
  key         text primary key,           -- owner_admin, ceo, executive, manager, viewer …
  name        text not null,
  description text
);

create table permissions (
  key         text primary key,
  description text not null
);

create table role_permissions (
  role        text not null references roles(key) on delete cascade,
  permission  text not null references permissions(key) on delete cascade,
  primary key (role, permission)
);

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique,
  name          text not null,
  role          text not null references roles(key),
  person_id     uuid references people(id),
  password_hash text not null,               -- scrypt; never readable by os_agent
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);

create table sessions (
  token_hash  text primary key,
  user_id     uuid not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);

-- ---------------------------------------------------------------------------
-- North Star and Flight Plan
-- ---------------------------------------------------------------------------
create table north_star (
  id          boolean primary key default true check (id),
  vision      text not null,
  mission     text not null,
  core_values jsonb not null default '[]',   -- [{name, description}]
  destination text,                          -- long-term destination
  horizon     text,
  financial_objectives jsonb not null default '[]', -- [{kpi, target, by}]
  operating_model text,
  version     int not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references users(id)
);

create table north_star_versions (
  version     int primary key,
  snapshot    jsonb not null,
  changed_at  timestamptz not null default now(),
  changed_by  uuid
);

create table flight_plan_items (
  id          uuid primary key default gen_random_uuid(),
  key         text unique,
  kind        text not null check (kind in ('outcome','objective','priority')),
  parent_id   uuid references flight_plan_items(id),
  title       text not null,
  description text,
  owner_id    uuid references people(id),
  measure     text,                         -- how success is measured
  kpi_key     text,                         -- optional link to a KPI
  start_date  date,
  due_date    date,
  status      text not null default 'on_track' check (status in ('not_started','on_track','at_risk','off_track','done','stopped')),
  sort        int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table milestones (
  id          uuid primary key default gen_random_uuid(),
  key         text unique,
  item_id     uuid not null references flight_plan_items(id) on delete cascade,
  title       text not null,
  owner_id    uuid references people(id),
  due_date    date not null,
  original_due_date date,
  status      text not null default 'not_started' check (status in ('not_started','in_progress','blocked','done','cancelled')),
  blocker     text,
  progress_pct int not null default 0 check (progress_pct between 0 and 100),
  completed_at date,
  last_update_at timestamptz,
  created_at  timestamptz not null default now()
);

create table milestone_dependencies (
  milestone_id uuid not null references milestones(id) on delete cascade,
  depends_on   uuid not null references milestones(id) on delete cascade,
  primary key (milestone_id, depends_on),
  check (milestone_id <> depends_on)
);

-- ---------------------------------------------------------------------------
-- KPIs (definitions are configuration; values are computed deterministically)
-- ---------------------------------------------------------------------------
create table kpis (
  key         text primary key,
  name        text not null,
  domain      text not null,                -- revenue, retention, cost, execution, commercial, ma
  unit        text not null check (unit in ('gbp','pct','count','ratio','days')),
  direction   text not null check (direction in ('higher','lower')),
  calc        text not null,                -- registered deterministic calculation key
  frequency   text not null default 'monthly' check (frequency in ('weekly','monthly')),
  target      numeric,
  tolerance_pct numeric not null default 5, -- within tolerance of target = at risk, beyond = off track
  owner_id    uuid references people(id),
  on_scorecard boolean not null default true,
  definition  text not null,                -- plain-language financial definition
  sort        int not null default 0
);

create table kpi_values (
  kpi_key     text not null references kpis(key) on delete cascade,
  period      date not null,                -- first day of month, or Monday for weekly
  actual      numeric,                      -- null = not reported
  target      numeric,
  status      text not null check (status in ('on_track','at_risk','off_track','not_reported')),
  computed_at timestamptz not null default now(),
  calc_version text not null,
  inputs_hash text,
  primary key (kpi_key, period)
);

-- ---------------------------------------------------------------------------
-- Governed business data (loaded by connectors; read-only for the app and agents)
-- ---------------------------------------------------------------------------
create table data_sources (
  key         text primary key,             -- hubspot_crm, hubspot_service, finance, pendo, warehouse, m365, ma_sources
  name        text not null,
  provider    text not null,
  domains     text[] not null default '{}',
  mode        text not null default 'simulated' check (mode in ('disabled','simulated','read_only','live_write')),
  write_approved_by text,                   -- who approved live write access (required for live_write)
  write_approved_at timestamptz,
  status      text not null default 'not_connected',
  last_sync_at timestamptz,
  last_error  text,
  config      jsonb not null default '{}',  -- non-secret settings
  check (mode <> 'live_write' or (write_approved_by is not null and write_approved_at is not null))
);

create table source_secrets (
  source_key  text primary key references data_sources(key) on delete cascade,
  ciphertext  text not null,                -- AES-256-GCM, key from OS_ENCRYPTION_KEY
  updated_at  timestamptz not null default now()
);

create table sync_runs (
  id          bigserial primary key,
  source_key  text not null references data_sources(key),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null default 'running',
  rows_loaded int,
  error       text,
  synthetic   boolean not null default false
);

create table products (
  key         text primary key,
  name        text not null,
  family      text,
  launched    date
);

create table customers (
  id          text primary key,             -- CRM / finance customer id
  name        text not null,
  segment     text not null,
  region      text,
  account_owner_id uuid references people(id),
  csm_id      uuid references people(id),
  renewal_date date,
  contract_start date,
  crm_url     text,
  synthetic   boolean not null default false
);

-- Monthly recurring revenue position at customer × product (finance/billing).
create table arr_monthly (
  month       date not null,
  customer_id text not null references customers(id),
  product_key text not null references products(key),
  arr_pence   bigint not null check (arr_pence >= 0),
  change_reason text,                       -- billing reason code, null when none
  primary key (month, customer_id, product_key)
);

create table support_tickets (
  id          text primary key,
  customer_id text not null references customers(id),
  product_key text references products(key),
  opened_at   timestamptz not null,
  closed_at   timestamptz,
  priority    text not null check (priority in ('p1','p2','p3','p4')),
  category    text,
  csat        int check (csat between 1 and 5),
  escalated   boolean not null default false
);

create table usage_monthly (
  month       date not null,
  customer_id text not null references customers(id),
  product_key text not null references products(key),
  licensed_users int not null,
  active_users int not null,
  sessions    int not null,
  primary key (month, customer_id, product_key)
);

create table deals (
  id          text primary key,
  customer_id text references customers(id),
  name        text not null,
  kind        text not null check (kind in ('new','renewal','cross_sell','upsell')),
  stage       text not null,
  amount_pence bigint not null,
  close_date  date,
  owner_id    uuid references people(id),
  last_activity_at timestamptz,
  created_at  timestamptz not null,
  closed      boolean not null default false,
  won         boolean
);

create table cost_ledger (
  id          bigserial primary key,
  month       date not null,
  cost_centre text not null,
  category    text not null,                -- hosting, software, contractors, people, premises, travel …
  supplier    text,
  amount_pence bigint not null,
  description text
);
create index cost_ledger_month on cost_ledger (month, category);

create table budgets (
  month       date not null,
  cost_centre text not null,
  category    text not null,
  amount_pence bigint not null,
  primary key (month, cost_centre, category)
);

-- Aggregated only (department × month). No individual pay, performance or assessment data.
create table headcount_monthly (
  month       date not null,
  department  text not null,
  fte         numeric not null,
  employment_cost_pence bigint not null,
  open_roles  int not null default 0,
  primary key (month, department)
);

-- ---------------------------------------------------------------------------
-- Documents and M&A
-- ---------------------------------------------------------------------------
create table documents (
  id          uuid primary key default gen_random_uuid(),
  source_key  text references data_sources(key),
  external_id text,
  title       text not null,
  kind        text not null,                -- spa, diligence, board_paper, integration_objectives, policy …
  acquisition_id uuid,
  content     text not null,
  imported_at timestamptz not null default now(),
  synthetic   boolean not null default false
);

create table document_passages (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  seq         int not null,
  heading     text,
  text        text not null,
  unique (document_id, seq)
);

create table ma_strategy (
  id          boolean primary key default true check (id),
  thesis      text not null,
  criteria    jsonb not null default '{}',  -- {sectors[], minRevenue, maxRevenue, geographies[], mustHave[]}
  updated_at  timestamptz not null default now()
);

create table ma_targets (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  sector      text,
  description text,
  stage       text not null default 'identified' check (stage in ('identified','researching','approach_planned','in_discussion','diligence','rejected','acquired')),
  fit_score   int,
  fit_rationale jsonb,
  revenue_pence bigint,                     -- null = unknown (never estimated)
  source      text,
  owner_id    uuid references people(id),
  last_activity_at timestamptz,
  rejected_reason text,
  created_at  timestamptz not null default now()
);

create table acquisitions (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  completion_date date,
  status      text not null default 'integrating' check (status in ('pre_completion','integrating','integrated')),
  deal_lead_id uuid references people(id),
  integration_lead_id uuid references people(id),
  objectives  jsonb not null default '[]',
  created_at  timestamptz not null default now()
);
alter table documents add constraint documents_acq_fk foreign key (acquisition_id) references acquisitions(id);

-- Draft playbooks are built by the M&A Integration Agent; only management approval activates them.
create table integration_playbooks (
  id          uuid primary key default gen_random_uuid(),
  acquisition_id uuid not null references acquisitions(id),
  version     int not null,
  status      text not null default 'draft' check (status in ('draft','approved','superseded','rejected')),
  content     jsonb not null,               -- zod-validated: workstreams, items, dependencies, citations
  generated_by text not null,               -- agent key + reasoner kind
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at  timestamptz not null default now(),
  unique (acquisition_id, version)
);

create table integration_items (
  id          uuid primary key default gen_random_uuid(),
  acquisition_id uuid not null references acquisitions(id),
  playbook_id uuid not null references integration_playbooks(id),
  key         text not null,
  workstream  text not null,
  title       text not null,
  owner_id    uuid references people(id),
  owner_role  text,
  due_date    date not null,
  status      text not null default 'not_started' check (status in ('not_started','in_progress','blocked','done','cancelled')),
  completion_criteria text,
  criteria_verified boolean not null default false,
  human_only  boolean not null default false,
  citations   jsonb not null default '[]',
  depends_on  text[] not null default '{}',
  last_update_at timestamptz,
  unique (acquisition_id, key)
);

create table synergies (
  id          uuid primary key default gen_random_uuid(),
  acquisition_id uuid not null references acquisitions(id),
  title       text not null,
  kind        text not null check (kind in ('cost','revenue')),
  target_pence bigint not null,
  verified_actual_pence bigint not null default 0,  -- only verified actuals count
  due_date    date
);

-- ---------------------------------------------------------------------------
-- Operating records people work with: tasks and internal messages
-- ---------------------------------------------------------------------------
create table tasks (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  detail      text,
  owner_id    uuid references people(id),
  due_date    date,
  status      text not null default 'open' check (status in ('open','in_progress','done','cancelled')),
  investigation_id uuid,
  intervention_id uuid,
  action_id   uuid,
  created_by_agent text,
  created_by_user uuid references users(id),
  completed_at timestamptz,
  completion_note text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table messages (
  id          uuid primary key default gen_random_uuid(),
  to_person_id uuid references people(id),
  to_role     text,                        -- e.g. management for escalations
  subject     text not null,
  body        text not null,
  kind        text not null default 'follow_up' check (kind in ('follow_up','escalation','report','notification')),
  investigation_id uuid,
  action_id   uuid,
  from_agent  text,
  read_at     timestamptz,
  reply       text,
  replied_at  timestamptz,
  created_at  timestamptz not null default now()
);

-- External messages are never sent by an agent. Approved drafts are handed to a named person
-- (or, only when a live-write integration is explicitly approved, queued for that integration).
create table external_outbox (
  id          uuid primary key default gen_random_uuid(),
  action_id   uuid not null,
  channel     text not null,               -- email, crm_task …
  recipient   text not null,
  subject     text,
  body        text not null,
  status      text not null default 'handed_to_owner' check (status in ('handed_to_owner','queued','sent','failed','cancelled')),
  owner_id    uuid references people(id),
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Agents and authority
-- ---------------------------------------------------------------------------
create table agents (
  key         text primary key,            -- principal, ceo, commercial, execution, ma, integration, retention, revenue, cost
  name        text not null,
  kind        text not null check (kind in ('principal','specialist')),
  remit       text not null,
  objectives  text[] not null default '{}', -- management-editable objectives
  enabled     boolean not null default true,
  data_domains text[] not null default '{}',
  tools       text[] not null default '{}',
  model       text,                         -- null = runtime default
  effort      text not null default 'medium',
  daily_budget_pence int not null default 2000,
  max_steps   int not null default 12,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references users(id)
);

create table action_categories (
  key         text primary key,
  level       int not null check (level between 1 and 5),
  name        text not null,
  description text not null,
  max_mode    text not null check (max_mode in ('off','approval','auto')),   -- hard ceiling, set by migration
  approver_roles text[] not null default '{ceo,owner_admin}'
);

create table authority_policies (
  agent_key   text not null,               -- '*' = default for every agent
  category    text not null references action_categories(key),
  mode        text not null check (mode in ('off','approval','auto')),
  limits      jsonb not null default '{}', -- e.g. {"maxPerDay": 20}
  updated_at  timestamptz not null default now(),
  updated_by  uuid references users(id),
  primary key (agent_key, category)
);

create function mode_rank(m text) returns int language sql immutable as $$
  select case m when 'off' then 0 when 'approval' then 1 when 'auto' then 2 end
$$;

create function authority_guard() returns trigger language plpgsql as $$
declare cap text;
begin
  select max_mode into cap from action_categories where key = new.category;
  if mode_rank(new.mode) > mode_rank(cap) then
    raise exception 'authority: % cannot be set to % (ceiling is %)', new.category, new.mode, cap
      using errcode = 'check_violation';
  end if;
  if new.agent_key <> '*' and not exists (select 1 from agents where key = new.agent_key) then
    raise exception 'authority: unknown agent %', new.agent_key;
  end if;
  return new;
end $$;
create trigger authority_guard before insert or update on authority_policies
  for each row execute function authority_guard();

-- ---------------------------------------------------------------------------
-- The operating loop: investigations, commissions, evidence, findings, interventions,
-- actions (the single gateway for side effects), outcomes and lessons.
-- ---------------------------------------------------------------------------
create table observations (
  id          uuid primary key default gen_random_uuid(),
  detector    text not null,
  subject     text not null,               -- stable key for what was observed (dedupe)
  domain      text not null,
  kind        text not null check (kind in ('deviation','risk','opportunity','failure')),
  title       text not null,
  severity    int not null check (severity between 1 and 5),
  materiality jsonb not null,              -- deterministic numbers behind the observation
  data        jsonb not null default '{}',
  observed_at timestamptz not null default now(),
  disposition text check (disposition in ('opened','attached','ignored','reopened')),
  disposition_reason text,
  investigation_id uuid
);
create index observations_subject on observations (detector, subject, observed_at desc);

create table investigations (
  id          uuid primary key default gen_random_uuid(),
  subject     text not null,               -- dedupe key, e.g. arr:segment:policing
  title       text not null,
  domain      text not null,
  kind        text not null,
  severity    int not null,
  status      text not null default 'triaged' check (status in
                ('triaged','investigating','reviewing','deciding','awaiting_approval','acting','monitoring','resolved','dismissed','escalated')),
  why         text,                         -- why the Principal decided to investigate
  baseline    jsonb not null default '{}',
  summary     text,                         -- current conclusion
  lead_agent  text not null default 'principal',
  reasoner    text,
  opened_at   timestamptz not null default now(),
  next_review_at timestamptz,
  resolved_at timestamptz,
  resolution  text,
  reopen_count int not null default 0,
  updated_at  timestamptz not null default now()
);
create unique index investigations_open_subject on investigations (subject)
  where status not in ('resolved','dismissed');

create table commissions (
  id          uuid primary key default gen_random_uuid(),
  investigation_id uuid not null references investigations(id),
  from_agent  text not null default 'principal',
  to_agent    text not null references agents(key),
  requested_by text,                         -- a specialist that asked the Principal for this work
  question    text not null,
  round       int not null default 1,
  challenge   text,                          -- Principal's challenge when re-commissioned
  status      text not null default 'open' check (status in ('open','running','done','failed','cancelled')),
  result_summary text,
  requests    jsonb not null default '[]',   -- specialist asks the Principal to commission further work
  created_at  timestamptz not null default now(),
  completed_at timestamptz,
  check (from_agent = 'principal')           -- specialists commission work only through the Principal
);

create table evidence (
  id          uuid primary key default gen_random_uuid(),
  investigation_id uuid references investigations(id),
  commission_id uuid references commissions(id),
  agent       text not null,
  tool        text not null,
  input       jsonb not null,
  output      jsonb not null,
  sources     jsonb not null default '[]',  -- [{system, table, ids}]
  synthetic   boolean not null default false,
  created_at  timestamptz not null default now()
);

create table findings (
  id          uuid primary key default gen_random_uuid(),
  investigation_id uuid not null references investigations(id),
  commission_id uuid references commissions(id),
  agent       text not null,
  kind        text not null check (kind in ('confirmed','hypothesis','missing')),
  statement   text not null,
  evidence_ids uuid[] not null default '{}',
  figures     jsonb not null default '[]',  -- [{label, evidence_id, path}] values rendered from evidence, never from the model
  confidence  text not null default 'medium' check (confidence in ('low','medium','high')),
  review      text not null default 'pending' check (review in ('pending','accepted','challenged','rejected')),
  review_note text,
  created_at  timestamptz not null default now()
);

create table interventions (
  id          uuid primary key default gen_random_uuid(),
  investigation_id uuid not null references investigations(id),
  title       text not null,
  rationale   text not null,
  owner_id    uuid references people(id),
  priority    int not null default 3 check (priority between 1 and 5),
  expected_outcome jsonb not null,          -- {measure, kpi|query, baseline, target, direction, by}
  status      text not null default 'planned' check (status in ('planned','awaiting_approval','active','succeeded','failed','abandoned')),
  review_at   timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table actions (
  id          uuid primary key default gen_random_uuid(),
  investigation_id uuid references investigations(id),
  intervention_id uuid references interventions(id),
  agent       text not null references agents(key),
  chain       text[] not null,               -- every agent whose work led to this request
  category    text not null references action_categories(key),
  summary     text not null,
  payload     jsonb not null,
  payload_hash text not null,
  rationale   text not null,
  evidence_ids uuid[] not null default '{}',
  mode_applied text not null check (mode_applied in ('off','approval','auto')),
  status      text not null check (status in ('blocked','awaiting_approval','authorised','approved','rejected','executing','executed','failed','stale','cancelled')),
  decided_by  uuid references users(id),
  decided_role text,
  decided_at  timestamptz,
  decision_note text,
  result      jsonb,
  attempts    int not null default 0,
  created_at  timestamptz not null default now(),
  executed_at timestamptz
);
create index actions_status on actions (status);

create table outcomes (
  id          uuid primary key default gen_random_uuid(),
  intervention_id uuid not null references interventions(id),
  measured_at timestamptz not null default now(),
  measure     text not null,
  baseline    numeric,
  actual      numeric,
  target      numeric,
  verdict     text not null check (verdict in ('achieved','improving','no_change','worse','not_measurable')),
  activity    jsonb not null default '{}',  -- tasks done etc. (activity is not a result)
  evidence_id uuid references evidence(id),
  note        text
);

create table lessons (
  id          uuid primary key default gen_random_uuid(),
  investigation_id uuid references investigations(id),
  agent       text not null,
  scope       text not null,                -- detector key, agent key or 'all'
  lesson      text not null,
  adjustment  jsonb not null default '{}',  -- structured: {detector, severityDelta} / {hypothesis, confirmed} …
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table detector_stats (
  detector    text primary key,
  opened      int not null default 0,
  confirmed   int not null default 0,       -- investigations whose findings were confirmed
  dismissed   int not null default 0,
  succeeded   int not null default 0,       -- interventions that achieved their outcome
  failed      int not null default 0,
  severity_adjustment int not null default 0 check (severity_adjustment between -2 and 2),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Runtime: durable queue, signals, append-only ledger, side effects, usage, health
-- ---------------------------------------------------------------------------
create table runs (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null,                -- monitor, triage, investigate, review, decide, act, verify, learn, playbook
  agent       text not null,
  investigation_id uuid references investigations(id),
  commission_id uuid references commissions(id),
  dedupe_key  text,
  status      text not null default 'queued' check (status in ('queued','running','waiting','done','failed','cancelled','deferred')),
  state       jsonb not null default '{}',
  attempts    int not null default 0,
  max_attempts int not null default 4,
  run_after   timestamptz not null default now(),
  lease_until timestamptz,
  locked_by   text,
  last_error  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index runs_dedupe on runs (dedupe_key) where dedupe_key is not null and status in ('queued','running','waiting','deferred');
create index runs_ready on runs (status, run_after);

create table signals (
  id          bigserial primary key,
  source      text not null,                -- table or system
  kind        text not null,
  ref         text,
  data        jsonb not null default '{}',
  created_at  timestamptz not null default now(),
  processed_at timestamptz
);

create table events (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  investigation_id uuid,
  run_id      uuid,
  agent       text,
  type        text not null,                -- observe, triage, commission, tool, finding, challenge, decision, intervention, action, approval, effect, outcome, lesson, escalation, error, budget, config
  summary     text not null,
  data        jsonb not null default '{}'
);
create index events_inv on events (investigation_id, id);

create function events_append_only() returns trigger language plpgsql as $$
begin raise exception 'events is append-only'; end $$;
create trigger events_no_update before update or delete on events
  for each row execute function events_append_only();

create table side_effects (
  key         text primary key,
  action_id   uuid,
  status      text not null check (status in ('started','done','uncertain')),
  result      jsonb,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);

create table usage (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  run_id      uuid,
  agent       text not null,
  reasoner    text not null,
  model       text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_micro_gbp bigint not null default 0  -- millionths of a pound
);
create index usage_agent_day on usage (agent, at);

create table runtime_settings (
  id          boolean primary key default true check (id),
  paused      boolean not null default false,
  reasoner    text not null default 'rules' check (reasoner in ('rules','claude','claude_code')),
  default_model text not null default 'claude-opus-5-5',
  daily_budget_pence int not null default 10000,      -- whole system
  monthly_budget_pence int not null default 200000,
  monitor_interval_minutes int not null default 60,
  updated_at  timestamptz not null default now()
);

create table worker_heartbeats (
  worker_id   text primary key,
  started_at  timestamptz not null,
  beat_at     timestamptz not null,
  ticks       bigint not null default 0,
  last_error  text
);

-- ---------------------------------------------------------------------------
-- Audit (configuration, authority, strategy and decision changes)
-- ---------------------------------------------------------------------------
create table audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       text not null,                -- user id, agent key, or db role
  table_name  text not null,
  op          text not null,
  row_key     text,
  before      jsonb,
  after       jsonb
);

create function audit() returns trigger language plpgsql security definer set search_path = os, public as $$
declare who text := coalesce(nullif(current_setting('os.actor', true), ''), session_user);
begin
  insert into audit_log(actor, table_name, op, row_key, before, after)
  values (who, tg_table_name, tg_op,
          coalesce(to_jsonb(coalesce(new, old))->>'id', to_jsonb(coalesce(new, old))->>'key', to_jsonb(coalesce(new, old))->>'agent_key'),
          case when tg_op <> 'INSERT' then to_jsonb(old) - 'password_hash' end,
          case when tg_op <> 'DELETE' then to_jsonb(new) - 'password_hash' end);
  return coalesce(new, old);
end $$;

do $$ declare t text; begin
  foreach t in array array['company','north_star','flight_plan_items','milestones','kpis','agents','authority_policies',
    'data_sources','users','role_permissions','actions','integration_playbooks','integration_items','ma_strategy','runtime_settings','tasks']
  loop execute format('create trigger audit_%1$s after insert or update or delete on %1$s for each row execute function audit()', t);
  end loop; end $$;

create function north_star_version() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and (new.vision, new.mission, new.core_values, new.destination, new.financial_objectives)
       is distinct from (old.vision, old.mission, old.core_values, old.destination, old.financial_objectives) then
    insert into north_star_versions(version, snapshot, changed_by) values (old.version, to_jsonb(old), old.updated_by);
    new.version := old.version + 1;
    new.updated_at := now();
  end if;
  return new;
end $$;
create trigger north_star_version before update on north_star for each row execute function north_star_version();
