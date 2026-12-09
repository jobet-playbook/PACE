-- ============================================================================
-- 009: Raw Jira schema, config tables, ops log and window helpers
-- ============================================================================
-- Phase 1 of docs/REARCHITECTURE_PLAN.md (Jira ticket AI-1289).
--
-- n8n ingests Jira into the raw tables below with the service-role key. Every
-- metric becomes a SQL view or function over these facts (Phase 3); the PACE
-- app and the n8n emails both read those views. This migration creates only
-- tables and helper functions, no metric views.
--
--   raw:     pace_jira_issues, pace_jira_status_transitions, pace_jira_field_changes
--   config:  pace_people, pace_owner_overrides, pace_status_map, pace_business_holidays
--   ops:     pace_sync_runs
--   helpers: pace_tz, pace_is_business_day, pace_business_day_back,
--            pace_business_days, pace_window, pace_status_has_stage
--
-- Conventions:
--   * Every timestamp is stored as timestamptz (UTC). Business calendars and
--     windows are computed in pace_tz() (America/New_York).
--   * Missing story points are NULL, never 0.
--   * RLS is enabled on every new table with no policies, and anon and
--     authenticated have no table grants, so only the service role can read
--     or write them (same posture as 008).
--   * The pace_* functions are executable by service_role only.
--   * The calendar helpers are SECURITY DEFINER so they see
--     pace_business_holidays even when called by a role that RLS blocks.
--
-- Safe to re-run: create ... if not exists, create or replace, and the
-- pace_status_map seed runs only while the table is empty, so a re-run does
-- not bring back rows an admin deleted. A re-run does not upgrade tables an
-- earlier draft of 009 created: columns and constraints are declared only in
-- create table. No draft of 009 was applied to any shared database.
--
-- Changelog key: (issue_key, history_id, field_id). n8n fetches changelogs
-- with a field filter (status, assignee, customfield_10028,
-- customfield_10034), so an item's position in histories[].items[] depends on
-- the filter and would shift if a field were added later. The key therefore
-- uses the Jira fieldId, not the item position.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- Raw: pace_jira_issues (one row per issue, latest state; upsert on issue_key)
-- ----------------------------------------------------------------------------
create table if not exists public.pace_jira_issues (
  issue_key              text primary key,
  issue_id               text not null,
  project_key            text not null,
  issue_type             text,
  issue_type_id          text,
  status                 text,
  status_id              text,
  status_category        text,
  priority               text,
  summary                text,
  parent_key             text,
  parent_issue_type      text,
  parent_summary         text,
  epic_key               text,
  creator_account_id     text,
  reporter_account_id    text,
  assignee_account_id    text,
  developer_account_ids  text[] not null default '{}',
  story_points           numeric,
  created_at             timestamptz not null,
  updated_at             timestamptz not null,
  resolution_date        timestamptz,
  ingested_at            timestamptz not null default now(),
  last_seen_at           timestamptz,
  deleted_at             timestamptz,
  constraint pace_jira_issues_story_points_check check (story_points is null or story_points >= 0)
);

comment on table  public.pace_jira_issues is
  'Latest state of each Jira issue (PBSCR, APP). Written by n8n with the service role; upsert on issue_key.';
comment on column public.pace_jira_issues.issue_id is
  'Jira numeric issue id. Not unique here: a moved issue gets a new key but keeps its id.';
comment on column public.pace_jira_issues.parent_key is
  'fields.parent.key (the epic in team-managed projects).';
comment on column public.pace_jira_issues.parent_issue_type is
  'fields.parent.fields.issuetype.name, e.g. Epic or Story. Lets views tell an epic parent from a story parent without ingesting the parent.';
comment on column public.pace_jira_issues.parent_summary is
  'fields.parent.fields.summary.';
comment on column public.pace_jira_issues.epic_key is
  'Epic link when this Jira site keeps it apart from parent (company-managed "Epic Link"). NULL when unused.';
comment on column public.pace_jira_issues.developer_account_ids is
  'Jira customfield_10034 (Developer, multi-user). Empty array when unset. Code Review credit goes to each listed developer.';
