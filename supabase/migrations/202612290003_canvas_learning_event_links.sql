alter table public.canvas_learning_items
  add column if not exists event_id uuid references public.events(id) on delete set null;

create index if not exists canvas_learning_items_event_idx
  on public.canvas_learning_items(event_id)
  where event_id is not null;
