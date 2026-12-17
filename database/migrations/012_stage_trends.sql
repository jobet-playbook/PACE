-- ============================================================================
-- 012: Code Review and PRD/Docs trend series
-- ============================================================================
-- Jira ticket AI-1289. The Trend chart on the Code Review and PRD/Docs tabs
-- (components/pace-line-chart.tsx) showed generated numbers. These two
-- functions give it real per-period series from the Jira ingest, on the same
-- periods as pace_qa_trend (pace_qa_trend_periods: grain day / week / month,
-- range 1m / 3m / 1y, day over 1y refused).
--
-- pace_cr_trend(grain, range, as_of, project)
--   A code review exit is a move from a code_review status to a status that
--   is not code_review (pace_status_map, so 'APP Code Review' -> 'Code Review'
--   is not an exit). An exit into a dev status is a return (sent back to the
--   developer); any other exit is a forward exit (review passed). Per period:
--     tickets         tickets with at least one forward exit in the period
--     story_points    their story points, once per ticket
--     unpointed       how many of those tickets have no story points
--     pace_sp         sum over those tickets of SP / (returns in period + 1),
--                     the same weighting as QA pace (010 pace_qa_events)
--     forward_events  forward exits in the period
--     return_events   returns in the period
--     return_rate_pct returns / (forward + returns) * 100
--     median_cycle_bd median business days in the code review status before
--                     a forward exit (the status the ticket left; a median
--                     because a few tickets that sat for months skew a mean)
--
-- pace_prd_ready_trend(grain, range, as_of, project)
--   First ready move per ticket (010 pace_prd_ready_events), counted in the
--   period of ready_at: tickets, story_points, unpointed, story_tickets.
--
-- Both read the 011 materialized views (or the 010 plain views of the same
-- names), so they change only when an n8n sync finishes. Service role only,
-- like every 010 function.

drop function if exists public.pace_cr_trend(text, text, timestamptz, text);
drop function if exists public.pace_prd_ready_trend(text, text, timestamptz, text);

create function public.pace_cr_trend(
  p_grain        text        default 'week',
  p_range        text        default '3m',
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  period_start     date,
  period_end       date,
  tickets          integer,
  story_points     numeric,
  unpointed        integer,
  pace_sp          numeric,
  forward_events   integer,
  return_events    integer,
  return_rate_pct  numeric,
  median_cycle_bd  numeric
)
language sql
stable
set search_path = ''
as $$
  with b as (
    select * from public.pace_qa_trend_periods(p_grain, p_range, p_as_of)
  ),
  lim as (
    select min(b.window_start) as lo, max(b.window_end) as hi from b
  ),
  cr as (
    select m.project_key, m.status_id, lower(btrim(m.status_name)) as status_name
    from public.pace_status_map m
    where m.stage = 'code_review'
  ),
  ev as (
    select t.issue_key, t.changed_at, t.to_dev as is_return, i.story_points, si.entered_at
    from public.pace_transitions t
    cross join lim
    join public.pace_jira_issues i on i.issue_key = t.issue_key and i.deleted_at is null
    left join public.pace_status_intervals si on si.issue_key = t.issue_key and si.seq = t.seq - 1
    where t.changed_at >= lim.lo and t.changed_at < lim.hi
      and (p_project_key is null or t.project_key = p_project_key)
      and exists (
        select 1 from cr
        where cr.project_key = t.project_key
          and ((cr.status_id is not null and cr.status_id = t.from_status_id)
               or (cr.status_id is null and cr.status_name = lower(btrim(t.from_status))))
      )
      and not exists (
        select 1 from cr
        where cr.project_key = t.project_key
          and ((cr.status_id is not null and cr.status_id = t.to_status_id)
               or (cr.status_id is null and cr.status_name = lower(btrim(t.to_status))))
      )
  ),
  per_ticket as (
    select b.period_start, e.issue_key,
           max(e.story_points)                          as sp,
           count(*) filter (where not e.is_return)      as fwd,
           count(*) filter (where e.is_return)          as ret
    from b
    join ev e on e.changed_at >= b.window_start and e.changed_at < b.window_end
    group by b.period_start, e.issue_key
  ),
  cyc as (
    select b.period_start,
           percentile_cont(0.5) within group (order by public.pace_business_days(e.entered_at, e.changed_at)) as median_bd
    from b
    join ev e on e.changed_at >= b.window_start and e.changed_at < b.window_end
    where not e.is_return and e.entered_at is not null
    group by b.period_start
  )
  select b.period_start,
         b.period_end,
         (count(p.issue_key) filter (where p.fwd > 0))::integer,
         coalesce(sum(p.sp) filter (where p.fwd > 0), 0),
         (count(p.issue_key) filter (where p.fwd > 0 and p.sp is null))::integer,
         coalesce(round(sum(p.sp / (p.ret + 1)) filter (where p.fwd > 0), 4), 0),
         coalesce(sum(p.fwd), 0)::integer,
         coalesce(sum(p.ret), 0)::integer,
         round(100.0 * sum(p.ret) / nullif(sum(p.ret) + sum(p.fwd), 0), 1),
         round(max(c.median_bd)::numeric, 2)
  from b
  left join per_ticket p on p.period_start = b.period_start
  left join cyc c on c.period_start = b.period_start
  group by b.period_start, b.period_end
  order by b.period_start
$$;

comment on function public.pace_cr_trend(text, text, timestamptz, text) is
  'Code review exits per period (012): forward exits (review passed) vs returns to dev, SP once per ticket, QA-style pace, median business days in review.';


create function public.pace_prd_ready_trend(
  p_grain        text        default 'week',
  p_range        text        default '3m',
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  period_start   date,
  period_end     date,
  tickets        integer,
  story_tickets  integer,
  story_points   numeric,
  unpointed      integer
)
language sql
stable
set search_path = ''
as $$
  select b.period_start,
         b.period_end,
         count(x.issue_key)::integer,
         (count(x.issue_key) filter (where x.is_story))::integer,
         coalesce(sum(x.story_points), 0),
         (count(x.issue_key) filter (where x.story_points is null))::integer
  from public.pace_qa_trend_periods(p_grain, p_range, p_as_of) b
  left join public.pace_prd_ready_events x
    on x.ready_at >= b.window_start and x.ready_at < b.window_end
   and (p_project_key is null or x.project_key = p_project_key)
  group by b.period_start, b.period_end
  order by b.period_start
$$;

comment on function public.pace_prd_ready_trend(text, text, timestamptz, text) is
  'Tickets reaching ready for dev per period (012), from pace_prd_ready_events.';


-- Service role only (Supabase grants new functions to anon and authenticated).
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.pace_cr_trend(text, text, timestamptz, text)',
    'public.pace_prd_ready_trend(text, text, timestamptz, text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end
$$;
