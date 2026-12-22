-- Има ли време? – schema.
-- RLS is on with no policies: only the Edge Function (service role) can read/write.

create table if not exists public.questions (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  ip_hash     text,
  answer      text check (answer in ('yes', 'no')),
  answered_at timestamptz
);
create index if not exists questions_ip_idx on public.questions (ip_hash, created_at desc);
create index if not exists questions_created_idx on public.questions (created_at desc);

create table if not exists public.push_subscriptions (
  endpoint   text primary key,
  data       jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.questions enable row level security;
alter table public.push_subscriptions enable row level security;

revoke all on public.questions from anon, authenticated;
revoke all on public.push_subscriptions from anon, authenticated;
