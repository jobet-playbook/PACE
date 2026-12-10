-- ============================================================================
-- 010: PACE metric views and functions (QA and Product "Ready")
-- ============================================================================
-- Phase 3 of docs/REARCHITECTURE_PLAN.md (Jira ticket AI-1289), over the raw
-- schema in 009. The PACE dashboard and the n8n emails read only these.
--
--   switch:   pace_qa_pass_includes_candidates, pace_is_qa_pass
--   base:     pace_status_stages, pace_transitions, pace_status_intervals,
--             pace_issues, pace_issue_milestones
--   QA:       pace_qa_events, pace_qa_credit_events, pace_qa_backlog(),
--             pace_qa_tester_passes(), pace_qa_team_passes(), pace_qa_wip(),
--             pace_qa_wip_by_epic(), pace_time_to_done,
--             pace_time_to_done_summary(), pace_qa_to_pass()
--   QA tab:   pace_qa_period_window(), pace_qa_snapshot_range(),
--             pace_qa_snapshot(), pace_qa_leaderboard(), pace_qa_trend_periods(),
--             pace_qa_trend(), pace_qa_tester_trend()
--   Product:  pace_prd_ready_events, pace_prd_ready_by_owner()
--
-- Differences from the current app (deliberate, plan §6; the rest matches):
--   * QA credit goes to the author of the pass move (app: whoever moved the
--     ticket into QA, usually the developer).
--   * Aging = >= 3 business days since the latest QA entry (app: > 3 since
--     the first QA entry).
--   * Critical WIP list = aging tickets with priority High/Highest (app:
--     Critical/Highest, >= 1 business day in QA).
--   * Pass = qa_pass stage only (Push Staging, Done); the app also counts
--     Push Production / Staging Test. Open question, plan §8 q6.
--   * T-Cycle = created -> first Done (app: latest QA entry -> Done). Open
--     question for Marx.
--   * R-Age = latest QA entry -> pushback, averaged over pushbacks (app:
--     averages escaped-defect tickets). Open question.
--   * Leaderboard first pass = no pushback in the ticket's current QA cycle
--     (app: none ever); its cycle = first QA entry -> the pass (app
--     hard-codes 0).
--
-- Conventions (same as 009):
--   * Every status test goes through pace_status_has_stage() (pace_status_map);
--     no status names are hard-coded here, with one exception: escaped
--     defects (plan §6 T, as the app) are moves into the status named
--     'In Progress', compared case- and space-insensitively.
--   * Durations are business days via pace_business_days(); windows are
--     half-open [start, end) and come from pace_window() or the caller.
--   * Soft-deleted issues (pace_jira_issues.deleted_at is not null) are
--     filtered out in every view that reads pace_jira_issues, so they drop
--     out of every metric. Lookups of a parent or epic by key (for names and
--     epic resolution) are not filtered.
--   * Local dates use pace_tz(); no time zone is hard-coded here.
--   * Transitions with the same changed_at are ordered by history_id as a
--     number (Jira ids are numeric strings): changed_at, length(history_id),
--     history_id. pace_transitions.seq carries that order; everything else
--     orders by seq.
--   * Issue type and priority are grouped case- and space-insensitively
--     (initcap(lower(btrim(x)))), so "Critical bug" and "Critical Bug" merge.
--   * Roster fields (name, team, role) come from the pace_people stint active
--     on the local date of each event. People not on the roster are grouped
--     under 'Other' in team and owner rollups (plan §5.4), never dropped.
--   * pace_business_days() (009) is called per row; it is fine at current
--     volumes and is not tuned here.
--   * Story points NULL stay NULL. Every SP total comes with an unpointed
--     count, and SP shares are taken over pointed tickets only.
--   * Views are security_invoker and functions are SECURITY INVOKER, so RLS
--     on the 009 tables applies to the caller: anon/authenticated see no
--     rows even if a grant slips through. On top of that, select/execute is
--     revoked from anon/authenticated and granted to service_role only.
--     The app and n8n read with the service role.
--
-- Usage with a window:
--   select t.* from public.pace_window('w7') w,
--          public.pace_qa_tester_passes(w.window_start, w.window_end) t;
--
-- Safe to re-run on its own: every object is dropped if it exists and
-- created again. Once 011 is applied, run 011's rollback first (011 turns the
-- hot views into materialized views that this file cannot drop).
-- ============================================================================


-- ----------------------------------------------------------------------------
-- Drop (views first: they depend on the switch functions)
-- ----------------------------------------------------------------------------
drop view if exists
  public.pace_prd_ready_events,
  public.pace_time_to_done,
  public.pace_issue_milestones,
  public.pace_qa_credit_events,
  public.pace_qa_events,
  public.pace_issues,
  public.pace_status_intervals,
  public.pace_transitions,
  public.pace_status_stages
  cascade;

drop function if exists public.pace_prd_ready_by_owner(timestamptz, timestamptz, text);
drop function if exists public.pace_qa_tester_trend(text, text, text, timestamptz, text);
drop function if exists public.pace_qa_trend(text, text, timestamptz, text);
drop function if exists public.pace_qa_trend_periods(text, text, timestamptz);
drop function if exists public.pace_qa_leaderboard(text, timestamptz, text);
drop function if exists public.pace_qa_snapshot(text, timestamptz, text);
drop function if exists public.pace_qa_snapshot_range(timestamptz, timestamptz, text);
drop function if exists public.pace_qa_period_window(text, timestamptz);
drop function if exists public.pace_qa_to_pass(timestamptz, timestamptz, text);
drop function if exists public.pace_time_to_done_summary(text, timestamptz, timestamptz, text);
drop function if exists public.pace_qa_wip_by_epic(timestamptz, text);
drop function if exists public.pace_qa_wip(timestamptz, text);
drop function if exists public.pace_qa_team_passes(timestamptz, timestamptz, text);
drop function if exists public.pace_qa_tester_passes(timestamptz, timestamptz, text);
drop function if exists public.pace_qa_backlog(text, date, text, timestamptz);
drop function if exists public.pace_is_qa_pass(text, text, text);
drop function if exists public.pace_qa_pass_includes_candidates();


-- ----------------------------------------------------------------------------
-- Pass-status switch (plan §8 q6)
-- ----------------------------------------------------------------------------
-- Only the qa_pass stage counts as a QA pass today. qa_pass_candidate
-- statuses (Push Production, Staging Test, Push App Staging) are pending a
-- decision. To count them too, change `false` to `true` below and re-run
-- this migration; every QA view follows. After 011, also run
-- select public.pace_refresh_derived(); since the stage flags are stored.
create function public.pace_qa_pass_includes_candidates()
returns boolean
language sql
immutable
set search_path = ''
as $$ select false $$;

create function public.pace_is_qa_pass(p_project_key text, p_status_id text, p_status_name text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select public.pace_status_has_stage(p_project_key, p_status_id, p_status_name, 'qa_pass')
      or (public.pace_qa_pass_includes_candidates()
          and public.pace_status_has_stage(p_project_key, p_status_id, p_status_name, 'qa_pass_candidate'))
$$;


-- ----------------------------------------------------------------------------
-- pace_status_stages: every status seen in the data, with its stage flags
-- ----------------------------------------------------------------------------
-- One row per distinct (project, status id, status name) found in
-- pace_jira_issues and in both sides of pace_jira_status_transitions. Computing the
-- flags once per distinct status keeps pace_status_has_stage() off the hot
-- path. is_downstream = the ticket is already in or past development.
create view public.pace_status_stages with (security_invoker = true) as
with seen as (
  select i.project_key, i.status_id, i.status as status_name
  from public.pace_jira_issues i
  where i.deleted_at is null
  union
  select i.project_key, t.from_status_id, t.from_status
  from public.pace_jira_status_transitions t
  join public.pace_jira_issues i on i.issue_key = t.issue_key and i.deleted_at is null
  union
  select i.project_key, t.to_status_id, t.to_status
  from public.pace_jira_status_transitions t
  join public.pace_jira_issues i on i.issue_key = t.issue_key and i.deleted_at is null
),
f as (
  select s.project_key, s.status_id, s.status_name,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'qa')                as is_qa,
         public.pace_is_qa_pass(s.project_key, s.status_id, s.status_name)                            as is_qa_pass,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'qa_pass')           as is_qa_pass_stage,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'qa_pass_candidate') as is_qa_pass_candidate,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'dev')               as is_dev,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'code_review')       as is_code_review,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'ux_review')         as is_ux_review,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'done')              as is_done,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'elaboration')       as is_elaboration,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'ready_candidate')   as is_ready_candidate,
         public.pace_status_has_stage(s.project_key, s.status_id, s.status_name, 'backlog')           as is_backlog
  from seen s
)
select f.*,
       (f.is_dev or f.is_code_review or f.is_ux_review or f.is_qa
        or f.is_qa_pass_stage or f.is_qa_pass_candidate or f.is_done) as is_downstream
from f;

comment on view public.pace_status_stages is
  'Distinct statuses seen in live (not soft-deleted) pace_jira_issues/pace_jira_status_transitions with their pace_status_map stage flags (via pace_status_has_stage). is_qa_pass follows the pace_qa_pass_includes_candidates() switch.';


