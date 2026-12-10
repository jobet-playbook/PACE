-- ============================================================================
-- 011: Materialize the hot 010 views (QA tab speed)
-- ============================================================================
-- Jira ticket AI-1289. The 010 views are plain views over the raw 009 tables,
-- so every QA function recomputed transitions, status intervals and
-- milestones from scratch, several times per call (pace_qa_snapshot ~7.7 s,
-- pace_qa_trend 3m weekly > 60 s on the hosted database).
--
-- The data only changes when the n8n ingest runs (~3x a day), so the five
-- views the QA functions scan are now materialized views under their 010
-- names. Every 010 function resolves public.<name> at call time, so they read
-- the materialized copies with no change, and return the same numbers:
--
--   materialized view       computed from (plain view, 010 definition)
--   pace_transitions        pace_transitions_source
--   pace_status_intervals   pace_status_intervals_source
--   pace_issue_milestones   pace_issue_milestones_source
--   pace_time_to_done       pace_time_to_done_source
--   pace_qa_events          pace_qa_events_source
--
-- The *_source views keep 010's definitions word for word (read them to see
-- what is live right now). Each one reads the materialized views above it,
-- so a refresh in dependency order is consistent. pace_qa_credit_events and
-- pace_prd_ready_events stay plain views (they join pace_people, which can
-- change any time) and are recreated here so they read the materialized
-- views. pace_status_stages and pace_issues are untouched.
--
-- Refresh: public.pace_refresh_derived() refreshes all five, CONCURRENTLY
-- (readers are never blocked), in dependency order, and logs each run in
-- public.pace_derived_refreshes. It runs automatically:
--   * when a pace_sync_runs row gets its finished_at (the n8n "Close Run",
--     "Fail Run" and "Expire Stale Runs" PATCHes), so n8n needs no change;
--   * when pace_status_map or pace_business_holidays change (stage flags and
--     business-day durations are stored in the materialized views).
-- pace_people and pace_owner_overrides feed none of the materialized views
-- (roster and owner fields come from plain views), so they need no refresh.
-- A trigger-driven refresh never fails the statement that fired it: errors
-- (including a statement timeout) are caught, logged in
-- pace_derived_refreshes.error and raised as a WARNING, and the data stays as
-- of the last good refresh until the next one.
-- Anything else that writes the raw tables (a manual fix in SQL) must call
-- select public.pace_refresh_derived(); afterwards.
--
-- Privileges: materialized views have no RLS, so they are service-role only:
-- select is revoked from public, anon and authenticated and granted to
-- service_role, as for the 010 views. Same for the *_source views, the
-- refresh log and the functions.
--
-- Safe to re-run (drops and recreates its own objects). Note: 010 cannot be
-- re-run on top of this (its "drop view pace_transitions" fails, because it
-- is a materialized view now). To re-run 010 (for example after flipping
-- pace_qa_pass_includes_candidates), run the rollback below, then 010, then
-- this migration again. A switch change made directly with create or replace
-- (without re-running 010) only shows up after
-- select public.pace_refresh_derived();, because the stage flags are stored.
--
-- Apply on the hosted DB as postgres (psql or apply_migration), in one
-- transaction, so a failure part-way leaves the 010 views in place.
--
-- Rollback (back to the plain 010 views):
--   drop trigger if exists pace_sync_runs_refresh_derived on public.pace_sync_runs;
--   drop trigger if exists pace_status_map_refresh_derived on public.pace_status_map;
--   drop trigger if exists pace_business_holidays_refresh_derived on public.pace_business_holidays;
--   drop function if exists public.pace_refresh_derived_on_finish();
--   drop function if exists public.pace_refresh_derived_on_config();
--   drop function if exists public.pace_refresh_derived_safe(text);
--   drop function if exists public.pace_refresh_derived(text);
--   drop table if exists public.pace_derived_refreshes;
--   drop materialized view if exists public.pace_transitions cascade;  -- takes every 011 view with it
--   drop view if exists public.pace_transitions_source, public.pace_status_intervals_source,
--     public.pace_issue_milestones_source, public.pace_time_to_done_source,
--     public.pace_qa_events_source cascade;
--   -- then re-run 010_pace_metric_views.sql, which recreates the plain views.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- Drop: 010's plain views, or this migration's objects from an earlier run
-- ----------------------------------------------------------------------------
-- pace_transitions is a plain view after 010 and a materialized view after
-- this migration; DROP VIEW / DROP MATERIALIZED VIEW each fail on the other
-- kind, so look the kind up. CASCADE takes the dependent views with it
-- (functions are not tracked as dependents and are left alone).
drop view if exists public.pace_prd_ready_events, public.pace_qa_credit_events cascade;

do $$
declare
  v text;
  k "char";
