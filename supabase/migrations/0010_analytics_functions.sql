-- Aggregates income and expense totals per calendar month for a user.
-- Returns one row per month with income (negative txns → positive cents)
-- and expense (positive txns). Used by the analytics page to avoid
-- pulling hundreds of raw transactions to the server.
create or replace function public.cash_flow_by_month(
  p_start date,
  p_end   date
)
returns table (
  month    text,
  income   bigint,
  expense  bigint
)
language sql
stable
security invoker
as $$
  select
    to_char(date_trunc('month', date::date), 'YYYY-MM-DD') as month,
    coalesce(sum(case when amount_cents < 0 then abs(amount_cents) else 0 end), 0)::bigint as income,
    coalesce(sum(case when amount_cents > 0 then amount_cents else 0 end), 0)::bigint       as expense
  from transactions
  where
    user_id = auth.uid()
    and date >= p_start
    and date <= p_end
  group by date_trunc('month', date::date)
  order by 1;
$$;