-- ----------------------------------------------------------------------------
-- pace_transitions: status transitions with stage flags and event classes
-- ----------------------------------------------------------------------------
--   is_qa_entry    : non-QA -> QA
--   is_qa_pass     : QA -> pass status (pace_is_qa_pass), credit = author
--   is_qa_pushback : QA -> dev
--   is_done_entry  : non-done -> done
--   from_final     : leaving a final status (qa_pass, qa_pass_candidate or
--                    done stage; the app's Push Staging, Push Production,
--                    Staging Test, Done), whatever the candidate switch says
create view public.pace_transitions with (security_invoker = true) as
with ss as materialized (
  select * from public.pace_status_stages
)
select t.issue_key,
       i.project_key,
       t.history_id,
       row_number() over w                                        as seq,
       t.changed_at,
       lead(t.changed_at) over w                                  as next_changed_at,
       t.author_account_id,
       t.author_display_name,
       t.from_status, t.from_status_id,
       t.to_status,   t.to_status_id,
       coalesce(fs.is_qa, false)                                  as from_qa,
       coalesce(fs.is_dev, false)                                 as from_dev,
       coalesce(fs.is_done, false)                                as from_done,
       coalesce(fs.is_elaboration, false)                         as from_elaboration,
       coalesce(fs.is_downstream, false)                          as from_downstream,
       coalesce(fs.is_qa_pass_stage or fs.is_qa_pass_candidate or fs.is_done, false) as from_final,
       coalesce(ts.is_qa, false)                                  as to_qa,
       coalesce(ts.is_qa_pass, false)                             as to_qa_pass,
       coalesce(ts.is_qa_pass_candidate, false)                   as to_qa_pass_candidate,
       coalesce(ts.is_dev, false)                                 as to_dev,
       coalesce(ts.is_done, false)                                as to_done,
       coalesce(ts.is_ready_candidate, false)                     as to_ready_candidate,
       coalesce(ts.is_qa, false) and not coalesce(fs.is_qa, false)       as is_qa_entry,
       coalesce(fs.is_qa, false) and coalesce(ts.is_qa_pass, false)      as is_qa_pass,
       coalesce(fs.is_qa, false) and coalesce(ts.is_dev, false)          as is_qa_pushback,
       coalesce(ts.is_done, false) and not coalesce(fs.is_done, false)   as is_done_entry
from public.pace_jira_status_transitions t
join public.pace_jira_issues i on i.issue_key = t.issue_key and i.deleted_at is null
left join ss fs
  on fs.project_key = i.project_key
 and coalesce(fs.status_id, '') = coalesce(t.from_status_id, '')
 and coalesce(fs.status_name, '') = coalesce(t.from_status, '')
left join ss ts
  on ts.project_key = i.project_key
 and coalesce(ts.status_id, '') = coalesce(t.to_status_id, '')
 and coalesce(ts.status_name, '') = coalesce(t.to_status, '')
window w as (partition by t.issue_key order by t.changed_at, length(t.history_id), t.history_id);

comment on view public.pace_transitions is
  'pace_jira_status_transitions of live issues with seq per issue (changed_at, then history_id as a number), stage flags of both sides and event classes (is_qa_entry, is_qa_pass, is_qa_pushback, is_done_entry).';


-- ----------------------------------------------------------------------------
-- pace_status_intervals: which status each issue was in, and when
-- ----------------------------------------------------------------------------
-- Half-open [entered_at, left_at); left_at NULL = still there. seq 0 is the
-- status from created_at to the first transition (its from_status), or the
-- current status when the issue has no transitions.
create view public.pace_status_intervals with (security_invoker = true) as
with tr as materialized (
  select * from public.pace_transitions
)
select i.issue_key,
       i.project_key,
       0::bigint                                                  as seq,
       i.created_at                                               as entered_at,
       ft.changed_at                                              as left_at,
       case when ft.issue_key is null then i.status    else ft.from_status    end as status_name,
       case when ft.issue_key is null then i.status_id else ft.from_status_id end as status_id,
       case when ft.issue_key is null
            then public.pace_status_has_stage(i.project_key, i.status_id, i.status, 'qa')
            else ft.from_qa end                                   as is_qa,
       case when ft.issue_key is null
            then public.pace_status_has_stage(i.project_key, i.status_id, i.status, 'done')
            else ft.from_done end                                 as is_done
from public.pace_jira_issues i
left join tr ft on ft.issue_key = i.issue_key and ft.seq = 1
where i.deleted_at is null
union all
select t.issue_key, t.project_key, t.seq, t.changed_at, t.next_changed_at,
       t.to_status, t.to_status_id, t.to_qa, t.to_done
from tr t;

comment on view public.pace_status_intervals is
  'Status occupancy per issue, [entered_at, left_at). Use it for "what was in stage X at time T" (backlog over time, WIP at as_of).';


-- ----------------------------------------------------------------------------
-- pace_issues: issue attributes shared by every metric
-- ----------------------------------------------------------------------------
--   epic_key : epic_key; else parent_key when parent_issue_type is Epic;
--              else, when parent_issue_type is known and not Epic, the
--              ingested parent's epic (sub-tasks; NULL if the parent is not
--              ingested); else (parent_issue_type NULL, rows ingested before
--              it existed) the old guess: parent_key when the parent is an
--              Epic or not ingested, else the parent's epic.
--   size_bucket (story points, by floor(SP), so a fraction goes to the
--              bucket of its whole part): NULL -> 'unpointed'; [0, 1) -> '<1';
--              [1, 4) -> '1-3'; [4, 8) -> '4-7'; [8, 13) -> '8-12';
--              >= 13 -> '13+'.
--   owner    : pace_owner_overrides first, else the Jira creator.
create view public.pace_issues with (security_invoker = true) as
select i.issue_key,
       i.project_key,
       i.issue_type,
       i.priority,
       i.summary,
       i.status,
       i.status_id,
       i.story_points,
       case when i.story_points is null then 'unpointed'
            when i.story_points < 1    then '<1'
            when i.story_points < 4    then '1-3'
            when i.story_points < 8    then '4-7'
            when i.story_points < 13   then '8-12'
            else '13+' end                                          as size_bucket,
       i.created_at,
       i.resolution_date,
       i.creator_account_id,
       coalesce(o.owner_account_id, i.creator_account_id)           as owner_account_id,
       case when o.issue_key is not null then 'override' else 'creator' end as owner_source,
       e.epic_key,
       coalesce(ep.summary,
                case when e.epic_key = i.parent_key   then i.parent_summary
                     when e.epic_key = par.parent_key then par.parent_summary end) as epic_name
from public.pace_jira_issues i
left join public.pace_owner_overrides o on o.issue_key = i.issue_key
left join public.pace_jira_issues par on par.issue_key = i.parent_key
cross join lateral (
  select case
           when i.epic_key is not null then i.epic_key
           when i.parent_key is null then null
           when lower(btrim(i.parent_issue_type)) = 'epic' then i.parent_key
           when i.parent_issue_type is not null then coalesce(par.epic_key, par.parent_key)
           when par.issue_key is null or lower(btrim(par.issue_type)) = 'epic' then i.parent_key
           else coalesce(par.epic_key, par.parent_key)
         end as epic_key
) e
left join public.pace_jira_issues ep on ep.issue_key = e.epic_key
where i.deleted_at is null;

comment on view public.pace_issues is
  'Live (not soft-deleted) pace_jira_issues plus resolved epic (key, name), size_bucket and owner (override, else creator). Story points stay NULL when missing.';


-- ----------------------------------------------------------------------------
-- pace_qa_events: QA entries, passes and pushbacks, one row per transition
-- ----------------------------------------------------------------------------
-- Pace SP (plan §6 T): on pass rows, pass_count = pushbacks + 1 and
-- pace_sp = story_points / pass_count (rounded to 4 decimals; NULL when
-- unpointed). The pushbacks counted are those of the same QA cycle: after the
-- ticket's previous pass (if any) and before this one. A ticket that passes,
-- comes back and passes again starts its second count at 1.
create view public.pace_qa_events with (security_invoker = true) as
with ev as (
  select t.*,
         case when t.is_qa_entry    then 'entry'
              when t.is_qa_pass     then 'pass'
              when t.is_qa_pushback then 'pushback' end               as event,
         count(*) filter (where t.is_qa_pass) over (
           partition by t.issue_key order by t.seq
           rows between unbounded preceding and 1 preceding)          as passes_before
  from public.pace_transitions t
  where t.is_qa_entry or t.is_qa_pass or t.is_qa_pushback
),
cyc as (
  select ev.*,
         count(*) filter (where ev.is_qa_pushback) over (
           partition by ev.issue_key, ev.passes_before order by ev.seq) as cycle_pushbacks
  from ev
)
select c.issue_key,
       c.project_key,
       c.seq,
       pi.issue_type,
       pi.priority,
       pi.story_points,
       pi.size_bucket,
       pi.epic_key,
       pi.epic_name,
       c.event,
       c.changed_at,
       c.author_account_id,
       c.author_display_name,
       c.from_status,
       c.to_status,
       case when c.event = 'pass' then (c.cycle_pushbacks + 1)::integer end  as pass_count,
       case when c.event = 'pass'
            then round(pi.story_points / (c.cycle_pushbacks + 1), 4) end     as pace_sp