begin
  foreach v in array array[
    'pace_qa_events', 'pace_time_to_done', 'pace_issue_milestones',
    'pace_status_intervals', 'pace_transitions'
  ] loop
    k := null;
    select c.relkind into k from pg_class c where c.oid = to_regclass('public.' || v);
    if k = 'm' then
      execute format('drop materialized view public.%I cascade', v);
    elsif k = 'v' then
      execute format('drop view public.%I cascade', v);
    end if;
  end loop;
end
$$;

drop view if exists
  public.pace_qa_events_source,
  public.pace_time_to_done_source,
  public.pace_issue_milestones_source,
  public.pace_status_intervals_source,
  public.pace_transitions_source
  cascade;


-- ----------------------------------------------------------------------------
-- pace_transitions (010 definition, unchanged)
-- ----------------------------------------------------------------------------
create view public.pace_transitions_source with (security_invoker = true) as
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

create materialized view public.pace_transitions as
select * from public.pace_transitions_source;

create unique index pace_transitions_key_uq   on public.pace_transitions (issue_key, seq);
create index pace_transitions_changed_idx     on public.pace_transitions (changed_at);
create index pace_transitions_qa_event_idx    on public.pace_transitions (changed_at)
  where is_qa_entry or is_qa_pass or is_qa_pushback;
create index pace_transitions_author_idx      on public.pace_transitions (author_account_id, changed_at);
create index pace_transitions_project_idx     on public.pace_transitions (project_key, changed_at);

comment on materialized view public.pace_transitions is
  'Materialized pace_transitions_source (011): pace_jira_status_transitions of live issues with seq per issue, stage flags of both sides and event classes. Refreshed by pace_refresh_derived().';


-- ----------------------------------------------------------------------------
-- pace_status_intervals (010 definition, unchanged)
-- ----------------------------------------------------------------------------
create view public.pace_status_intervals_source with (security_invoker = true) as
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

create materialized view public.pace_status_intervals as
select * from public.pace_status_intervals_source;

create unique index pace_status_intervals_key_uq on public.pace_status_intervals (issue_key, seq);
create index pace_status_intervals_qa_idx        on public.pace_status_intervals (entered_at) where is_qa;
create index pace_status_intervals_issue_idx     on public.pace_status_intervals (issue_key, entered_at);

comment on materialized view public.pace_status_intervals is
  'Materialized pace_status_intervals_source (011): status occupancy per issue, [entered_at, left_at). Refreshed by pace_refresh_derived().';


-- ----------------------------------------------------------------------------
-- pace_issue_milestones (010 definition, unchanged)
-- ----------------------------------------------------------------------------
create view public.pace_issue_milestones_source with (security_invoker = true) as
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

create materialized view public.pace_issue_milestones as
select * from public.pace_issue_milestones_source;

create unique index pace_issue_milestones_key_uq on public.pace_issue_milestones (issue_key);

comment on materialized view public.pace_issue_milestones is
  'Materialized pace_issue_milestones_source (011): per live issue, first QA entry, first QA pass at or after it, first and last done entry. Refreshed by pace_refresh_derived().';


-- ----------------------------------------------------------------------------
-- pace_time_to_done (010 definition, unchanged)
-- ----------------------------------------------------------------------------
create view public.pace_time_to_done_source with (security_invoker = true) as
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

create materialized view public.pace_time_to_done as
select * from public.pace_time_to_done_source;

create unique index pace_time_to_done_key_uq on public.pace_time_to_done (issue_key);
create index pace_time_to_done_done_idx      on public.pace_time_to_done (done_at);

comment on materialized view public.pace_time_to_done is
  'Materialized pace_time_to_done_source (011): issues that reached done, created -> first done, created -> first QA entry, first QA entry -> first QA pass, in business days. Refreshed by pace_refresh_derived().';


-- ----------------------------------------------------------------------------
-- pace_qa_events (010 definition, unchanged)
-- ----------------------------------------------------------------------------
create view public.pace_qa_events_source with (security_invoker = true) as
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

create materialized view public.pace_qa_events as
select * from public.pace_qa_events_source;

create unique index pace_qa_events_key_uq on public.pace_qa_events (issue_key, seq);
create index pace_qa_events_event_idx     on public.pace_qa_events (event, changed_at);
create index pace_qa_events_changed_idx   on public.pace_qa_events (changed_at);

comment on materialized view public.pace_qa_events is
  'Materialized pace_qa_events_source (011): QA entry / pass / pushback per transition, with pass_count and pace_sp. Refreshed by pace_refresh_derived().';


-- ----------------------------------------------------------------------------
-- Plain views that read the materialized ones (010 definitions, unchanged)
-- ----------------------------------------------------------------------------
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
-- Refresh log
-- ----------------------------------------------------------------------------
create table if not exists public.pace_derived_refreshes (
  id           bigint generated always as identity primary key,
  reason       text not null,
  started_at   timestamptz not null default clock_timestamp(),
  finished_at  timestamptz,
  duration_ms  integer,
  error        text
);

