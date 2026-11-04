-- Authority gateway. Every consequential agent action is a row in `agent_actions`, created only by
-- request_action(), which decides — in the database — whether it may run automatically, needs a
-- management approval, or is not permitted. Side effects are created only by effect_*()
-- functions, which read the authorised payload themselves, so what runs is exactly what was
-- authorised. The agent role has no direct write access to tasks, messages, the outbox,
-- milestones or the actions table.
set search_path = os, public;

-- Effective mode = the most restrictive of: the category ceiling, and the policy of every agent
-- in the chain that led to the request. Delegating work to another agent can never widen authority.
create function effective_mode(p_chain text[], p_category text) returns text
language plpgsql stable security definer set search_path = os, public as $$
declare
  m int;
  a text;
  pol text;
  enabled boolean;
begin
  select mode_rank(max_mode) into m from action_categories where key = p_category;
  if m is null then return 'off'; end if;
  if p_chain is null or array_length(p_chain, 1) is null then return 'off'; end if;
  foreach a in array p_chain loop
    select ag.enabled into enabled from agents ag where ag.key = a;
    if enabled is null or not enabled then return 'off'; end if;
    select coalesce(
      (select mode from authority_policies where agent_key = a and category = p_category),
      (select mode from authority_policies where agent_key = '*' and category = p_category),
      'off') into pol;
    m := least(m, mode_rank(pol));
  end loop;
  return case m when 0 then 'off' when 1 then 'approval' else 'auto' end;
end $$;

create function payload_digest(p jsonb) returns text language sql immutable as $$
  select encode(digest(convert_to(p::text, 'UTF8'), 'sha256'), 'hex')
$$;

create function request_action(
  p_agent text, p_chain text[], p_category text, p_summary text, p_payload jsonb,
  p_rationale text, p_evidence uuid[] default '{}', p_investigation uuid default null,
  p_intervention uuid default null
) returns agent_actions language plpgsql security definer set search_path = os, public as $$
declare
  mode text;
  st text;
  r agent_actions;
  lim int;
  today_count int;
begin
  if p_chain is null or p_chain[array_length(p_chain, 1)] <> p_agent then
    raise exception 'authority: the requesting agent must be the last entry in the chain';
  end if;
  if p_rationale is null or length(trim(p_rationale)) < 10 then
    raise exception 'authority: a rationale is required';
  end if;
  mode := effective_mode(p_chain, p_category);
  -- per-day limits on automatic actions (policy limits.maxPerDay)
  if mode = 'auto' then
    select (limits->>'maxPerDay')::int into lim from authority_policies
      where agent_key in (p_agent, '*') and category = p_category order by (agent_key = '*') limit 1;
    if lim is not null then
      select count(*) into today_count from agent_actions
        where agent = p_agent and category = p_category and mode_applied = 'auto' and created_at > now() - interval '1 day';
      if today_count >= lim then mode := 'approval'; end if;
    end if;
  end if;
  st := case mode when 'auto' then 'authorised' when 'approval' then 'awaiting_approval' else 'blocked' end;
  insert into agent_actions(investigation_id, intervention_id, agent, chain, category, summary, payload, payload_hash,
                      rationale, evidence_ids, mode_applied, status)
  values (p_investigation, p_intervention, p_agent, p_chain, p_category, p_summary, p_payload, payload_digest(p_payload),
          p_rationale, coalesce(p_evidence, '{}'), mode, st)
  returning * into r;
  insert into events(investigation_id, agent, type, summary, data)
  values (p_investigation, p_agent, 'action',
          format('%s requested %s: %s → %s', p_agent, p_category, p_summary, st),
          jsonb_build_object('action_id', r.id, 'category', p_category, 'mode', mode, 'chain', p_chain));
  return r;
end $$;

-- Management decision. Only a configured approver role may decide; the decision applies to the
-- exact payload shown (hash must match).
create function decide_action(p_action uuid, p_user uuid, p_decision text, p_note text, p_hash text)
returns agent_actions language plpgsql security definer set search_path = os, public as $$
declare
  r agent_actions;
  u users;
  roles_ok text[];