comment on column public.pace_jira_issues.story_points is
  'Jira customfield_10028 (Story Points). NULL means unestimated; never store 0 for a missing estimate.';
comment on column public.pace_jira_issues.resolution_date is
  'fields.resolutiondate; NULL while unresolved.';
comment on column public.pace_jira_issues.last_seen_at is
  'When a sync (incremental or full) last returned this issue from Jira.';
comment on column public.pace_jira_issues.deleted_at is
  'Soft delete. Set by the nightly full sync for rows it did not see (deleted issues, or a moved issue''s old key); the sync should set it back to NULL if the key reappears. Every metric view MUST filter deleted_at is null.';

create index if not exists pace_jira_issues_project_status_idx on public.pace_jira_issues (project_key, status_id);
create index if not exists pace_jira_issues_updated_at_idx     on public.pace_jira_issues (updated_at);
create index if not exists pace_jira_issues_issue_id_idx       on public.pace_jira_issues (issue_id);
create index if not exists pace_jira_issues_creator_idx        on public.pace_jira_issues (creator_account_id);
create index if not exists pace_jira_issues_parent_idx         on public.pace_jira_issues (parent_key);
create index if not exists pace_jira_issues_developers_idx     on public.pace_jira_issues using gin (developer_account_ids);
-- Live issues only: metric views always filter deleted_at is null.
create index if not exists pace_jira_issues_live_project_status_idx
  on public.pace_jira_issues (project_key, status_id)
  where deleted_at is null;


-- ----------------------------------------------------------------------------
-- Raw: pace_jira_status_transitions (one row per status item in the changelog)
-- ----------------------------------------------------------------------------
create table if not exists public.pace_jira_status_transitions (
  issue_key            text not null references public.pace_jira_issues (issue_key) on delete cascade,
  history_id           text not null,
  field_id             text not null default 'status',
  changed_at           timestamptz not null,
  author_account_id    text,
  author_display_name  text,
  from_status          text,
  from_status_id       text,
  to_status            text,
  to_status_id         text,
  ingested_at          timestamptz not null default now(),
  primary key (issue_key, history_id, field_id),
  constraint pace_jira_status_transitions_field_check check (field_id = 'status')
);

comment on table  public.pace_jira_status_transitions is
  'Every status change from the Jira changelog. Key = (issue_key, changelog history id, field_id). Upsert the issue before its changelog (FK).';
comment on column public.pace_jira_status_transitions.field_id is
  'Always ''status'' (Jira item fieldId). Part of the key so status rows use the same scheme as pace_jira_field_changes.';

create index if not exists pace_jira_status_transitions_to_idx
  on public.pace_jira_status_transitions (to_status_id, changed_at);
create index if not exists pace_jira_status_transitions_from_idx
  on public.pace_jira_status_transitions (from_status_id, changed_at);
create index if not exists pace_jira_status_transitions_issue_idx
  on public.pace_jira_status_transitions (issue_key, changed_at);


-- ----------------------------------------------------------------------------
-- Raw: pace_jira_field_changes (assignee, story points, developer history)
-- ----------------------------------------------------------------------------
create table if not exists public.pace_jira_field_changes (
  issue_key            text not null references public.pace_jira_issues (issue_key) on delete cascade,
  history_id           text not null,
  field                text not null,
  field_id             text not null,
  changed_at           timestamptz not null,
  author_account_id    text,
  author_display_name  text,
  from_value           text,
  from_string          text,
  to_value             text,
  to_string            text,
  ingested_at          timestamptz not null default now(),
  primary key (issue_key, history_id, field_id),
  constraint pace_jira_field_changes_field_check check (field in ('assignee', 'story_points', 'developer')),
  constraint pace_jira_field_changes_field_id_check check (
    (field = 'assignee'     and field_id = 'assignee')
    or (field = 'story_points' and field_id = 'customfield_10028')
    or (field = 'developer'    and field_id = 'customfield_10034')
  )
);

comment on table  public.pace_jira_field_changes is
  'Non-status changelog items needed to rebuild "who owned it at the time": assignee, story points, developer. Same key scheme as pace_jira_status_transitions. One row per (history, field): the ingester merges several items of one field in one history (multi-value Developer changes) into one row with comma-joined from/to values, never last-wins.';
