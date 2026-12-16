-- North Star versioning (restored from v1, where a trigger kept every material change as a
-- permanent version). updateNorthStar relies on it: without it the version history stayed empty.
-- The author is the signed-in person (os.actor = 'user:<uuid>'), else the updated_by given.
set search_path = os, public;

create function north_star_bump_version() returns trigger language plpgsql as $$
declare who text := coalesce(nullif(current_setting('os.actor', true), ''), '');
begin
  if (to_jsonb(new) - 'updated_at' - 'version' - 'updated_by' - 'last_change_summary')
     is distinct from (to_jsonb(old) - 'updated_at' - 'version' - 'updated_by' - 'last_change_summary') then
    new.version := old.version + 1;
    new.updated_by := coalesce(case when who ~ '^user:[0-9a-f-]{36}$' then substring(who from 6)::uuid end, new.updated_by);
  else
    new.last_change_summary := old.last_change_summary;
  end if;
  return new;
end $$;

create function north_star_record_version() returns trigger language plpgsql security definer set search_path = os, public as $$
begin
  if tg_op = 'INSERT' or new.version <> old.version then
    insert into north_star_versions(north_star_id, version, snapshot, change_summary, changed_by)
    values (new.id, new.version, to_jsonb(new) - 'id' - 'created_at' - 'last_change_summary',
            coalesce(new.last_change_summary, case when tg_op = 'INSERT' then 'Initial North Star' end), new.updated_by)
    on conflict (north_star_id, version) do nothing;
  end if;
  return new;
end $$;

create trigger north_star_bump before update on north_stars for each row execute function north_star_bump_version();
create trigger north_star_version after insert or update on north_stars for each row execute function north_star_record_version();

-- existing North Stars: record their current state as the first version
insert into north_star_versions(north_star_id, version, snapshot, change_summary, changed_by, created_at)
select n.id, n.version, to_jsonb(n) - 'id' - 'created_at' - 'last_change_summary', coalesce(n.last_change_summary, 'Initial North Star'), n.updated_by, n.created_at
from north_stars n where not exists (select 1 from north_star_versions v where v.north_star_id = n.id);
