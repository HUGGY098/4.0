-- Multi-school Observer foundation.
-- Observer credentials are encrypted by server routes before being written here.
-- This table is never readable by anon/authenticated clients.
alter table public.observer_students
  drop constraint if exists observer_students_user_id_key;

alter table public.observer_students
  add constraint observer_students_school_user_unique unique (school_id, user_id);

alter table public.observer_students
  add column if not exists canvas_user_id bigint,
  add column if not exists canvas_display_name text,
  add column if not exists identity_verified_at timestamptz,
  add column if not exists identity_verified_by uuid references auth.users(id);

create unique index if not exists observer_students_school_canvas_user_unique
  on public.observer_students(school_id, canvas_user_id)
  where canvas_user_id is not null;

create table if not exists public.observer_connections (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null unique references public.schools(id) on delete cascade,
  encrypted_username text not null,
  encrypted_password text not null,
  credential_status text not null default 'stored'
    check (credential_status in ('stored','verified','needs_attention','disabled')),
  credential_version integer not null default 1,
  last_verified_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists observer_connections_status_idx
  on public.observer_connections(credential_status);

alter table public.observer_connections enable row level security;
revoke all on public.observer_connections from anon, authenticated;

comment on table public.observer_connections is
  'Per-school encrypted Observer login credentials. Only trusted server-side worker/API code may access this table.';
comment on column public.observer_students.canvas_user_id is
  'Verified numeric Canvas user ID from the paired student profile; unique within a school.';
comment on column public.observer_students.identity_verified_at is
  'Timestamp when an administrator verified the Canvas identity mapping.';