comment on column public.pace_jira_field_changes.field is
  'Normalised field name: assignee | story_points | developer.';
comment on column public.pace_jira_field_changes.field_id is
  'Jira fieldId, e.g. assignee, customfield_10028 (story points), customfield_10034 (developer). Part of the key.';

-- Multi-value fields: one Jira history can hold several items with the same
-- fieldId (Jira may split a change to the multi-user Developer field into one
-- item per value). The key keeps one row per (history, field), so the
-- ingester MUST merge those items into a single row before the insert:
-- from_value, from_string, to_value and to_string each become the
-- comma-joined values of all the items, in item order. Do not keep only the
-- last item (that loses developers), and do not send them as separate rows
-- (a single insert ... on conflict do update fails when two rows in one
-- statement share a key).
comment on column public.pace_jira_field_changes.from_value is
  'Changelog "from" (account id(s) for user fields; comma-joined for a merged multi-value change). from_string is the display text.';

create index if not exists pace_jira_field_changes_issue_field_idx
  on public.pace_jira_field_changes (issue_key, field, changed_at);
create index if not exists pace_jira_field_changes_field_idx
  on public.pace_jira_field_changes (field, changed_at);


-- ----------------------------------------------------------------------------
-- Config: pace_people (roster)
-- ----------------------------------------------------------------------------
-- btree_gist lets the exclusion constraints below compare text ids with =.
-- On Supabase it goes in the extensions schema; plain Postgres uses the
-- default. The operator classes are found without a search_path either way.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'extensions') then
    create extension if not exists btree_gist with schema extensions;
  else
    create extension if not exists btree_gist;
  end if;
end
$$;

create table if not exists public.pace_people (
  id                 bigint generated always as identity primary key,
  jira_account_id    text,
  front_teammate_id  text,
  display_name       text not null,
  team               text,
  role               text,
  active_from        date,
  active_to          date,
  created_at         timestamptz not null default now(),
  constraint pace_people_has_identity check (jira_account_id is not null or front_teammate_id is not null),
  constraint pace_people_role_lowercase check (role is null or role = lower(role)),
  constraint pace_people_active_range check (active_from is null or active_to is null or active_to > active_from),
  -- One person cannot have two stints that overlap in time. Stints are
  -- half-open [active_from, active_to), so a stint may start on the day the
  -- previous one ends.
  constraint pace_people_jira_no_overlap exclude using gist (
    jira_account_id with =,
    daterange(active_from, active_to, '[)') with &&
  ) where (jira_account_id is not null),
  constraint pace_people_front_no_overlap exclude using gist (
    front_teammate_id with =,
    daterange(active_from, active_to, '[)') with &&
  ) where (front_teammate_id is not null)
);

comment on table  public.pace_people is
  'Roster: decides who appears in reports, their display name, team and role. One row per stint; a team or role change is a new row with a new active_from. People not on the roster are grouped under "Other".';
comment on column public.pace_people.team is 'Free text, e.g. PH, US.';
comment on column public.pace_people.role is 'Lower case, e.g. qa, design, product, dev. Views filter on it (UX review credit = design).';
comment on column public.pace_people.active_from is 'First day of the stint (inclusive, America/New_York). NULL = since always.';
comment on column public.pace_people.active_to   is 'Day after the stint ends (exclusive). NULL = still active.';



-- ----------------------------------------------------------------------------
-- Config: pace_owner_overrides
-- ----------------------------------------------------------------------------
create table if not exists public.pace_owner_overrides (
  issue_key         text primary key,
  owner_account_id  text not null,
  reason            text,
  set_by            text,
  set_at            timestamptz not null default now()
);

comment on table public.pace_owner_overrides is
  'Owner = Jira creator unless a row here says otherwise. No FK to pace_jira_issues so an override can be entered before the issue is ingested.';


