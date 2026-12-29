-- Persistent, user-scoped Canvas learning content.
create table if not exists public.canvas_learning_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  school_id uuid references public.schools(id) on delete set null,
  canvas_course_id bigint,
  canvas_resource_id bigint,
  kind text not null check (kind in ('assignment','assessment','task','study_topic','class_activity')),
  title text not null check (length(trim(title)) between 1 and 500),
  course_name text,
  due_at timestamptz,
  due_text text,
  day_label text,
  section text,
  source_text text not null default '',
  source_url text,
  published boolean,
  needs_review boolean not null default false,
  completed boolean not null default false,
  source_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, source_key)
);

create index if not exists canvas_learning_items_user_kind_due_idx
  on public.canvas_learning_items(user_id, kind, due_at);
create index if not exists canvas_learning_items_user_course_idx
  on public.canvas_learning_items(user_id, canvas_course_id);

alter table public.canvas_learning_items enable row level security;
revoke all on public.canvas_learning_items from anon, authenticated;

comment on table public.canvas_learning_items is
  'User-scoped Canvas assignments, assessments, weekly agenda tasks, study topics and class activities. Access only through authenticated server API.';
