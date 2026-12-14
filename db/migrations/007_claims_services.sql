-- Governed data for a claims-services business (first used by Compass CHC): web analytics,
-- marketing spend, enquiries, cases and their stage history, complaints, team capacity, and
-- sales calls with transcripts. Like the other governed tables these are written only by
-- connectors (os_sync) and read by people (os_app) and agents (os_agent).
--
-- Call scripts are management configuration (os_app writes). Call assessments are the agents'
-- working labels of each call against the script (os_agent writes); conversion rates and
-- patterns are always computed from labels plus outcomes in code, never by a model.
--
-- Deliberately absent: any column naming the advisor, caseworker or advocate who handled an
-- enquiry, call or case. Findings are about channels, script steps, stages and teams, never
-- about named individuals.
set search_path = os, public;

-- Revenue lines are company specific (fee income by product for a claims business).
alter table finance_monthly drop constraint if exists finance_monthly_line_check;
alter table finance_monthly add constraint finance_monthly_line_check check (line ~ '^[a-z0-9_]+$');

-- GA4 aggregates by day / channel / campaign / landing page. No user-level data.
create table web_analytics_daily (
  day              date not null,
  channel          text not null,           -- GA4 default channel group, mapped to the company's channels
  source_medium    text not null default '(not set)',
  campaign         text not null default '(not set)',
  landing_page     text not null default '(not set)',
  region           text not null default '(not set)',
  sessions         integer not null check (sessions >= 0),
  engaged_sessions integer not null check (engaged_sessions >= 0),
  enquiry_forms    integer not null default 0 check (enquiry_forms >= 0),   -- key event: enquiry form submitted
  call_clicks      integer not null default 0 check (call_clicks >= 0),     -- key event: click-to-call
  synthetic        boolean not null default false,
  primary key (day, channel, source_medium, campaign, landing_page, region)
);

create table marketing_spend_monthly (
  month        date not null,
  channel      text not null,
  campaign     text not null default '(all)',
  amount_pence bigint not null check (amount_pence >= 0),
  synthetic    boolean not null default false,
  primary key (month, channel, campaign)
);

create table enquiries (
  id               text primary key,          -- CRM lead id
  received_at      timestamptz not null,
  channel          text not null,
  campaign         text,
  landing_page     text,
  region           text,
  route            text not null check (route in ('web_form','phone','referral','partner')),
  assessed_at      timestamptz,                -- free initial assessment completed
  strength         text check (strength in ('strong','good','balanced','not_eligible')),
  proposal_at      timestamptz,                -- proposal ("good letter") sent
  signed_at        timestamptz,                -- first paid stage signed
  lost_reason      text,
  synthetic        boolean not null default false
);
create index enquiries_received on enquiries(received_at);

create table cases (
  id               text primary key,          -- case management id
  enquiry_id       text references enquiries(id),
  opened_at        date not null,
  region           text,                      -- ICB area
  care_setting     text,
  status           text not null check (status in ('active','eligible','ineligible_closed','withdrawn','closed')),
  closed_at        date,
  synthetic        boolean not null default false
);

-- One row per stage the client buys. sold -> started -> submitted -> decided.
create table case_stages (
  case_id          text not null references cases(id) on delete cascade,
  stage            text not null,             -- company stage key, e.g. stage1_report, advocacy, stage2_appeal
  sold_at          date not null,
  fee_pence        bigint not null check (fee_pence >= 0),
  started_at       date,
  submitted_at     date,                      -- report issued / DST meeting held / appeal lodged
  decided_at       date,
  outcome          text check (outcome in ('eligible','ineligible','partial','withdrawn','refund_awarded','no_refund')),
  waiting_on       text,                      -- e.g. 'medical_records', 'icb_booking', 'client' while open
  synthetic        boolean not null default false,
  primary key (case_id, stage)
);

create table complaints (
  id          text primary key,
  case_id     text references cases(id),
  opened_at   date not null,
  closed_at   date,
  category    text not null,
  upheld      boolean,
  synthetic   boolean not null default false
);

-- Aggregated team capacity (never per person).
create table capacity_monthly (
  month            date not null,
  team             text not null,
  fte              numeric(6,2) not null,
  available_hours  numeric(10,1) not null,
  productive_hours numeric(10,1) not null,
  synthetic        boolean not null default false,
  primary key (month, team)
);

create table calls (
  id           text primary key,              -- telephony call id
  enquiry_id   text references enquiries(id),
  started_at   timestamptz not null,
  direction    text not null check (direction in ('inbound','outbound')),
  call_type    text not null,                 -- e.g. first_call, follow_up, proposal_call
  team         text,                          -- team, never the individual
  duration_s   integer not null check (duration_s >= 0),
  outcome      text,                          -- immediate call disposition
  synthetic    boolean not null default false
);
create index calls_started on calls(started_at);

create table call_transcripts (
  call_id     text primary key references calls(id) on delete cascade,
  transcript  jsonb not null,                 -- [{speaker:'advisor'|'client', text}]
  redacted    boolean not null default true,  -- personal data removed at source
  synthetic   boolean not null default false
);

create table call_scripts (
  id          uuid primary key default gen_random_uuid(),
  key         text not null,
  version     integer not null,
  name        text not null,
  call_type   text not null,
  steps       jsonb not null,                 -- [{key,title,guidance,cues:[...],required}]
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (key, version)
);

create table call_assessments (
  call_id        text not null references calls(id) on delete cascade,
  script_id      uuid not null references call_scripts(id),
  labeller       text not null,               -- 'rules' or a model reasoner
  steps          jsonb not null,              -- {stepKey: 'covered'|'partial'|'missed'}
  features       jsonb not null default '{}', -- {objections:[...], talk_ratio, ...} as labelled
  assessed_at    timestamptz not null default now(),
  primary key (call_id, script_id)
);

grant select on web_analytics_daily, marketing_spend_monthly, enquiries, cases, case_stages, complaints,
  capacity_monthly, calls, call_transcripts, call_scripts, call_assessments to os_app, os_agent, os_sync;
grant select, insert, update, delete on web_analytics_daily, marketing_spend_monthly, enquiries, cases, case_stages,
  complaints, capacity_monthly, calls, call_transcripts to os_sync;
grant insert, update on call_scripts to os_app;
grant insert, update, delete on call_assessments to os_agent;

create trigger signal_web_analytics after insert or update or delete on web_analytics_daily for each statement execute function signal_stmt();
create trigger signal_enquiries after insert or update or delete on enquiries for each statement execute function signal_stmt();
create trigger signal_case_stages after insert or update or delete on case_stages for each statement execute function signal_stmt();
create trigger signal_calls after insert or update or delete on calls for each statement execute function signal_stmt();
create trigger signal_complaints after insert or update or delete on complaints for each statement execute function signal_stmt();
