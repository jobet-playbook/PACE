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
--   is not code_review (pace_status_map through pace_status_has_stage, so
--   'APP Code Review' -> 'Code Review' is not an exit). An exit into a dev
--   status is a return (sent back to the developer). Every other exit counts
--   as a pass: on the hosted data that is mostly Design/UX Review, QA, QA
--   APK/TestFlight and Push Staging, plus a few moves to Waiting for Epic and
--   Closed (about 5% of exits). Per period:
--     tickets         tickets with at least one pass in the period
--     story_points    their story points, once per ticket
--     unpointed       how many of those tickets have no story points
--     pace_sp         their SP weighted by attempt, as in the PACE app's code
--                     review workflow (lib/code-review-workflow.ts): 1.0 on the
--                     first attempt, 0.33 on the second, 0.25 on the third,
--                     0 after that. The attempt is 1 + the ticket's returns
--                     before its last pass in the period, over its whole
--                     history, not only the period.
--     forward_events  passes in the period
--     return_events   returns in the period
--     return_rate_pct returns / (passes + returns) * 100
--     median_cycle_bd median business days in the code review status the
--                     ticket left on a pass. This is a new measure, not the
--                     app's CR-Cycle (creation -> first review) or T-Cycle
--                     (first review -> ready for dev). A median because a few
--                     tickets that sat for months skew a mean.
--
-- pace_prd_ready_trend(grain, range, as_of, project)
--   First ready move per ticket (010 pace_prd_ready_events), counted in the
--   period of ready_at: tickets, story_points, unpointed, story_tickets.
--   It inherits 010's rule of one ready move per ticket ever, where plan
--   section 6 P says once per window; that rule is still pending sign-off
--   (plan section 7) and changes here when it changes in 010.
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
  -- Each distinct status seen in a transition, flagged once through the shared
  -- helper (calling it per transition row is several times slower).
  statuses as (
    select project_key, from_status_id as status_id, from_status as status_name from public.pace_transitions
    union
    select project_key, to_status_id, to_status from public.pace_transitions
  ),
  flags as (
    select s.project_key,
           coalesce(s.status_id, '')   as id_key,
           coalesce(s.status_name, '') as name_key,
           public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'code_review') as is_cr
    from statuses s
  ),
  -- Every code review exit up to the end of the range, over the ticket's whole
  -- history, so a pass can be weighted by the returns that came before it.
  exits as (
    select t.issue_key, t.seq, t.changed_at, t.to_dev as is_return
    from public.pace_transitions t
    cross join lim
    join flags f on f.project_key = t.project_key and f.is_cr
                and f.id_key = coalesce(t.from_status_id, '') and f.name_key = coalesce(t.from_status, '')
    join flags g on g.project_key = t.project_key and not g.is_cr
                and g.id_key = coalesce(t.to_status_id, '') and g.name_key = coalesce(t.to_status, '')
    where t.changed_at < lim.hi
      and (p_project_key is null or t.project_key = p_project_key)
  ),
  ranked as (
    select x.*,
           count(*) filter (where x.is_return) over (
             partition by x.issue_key order by x.changed_at, x.seq
             rows between unbounded preceding and 1 preceding
           ) as prior_returns
    from exits x
  ),
  ev as (
    select r.issue_key, r.changed_at, r.is_return, r.prior_returns, i.story_points, si.entered_at
    from ranked r
    cross join lim
    join public.pace_jira_issues i on i.issue_key = r.issue_key and i.deleted_at is null
    left join public.pace_status_intervals si on si.issue_key = r.issue_key and si.seq = r.seq - 1
    where r.changed_at >= lim.lo
  ),
  per_ticket as (
    select b.period_start, e.issue_key,
           max(e.story_points)                                         as sp,
           count(*) filter (where not e.is_return)                     as fwd,
           count(*) filter (where e.is_return)                         as ret,
           max(e.prior_returns + 1) filter (where not e.is_return)     as attempt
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
         coalesce(round(sum(p.sp * case p.attempt when 1 then 1.0 when 2 then 0.33 when 3 then 0.25 else 0 end)
                        filter (where p.fwd > 0), 4), 0),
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
  'Code review exits per period (012): passes vs returns to dev, SP once per ticket, attempt-weighted pace (1.0/0.33/0.25), median business days in review.';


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
