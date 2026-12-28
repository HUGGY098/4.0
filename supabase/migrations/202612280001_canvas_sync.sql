-- 4.0 Canvas sync tables. Run in Supabase SQL Editor.
create table if not exists public.canvas_connections (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null unique references auth.users(id) on delete cascade,
 canvas_url text not null,
 encrypted_token text not null,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.canvas_connections enable row level security;
revoke all on public.canvas_connections from anon, authenticated;
create table if not exists public.canvas_imports (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 canvas_assignment_id bigint not null,
 canvas_course_id bigint,
 event_id uuid references public.events(id) on delete set null,
 created_at timestamptz not null default now(),
 unique(user_id,canvas_assignment_id)
);
alter table public.canvas_imports enable row level security;
revoke all on public.canvas_imports from anon, authenticated;
create index if not exists canvas_imports_user_idx on public.canvas_imports(user_id);