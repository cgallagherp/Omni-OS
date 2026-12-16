-- The offsite's "Approve the next 90 days" calls approve_quarterly_reset (src/lib/actions/reset.ts),
-- which v1 had and v2 lacked, so approving an offsite failed. Restored with v2's authority model:
-- the approver is the signed-in person (os.actor = 'user:<uuid>') and must be the CEO or an administrator.
set search_path = os, public;

create function approve_quarterly_reset(p_reset_id uuid, p_snapshot jsonb) returns void
language plpgsql security invoker set search_path = os, public as $$
declare
  who text := coalesce(nullif(current_setting('os.actor', true), ''), '');
  u users;
  r quarterly_resets;
  unclassified int;
begin
  if who ~ '^user:[0-9a-f-]{36}$' then select * into u from users where id = substring(who from 6)::uuid and active; end if;
  if u.id is null or u.role not in ('ceo', 'owner_admin') then
    raise exception 'Only the CEO or a company administrator can approve the next 90 days' using errcode = '42501';
  end if;
  select * into r from quarterly_resets where id = p_reset_id for update;
  if r.id is null then raise exception 'Quarterly offsite not found' using errcode = 'P0001'; end if;
  if r.status = 'approved' then raise exception 'This plan has already been approved' using errcode = 'P0001'; end if;
  select count(*) into unclassified from quarterly_priorities where quarter_id = r.from_quarter_id and outcome is null;
  if unclassified > 0 then
    raise exception 'Classify every priority from the last 90 days (achieved, partly achieved, missed or stopped) before approving' using errcode = 'P0001';
  end if;
  if not exists (select 1 from quarterly_priorities where quarter_id = r.to_quarter_id) then
    raise exception 'Agree at least one priority for the next 90 days before approving' using errcode = 'P0001';
  end if;
  update quarters set status = 'closed' where id = r.from_quarter_id;
  update quarters set status = 'active', approved_at = now(), approved_by = u.id where id = r.to_quarter_id;
  update quarterly_priorities set status = 'on_track' where quarter_id = r.to_quarter_id and status = 'not_started';
  -- Scorecard review: keep the measures that predict performance, archive the rest (history kept)
  update metrics m set archived = true where (r.scorecard_review ->> m.id::text) = 'drop';
  update quarterly_resets set status = 'approved', approved_at = now(), approved_by = u.id, summary_snapshot = p_snapshot where id = p_reset_id;
end $$;

grant execute on function approve_quarterly_reset(uuid, jsonb) to os_app;