comment on table public.pace_derived_refreshes is
  'One row per pace_refresh_derived() run (011). error set = the refresh failed and the materialized views kept their previous data. The latest row without error says how fresh the QA numbers are.';

create index if not exists pace_derived_refreshes_started_idx on public.pace_derived_refreshes (started_at desc);

alter table public.pace_derived_refreshes enable row level security;


-- ----------------------------------------------------------------------------
-- pace_refresh_derived(reason): refresh the materialized views, in order
-- ----------------------------------------------------------------------------
-- SECURITY DEFINER so the service role and the triggers can refresh views
-- they do not own. Raises on failure (nothing is refreshed: one transaction).
create or replace function public.pace_refresh_derived(p_reason text default 'manual')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t0 timestamptz := clock_timestamp();
begin
  refresh materialized view concurrently public.pace_transitions;
  refresh materialized view concurrently public.pace_status_intervals;
  refresh materialized view concurrently public.pace_issue_milestones;
  refresh materialized view concurrently public.pace_time_to_done;
  refresh materialized view concurrently public.pace_qa_events;
  insert into public.pace_derived_refreshes (reason, started_at, finished_at, duration_ms)
  values (coalesce(p_reason, 'manual'), t0, clock_timestamp(),
          (extract(epoch from clock_timestamp() - t0) * 1000)::integer);
end
$$;

-- Same, but never raises: for triggers, so a failed refresh cannot fail the
-- write that fired it (n8n's Close Run PATCH). Catches query_canceled too
-- (statement timeout). Returns whether the refresh went through.
create or replace function public.pace_refresh_derived_safe(p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  t0 timestamptz := clock_timestamp();
begin
  begin
    perform public.pace_refresh_derived(p_reason);
    return true;
  exception when query_canceled or others then
    raise warning 'pace_refresh_derived(%) failed: % (%)', p_reason, sqlerrm, sqlstate;
    insert into public.pace_derived_refreshes (reason, started_at, finished_at, duration_ms, error)
    values (coalesce(p_reason, 'manual'), t0, clock_timestamp(),
            (extract(epoch from clock_timestamp() - t0) * 1000)::integer,
            left(sqlstate || ': ' || sqlerrm, 2000));
    return false;
  end;
end
$$;

-- pace_sync_runs: refresh once per statement in which a run got finished_at
-- (null -> not null). Statement-level, so "Expire Stale Runs" closing several
-- rows refreshes once.
create or replace function public.pace_refresh_derived_on_finish()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from old_rows o
    join new_rows n on n.id = o.id
    where o.finished_at is null and n.finished_at is not null
  ) then
    perform public.pace_refresh_derived_safe('sync_run');
  end if;
  return null;
end
$$;

create or replace function public.pace_refresh_derived_on_config()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.pace_refresh_derived_safe(tg_table_name);
  return null;
end
$$;

drop trigger if exists pace_sync_runs_refresh_derived on public.pace_sync_runs;
create trigger pace_sync_runs_refresh_derived
  after update on public.pace_sync_runs
  referencing old table as old_rows new table as new_rows
  for each statement
  execute function public.pace_refresh_derived_on_finish();

drop trigger if exists pace_status_map_refresh_derived on public.pace_status_map;
create trigger pace_status_map_refresh_derived
  after insert or update or delete or truncate on public.pace_status_map
  for each statement
  execute function public.pace_refresh_derived_on_config();

drop trigger if exists pace_business_holidays_refresh_derived on public.pace_business_holidays;
create trigger pace_business_holidays_refresh_derived
  after insert or update or delete or truncate on public.pace_business_holidays
  for each statement
  execute function public.pace_refresh_derived_on_config();


-- ----------------------------------------------------------------------------
-- Privileges: service role only (as 010)
-- ----------------------------------------------------------------------------
-- Materialized views have no RLS and the refresh runs as their owner, so the
-- grants are the only wall: keep anon and authenticated out.
do $$
declare
  v text;
  f text;
begin
  foreach v in array array[
    'pace_transitions', 'pace_status_intervals', 'pace_issue_milestones',
    'pace_time_to_done', 'pace_qa_events',
    'pace_transitions_source', 'pace_status_intervals_source', 'pace_issue_milestones_source',
    'pace_time_to_done_source', 'pace_qa_events_source',
    'pace_qa_credit_events', 'pace_prd_ready_events',
    'pace_derived_refreshes'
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

  revoke all on sequence public.pace_derived_refreshes_id_seq from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on sequence public.pace_derived_refreshes_id_seq from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on sequence public.pace_derived_refreshes_id_seq from authenticated;
  end if;

  foreach f in array array[
    'public.pace_refresh_derived(text)',
    'public.pace_refresh_derived_safe(text)',
    'public.pace_refresh_derived_on_finish()',
    'public.pace_refresh_derived_on_config()'
  ] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', f);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.pace_refresh_derived(text) to service_role;
  end if;
end
$$;
