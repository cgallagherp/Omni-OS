-- Reference data that encodes hard rules (category ceilings), and role grants.
set search_path = os, public;

-- Ceilings are part of the framework, not configuration: a company can make an agent *less*
-- autonomous than this, never more. Level 5 is never automatic.
insert into action_categories(key, level, name, description, max_mode, approver_roles) values
 ('record_findings',        2, 'Record findings',            'Record observations, findings, hypotheses and evidence.', 'auto', '{ceo,owner_admin}'),
 ('commission_investigation',2,'Commission investigation',   'The Principal commissions a specialist investigation.', 'auto', '{ceo,owner_admin}'),
 ('internal_task',          4, 'Create internal task',        'Create a follow-up task for a named person inside the company.', 'auto', '{ceo,owner_admin,executive}'),
 ('internal_message',       4, 'Internal follow-up',          'Send an internal message or follow-up to a colleague.', 'auto', '{ceo,owner_admin,executive}'),
 ('escalation',             4, 'Escalate to management',      'Escalate an unresolved issue to management.', 'auto', '{ceo,owner_admin}'),
 ('management_report',      4, 'Management report',           'Prepare and circulate an internal management report.', 'auto', '{ceo,owner_admin}'),
 ('pipeline_update',        4, 'Update M&A pipeline',         'Add a researched company to the internal acquisition pipeline.', 'auto', '{ceo,owner_admin}'),
 ('crm_internal_task',      4, 'Create CRM task',             'Create an internal follow-up task in the CRM (a write to an external system of record).', 'auto', '{ceo,owner_admin,executive}'),
 ('external_communication', 5, 'External communication',      'Any communication to a customer, supplier, target or other third party.', 'approval', '{ceo,owner_admin,executive}'),
 ('commercial_concession',  5, 'Commercial concession',       'Discounts, credits, free periods or other concessions.', 'approval', '{ceo,owner_admin}'),
 ('pricing_change',         5, 'Pricing change',              'Changes to list or contracted prices.', 'approval', '{ceo,owner_admin}'),
 ('financial_commitment',   5, 'Financial commitment',        'Commitments to spend, hire or contract.', 'approval', '{ceo,owner_admin}'),
 ('contract_change',        5, 'Contractual change',          'Changes to customer, supplier or other contracts.', 'approval', '{ceo,owner_admin}'),
 ('strategy_change',        5, 'Material strategy change',    'Changes to the North Star, Flight Plan or agreed priorities.', 'approval', '{ceo,owner_admin}'),
 ('personnel_decision',     5, 'Personnel decision',          'Any decision about a named individual.', 'approval', '{ceo,owner_admin}'),
 ('record_change',          5, 'Modify operational records',  'Deleting or materially modifying operational records (e.g. a milestone date or owner).', 'approval', '{ceo,owner_admin}');

insert into permissions(key, description) values
 ('view',                 'See the operating system'),
 ('view_finance',         'See revenue, cost and customer-level financial data'),
 ('update_tasks',         'Update tasks and reply to agent requests'),
 ('edit_strategy',        'Edit the North Star and Flight Plan'),
 ('approve_actions',      'Decide agent proposals (subject to each category''s approver roles)'),
 ('configure_agents',     'Enable agents and change their objectives'),
 ('configure_authority',  'Change agent authority (within the framework ceilings)'),
 ('manage_users',         'Add and remove users and change roles'),
 ('manage_integrations',  'Configure data sources and credentials'),
 ('approve_integration',  'Approve integration playbooks'),
 ('run_investigation',    'Ask the system to investigate something');

-- Calculated KPIs: the runtime may write values only for metrics that have a deterministic
-- calculation, and never overwrite a value a person entered.
create function record_calculated_metric(p_key text, p_period date, p_value numeric, p_target numeric) returns void
language plpgsql security definer set search_path = os, public as $$
declare mid uuid;
begin
  select id into mid from metrics where key = p_key and calc is not null;
  if mid is null then raise exception 'metric % has no deterministic calculation', p_key; end if;
  insert into metric_values(metric_id, period_start, value, target, source) values (mid, p_period, p_value, p_target, 'calculated')
  on conflict (metric_id, period_start) do update set value = excluded.value, target = excluded.target, updated_at = now()
    where metric_values.source in ('calculated','seed');
end $$;

-- ---- Roles and grants ----------------------------------------------------------------------
grant usage on schema os to os_app, os_agent, os_sync;
alter default privileges in schema os revoke all on tables from public;

-- Web application (people)
grant select on all tables in schema os to os_app;
revoke select on source_secrets from os_app;
grant insert, update on source_secrets to os_app;
-- the operating model (people run the company through the app)
grant insert, update, delete on companies, company_branding, crew_members, north_stars, north_star_versions, success_conditions,
  milestones, winning_moves, annual_goals, quarters, quarterly_priorities, priority_milestones, milestone_dependencies,
  metrics, metric_values, metric_links, meetings, meeting_attendees, meeting_agenda_items, issues, decisions, actions,
  comments, dependencies, weekly_scorecards, email_outbox, board_reports, listening_rounds, onboarding_milestones,
  governance_items, org_actions, quarterly_resets to os_app;
-- configuration and agent-facing records
grant insert, update, delete on users, sessions, role_permissions, agents, authority_policies, data_sources, messages, runtime_settings,
  ma_strategy, ma_targets, acquisitions, documents, document_passages, synergies, integration_items, external_outbox to os_app;
grant insert on signals, runs, events, audit_log to os_app;
-- management may dismiss a case (status only; the agents own everything else on it)
grant update (status, resolution, resolved_at, updated_at) on investigations to os_app;
grant usage on all sequences in schema os to os_app;
grant execute on function decide_action(uuid, uuid, text, text, text), approve_playbook(uuid, uuid), effective_mode(text[], text) to os_app;

-- Autonomous runtime (agents). Read business and operating data; write only its own working records.
grant select on all tables in schema os to os_agent;
revoke select on users, sessions, source_secrets, audit_log from os_agent;
grant select (id, email, name, role, person_id, active) on users to os_agent;
grant insert, update on observations, investigations, commissions, evidence, findings, interventions, outcomes,
  lessons, detector_stats, runs, side_effects, usage, worker_heartbeats, integration_playbooks to os_agent;
grant update (processed_at) on signals to os_agent;
grant insert on events, signals to os_agent;
grant usage on all sequences in schema os to os_agent;
grant execute on function request_action(text, text[], text, text, jsonb, text, uuid[], uuid, uuid),
  begin_action(uuid, text), complete_action(uuid, text, text, jsonb), effective_mode(text[], text),
  effect_create_task(uuid), effect_internal_message(uuid), effect_external_message(uuid), effect_crm_task(uuid),
  effect_change_milestone(uuid), effect_add_ma_target(uuid), effect_handover(uuid),
  record_calculated_metric(text, date, numeric, numeric) to os_agent;

-- Data connectors: load governed data only.
grant select on data_sources, source_secrets, customers, products to os_sync;
grant select, insert, update, delete on customers, products, arr_monthly, support_tickets, usage_monthly, deals,
  cost_ledger, budgets, headcount_monthly, documents, document_passages, sync_runs to os_sync;
grant update (status, last_sync_at, last_error) on data_sources to os_sync;
grant usage on all sequences in schema os to os_sync;

-- Security-definer functions must not be callable by anyone not granted above.
revoke execute on all functions in schema os from public;
grant execute on function mode_rank(text), payload_digest(jsonb) to os_app, os_agent, os_sync;