-- ----------------------------------------------------------------------------
-- Config: pace_status_map
-- ----------------------------------------------------------------------------
-- A status can play more than one role (Done is both a QA pass target and a
-- final status), so a status may have several rows, one per stage.
-- Matching rule (see pace_status_has_stage): a row with status_id matches on
-- the Jira status id; a row with status_id NULL matches on the status name,
-- case-insensitively and trimmed.
create table if not exists public.pace_status_map (
  id           bigint generated always as identity primary key,
  project_key  text not null,
  status_id    text,
  status_name  text not null,
  stage        text not null,
  notes        text,
  created_at   timestamptz not null default now(),
  constraint pace_status_map_stage_check check (stage in (
    'qa', 'qa_pass', 'qa_pass_candidate', 'dev', 'code_review', 'ux_review',
    'elaboration', 'ready_candidate', 'backlog', 'done'
  ))
);

comment on table public.pace_status_map is
  'Maps Jira statuses per project to metric stages. PBSCR = "Playbook SaaS - Scrum", APP = "PlayBook App". status_id NULL = match on name, case-insensitively.';
comment on column public.pace_status_map.stage is
  'qa | qa_pass | qa_pass_candidate (undecided pass status, plan §8 q6) | dev | code_review | ux_review | elaboration | ready_candidate | backlog | done';

create unique index if not exists pace_status_map_name_stage_uq
  on public.pace_status_map (project_key, lower(btrim(status_name)), stage);
create unique index if not exists pace_status_map_id_stage_uq
  on public.pace_status_map (project_key, status_id, stage)
  where status_id is not null;

-- Seed by name only; status ids get filled in once ingestion shows them.
-- One-time: seeds only while the table is empty, so re-running the migration
-- does not bring back rows an admin deleted.
insert into public.pace_status_map (project_key, status_name, stage, notes)
select s.project_key, s.status_name, s.stage,
       case s.stage
         when 'qa_pass_candidate' then 'Pass status still open, plan §8 q6'
         when 'ready_candidate'   then 'Ready state, plan §6 P: PBSCR Elaboration -> Open; APP -> In Progress, or Elaboration -> To Do'
       end
from (
  select p.project_key, c.status_name, c.stage
  from (values ('PBSCR'), ('APP')) as p(project_key)
  cross join (values
    ('Quality Assurance', 'qa'),
    ('Push Staging',      'qa_pass'),
    ('Done',              'qa_pass'),
    ('Done',              'done'),
    ('Push Production',   'qa_pass_candidate'),
    ('Staging Test',      'qa_pass_candidate'),
    ('In Progress',       'dev'),
    ('Code Review',       'code_review'),
    ('Design/UX Review',  'ux_review'),
    ('Elaboration',       'elaboration'),
    ('Waiting for Epic',  'backlog')
  ) as c(status_name, stage)
  union all
  select * from (values
    ('PBSCR', 'Open',             'ready_candidate'),
    ('APP',   'To Do',            'ready_candidate'),
    ('APP',   'In Progress',      'ready_candidate'),
    ('APP',   'APP Code Review',  'code_review'),
    ('APP',   'Push App Staging', 'qa_pass_candidate')
  ) as x(project_key, status_name, stage)
) s
where not exists (select 1 from public.pace_status_map);


-- ----------------------------------------------------------------------------
-- Config: pace_business_holidays
-- ----------------------------------------------------------------------------
create table if not exists public.pace_business_holidays (
  day   date primary key,
  name  text not null
);

comment on table public.pace_business_holidays is
  'Weekdays that are not business days (America/New_York). Intentionally empty until the team agrees on a holiday calendar; add rows by hand. Weekends are excluded by pace_is_business_day itself.';


-- ----------------------------------------------------------------------------
-- Ops: pace_sync_runs
-- ----------------------------------------------------------------------------
create table if not exists public.pace_sync_runs (
  id                      bigint generated always as identity primary key,
  source                  text not null,
  mode                    text not null,
  started_at              timestamptz not null default now(),
  finished_at             timestamptz,
  watermark               timestamptz,
  issues_upserted         integer not null default 0,
  transitions_upserted    integer not null default 0,
  field_changes_upserted  integer not null default 0,
  error                   text,
  status                  text not null default 'running',
  jira_api_calls          integer,
  failed_keys             text[],
  n8n_execution_id        text,
  jql                     text,
  constraint pace_sync_runs_mode_check check (mode in ('incremental', 'full', 'backfill')),
  constraint pace_sync_runs_status_check check (status in ('running', 'success', 'partial', 'error'))
);

