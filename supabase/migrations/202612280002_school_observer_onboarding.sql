-- School-based Canvas Observer onboarding for 4.0.
-- All privileged operations run through server API routes using the Supabase service role.
create table if not exists public.schools (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  normalized_name text not null unique,
  canvas_domain text,
  connection_status text not null default 'pending_setup'
    check (connection_status in ('pending_setup','active','paused','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.school_requests (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','withdrawn')),
  student_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id, user_id)
);

create table if not exists public.observer_students (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  encrypted_pairing_code text,
  pairing_status text not null default 'awaiting_code'
    check (pairing_status in ('awaiting_code','code_submitted','paired','paused')),
  paired_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id)
);

create table if not exists public.canvas_sync_logs (
  id uuid primary key default gen_random_uuid(),
  school_id uuid references public.schools(id) on delete cascade,
  status text not null
    check (status in ('started','success','partial','failed','blocked')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  students_checked integer not null default 0,
  assignments_added integer not null default 0,
  assignments_updated integer not null default 0,
  message text,
  created_at timestamptz not null default now()
);

create index if not exists school_requests_user_idx on public.school_requests(user_id);
create index if not exists school_requests_status_idx on public.school_requests(status);
create index if not exists observer_students_school_idx on public.observer_students(school_id);
create index if not exists canvas_sync_logs_school_created_idx on public.canvas_sync_logs(school_id, created_at desc);

alter table public.schools enable row level security;
alter table public.school_requests enable row level security;
alter table public.observer_students enable row level security;
alter table public.canvas_sync_logs enable row level security;

-- No direct client policies: requests, pairing codes, and school data are accessed
-- only through authenticated server routes. The service role bypasses RLS.
revoke all on public.schools from anon, authenticated;
revoke all on public.school_requests from anon, authenticated;
revoke all on public.observer_students from anon, authenticated;
revoke all on public.canvas_sync_logs from anon, authenticated;