begin
  if p_decision not in ('approved','rejected') then raise exception 'decision must be approved or rejected'; end if;
  select * into r from agent_actions where id = p_action for update;
  if r.id is null then raise exception 'unknown action'; end if;
  if r.status <> 'awaiting_approval' then raise exception 'action is %, not awaiting approval', r.status; end if;
  if r.payload_hash <> p_hash then raise exception 'the proposal changed since it was shown; refresh and review again'; end if;
  select * into u from users where id = p_user and active;
  if u.id is null then raise exception 'unknown or inactive user'; end if;
  select approver_roles into roles_ok from action_categories where key = r.category;
  if not (u.role = any(roles_ok)) then
    raise exception 'role % cannot decide % actions', u.role, r.category;
  end if;
  if p_decision = 'rejected' and (p_note is null or length(trim(p_note)) = 0) then
    raise exception 'a reason is required to reject';
  end if;
  update agent_actions set status = p_decision, decided_by = u.id, decided_role = u.role, decided_at = now(), decision_note = p_note
    where id = p_action returning * into r;
  insert into events(investigation_id, agent, type, summary, data)
  values (r.investigation_id, null, 'approval', format('%s %s %s: %s', u.name, p_decision, r.category, r.summary),
          jsonb_build_object('action_id', r.id, 'user_id', u.id, 'role', u.role, 'note', p_note));
  insert into signals(source, kind, ref) values ('agent_actions', 'decided', r.id::text);
  return r;
end $$;

-- Start executing an authorised or approved action. Authority is re-checked at execution time:
-- an automatic action whose policy has since been tightened goes back for approval; an approval
-- whose approver no longer holds an approving role becomes stale.
create function begin_action(p_action uuid, p_agent text) returns agent_actions
language plpgsql security definer set search_path = os, public as $$
declare
  r agent_actions;
  mode text;
  approver_ok boolean;
begin
  select * into r from agent_actions where id = p_action for update;
  if r.id is null then raise exception 'unknown action'; end if;
  if r.agent <> p_agent then raise exception 'authority: % cannot execute an action requested by %', p_agent, r.agent; end if;
  if r.payload_hash <> payload_digest(r.payload) then raise exception 'authority: payload integrity check failed'; end if;
  mode := effective_mode(r.chain, r.category);
  if r.status = 'authorised' then
    if mode <> 'auto' then
      update agent_actions set status = case when mode = 'approval' then 'awaiting_approval' else 'blocked' end, mode_applied = mode
        where id = p_action returning * into r;
      return r;
    end if;
  elsif r.status = 'approved' then
    if mode = 'off' then
      update agent_actions set status = 'blocked', mode_applied = mode where id = p_action returning * into r;
      return r;
    end if;
    select exists(select 1 from users u join action_categories c on c.key = r.category
                  where u.id = r.decided_by and u.active and u.role = any(c.approver_roles)) into approver_ok;
    if not approver_ok then
      update agent_actions set status = 'stale', result = jsonb_build_object('reason', 'approver no longer authorised')
        where id = p_action returning * into r;
      return r;
    end if;
  elsif r.status = 'executing' then
    -- resumed after an interruption; side_effects decides whether the effect already happened
    null;
  else
    raise exception 'action is % and cannot be executed', r.status;
  end if;
  update agent_actions set status = 'executing', attempts = attempts + 1 where id = p_action returning * into r;
  return r;
end $$;

create function complete_action(p_action uuid, p_agent text, p_status text, p_result jsonb) returns agent_actions
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions;
begin
  if p_status not in ('executed','failed','stale') then raise exception 'invalid completion status'; end if;
  update agent_actions set status = p_status, result = p_result, executed_at = case when p_status = 'executed' then now() end
    where id = p_action and agent = p_agent and status = 'executing' returning * into r;
  if r.id is null then raise exception 'action is not executing'; end if;
  insert into events(investigation_id, agent, type, summary, data)
  values (r.investigation_id, p_agent, 'effect', format('%s %s: %s', r.category, p_status, r.summary),
          jsonb_build_object('action_id', r.id, 'result', p_result));
  return r;