comment on table  public.pace_sync_runs is
  'One row per ingestion run. status running with an old started_at = crashed.';
comment on column public.pace_sync_runs.status is
  'running | success | partial (some issues failed, see failed_keys) | error (error holds the message).';
comment on column public.pace_sync_runs.failed_keys is
  'Issue keys that could not be fetched or written in this run (status partial).';
comment on column public.pace_sync_runs.jql is 'The JQL the run used, for replaying it.';
comment on column public.pace_sync_runs.source is 'e.g. jira, front.';
comment on column public.pace_sync_runs.watermark is
  'Highest Jira "updated" (or Front event time) fully ingested by this run. The next incremental run starts from the last successful watermark.';

create index if not exists pace_sync_runs_source_started_idx on public.pace_sync_runs (source, started_at desc);


-- ----------------------------------------------------------------------------
-- RLS: service role only (no policies)
-- ----------------------------------------------------------------------------
alter table public.pace_jira_issues             enable row level security;
alter table public.pace_jira_status_transitions enable row level security;
alter table public.pace_jira_field_changes      enable row level security;
alter table public.pace_people                  enable row level security;
alter table public.pace_owner_overrides         enable row level security;
alter table public.pace_status_map              enable row level security;
alter table public.pace_business_holidays       enable row level security;
alter table public.pace_sync_runs               enable row level security;


-- ----------------------------------------------------------------------------
-- Helper: pace_status_has_stage(project_key, status_id, status_name, stage)
-- ----------------------------------------------------------------------------
-- True when the status maps to the stage for that project. Rows with a
-- status_id match on id; rows without one match on the trimmed, lower-cased
-- name. Use it on both sides of a transition, e.g.
--   pace_status_has_stage(i.project_key, t.from_status_id, t.from_status, 'qa')
--   and pace_status_has_stage(i.project_key, t.to_status_id, t.to_status, 'qa_pass')
create or replace function public.pace_status_has_stage(
  p_project_key  text,
  p_status_id    text,
  p_status_name  text,
  p_stage        text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.pace_status_map m
    where m.project_key = p_project_key
      and m.stage = p_stage
      and (
        (m.status_id is not null and m.status_id = p_status_id)
        or (m.status_id is null and lower(btrim(m.status_name)) = lower(btrim(p_status_name)))
      )
  )
$$;


-- ----------------------------------------------------------------------------
-- Business calendar (pace_tz() = America/New_York)
-- ----------------------------------------------------------------------------
-- A business day is Monday to Friday and not in pace_business_holidays.

-- The one place the reporting timezone is defined. Every calendar and window
-- helper reads it from here.
create or replace function public.pace_tz()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'America/New_York'::text
$$;