from cyc c
join public.pace_issues pi on pi.issue_key = c.issue_key;

comment on view public.pace_qa_events is
  'QA events: entry (non-QA -> QA), pass (QA -> pass status, see pace_is_qa_pass), pushback (QA -> dev). Credit = author_account_id. Pass rows carry pass_count (pushbacks in the cycle + 1) and pace_sp = SP / pass_count.';


-- ----------------------------------------------------------------------------
-- pace_qa_credit_events: passes and pushbacks with the author's roster stint
-- ----------------------------------------------------------------------------
-- The stint is resolved per event (the one active on the local date of the
-- move), as for Product owners. on_roster = false when there is none.
create view public.pace_qa_credit_events with (security_invoker = true) as
select e.*,
       pp.id is not null  as on_roster,
       pp.display_name    as roster_display_name,
       pp.team            as roster_team,
       pp.role            as roster_role
from public.pace_qa_events e
left join lateral (
  select p.id, p.display_name, p.team, p.role
  from public.pace_people p
  where p.jira_account_id = e.author_account_id
    and (p.active_from is null or p.active_from <= (e.changed_at at time zone public.pace_tz())::date)
    and (p.active_to   is null or p.active_to   >  (e.changed_at at time zone public.pace_tz())::date)
  order by p.active_from desc nulls last
  limit 1
) pp on true
where e.event in ('pass', 'pushback');

comment on view public.pace_qa_credit_events is
  'QA passes and pushbacks with the author''s pace_people stint on the day of the move (on_roster, roster_display_name, roster_team, roster_role).';