end $$;

create function require_executing(p_action uuid, p_categories text[]) returns agent_actions
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions;
begin
  select * into r from agent_actions where id = p_action;
  if r.id is null or r.status <> 'executing' then raise exception 'authority: action % is not executing', p_action; end if;
  if not (r.category = any(p_categories)) then
    raise exception 'authority: % actions cannot produce this effect', r.category;
  end if;
  return r;
end $$;

-- ---- Effects -------------------------------------------------------------------------------
create function effect_create_task(p_action uuid) returns uuid
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; tid uuid;
begin
  r := require_executing(p_action, array['internal_task']);
  select id into tid from actions where agent_action_id = p_action;   -- idempotent
  if tid is not null then return tid; end if;
  insert into actions(title, description, owner_id, due_date, investigation_id, intervention_id, agent_action_id, created_by_agent)
  values (r.payload->>'title', r.payload->>'detail', nullif(r.payload->>'owner_id','')::uuid,
          nullif(r.payload->>'due_date','')::date, r.investigation_id, r.intervention_id, r.id, r.agent)
  returning id into tid;
  return tid;
end $$;

create function effect_internal_message(p_action uuid) returns uuid
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; mid uuid;
begin
  r := require_executing(p_action, array['internal_message','escalation','management_report']);
  select id into mid from messages where action_id = p_action;
  if mid is not null then return mid; end if;
  insert into messages(to_person_id, to_role, subject, body, kind, investigation_id, action_id, from_agent)
  values (nullif(r.payload->>'to_person_id','')::uuid, r.payload->>'to_role', r.payload->>'subject', r.payload->>'body',
          case r.category when 'escalation' then 'escalation' when 'management_report' then 'report' else 'follow_up' end,
          r.investigation_id, r.id, r.agent)
  returning id into mid;
  return mid;
end $$;

-- External communication: never sent by an agent. The approved draft is handed to its owner;
-- it is queued for an integration only if that integration has approved live-write access.
create function effect_external_message(p_action uuid) returns uuid
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; oid uuid; live boolean;
begin
  r := require_executing(p_action, array['external_communication']);
  if r.decided_by is null then raise exception 'authority: external communication requires a recorded approval'; end if;
  select id into oid from external_outbox where action_id = p_action;
  if oid is not null then return oid; end if;
  select (mode = 'live_write') into live from data_sources where key = r.payload->>'channel_source';
  insert into external_outbox(action_id, channel, recipient, subject, body, status, owner_id)
  values (r.id, coalesce(r.payload->>'channel','email'), r.payload->>'recipient', r.payload->>'subject', r.payload->>'body',
          case when coalesce(live, false) and coalesce((r.payload->>'send_via_integration')::boolean, false) then 'queued' else 'handed_to_owner' end,
          nullif(r.payload->>'owner_id','')::uuid)
  returning id into oid;
  -- the owner gets a task to send it themselves
  insert into actions(title, description, owner_id, due_date, investigation_id, intervention_id, agent_action_id, created_by_agent)
  values ('Send approved message: ' || coalesce(r.payload->>'subject', 'customer communication'),
          'Approved by management. Recipient: ' || (r.payload->>'recipient') || E'\n\n' || (r.payload->>'body'),
          nullif(r.payload->>'owner_id','')::uuid, current_date + 3, r.investigation_id, r.intervention_id, r.id, r.agent);
  return oid;
end $$;