create or replace function public.pace_is_business_day(p_day date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select extract(isodow from p_day) < 6
     and not exists (select 1 from public.pace_business_holidays h where h.day = p_day)
$$;

-- The p_n-th business day on or before p_day (p_n >= 1).
-- pace_business_day_back(<a Monday>, 1) = that Monday;
-- pace_business_day_back(<a Saturday>, 1) = the Friday before.
create or replace function public.pace_business_day_back(p_day date, p_n integer)
returns date
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  d      date    := p_day;
  found  integer := 0;
  steps  integer := 0;
begin
  if p_day is null or p_n is null then
    return null;
  end if;
  if p_n < 1 then
    raise exception 'pace_business_day_back: n must be >= 1, got %', p_n;
  end if;
  loop
    if public.pace_is_business_day(d) then
      found := found + 1;
      if found = p_n then
        return d;
      end if;
    end if;
    d := d - 1;
    steps := steps + 1;
    if steps > p_n * 7 + 366 then
      raise exception 'pace_business_day_back: no business day found near % (check pace_business_holidays)', p_day;
    end if;
  end loop;
end
$$;

-- pace_business_days(p_start, p_end): elapsed business days between two
-- instants, as a fraction, in pace_tz().
--   * Each business day counts as 1.0 in total, prorated by the share of
--     that local day covered by [p_start, p_end). A day's length is its real
--     local length, so the 23 h and 25 h DST days still count as 1.0.
--   * Weekends and pace_business_holidays contribute 0.
--   * Mon 09:00 -> Mon 15:00 = 0.25; Fri 12:00 -> Mon 12:00 = 1.0;
--     Mon 00:00 -> next Mon 00:00 = 5.0.
--   * p_end < p_start gives the negative; either NULL gives NULL.
--   * Rounded to 6 decimal places.
create or replace function public.pace_business_days(p_start timestamptz, p_end timestamptz)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tz          constant text := public.pace_tz();
  first_day   date;
  last_day    date;
  result      numeric;
begin
  if p_start is null or p_end is null then
    return null;
  end if;
  if p_end < p_start then
    return -public.pace_business_days(p_end, p_start);
  end if;

  first_day := (p_start at time zone tz)::date;
  last_day  := (p_end   at time zone tz)::date;

  select coalesce(sum(
           extract(epoch from (least(p_end, b.day_end) - greatest(p_start, b.day_start)))
           / extract(epoch from (b.day_end - b.day_start))
         ), 0)
    into result
    from (
      select first_day + i                                  as day,
             ((first_day + i)::timestamp)     at time zone tz as day_start,
             ((first_day + i + 1)::timestamp) at time zone tz as day_end
      from generate_series(0, last_day - first_day) as g(i)
    ) b
   where public.pace_is_business_day(b.day)
     and least(p_end, b.day_end) > greatest(p_start, b.day_start);

  return round(result, 6);
end
$$;


-- ----------------------------------------------------------------------------
-- pace_window(kind, as_of): one reporting window, half-open [start, end)
-- ----------------------------------------------------------------------------
-- All boundaries are local midnights in pace_tz(), returned as
-- timestamptz. D = the local date of as_of; "bd" = business day.
--
--   kind             window_start                  window_end
--   ---------------  ----------------------------  ------------------------------
--   today            D 00:00                       as_of
--   day              00:00 of the last bd before D D 00:00
--   prior_day        00:00 of the 2nd bd before D  start of 'day'
--   w7               00:00 of the 7th bd back,     as_of
--                    counting D if it is a bd
--   prior_w7         00:00 of the 14th bd back     start of 'w7'
--   w28              00:00 of the 28th bd back     as_of
--   prior_w28        00:00 of the 56th bd back     start of 'w28'
--   full_week        Monday 00:00 of D's week      least(next Monday 00:00, as_of)
--   prior_full_week  full_week at as_of - 7 days (local wall clock)
--   mid_week         Monday 00:00 of D's week      least(Thursday 00:00, as_of)
--   prior_mid_week   mid_week at as_of - 7 days (local wall clock)
--
-- Notes:
--   * Rolling windows (day, w7, w28) are contiguous with their prior window:
--     weekend and holiday activity between two business days falls in the
--     later window, so nothing is dropped. On a Monday, 'day' covers
--     Fri 00:00 -> Mon 00:00.
--   * Windows that end at as_of include the current day so far, so a report
--     re-run later in the day can grow. Backtests (as_of in the past) see
--     only events before as_of.
--   * prior_full_week / prior_mid_week compare like with like: the same
--     point in the previous week (plan §6 "as_of - 7 days").
--   * Weeks start Monday (ISO). The Wed 13:00 Product email therefore covers
--     Mon 00:00 -> Wed 13:00 with 'mid_week', and the Fri 17:00 email covers
--     Mon 00:00 -> Fri 17:00 with 'full_week'.
--   * Unknown kinds raise an error.
create or replace function public.pace_window(p_kind text, p_as_of timestamptz default now())
returns table (window_start timestamptz, window_end timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tz       constant text := public.pace_tz();
  k        text := lower(btrim(p_kind));
  d        date;
  monday   date;
  s        date;
  e        date;
  end_at_as_of boolean := false;  -- cap window_end at p_as_of (windows that include today so far)
  prior_as_of timestamptz;
begin
  if p_as_of is null then
    raise exception 'pace_window: as_of is null';
  end if;

  if k in ('prior_full_week', 'prior_mid_week') then
    prior_as_of := ((p_as_of at time zone tz) - interval '7 days') at time zone tz;
    return query select w.window_start, w.window_end
                 from public.pace_window(substr(k, 7), prior_as_of) w;
    return;
  end if;

  d      := (p_as_of at time zone tz)::date;
  monday := d - (extract(isodow from d)::integer - 1);

  case k
    when 'today' then
      s := d;                                        e := d + 1;  end_at_as_of := true;
    when 'day' then
      s := public.pace_business_day_back(d - 1, 1);  e := d;
    when 'prior_day' then
      s := public.pace_business_day_back(d - 1, 2);  e := public.pace_business_day_back(d - 1, 1);
    when 'w7' then
      s := public.pace_business_day_back(d, 7);      e := d + 1;  end_at_as_of := true;
    when 'prior_w7' then
      s := public.pace_business_day_back(d, 14);     e := public.pace_business_day_back(d, 7);
    when 'w28' then
      s := public.pace_business_day_back(d, 28);     e := d + 1;  end_at_as_of := true;
    when 'prior_w28' then
      s := public.pace_business_day_back(d, 56);     e := public.pace_business_day_back(d, 28);
    when 'full_week' then
      s := monday;                                   e := monday + 7;  end_at_as_of := true;
    when 'mid_week' then
      s := monday;                                   e := monday + 3;  end_at_as_of := true;
    else
      raise exception 'pace_window: unknown kind %', p_kind
        using hint = 'today, day, prior_day, w7, prior_w7, w28, prior_w28, full_week, prior_full_week, mid_week, prior_mid_week';
  end case;

  window_start := s::timestamp at time zone tz;
  window_end   := e::timestamp at time zone tz;
  if end_at_as_of and window_end > p_as_of then
    window_end := p_as_of;
  end if;
  return next;
end
$$;


-- ----------------------------------------------------------------------------
-- Privileges: service role only
-- ----------------------------------------------------------------------------
-- RLS with no policies already hides every row, but Supabase's default
-- privileges still grant anon and authenticated table access and EXECUTE on
-- new functions. Revoke both, so the SECURITY DEFINER helpers cannot be used
-- to read pace_status_map or pace_business_holidays through the public API.
-- Role checks keep this runnable on plain Postgres, where the Supabase roles
-- may not exist.
revoke all on function
  public.pace_tz(),
  public.pace_status_has_stage(text, text, text, text),
  public.pace_is_business_day(date),
  public.pace_business_day_back(date, integer),
  public.pace_business_days(timestamptz, timestamptz),
  public.pace_window(text, timestamptz)
from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format($f$
        revoke all on function
          public.pace_tz(),
          public.pace_status_has_stage(text, text, text, text),
          public.pace_is_business_day(date),
          public.pace_business_day_back(date, integer),
          public.pace_business_days(timestamptz, timestamptz),
          public.pace_window(text, timestamptz)
        from %I$f$, r);
      execute format($f$
        revoke all on table
          public.pace_jira_issues,
          public.pace_jira_status_transitions,
          public.pace_jira_field_changes,
          public.pace_people,
          public.pace_owner_overrides,
          public.pace_status_map,
          public.pace_business_holidays,
          public.pace_sync_runs
        from %I$f$, r);
      -- Identity sequences get the same default grants as tables.
      execute format($f$
        revoke all on sequence
          public.pace_people_id_seq,
          public.pace_status_map_id_seq,
          public.pace_sync_runs_id_seq
        from %I$f$, r);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function
      public.pace_tz(),
      public.pace_status_has_stage(text, text, text, text),
      public.pace_is_business_day(date),
      public.pace_business_day_back(date, integer),
      public.pace_business_days(timestamptz, timestamptz),
      public.pace_window(text, timestamptz)
    to service_role;
  end if;
end
$$;
