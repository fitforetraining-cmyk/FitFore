-- FitFore billing (Stripe). Paste this whole file into Supabase > SQL Editor and click Run.
-- Safe to run more than once. Run it after schema.sql.

-- One row per user who has started checkout. Only the server (with the service role key)
-- writes here, from Stripe's webhook. Users can read their own row.
create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  stripe_customer_id text unique,
  stripe_subscription_id text,
  status text not null default 'none',      -- none, trialing, active, past_due, canceled, unpaid, incomplete, comped
  price_id text,
  current_period_end timestamptz,
  trial_end timestamptz,
  cancel_at_period_end boolean not null default false,
  trial_used boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.subscriptions enable row level security;
grant select on table public.subscriptions to authenticated;
revoke all on table public.subscriptions from anon;
-- Newer Supabase projects don't grant new tables to the server role automatically.
grant select, insert, update, delete on table public.subscriptions to service_role;

drop policy if exists "Users read their own subscription" on public.subscriptions;
create policy "Users read their own subscription" on public.subscriptions
  for select to authenticated using (auth.uid() = user_id);

-- Statuses that unlock Pro. past_due keeps Pro while Stripe retries a failed card.
-- 'comped' is for accounts you give Pro for free (set it by hand in Table Editor).
create or replace function public.pro_status(s text)
returns boolean language sql immutable as $$
  select coalesce(s, 'none') in ('active', 'trialing', 'past_due', 'comped')
$$;

-- AI requests: only Pro and trial users get them. Returns {pro, status, count}.
-- Free users are not counted and get pro = false.
drop function if exists public.use_ai_credit();
create function public.use_ai_credit()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
  st text;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  select status into st from public.subscriptions where user_id = auth.uid();
  if not public.pro_status(st) then
    return jsonb_build_object('pro', false, 'status', coalesce(st, 'none'), 'count', 0);
  end if;
  insert into public.ai_usage (user_id, day, count)
  values (auth.uid(), current_date, 1)
  on conflict (user_id, day) do update set count = public.ai_usage.count + 1
  returning count into n;
  return jsonb_build_object('pro', true, 'status', st, 'count', n);
end;
$$;

revoke all on function public.use_ai_credit() from public, anon;
grant execute on function public.use_ai_credit() to authenticated;