-- Writing a task into the CRM (external system of record). Without approved live-write access the
-- task is created internally and labelled as such; nothing pretends to write to HubSpot.
create function effect_crm_task(p_action uuid) returns jsonb
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; live boolean; tid uuid; oid uuid;
begin
  r := require_executing(p_action, array['crm_internal_task']);
  select (mode = 'live_write') into live from data_sources where key = 'hubspot_crm';
  if coalesce(live, false) then
    select id into oid from external_outbox where action_id = p_action;
    if oid is null then
      insert into external_outbox(action_id, channel, recipient, subject, body, status, owner_id)
      values (r.id, 'crm_task', coalesce(r.payload->>'customer_id',''), r.payload->>'title', coalesce(r.payload->>'detail',''), 'queued',
              nullif(r.payload->>'owner_id','')::uuid) returning id into oid;
    end if;
    return jsonb_build_object('outbox_id', oid, 'mode', 'live_write');
  end if;
  select id into tid from actions where agent_action_id = p_action;
  if tid is null then
    insert into actions(title, description, owner_id, due_date, investigation_id, intervention_id, agent_action_id, created_by_agent)
    values (r.payload->>'title', coalesce(r.payload->>'detail','') || E'\n\n(CRM write access not approved: created as an Omni OS task.)',
            nullif(r.payload->>'owner_id','')::uuid, nullif(r.payload->>'due_date','')::date, r.investigation_id, r.intervention_id, r.id, r.agent)
    returning id into tid;
  end if;
  return jsonb_build_object('task_id', tid, 'mode', 'internal_fallback');
end $$;

-- Changing an agreed commitment (milestone date/owner/status). Approval-only; preconditions re-checked.
create function effect_change_milestone(p_action uuid) returns jsonb
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; m priority_milestones;
begin
  r := require_executing(p_action, array['record_change']);
  if r.decided_by is null then raise exception 'authority: record changes require a recorded approval'; end if;
  select * into m from priority_milestones where id = (r.payload->>'milestone_id')::uuid for update;
  if m.id is null then raise exception 'milestone not found'; end if;
  if r.payload ? 'expected_due_date' and m.due_date <> (r.payload->>'expected_due_date')::date then
    return jsonb_build_object('stale', true, 'reason', 'milestone due date changed since the proposal');
  end if;
  update priority_milestones set
    due_date = coalesce(nullif(r.payload->>'new_due_date','')::date, due_date),
    owner_id = coalesce(nullif(r.payload->>'new_owner_id','')::uuid, owner_id),
    original_due_date = coalesce(original_due_date, m.due_date),
    last_update_at = now()
  where id = m.id;
  return jsonb_build_object('milestone_id', m.id, 'previous_due_date', m.due_date, 'new_due_date', r.payload->>'new_due_date');
end $$;

-- Adding a researched company to the acquisition pipeline (internal record).
create function effect_add_ma_target(p_action uuid) returns uuid
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; tid uuid;
begin
  r := require_executing(p_action, array['pipeline_update']);
  select id into tid from ma_targets where lower(name) = lower(r.payload->>'name');
  if tid is not null then return tid; end if;
  insert into ma_targets(name, sector, description, stage, fit_score, fit_rationale, revenue_pence, source, last_activity_at)
  values (r.payload->>'name', r.payload->>'sector', r.payload->>'description', 'identified',
          (r.payload->>'fit_score')::int, r.payload->'fit_rationale', nullif(r.payload->>'revenue_pence','')::bigint,
          r.payload->>'source', now())
  returning id into tid;
  return tid;
end $$;

-- Level 5 decisions (concessions, pricing, contracts, financial commitments, strategy, personnel):
-- an agent never applies them. Approval hands the approved proposal to the accountable person.
create function effect_handover(p_action uuid) returns uuid
language plpgsql security definer set search_path = os, public as $$
declare r agent_actions; tid uuid;
begin
  r := require_executing(p_action, array['commercial_concession','pricing_change','financial_commitment','contract_change','strategy_change','personnel_decision']);
  if r.decided_by is null then raise exception 'authority: requires a recorded approval'; end if;
  select id into tid from actions where agent_action_id = p_action;
  if tid is not null then return tid; end if;
  insert into actions(title, description, owner_id, due_date, investigation_id, intervention_id, agent_action_id, created_by_agent)
  values ('Approved: ' || r.summary,
          'Management approved this ' || replace(r.category, '_', ' ') || '. The agent has not applied it; the accountable owner does.' ||
          E'\n\n' || jsonb_pretty(r.payload),
          nullif(r.payload->>'owner_id','')::uuid, current_date + 5, r.investigation_id, r.intervention_id, r.id, r.agent)
  returning id into tid;
  return tid;
