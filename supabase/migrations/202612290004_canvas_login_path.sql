-- Store each school's verified Canvas Parent login route separately.
-- Only a relative path is stored; the worker combines it with that school's
-- configured Canvas domain and never accepts a hostname from this field.
alter table public.schools
  add column if not exists canvas_login_path text not null default '/login/canvas';

comment on column public.schools.canvas_login_path is
  'Verified relative Canvas Parent login route for this school; defaults to /login/canvas.';
