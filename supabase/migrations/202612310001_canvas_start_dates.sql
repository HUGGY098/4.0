-- Preserve Canvas activity/start dates separately from submission deadlines.
alter table public.canvas_learning_items
  add column if not exists start_at timestamptz;

create index if not exists canvas_learning_items_user_start_idx
  on public.canvas_learning_items(user_id, start_at);