end $$;

-- Management approves a draft integration playbook; this materialises the plan items.
create function approve_playbook(p_playbook uuid, p_user uuid) returns int
language plpgsql security definer set search_path = os, public as $$
declare pb integration_playbooks; u users; n int := 0; it jsonb;
begin
  select * into u from users where id = p_user and active;
  if u.id is null or u.role not in ('ceo','owner_admin') then raise exception 'only the CEO or an administrator can approve a playbook'; end if;
  select * into pb from integration_playbooks where id = p_playbook for update;
  if pb.status <> 'draft' then raise exception 'playbook is %', pb.status; end if;
  update integration_playbooks set status = 'superseded' where acquisition_id = pb.acquisition_id and status = 'approved';
  update integration_playbooks set status = 'approved', approved_by = u.id, approved_at = now() where id = pb.id;
  delete from integration_items where acquisition_id = pb.acquisition_id and status = 'not_started';
  for it in select * from jsonb_array_elements(pb.content->'items') loop
    insert into integration_items(acquisition_id, playbook_id, key, workstream, title, owner_id, owner_role, due_date,
      completion_criteria, human_only, citations, depends_on)
    values (pb.acquisition_id, pb.id, it->>'key', it->>'workstream', it->>'title', nullif(it->>'owner_id','')::uuid, it->>'owner_role',
      (it->>'due_date')::date, it->>'completion_criteria', coalesce((it->>'human_only')::boolean, false),
      coalesce(it->'citations', '[]'), coalesce(array(select jsonb_array_elements_text(it->'depends_on')), '{}'))
    on conflict (acquisition_id, key) do nothing;
    n := n + 1;
  end loop;
  insert into events(agent, type, summary, data) values (null, 'approval',
    format('%s approved integration playbook v%s (%s items)', u.name, pb.version, n), jsonb_build_object('playbook_id', pb.id));
  insert into signals(source, kind, ref) values ('integration_playbooks', 'approved', pb.id::text);
  return n;
end $$;

-- Immutability of authorised proposals.
create function actions_guard() returns trigger language plpgsql as $$
begin
  if (new.payload, new.payload_hash, new.category, new.agent, new.chain, new.created_at)
     is distinct from (old.payload, old.payload_hash, old.category, old.agent, old.chain, old.created_at) then
    raise exception 'actions: proposals are immutable';
  end if;
  return new;
end $$;
create trigger actions_guard before update on agent_actions for each row execute function actions_guard();

-- Playbooks written by the agent are always drafts.
create function playbook_guard() returns trigger language plpgsql as $$
begin
  if current_user = 'os_agent' and (tg_op = 'INSERT' and new.status <> 'draft') then
    raise exception 'agents can only create draft playbooks';
  end if;
  return new;
end $$;
create trigger playbook_guard before insert on integration_playbooks for each row execute function playbook_guard();

-- ---- Change signals (event-driven investigations) -------------------------------------------
create function signal_stmt() returns trigger language plpgsql security definer set search_path = os, public as $$
begin insert into signals(source, kind) values (tg_table_name, lower(tg_op)); return null; end $$;

create function signal_row() returns trigger language plpgsql security definer set search_path = os, public as $$
begin
  insert into signals(source, kind, ref, data) values (tg_table_name, lower(tg_op), (to_jsonb(new)->>'id'),
    case when tg_op = 'UPDATE' and to_jsonb(old) ? 'status' then jsonb_build_object('from', to_jsonb(old)->>'status', 'to', to_jsonb(new)->>'status') else '{}' end);
  return null;
end $$;

do $$ declare t text; begin
  foreach t in array array['arr_monthly','support_tickets','usage_monthly','cost_ledger','deals','headcount_monthly','documents'] loop
    execute format('create trigger signal_%1$s after insert or update or delete on %1$s for each statement execute function signal_stmt()', t);
  end loop;
  foreach t in array array['priority_milestones','actions','integration_items','messages'] loop
    execute format('create trigger signal_%1$s after insert or update on %1$s for each row execute function signal_row()', t);
  end loop;
end $$;