-- ----------------------------------------------------------------------------
-- pace_qa_backlog(grain, from, project, as_of): QA backlog over time
-- ----------------------------------------------------------------------------
-- One row per period (grain 'day', or 'week' = ISO weeks Mon..Sun; a week
-- grain aligns p_from to its Monday) from p_from to the local date of as_of.
--   snapshot_at      end of the period (local midnight), clipped to as_of
--   backlog          issues in a QA status at snapshot_at (+ SP, unpointed)
--   passes           QA passes in [period start, snapshot_at)
--   passes_trailing_4w / avg_weekly_passes_4w
--                    passes in the 28 days before snapshot_at, and / 4
--   weeks_of_output  backlog / avg_weekly_passes_4w (NULL when no passes)
-- Trailing windows reaching before the backfill start undercount.
create function public.pace_qa_backlog(
  p_grain        text        default 'week',
  p_from         date        default '2026-01-01',
  p_project_key  text        default null,
  p_as_of        timestamptz default now()
)
returns table (
  period_start          date,
  period_end            date,
  snapshot_at           timestamptz,
  backlog               integer,
  backlog_sp            numeric,
  backlog_unpointed     integer,
  passes                integer,
  passes_trailing_4w    integer,
  avg_weekly_passes_4w  numeric,
  weeks_of_output       numeric
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  tz         constant text := public.pace_tz();
  g          text := lower(btrim(p_grain));
  step       integer;
  first_day  date;
  last_day   date;
begin
  if p_from is null or p_as_of is null then
    raise exception 'pace_qa_backlog: from and as_of are required';
  end if;
  if g = 'day' then
    step := 1;  first_day := p_from;
  elsif g = 'week' then
    step := 7;  first_day := p_from - (extract(isodow from p_from)::integer - 1);
  else
    raise exception 'pace_qa_backlog: unknown grain %', p_grain using hint = 'day or week';
  end if;
  last_day := (p_as_of at time zone tz)::date;

  return query
  with bounds as (
    select first_day + k * step                                         as p_start,
           first_day + (k + 1) * step                                   as p_end,
           ((first_day + k * step)::timestamp at time zone tz)          as start_ts,
           least(((first_day + (k + 1) * step)::timestamp at time zone tz), p_as_of) as snap
    from generate_series(0, greatest((last_day - first_day) / step, -1)) as k
  ),
  qa_iv as materialized (
    select iv.issue_key, iv.entered_at, iv.left_at, i.story_points
    from public.pace_status_intervals iv
    join public.pace_jira_issues i on i.issue_key = iv.issue_key and i.deleted_at is null
    where iv.is_qa
      and (p_project_key is null or iv.project_key = p_project_key)
  ),
  pass as materialized (
    select t.changed_at
    from public.pace_transitions t
    where t.is_qa_pass
      and (p_project_key is null or t.project_key = p_project_key)
  )
  select b.p_start, b.p_end, b.snap,
         bl.n, bl.sp, bl.unp,
         pc.n, tr.n,
         tr.n / 4.0,
         case when tr.n > 0 then round(bl.n / (tr.n / 4.0), 2) end
  from bounds b
  cross join lateral (
    select count(*)::integer as n,
           sum(q.story_points) as sp,
           (count(*) filter (where q.story_points is null))::integer as unp
    from qa_iv q
    where q.entered_at <= b.snap and (q.left_at is null or q.left_at > b.snap)
  ) bl
  cross join lateral (
    select count(*)::integer as n from pass x
    where x.changed_at >= b.start_ts and x.changed_at < b.snap
  ) pc
  cross join lateral (
    select count(*)::integer as n from pass x
    where x.changed_at >= ((b.snap at time zone tz) - interval '28 days') at time zone tz
      and x.changed_at < b.snap
  ) tr
  where b.start_ts < p_as_of
  order by b.p_start;
end
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_tester_passes(start, end, project): passes and size mix per tester
-- ----------------------------------------------------------------------------
-- Credit = author of the pass (or pushback) move. Roster fields come from the
-- stint active on each event's local date (pace_qa_credit_events), so a
-- tester whose stint changes inside the window (new team, or off the roster)
-- gets one row per stint: rows are keyed by author + display name + team +
-- role. Authors not on the roster keep their Jira display name, on_roster =
-- false. share_sp_ge8 / share_sp_ge13 are over pointed passes; unpointed
-- passes are counted separately. pace_sp = sum of the passes' pace_sp
-- (unpointed passes add nothing).
create function public.pace_qa_tester_passes(
  p_start        timestamptz,
  p_end          timestamptz,
  p_project_key  text default null
)
returns table (
  author_account_id  text,
  display_name       text,
  team               text,
  role               text,
  on_roster          boolean,
  passes             integer,
  pushbacks          integer,
  pass_sp            numeric,
  pointed_passes     integer,
  unpointed_passes   integer,
  passes_sp_ge8      integer,
  share_sp_ge8       numeric,
  passes_sp_ge13     integer,
  share_sp_ge13      numeric,
  pace_sp            numeric
)
language sql
stable
set search_path = ''
as $$
  with a as (
    select e.author_account_id,
           coalesce(e.roster_display_name, max(e.author_display_name))                  as name,
           e.roster_team,
           e.roster_role,
           e.on_roster,
           (count(*) filter (where e.event = 'pass'))::integer                          as passes,
           (count(*) filter (where e.event = 'pushback'))::integer                      as pushbacks,
           sum(e.story_points) filter (where e.event = 'pass')                          as pass_sp,
           (count(*) filter (where e.event = 'pass' and e.story_points is not null))::integer as pointed,
           (count(*) filter (where e.event = 'pass' and e.story_points is null))::integer     as unpointed,
           (count(*) filter (where e.event = 'pass' and e.story_points >= 8))::integer        as ge8,
           (count(*) filter (where e.event = 'pass' and e.story_points >= 13))::integer       as ge13,
           sum(e.pace_sp)                                                               as pace_sp
    from public.pace_qa_credit_events e
    where e.changed_at >= p_start and e.changed_at < p_end
      and (p_project_key is null or e.project_key = p_project_key)
    group by e.author_account_id, e.roster_display_name, e.roster_team, e.roster_role, e.on_roster
  )
  select a.author_account_id, a.name, a.roster_team, a.roster_role, a.on_roster,
         a.passes, a.pushbacks, a.pass_sp, a.pointed, a.unpointed,
         a.ge8,  round(a.ge8::numeric  / nullif(a.pointed, 0), 4),
         a.ge13, round(a.ge13::numeric / nullif(a.pointed, 0), 4),
         a.pace_sp
  from a
  order by a.passes desc, a.name, a.roster_team nulls last
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_team_passes(start, end, project): the same aggregates per team
-- ----------------------------------------------------------------------------
-- Team = pace_people.team of the stint active on each event's day; authors
-- not on the roster (or on it with no team) are grouped under 'Other'.
-- testers = distinct authors with a pass or pushback in the team.
create function public.pace_qa_team_passes(
  p_start        timestamptz,
  p_end          timestamptz,
  p_project_key  text default null
)
returns table (
  team               text,
  testers            integer,
  passes             integer,
  pushbacks          integer,
  pass_sp            numeric,
  pointed_passes     integer,
  unpointed_passes   integer,
  passes_sp_ge8      integer,
  share_sp_ge8       numeric,
  passes_sp_ge13     integer,
  share_sp_ge13      numeric,
  pace_sp            numeric
)
language sql
stable
set search_path = ''
as $$
  with a as (
    select coalesce(e.roster_team, 'Other')                                             as team,
           (count(distinct e.author_account_id))::integer                               as testers,
           (count(*) filter (where e.event = 'pass'))::integer                          as passes,
           (count(*) filter (where e.event = 'pushback'))::integer                      as pushbacks,
           sum(e.story_points) filter (where e.event = 'pass')                          as pass_sp,
           (count(*) filter (where e.event = 'pass' and e.story_points is not null))::integer as pointed,
           (count(*) filter (where e.event = 'pass' and e.story_points is null))::integer     as unpointed,
           (count(*) filter (where e.event = 'pass' and e.story_points >= 8))::integer        as ge8,
           (count(*) filter (where e.event = 'pass' and e.story_points >= 13))::integer       as ge13,
           sum(e.pace_sp)                                                               as pace_sp
    from public.pace_qa_credit_events e
    where e.changed_at >= p_start and e.changed_at < p_end
      and (p_project_key is null or e.project_key = p_project_key)
    group by 1
  )
  select a.team, a.testers, a.passes, a.pushbacks, a.pass_sp, a.pointed, a.unpointed,
         a.ge8,  round(a.ge8::numeric  / nullif(a.pointed, 0), 4),
         a.ge13, round(a.ge13::numeric / nullif(a.pointed, 0), 4),
         a.pace_sp
  from a
  order by a.team = 'Other', a.passes desc, a.team
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_wip(as_of, project): issues in a QA status at as_of, with age
-- ----------------------------------------------------------------------------
-- as_of is exclusive, like a window end: an issue is in QA at as_of when its
-- QA interval started before as_of and had not ended by as_of, so a move at
-- exactly as_of belongs to the next window (same rule as the snapshot's
-- end-state counts).
-- Age = business days from the latest QA entry (< as_of) to as_of. Aging =
-- age >= 3; critical = aging and priority High/Highest (plan §6 T). Issue
-- attributes (SP, epic, priority, assignee, developers) are current values.
-- Columns for the QA tab's issue lists (components/ticket-table.tsx):
--   age_business_days      R.Age: since the latest QA entry (aging uses this)
--   first_qa_at /          Age: since the first QA entry up to as_of
--   age_since_first_qa_bd  (created_at when the issue started in QA, as in
--                          pace_issue_milestones)
--   return_count           Ret.: QA -> dev pushbacks up to as_of, whole history
--   assignee_name,         roster names (pace_people stint active on the local
--   developer_names        date of as_of); NULL / left out when not on the
--                          roster. The account ids are always returned.
--   developer_account_ids  Jira developer field, duplicates removed, first
--                          occurrence order kept ('{}' when empty)
--   developer_account_id,  the first developer (the app shows only this one);
--   developer_name         name NULL when not on the roster
create function public.pace_qa_wip(
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  issue_key          text,
  project_key        text,
  issue_type         text,
  priority           text,
  summary            text,
  story_points       numeric,
  size_bucket        text,
  epic_key           text,
  epic_name          text,
  status_name        text,
  last_qa_entry_at   timestamptz,
  age_business_days  numeric,
  is_aging           boolean,
  is_critical        boolean,
  first_qa_at            timestamptz,
  age_since_first_qa_bd  numeric,
  return_count           integer,
  assignee_account_id    text,
  assignee_name          text,
  developer_account_ids  text[],
  developer_names        text,
  developer_account_id   text,
  developer_name         text
)
language sql
stable
set search_path = ''
as $$
  with w as (
    select iv.issue_key, iv.status_name,
           coalesce(le.last_entry, iv.entered_at) as last_qa_entry_at,
           coalesce(le.pushbacks, 0)::integer     as return_count,
           le.first_entry, le.started_in_qa
    from public.pace_status_intervals iv
    left join (
      select t.issue_key,
             max(t.changed_at) filter (where t.is_qa_entry) as last_entry,
             min(t.changed_at) filter (where t.is_qa_entry) as first_entry,
             count(*) filter (where t.is_qa_pushback)      as pushbacks,
             bool_or(t.seq = 1 and t.from_qa)               as started_in_qa
      from public.pace_transitions t
      where (t.is_qa_entry or t.is_qa_pushback or (t.seq = 1 and t.from_qa))
        and t.changed_at < p_as_of
      group by t.issue_key
    ) le on le.issue_key = iv.issue_key
    where iv.is_qa
      and iv.entered_at < p_as_of
      and (iv.left_at is null or iv.left_at >= p_as_of)
      and (p_project_key is null or iv.project_key = p_project_key)
  ),
  aged as (
    select w.*,
           public.pace_business_days(w.last_qa_entry_at, p_as_of) as age,
           least(coalesce(case when w.started_in_qa then i.created_at else w.first_entry end,
                          w.last_qa_entry_at),
                 w.last_qa_entry_at) as first_qa_at
    from w
    join public.pace_jira_issues i on i.issue_key = w.issue_key
  )
  select pi.issue_key, pi.project_key, pi.issue_type, pi.priority, pi.summary,
         pi.story_points, pi.size_bucket, pi.epic_key, pi.epic_name,
         aged.status_name, aged.last_qa_entry_at, aged.age,
         aged.age >= 3,
         aged.age >= 3 and lower(btrim(coalesce(pi.priority, ''))) in ('high', 'highest'),
         aged.first_qa_at,
         public.pace_business_days(aged.first_qa_at, p_as_of),
         aged.return_count,
         ji.assignee_account_id,
         asg.display_name,
         coalesce(dd.ids, '{}'::text[]),
         dev.names,
         dd.ids[1],
         dev.first_name
  from aged
  join public.pace_issues pi on pi.issue_key = aged.issue_key
  join public.pace_jira_issues ji on ji.issue_key = aged.issue_key
  left join lateral (
    select p.display_name
    from public.pace_people p
    where p.jira_account_id = ji.assignee_account_id
      and (p.active_from is null or p.active_from <= (p_as_of at time zone public.pace_tz())::date)
      and (p.active_to   is null or p.active_to   >  (p_as_of at time zone public.pace_tz())::date)
    order by p.active_from desc nulls last
    limit 1
  ) asg on true
  left join lateral (
    select array_agg(x.account_id order by x.ord) as ids
    from (
      select distinct on (u.account_id) u.account_id, u.ord
      from unnest(ji.developer_account_ids) with ordinality as u(account_id, ord)
      where u.account_id is not null
      order by u.account_id, u.ord
    ) x
  ) dd on true
  left join lateral (
    select string_agg(pp.display_name, ', ' order by d.ord) as names,
           min(pp.display_name) filter (where d.ord = 1)  as first_name
    from unnest(dd.ids) with ordinality as d(account_id, ord)
    cross join lateral (
      select p.display_name
      from public.pace_people p
      where p.jira_account_id = d.account_id
        and (p.active_from is null or p.active_from <= (p_as_of at time zone public.pace_tz())::date)
        and (p.active_to   is null or p.active_to   >  (p_as_of at time zone public.pace_tz())::date)
      order by p.active_from desc nulls last
      limit 1
    ) pp
  ) dev on true
  order by aged.age desc, pi.issue_key
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_wip_by_epic(as_of, project): epics with the most tickets in QA
-- ----------------------------------------------------------------------------
-- Issues without an epic are grouped as epic_key NULL, epic_name 'No epic'.
-- aging_count = tickets in QA for at least 3 business days (pace_qa_wip
-- is_aging). Ordered by aging_count, then tickets_in_qa, so the epics most
-- stuck in QA come first. sp_total ignores unpointed tickets (NULL when none
-- is pointed).
create function public.pace_qa_wip_by_epic(
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  epic_key                  text,
  epic_name                 text,
  tickets_in_qa             integer,
  aging_count               integer,
  sp_total                  numeric,
  unpointed                 integer,
  oldest_age_business_days  numeric
)
language sql
stable
set search_path = ''
as $$
  select w.epic_key,
         case when w.epic_key is null then 'No epic' else coalesce(max(w.epic_name), w.epic_key) end,
         count(*)::integer,
         (count(*) filter (where w.is_aging))::integer,
         sum(w.story_points),
         (count(*) filter (where w.story_points is null))::integer,
         max(w.age_business_days)
  from public.pace_qa_wip(p_as_of, p_project_key) w
  group by w.epic_key
  order by 4 desc, 3 desc, 7 desc, 1 nulls last
$$;


-- ----------------------------------------------------------------------------
-- pace_issue_milestones: first QA entry, first pass and done per issue
-- ----------------------------------------------------------------------------
-- One row per live issue with at least one transition.
--   first_qa_at    created_at when the issue was already in QA at its first
--                  recorded state (seq 0 interval; started_in_qa), else the
--                  first non-QA -> QA move
--   first_pass_at  first QA pass at or after first_qa_at, so it can never
--                  come before the QA entry it closes
--   done_at        first entry into a done status (last_done_at = latest)
create view public.pace_issue_milestones with (security_invoker = true) as
with tr as materialized (
  select t.issue_key, t.changed_at, t.is_qa_pass, t.is_done_entry,
         bool_or(t.seq = 1 and t.from_qa) over w                      as started_in_qa,
         case when bool_or(t.seq = 1 and t.from_qa) over w then i.created_at
              else min(t.changed_at) filter (where t.is_qa_entry) over w end as first_qa_at
  from public.pace_transitions t
  join public.pace_jira_issues i on i.issue_key = t.issue_key
  window w as (partition by t.issue_key)
)
select tr.issue_key,
       bool_or(tr.started_in_qa)                                                      as started_in_qa,
       min(tr.first_qa_at)                                                            as first_qa_at,
       min(tr.changed_at) filter (where tr.is_qa_pass and tr.changed_at >= tr.first_qa_at) as first_pass_at,
       min(tr.changed_at) filter (where tr.is_done_entry)                             as done_at,
       max(tr.changed_at) filter (where tr.is_done_entry)                             as last_done_at
from tr
group by tr.issue_key;

comment on view public.pace_issue_milestones is
  'Per live issue: first QA entry (created_at when it started in QA), first QA pass at or after it, first and last done entry.';


-- ----------------------------------------------------------------------------
-- pace_time_to_done: one row per issue that reached a done status
-- ----------------------------------------------------------------------------
-- Business days (pace_tz()), from pace_issue_milestones:
--   created_to_done  created_at -> done_at
--   to_qa            created_at -> first_qa_at (plan §6 T To-QA; 0 when the
--                    issue started in QA)
--   qa_to_pass       first_qa_at -> first_pass_at
-- A duration whose end comes before its start (bad source data) is NULL,
-- never negative. For QA-to-pass against the pass inside a window, use
-- pace_qa_to_pass().
create view public.pace_time_to_done with (security_invoker = true) as
select pi.issue_key,
       pi.project_key,
       pi.issue_type,
       pi.priority,
       pi.story_points,
       pi.size_bucket,
       pi.epic_key,
       pi.created_at,
       m.started_in_qa,
       m.first_qa_at,
       m.first_pass_at,
       m.done_at,
       m.last_done_at,
       case when m.done_at >= pi.created_at
            then public.pace_business_days(pi.created_at, m.done_at) end      as created_to_done_business_days,
       case when m.first_qa_at >= pi.created_at
            then public.pace_business_days(pi.created_at, m.first_qa_at) end  as to_qa_business_days,
       case when m.first_pass_at >= m.first_qa_at
            then public.pace_business_days(m.first_qa_at, m.first_pass_at) end as qa_to_pass_business_days
from public.pace_issue_milestones m
join public.pace_issues pi on pi.issue_key = m.issue_key
where m.done_at is not null;

comment on view public.pace_time_to_done is
  'Issues that reached done: created -> first done, created -> first QA entry, first QA entry -> first QA pass, in business days (pace_tz()). Negative durations are NULL.';


-- ----------------------------------------------------------------------------
-- pace_time_to_done_summary(group_by, start, end, project)
-- ----------------------------------------------------------------------------
-- group_by: 'type' | 'project' | 'priority' | 'size' (size buckets <1, 1-3,
-- 4-7, 8-12, 13+, unpointed, returned in that order). Type and priority are
-- normalised with initcap(lower(btrim(x))), so "Critical bug" and
-- "Critical Bug" are one group. Filters on done_at in [start, end) when
-- given. Percentiles are continuous (percentile_cont), rounded to 2
-- decimals; *_measured_count = rows with that duration.
create function public.pace_time_to_done_summary(
  p_group_by     text,
  p_start        timestamptz default null,
  p_end          timestamptz default null,
  p_project_key  text        default null
)
returns table (
  group_key            text,
  done_count           integer,
  created_to_done_p50  numeric,
  created_to_done_p90  numeric,
  to_qa_measured_count integer,
  to_qa_p50            numeric,
  to_qa_p90            numeric,
  qa_measured_count    integer,
  qa_to_pass_p50       numeric,
  qa_to_pass_p90       numeric
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  g text := lower(btrim(p_group_by));
begin
  if g is null or g not in ('type', 'project', 'priority', 'size') then
    raise exception 'pace_time_to_done_summary: unknown group_by %', p_group_by
      using hint = 'type, project, priority or size';
  end if;

  return query
  select k.key,
         count(*)::integer,
         round((percentile_cont(0.5) within group (order by d.created_to_done_business_days))::numeric, 2),
         round((percentile_cont(0.9) within group (order by d.created_to_done_business_days))::numeric, 2),
         count(d.to_qa_business_days)::integer,
         round((percentile_cont(0.5) within group (order by d.to_qa_business_days))::numeric, 2),
         round((percentile_cont(0.9) within group (order by d.to_qa_business_days))::numeric, 2),
         count(d.qa_to_pass_business_days)::integer,
         round((percentile_cont(0.5) within group (order by d.qa_to_pass_business_days))::numeric, 2),
         round((percentile_cont(0.9) within group (order by d.qa_to_pass_business_days))::numeric, 2)
  from public.pace_time_to_done d
  cross join lateral (
    select coalesce(case g when 'type'     then initcap(lower(nullif(btrim(d.issue_type), '')))
                           when 'project'  then d.project_key
                           when 'priority' then initcap(lower(nullif(btrim(d.priority), '')))
                           when 'size'     then d.size_bucket end, '(none)') as key
  ) k
  where (p_start is null or d.done_at >= p_start)
    and (p_end   is null or d.done_at <  p_end)
    and (p_project_key is null or d.project_key = p_project_key)
  group by k.key
  order by array_position(array['<1', '1-3', '4-7', '8-12', '13+', 'unpointed'], k.key) nulls first, k.key;
end
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_to_pass(start, end, project): QA-to-pass for passes in a window
-- ----------------------------------------------------------------------------
-- Plan §6 T: QA-to-pass = first QA entry -> the pass move in the window, not
-- the ticket's latest pass. One row per issue with a QA pass in
-- [start, end): pass_at is its first pass in the window (at or after
-- first_qa_at, as in pace_issue_milestones), with the pass's credit,
-- pass_count and pace_sp. Durations in business days; negative -> NULL.
-- passed_by_* = the author's roster stint on the day of the pass
-- (pace_qa_credit_events); passed_by_name falls back to the Jira display name.
create function public.pace_qa_to_pass(
  p_start        timestamptz,
  p_end          timestamptz,
  p_project_key  text default null
)
returns table (
  issue_key                 text,
  project_key               text,
  issue_type                text,
  priority                  text,
  story_points              numeric,
  size_bucket               text,
  epic_key                  text,
  created_at                timestamptz,
  first_qa_at               timestamptz,
  pass_at                   timestamptz,
  passed_by_account_id      text,
  pass_count                integer,
  pace_sp                   numeric,
  to_qa_business_days       numeric,
  qa_to_pass_business_days  numeric,
  passed_by_name            text,
  passed_by_team            text,
  passed_by_role            text,
  passed_by_on_roster       boolean
)
language sql
stable
set search_path = ''
as $$
  with p as (
    select distinct on (e.issue_key)
           e.issue_key, e.project_key, e.issue_type, e.priority, e.story_points, e.size_bucket,
           e.epic_key, e.changed_at, e.author_account_id, e.pass_count, e.pace_sp, m.first_qa_at,
           coalesce(e.roster_display_name, e.author_display_name) as passed_by_name,
           e.roster_team, e.roster_role, e.on_roster
    from public.pace_qa_credit_events e
    join public.pace_issue_milestones m on m.issue_key = e.issue_key
    where e.event = 'pass'
      and e.changed_at >= p_start and e.changed_at < p_end
      and e.changed_at >= m.first_qa_at
      and (p_project_key is null or e.project_key = p_project_key)
    order by e.issue_key, e.seq
  )
  select p.issue_key, p.project_key, p.issue_type, p.priority, p.story_points, p.size_bucket,
         p.epic_key, i.created_at, p.first_qa_at, p.changed_at, p.author_account_id,
         p.pass_count, p.pace_sp,
         case when p.first_qa_at >= i.created_at
              then public.pace_business_days(i.created_at, p.first_qa_at) end,
         public.pace_business_days(p.first_qa_at, p.changed_at),
         p.passed_by_name, p.roster_team, p.roster_role, p.on_roster
  from p
  join public.pace_jira_issues i on i.issue_key = p.issue_key
  order by p.issue_key
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_period_window(kind, as_of): pace_window plus the QA tab's periods
-- ----------------------------------------------------------------------------
-- The app's leaderboard "week" and "month" are rolling (app/page.tsx uses w7
-- and w28), so these are too:
--   week            = pace_window('w7'):  7 business days back 00:00 -> as_of
--   month           = pace_window('w28'): 28 business days back 00:00 -> as_of
--   bd30            = 30 business days back 00:00 -> as_of (the app's
--                     last_30_business_days, daily-performance cards)
--   calendar_week   = pace_window('full_week'): Monday 00:00 -> as_of
--   calendar_month  = the 1st of as_of's local month 00:00 -> as_of
-- Any other kind goes to pace_window() (today, w7, prior_w7, w28, ...).
create function public.pace_qa_period_window(
  p_kind   text,
  p_as_of  timestamptz default now()
)
returns table (window_start timestamptz, window_end timestamptz)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  tz  constant text := public.pace_tz();
  k   text := lower(btrim(p_kind));
begin
  if p_as_of is null then
    raise exception 'pace_qa_period_window: as_of is null';
  end if;
  if k = 'calendar_month' then
    return query
    select (date_trunc('month', (p_as_of at time zone tz)) at time zone tz), p_as_of;
  elsif k = 'calendar_week' then
    return query select w.window_start, w.window_end from public.pace_window('full_week', p_as_of) w;
  elsif k = 'week' then
    return query select w.window_start, w.window_end from public.pace_window('w7', p_as_of) w;
  elsif k = 'month' then
    return query select w.window_start, w.window_end from public.pace_window('w28', p_as_of) w;
  elsif k = 'bd30' then
    return query
    select (public.pace_business_day_back((p_as_of at time zone tz)::date, 30)::timestamp
              at time zone tz),
           p_as_of;
  else
    return query select w.window_start, w.window_end from public.pace_window(k, p_as_of) w;
  end if;
end
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_snapshot_range(start, end, project): the QA tab's KPIs, one row
-- ----------------------------------------------------------------------------
-- Everything counts events in [start, end):
--   tickets_passed, sp_passed,  tickets with a QA pass in the window, once
--   unpointed_passed, pace_sp   each (their first pass, pace_qa_to_pass);
--                               pace_sp = sum of SP / pass_count (plan §6 T)
--   pass_events, pushback_events, return_rate_pct
--                               every pass and pushback move;
--                               return rate = pushbacks / (passes + pushbacks)
--   assigned_tickets/_sp/_unpointed
--                               tickets that entered QA (non-QA -> QA, or
--                               created in QA), once each
--   q_cycle_bd                  as the app (calculateCycleTime to_qa): avg
--                               created -> first QA entry move, over the
--                               tickets in QA at the window end; tickets with
--                               no QA entry move (created in QA) are left out
--   t_cycle_bd                  avg created -> first done (pace_time_to_done),
--                               for tickets whose first done is in the window
--   r_age_bd                    avg, over pushbacks, of the latest QA entry
--                               before the pushback (created_at when the
--                               ticket started in QA) -> the pushback
--   escaped_defects             tickets moved from a final status (from_final)
--                               to the status named 'In Progress' (as the app's
--                               JQL; Code Review etc. do not count)
--   critical_bugs_open/resolved as the app (calculateDefects): escaped-defect
--                               tickets of the window with priority Critical or
--                               Highest; resolved = in a done status at the
--                               window end, open = not.
--   wip_tickets/_sp/_unpointed/_aging
--                               pace_qa_wip at the window end: tickets in QA,
--                               their SP, unpointed count, and aging count
--                               (>= 3 business days since the latest QA entry)
-- End-state counts (q_cycle, critical bugs, WIP) treat the end as exclusive:
-- a move at exactly the end belongs to the next window.
-- Each *_bd comes with the count it averages over (*_count); averages are
-- rounded to 2 decimals and NULL when nothing was measured.
create function public.pace_qa_snapshot_range(
  p_start        timestamptz,
  p_end          timestamptz,
  p_project_key  text default null
)
returns table (
  window_start            timestamptz,
  window_end              timestamptz,
  tickets_passed          integer,
  sp_passed               numeric,
  unpointed_passed        integer,
  pace_sp                 numeric,
  pass_events             integer,
  pushback_events         integer,
  return_rate_pct         numeric,
  assigned_tickets        integer,
  assigned_sp             numeric,
  assigned_unpointed      integer,
  q_cycle_bd              numeric,
  q_cycle_count           integer,
  t_cycle_bd              numeric,
  t_cycle_count           integer,
  r_age_bd                numeric,
  r_age_count             integer,
  escaped_defects         integer,
  critical_bugs_open      integer,
  critical_bugs_resolved  integer,
  wip_tickets             integer,
  wip_sp                  numeric,
  wip_unpointed           integer,
  wip_aging               integer
)
language sql
stable
set search_path = ''
as $$
  with
  passed as (
    select count(*)::integer                                          as n,
           sum(p.story_points)                                        as sp,
           (count(*) filter (where p.story_points is null))::integer  as unp,
           sum(p.pace_sp)                                             as pace_sp
    from public.pace_qa_to_pass(p_start, p_end, p_project_key) p
  ),
  ev as (
    select (count(*) filter (where t.is_qa_pass))::integer     as passes,
           (count(*) filter (where t.is_qa_pushback))::integer as pushbacks
    from public.pace_transitions t
    where (t.is_qa_pass or t.is_qa_pushback)
      and t.changed_at >= p_start and t.changed_at < p_end
      and (p_project_key is null or t.project_key = p_project_key)
  ),
  entered as (
    select t.issue_key
    from public.pace_transitions t
    where t.is_qa_entry
      and t.changed_at >= p_start and t.changed_at < p_end
      and (p_project_key is null or t.project_key = p_project_key)
    union
    select iv.issue_key
    from public.pace_status_intervals iv
    where iv.seq = 0 and iv.is_qa
      and iv.entered_at >= p_start and iv.entered_at < p_end
      and (p_project_key is null or iv.project_key = p_project_key)
  ),
  assigned as (
    select count(*)::integer                                          as n,
           sum(i.story_points)                                        as sp,
           (count(*) filter (where i.story_points is null))::integer  as unp
    from entered x
    join public.pace_jira_issues i on i.issue_key = x.issue_key
  ),
  wip as (
    select w.issue_key, w.story_points, w.is_aging
    from public.pace_qa_wip(p_end, p_project_key) w
  ),
  wipc as (
    select count(*)::integer                                          as n,
           sum(w.story_points)                                        as sp,
           (count(*) filter (where w.story_points is null))::integer  as unp,
           (count(*) filter (where w.is_aging))::integer              as aging
    from wip w
  ),
  qcyc as (
    select round(avg(public.pace_business_days(i.created_at, f.first_entry)), 2) as bd,
           count(*)::integer                                                    as n
    from (
      select t.issue_key, min(t.changed_at) as first_entry
      from public.pace_transitions t
      where t.is_qa_entry and t.changed_at < p_end
        and t.issue_key in (select w.issue_key from wip w)
      group by t.issue_key
    ) f
    join public.pace_jira_issues i on i.issue_key = f.issue_key
    where f.first_entry >= i.created_at
  ),
  tcyc as (
    select round(avg(d.created_to_done_business_days), 2) as bd,
           count(d.created_to_done_business_days)::integer as n
    from public.pace_time_to_done d
    where d.done_at >= p_start and d.done_at < p_end
      and (p_project_key is null or d.project_key = p_project_key)
  ),
  pb as (
    select t.issue_key, t.changed_at, t.is_qa_pushback,
           max(t.changed_at) filter (where t.is_qa_entry) over (
             partition by t.issue_key order by t.seq
             rows between unbounded preceding and 1 preceding) as last_entry
    from public.pace_transitions t
    where (t.is_qa_entry or t.is_qa_pushback)
      and t.changed_at < p_end
      and (p_project_key is null or t.project_key = p_project_key)
  ),
  rage as (
    select round(avg(public.pace_business_days(s.since, s.changed_at)), 2) as bd,
           count(*)::integer                                              as n
    from (
      select pb.changed_at, coalesce(pb.last_entry, i.created_at) as since
      from pb
      join public.pace_jira_issues i on i.issue_key = pb.issue_key
      where pb.is_qa_pushback and pb.changed_at >= p_start
    ) s
    where s.since <= s.changed_at
  ),
  escaped as (
    select distinct t.issue_key
    from public.pace_transitions t
    where t.from_final
      and regexp_replace(lower(btrim(coalesce(t.to_status, ''))), '\s+', ' ', 'g') = 'in progress'
      and t.changed_at >= p_start and t.changed_at < p_end
      and (p_project_key is null or t.project_key = p_project_key)
  ),
  esc as (
    select count(*)::integer as n from escaped
  ),
  cb as (
    select (count(*) filter (where not coalesce(iv.is_done, false)))::integer as open_n,
           (count(*) filter (where coalesce(iv.is_done, false)))::integer     as res_n
    from escaped e
    join public.pace_issues pi on pi.issue_key = e.issue_key
    left join public.pace_status_intervals iv
      on iv.issue_key = e.issue_key
     and iv.entered_at < p_end and (iv.left_at is null or iv.left_at >= p_end)
    where lower(btrim(coalesce(pi.priority, ''))) in ('critical', 'highest')
  )
  select p_start, p_end,
         passed.n, passed.sp, passed.unp, passed.pace_sp,
         ev.passes, ev.pushbacks,
         round(100.0 * ev.pushbacks / nullif(ev.passes + ev.pushbacks, 0), 2),
         assigned.n, assigned.sp, assigned.unp,
         qcyc.bd, qcyc.n,
         tcyc.bd, tcyc.n,
         rage.bd, rage.n,
         esc.n,
         cb.open_n, cb.res_n,
         wipc.n, wipc.sp, wipc.unp, wipc.aging
  from passed, ev, assigned, qcyc, tcyc, rage, esc, cb, wipc
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_snapshot(kind, as_of, project): the KPIs for a named window
-- ----------------------------------------------------------------------------
-- kind: any pace_qa_period_window() kind, e.g. w7, prior_w7, w28, prior_w28,
-- week (= w7), month (= w28), bd30, calendar_week, calendar_month. Same
-- columns as pace_qa_snapshot_range().
create function public.pace_qa_snapshot(
  p_kind         text,
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  window_start            timestamptz,
  window_end              timestamptz,
  tickets_passed          integer,
  sp_passed               numeric,
  unpointed_passed        integer,
  pace_sp                 numeric,
  pass_events             integer,
  pushback_events         integer,
  return_rate_pct         numeric,
  assigned_tickets        integer,
  assigned_sp             numeric,
  assigned_unpointed      integer,
  q_cycle_bd              numeric,
  q_cycle_count           integer,
  t_cycle_bd              numeric,
  t_cycle_count           integer,
  r_age_bd                numeric,
  r_age_count             integer,
  escaped_defects         integer,
  critical_bugs_open      integer,
  critical_bugs_resolved  integer,
  wip_tickets             integer,
  wip_sp                  numeric,
  wip_unpointed           integer,
  wip_aging               integer
)
language sql
stable
set search_path = ''
as $$
  select r.*
  from public.pace_qa_period_window(p_kind, p_as_of) w
  cross join lateral public.pace_qa_snapshot_range(w.window_start, w.window_end, p_project_key) r
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_leaderboard(period, as_of, project): per tester, for a period
-- ----------------------------------------------------------------------------
-- period: any pace_qa_period_window kind: today, week (rolling w7, as the
-- app), month (rolling w28, as the app), bd30, calendar_week (Monday ->
-- as_of), calendar_month (1st -> as_of), w7, ... Built on pace_qa_to_pass, so a ticket counts once (its
-- first pass in the period) and the tickets add up to the snapshot's
-- tickets_passed. Credit = author of the pass; one row per roster stint
-- (as in pace_qa_tester_passes); off-roster authors keep their Jira name.
--   fp_* first pass: no pushback in the ticket's QA cycle (pass_count = 1)
--   rp_* repeat pass: at least one pushback in the cycle
--   avg_cycle_bd  avg first QA entry -> the pass (QA-to-pass, plan §6 T)
--   churn_pct     rp_tickets / tickets * 100
create function public.pace_qa_leaderboard(
  p_period       text        default 'today',
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  window_start       timestamptz,
  window_end         timestamptz,
  author_account_id  text,
  display_name       text,
  team               text,
  role               text,
  on_roster          boolean,
  tickets            integer,
  sp                 numeric,
  unpointed          integer,
  fp_tickets         integer,
  fp_sp              numeric,
  rp_tickets         integer,
  rp_sp              numeric,
  pace_sp            numeric,
  avg_cycle_bd       numeric,
  churn_pct          numeric
)
language sql
stable
set search_path = ''
as $$
  select w.window_start, w.window_end,
         p.passed_by_account_id, p.passed_by_name, p.passed_by_team, p.passed_by_role,
         p.passed_by_on_roster,
         count(*)::integer,
         sum(p.story_points),
         (count(*) filter (where p.story_points is null))::integer,
         (count(*) filter (where p.pass_count = 1))::integer,
         sum(p.story_points) filter (where p.pass_count = 1),
         (count(*) filter (where p.pass_count > 1))::integer,
         sum(p.story_points) filter (where p.pass_count > 1),
         sum(p.pace_sp),
         round(avg(p.qa_to_pass_business_days), 2),
         round(100.0 * count(*) filter (where p.pass_count > 1) / count(*), 1)
  from public.pace_qa_period_window(p_period, p_as_of) w
  cross join lateral public.pace_qa_to_pass(w.window_start, w.window_end, p_project_key) p
  group by w.window_start, w.window_end, p.passed_by_account_id, p.passed_by_name,
           p.passed_by_team, p.passed_by_role, p.passed_by_on_roster
  order by 8 desc, 9 desc nulls last, 4
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_trend_periods(grain, range, as_of): the chart periods
-- ----------------------------------------------------------------------------
-- grain 'day' | 'week' (Mon..Sun) | 'month' (calendar); range '1m' | '3m' |
-- '1y' back from the local date of as_of. The first period is aligned to
-- the grain (week -> its Monday, month -> the 1st), so it may start before
-- the range; the last period's window_end is clipped to as_of. period_* are
-- local dates, [period_start, period_end); window_* the same as timestamptz.
-- Day grain over 1y is rejected: ~365 snapshots per call (each one scans
-- the transitions and computes WIP), too slow for a page. Week and month
-- over 1y (~53 / 13 periods) are allowed.
create function public.pace_qa_trend_periods(
  p_grain  text        default 'week',
  p_range  text        default '3m',
  p_as_of  timestamptz default now()
)
returns table (
  period_start  date,
  period_end    date,
  window_start  timestamptz,
  window_end    timestamptz
)
language plpgsql
stable
set search_path = ''
as $$
#variable_conflict use_column
declare
  tz         constant text := public.pace_tz();
  g          text := lower(btrim(p_grain));
  rg         text := lower(btrim(p_range));
  last_day   date;
  from_day   date;
  first_day  date;
  step       interval;
begin
  if p_as_of is null then
    raise exception 'pace_qa_trend: as_of is null';
  end if;
  last_day := (p_as_of at time zone tz)::date;
  from_day := case rg when '1m' then (last_day - interval '1 month')::date
                      when '3m' then (last_day - interval '3 months')::date
                      when '1y' then (last_day - interval '1 year')::date end;
  if from_day is null then
    raise exception 'pace_qa_trend: unknown range %', p_range using hint = '1m, 3m or 1y';
  end if;
  case g
    when 'day'   then first_day := from_day;                                      step := interval '1 day';
    when 'week'  then first_day := date_trunc('week',  from_day::timestamp)::date; step := interval '7 days';
    when 'month' then first_day := date_trunc('month', from_day::timestamp)::date; step := interval '1 month';
    else raise exception 'pace_qa_trend: unknown grain %', p_grain using hint = 'day, week or month';
  end case;
  if g = 'day' and rg = '1y' then
    raise exception 'pace_qa_trend: day grain over 1y is not supported (~365 snapshots)'
      using hint = 'use week or month for 1y, or day for 1m / 3m';
  end if;

  return query
  select b.ps, b.pe,
         (b.ps::timestamp at time zone tz),
         least((b.pe::timestamp at time zone tz), p_as_of)
  from (
    select gs::date as ps, (gs + step)::date as pe
    from generate_series(first_day::timestamp, last_day::timestamp, step) gs
  ) b
  where (b.ps::timestamp at time zone tz) < p_as_of
  order by b.ps;
end
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_trend(grain, range, as_of, project): the KPIs per period
-- ----------------------------------------------------------------------------
-- Periods from pace_qa_trend_periods (grain / range rules and the day-over-1y
-- limit are there); one pace_qa_snapshot_range row per period (same
-- definitions).
create function public.pace_qa_trend(
  p_grain        text        default 'week',
  p_range        text        default '3m',
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  period_start            date,
  period_end              date,
  window_start            timestamptz,
  window_end              timestamptz,
  tickets_passed          integer,
  sp_passed               numeric,
  unpointed_passed        integer,
  pace_sp                 numeric,
  pass_events             integer,
  pushback_events         integer,
  return_rate_pct         numeric,
  assigned_tickets        integer,
  assigned_sp             numeric,
  assigned_unpointed      integer,
  q_cycle_bd              numeric,
  q_cycle_count           integer,
  t_cycle_bd              numeric,
  t_cycle_count           integer,
  r_age_bd                numeric,
  r_age_count             integer,
  escaped_defects         integer,
  critical_bugs_open      integer,
  critical_bugs_resolved  integer,
  wip_tickets             integer,
  wip_sp                  numeric,
  wip_unpointed           integer,
  wip_aging               integer
)
language sql
stable
set search_path = ''
as $$
  select b.period_start, b.period_end, s.*
  from public.pace_qa_trend_periods(p_grain, p_range, p_as_of) b
  cross join lateral public.pace_qa_snapshot_range(b.window_start, b.window_end, p_project_key) s
  order by b.period_start
$$;


-- ----------------------------------------------------------------------------
-- pace_qa_tester_trend(account, grain, range, as_of, project): one tester
-- ----------------------------------------------------------------------------
-- The per-member line chart (components/pace-line-chart.tsx member filter).
-- Same periods as pace_qa_trend. Per period, for one pass author:
--   tickets_passed, sp_passed,  from pace_qa_to_pass (a ticket counts once,
--   unpointed_passed, pace_sp,  its first pass in the period), credited to
--   fp_tickets, rp_tickets,     the tester who made that pass; first / repeat
--   avg_cycle_bd                pass and QA -> pass as in the leaderboard
--   pass_events,                every pass / pushback move this tester made
--   pushback_events,            in the period; return rate = pushbacks /
--   return_rate_pct             (passes + pushbacks)
-- Every period is returned, with 0 counts when the tester did nothing.
create function public.pace_qa_tester_trend(
  p_account_id   text,
  p_grain        text        default 'week',
  p_range        text        default '3m',
  p_as_of        timestamptz default now(),
  p_project_key  text        default null
)
returns table (
  period_start      date,
  period_end        date,
  window_start      timestamptz,
  window_end        timestamptz,
  tickets_passed    integer,
  sp_passed         numeric,
  unpointed_passed  integer,
  pace_sp           numeric,
  fp_tickets        integer,
  rp_tickets        integer,
  avg_cycle_bd      numeric,
  pass_events       integer,
  pushback_events   integer,
  return_rate_pct   numeric
)
language sql
stable
set search_path = ''
as $$
  select b.period_start, b.period_end, b.window_start, b.window_end,
         tp.n, tp.sp, tp.unp, tp.pace_sp, tp.fp, tp.rp, tp.cyc,
         ev.passes, ev.pushbacks,
         round(100.0 * ev.pushbacks / nullif(ev.passes + ev.pushbacks, 0), 2)
  from public.pace_qa_trend_periods(p_grain, p_range, p_as_of) b
  cross join lateral (
    select count(*)::integer                                          as n,
           sum(p.story_points)                                        as sp,
           (count(*) filter (where p.story_points is null))::integer  as unp,
           sum(p.pace_sp)                                             as pace_sp,
           (count(*) filter (where p.pass_count = 1))::integer        as fp,
           (count(*) filter (where p.pass_count > 1))::integer        as rp,
           round(avg(p.qa_to_pass_business_days), 2)                  as cyc
    from public.pace_qa_to_pass(b.window_start, b.window_end, p_project_key) p
    where p.passed_by_account_id = p_account_id
  ) tp
  cross join lateral (
    select (count(*) filter (where t.is_qa_pass))::integer     as passes,
           (count(*) filter (where t.is_qa_pushback))::integer as pushbacks
    from public.pace_transitions t
    where (t.is_qa_pass or t.is_qa_pushback)
      and t.author_account_id = p_account_id
      and t.changed_at >= b.window_start and t.changed_at < b.window_end
      and (p_project_key is null or t.project_key = p_project_key)
  ) ev
  order by b.period_start
$$;


-- ----------------------------------------------------------------------------
-- pace_prd_ready_events: the first time each ticket reached "ready"
-- ----------------------------------------------------------------------------
-- Plan §6 P. A ready move is a move into a ready_candidate status that is
-- either
--   * from elaboration (rule elaboration_to_ready: PBSCR Elaboration -> Open,
--     APP Elaboration -> To Do), or
--   * into a status that is also dev, from a status that is not yet
--     downstream (rule dev_entry). Only APP maps In Progress as both dev and
--     ready_candidate (009 seed), so this is the APP "into In Progress" rule
--     without a hard-coded project; QA pushbacks and Code Review ->
--     In Progress do not count. Elaboration -> In Progress on APP meets both
--     conditions and is one row, labelled dev_entry.
-- Only the first ready move per ticket counts (a ticket is never counted in
-- two windows, plan §3). That makes it "once ever", stricter than plan §6
-- P's "once per window"; pending sign-off with the 9/25 reconciliation. Owner = pace_owner_overrides, else creator; roster
-- fields come from the pace_people stint active on the local ready date, and
-- owner_active = false when there is none.
create view public.pace_prd_ready_events with (security_invoker = true) as
with ev as (
  select t.issue_key,
         t.changed_at,
         t.author_account_id,
         t.from_status,
         t.to_status,
         case when t.to_dev and not t.from_downstream then 'dev_entry'
              else 'elaboration_to_ready' end                        as rule,
         row_number() over (partition by t.issue_key order by t.seq)  as rn
  from public.pace_transitions t
  where t.to_ready_candidate
    and (t.from_elaboration or (t.to_dev and not t.from_downstream))
)
select pi.issue_key,
       pi.project_key,
       pi.issue_type,
       lower(btrim(coalesce(pi.issue_type, ''))) = 'story'          as is_story,
       pi.story_points,
       ev.changed_at                                                 as ready_at,
       ev.rule,
       ev.from_status,
       ev.to_status,
       ev.author_account_id                                          as moved_by_account_id,
       pi.owner_account_id,
       pi.owner_source,
       pp.display_name                                               as owner_display_name,
       pp.team                                                       as owner_team,
       pp.role                                                       as owner_role,
       pp.id is not null                                             as owner_active
from ev
join public.pace_issues pi on pi.issue_key = ev.issue_key
left join lateral (
  select p.id, p.display_name, p.team, p.role
  from public.pace_people p
  where p.jira_account_id = pi.owner_account_id
    and (p.active_from is null or p.active_from <= (ev.changed_at at time zone public.pace_tz())::date)
    and (p.active_to   is null or p.active_to   >  (ev.changed_at at time zone public.pace_tz())::date)
  order by p.active_from desc nulls last
  limit 1
) pp on true
where ev.rn = 1;

comment on view public.pace_prd_ready_events is
  'First ready move per ticket (plan §6 P), with owner (override, else creator) and whether the owner was on the roster that day.';


-- ----------------------------------------------------------------------------
-- pace_prd_ready_by_owner(start, end, project): Ready for Dev per owner
-- ----------------------------------------------------------------------------
-- Counts tickets whose first ready move is in [start, end). Owners on the
-- roster that day are credited by name and team (one row per stint, so a
-- team change inside the window splits the owner). Owners not on the roster
-- are grouped into one row, owner_account_id NULL and display_name 'Other'
-- (plan §5.4), listed last.
create function public.pace_prd_ready_by_owner(
  p_start        timestamptz,
  p_end          timestamptz,
  p_project_key  text default null
)
returns table (
  owner_account_id  text,
  display_name      text,
  team              text,
  tickets           integer,
  story_tickets     integer,
  other_tickets     integer,
  sp_total          numeric,
  story_sp          numeric,
  other_sp          numeric,
  unpointed         integer
)
language sql
stable
set search_path = ''
as $$
  with e as (
    select case when x.owner_active then x.owner_account_id end           as owner_account_id,
           case when x.owner_active then x.owner_display_name else 'Other' end as display_name,
           case when x.owner_active then x.owner_team end                 as team,
           x.is_story, x.story_points
    from public.pace_prd_ready_events x
    where x.ready_at >= p_start and x.ready_at < p_end
      and (p_project_key is null or x.project_key = p_project_key)
  )
  select e.owner_account_id, e.display_name, e.team,
         count(*)::integer,
         (count(*) filter (where e.is_story))::integer,
         (count(*) filter (where not e.is_story))::integer,
         sum(e.story_points),
         sum(e.story_points) filter (where e.is_story),
         sum(e.story_points) filter (where not e.is_story),
         (count(*) filter (where e.story_points is null))::integer
  from e
  group by e.owner_account_id, e.display_name, e.team
  order by e.owner_account_id is null, 4 desc, 2, 3
$$;


-- ----------------------------------------------------------------------------
-- Privileges: service role only
-- ----------------------------------------------------------------------------
-- Supabase's default privileges grant new views and functions to anon and
-- authenticated; take that back. RLS (security_invoker) is the second wall.
do $$
declare
  v text;
  f text;
begin
  foreach v in array array[
    'pace_status_stages', 'pace_transitions', 'pace_status_intervals', 'pace_issues',
    'pace_qa_events', 'pace_qa_credit_events', 'pace_issue_milestones',
    'pace_time_to_done', 'pace_prd_ready_events'
  ] loop
    execute format('revoke all on public.%I from public', v);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on public.%I from anon', v);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on public.%I from authenticated', v);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant select on public.%I to service_role', v);
    end if;
  end loop;

  foreach f in array array[
    'public.pace_qa_pass_includes_candidates()',
    'public.pace_is_qa_pass(text, text, text)',
    'public.pace_qa_backlog(text, date, text, timestamptz)',
    'public.pace_qa_tester_passes(timestamptz, timestamptz, text)',
    'public.pace_qa_team_passes(timestamptz, timestamptz, text)',
    'public.pace_qa_to_pass(timestamptz, timestamptz, text)',
    'public.pace_qa_wip(timestamptz, text)',
    'public.pace_qa_wip_by_epic(timestamptz, text)',
    'public.pace_time_to_done_summary(text, timestamptz, timestamptz, text)',
    'public.pace_qa_period_window(text, timestamptz)',
    'public.pace_qa_snapshot_range(timestamptz, timestamptz, text)',
    'public.pace_qa_snapshot(text, timestamptz, text)',
    'public.pace_qa_leaderboard(text, timestamptz, text)',
    'public.pace_qa_trend_periods(text, text, timestamptz)',
    'public.pace_qa_trend(text, text, timestamptz, text)',
    'public.pace_qa_tester_trend(text, text, text, timestamptz, text)',
    'public.pace_prd_ready_by_owner(timestamptz, timestamptz, text)'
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
