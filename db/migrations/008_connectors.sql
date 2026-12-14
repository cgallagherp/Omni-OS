-- Read-only connectors (first: Google Analytics 4 and a telephony call/transcript import).
-- Additive only.
--
-- 1. Live read-only access is an explicit, recorded approval, like live write. A person with
--    manage_integrations requests it, and a person with manage_integrations confirms it; the
--    switch to read_only is stamped by a trigger with who approved it and when. Configuration
--    files cannot grant it: a source inserted as read_only has no approval and connectors refuse
--    to run against it.
-- 2. Credentials stay encrypted in source_secrets (AES-256-GCM, key from OS_ENCRYPTION_KEY). The
--    web app may now read the non-secret description of a credential (e.g. the service-account
--    email and when it was added), never the ciphertext.
-- 3. Connectors (os_sync) read the company's channel mapping from companies.business_model.
set search_path = os, public;

alter table data_sources
  add column if not exists read_requested_by text,
  add column if not exists read_requested_at timestamptz,
  add column if not exists read_approved_by  text,
  add column if not exists read_approved_at  timestamptz;

alter table source_secrets
  add column if not exists label      text,                          -- non-secret description, e.g. service-account email
  add column if not exists created_by text,
  add column if not exists created_at timestamptz not null default now();

grant select (source_key, label, created_by, created_at, updated_at) on source_secrets to os_app;
grant select (id, business_model) on companies to os_sync;

-- Stamp (or clear) the read-only approval whenever the mode changes.
create or replace function data_sources_read_approval() returns trigger
language plpgsql security definer set search_path = os, public as $$
declare
  who text := coalesce(nullif(current_setting('os.actor', true), ''), session_user);
  uid uuid := case when who ~ '^user:[0-9a-f-]{36}$' then substring(who from 6)::uuid end;
  uname text;
begin
  if tg_op = 'INSERT' then
    -- configuration and setup cannot grant live access
    new.read_approved_by := null; new.read_approved_at := null;
    return new;
  end if;
  if new.mode is not distinct from old.mode then
    -- the approval can only be stamped by a change of mode, never written directly
    new.read_approved_by := old.read_approved_by; new.read_approved_at := old.read_approved_at;
    return new;
  end if;
  if new.mode = 'read_only' then
    if uid is null then raise exception 'live read-only access must be approved by a signed-in person'; end if;
    select u.name into uname from users u join role_permissions rp on rp.role = u.role
      where u.id = uid and u.active and rp.permission = 'manage_integrations';
    if uname is null then raise exception 'only a person with manage_integrations can approve live read-only access'; end if;
    new.read_approved_by := uname;
    new.read_approved_at := now();
  elsif new.mode in ('disabled', 'simulated') then
    -- going back to simulated or off withdraws the approval; switching on again needs a new one
    new.read_approved_by := null; new.read_approved_at := null;
    new.read_requested_by := null; new.read_requested_at := null;
  end if;
  return new;
end $$;

drop trigger if exists data_sources_read_approval on data_sources;
create trigger data_sources_read_approval before insert or update on data_sources
  for each row execute function data_sources_read_approval();
