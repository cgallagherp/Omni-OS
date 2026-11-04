-- Omni OS v2 — identity: roles, permissions, users and sessions.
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
  person_id     uuid, -- crew member; FK added once the operating model exists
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

