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
--   raw:     jira_issues, jira_status_transitions, jira_field_changes
--   config:  people, owner_overrides, status_map, business_holidays
--   ops:     sync_runs
--   helpers: pace_is_business_day, pace_business_day_back,
--            pace_business_days, pace_window, pace_status_has_stage
--
-- Conventions:
--   * Every timestamp is stored as timestamptz (UTC). Business calendars and
--     windows are computed in America/New_York.
--   * Missing story points are NULL, never 0.
--   * RLS is enabled on every new table with no policies, so only the
--     service role can read or write them (same posture as 008).
--   * The calendar helpers are SECURITY DEFINER so they see
--     business_holidays even when called by a role that RLS blocks.
--
-- Safe to re-run: create ... if not exists, create or replace, and the
-- status_map seed uses on conflict do nothing.
--
-- Changelog key: (issue_key, history_id, field_id). n8n fetches changelogs
-- with a field filter (status, assignee, customfield_10028,
-- customfield_10034), so an item's position in histories[].items[] depends on
-- the filter and would shift if a field were added later. The key therefore
-- uses the Jira fieldId, not the item position.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- Raw: jira_issues (one row per issue, latest state; upsert on issue_key)
-- ----------------------------------------------------------------------------
create table if not exists public.jira_issues (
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
  deleted_at             timestamptz
);

comment on table  public.jira_issues is
  'Latest state of each Jira issue (PBSCR, APP). Written by n8n with the service role; upsert on issue_key.';
comment on column public.jira_issues.issue_id is
  'Jira numeric issue id. Not unique here: a moved issue gets a new key but keeps its id.';
comment on column public.jira_issues.parent_key is
  'fields.parent.key (the epic in team-managed projects).';
comment on column public.jira_issues.epic_key is
  'Epic link when this Jira site keeps it apart from parent (company-managed "Epic Link"). NULL when unused.';
comment on column public.jira_issues.developer_account_ids is
  'Jira customfield_10034 (Developer, multi-user). Empty array when unset. Code Review credit goes to each listed developer.';
comment on column public.jira_issues.story_points is
  'Jira customfield_10028 (Story Points). NULL means unestimated; never store 0 for a missing estimate.';
comment on column public.jira_issues.resolution_date is
  'fields.resolutiondate; NULL while unresolved.';
comment on column public.jira_issues.last_seen_at is
  'When a sync (incremental or full) last returned this issue from Jira.';
comment on column public.jira_issues.deleted_at is
  'Soft delete. Set by the nightly full sync for rows it did not see (deleted issues, or a moved issue''s old key); the sync should set it back to NULL if the key reappears. Every metric view MUST filter deleted_at is null.';

create index if not exists jira_issues_project_status_idx on public.jira_issues (project_key, status_id);
create index if not exists jira_issues_updated_at_idx     on public.jira_issues (updated_at);
create index if not exists jira_issues_issue_id_idx       on public.jira_issues (issue_id);
create index if not exists jira_issues_creator_idx        on public.jira_issues (creator_account_id);
create index if not exists jira_issues_parent_idx         on public.jira_issues (parent_key);
create index if not exists jira_issues_developers_idx     on public.jira_issues using gin (developer_account_ids);
-- Live issues only: metric views always filter deleted_at is null.
create index if not exists jira_issues_live_project_status_idx
  on public.jira_issues (project_key, status_id)
  where deleted_at is null;


-- ----------------------------------------------------------------------------
-- Raw: jira_status_transitions (one row per status item in the changelog)
-- ----------------------------------------------------------------------------
create table if not exists public.jira_status_transitions (
  issue_key            text not null references public.jira_issues (issue_key) on delete cascade,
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
  constraint jira_status_transitions_field_check check (field_id = 'status')
);

comment on table  public.jira_status_transitions is
  'Every status change from the Jira changelog. Key = (issue_key, changelog history id, field_id). Upsert the issue before its changelog (FK).';
comment on column public.jira_status_transitions.field_id is
  'Always ''status'' (Jira item fieldId). Part of the key so status rows use the same scheme as jira_field_changes.';

create index if not exists jira_status_transitions_to_idx
  on public.jira_status_transitions (to_status_id, changed_at);
create index if not exists jira_status_transitions_from_idx
  on public.jira_status_transitions (from_status_id, changed_at);
create index if not exists jira_status_transitions_issue_idx
  on public.jira_status_transitions (issue_key, changed_at);


-- ----------------------------------------------------------------------------
-- Raw: jira_field_changes (assignee, story points, developer history)
-- ----------------------------------------------------------------------------
create table if not exists public.jira_field_changes (
  issue_key            text not null references public.jira_issues (issue_key) on delete cascade,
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
  primary key (issue_key, history_id, field_id)
);

comment on table  public.jira_field_changes is
  'Non-status changelog items needed to rebuild "who owned it at the time": assignee, story points, developer. Same key scheme as jira_status_transitions.';
comment on column public.jira_field_changes.field is
  'Normalised field name: assignee | story_points | developer.';
comment on column public.jira_field_changes.field_id is
  'Jira fieldId, e.g. assignee, customfield_10028 (story points), customfield_10034 (developer). Part of the key.';

-- One Jira history can, rarely, hold two items with the same fieldId (Jira
-- sometimes splits a multi-value change such as the multi-user Developer
-- field into one item per value). The key keeps one row per (history, field):
-- on upsert the last item wins. n8n must collapse such items before the
-- insert (merge them, or keep the last), because a single
-- insert ... on conflict do update fails if two rows in the same statement
-- share a key. The full list of values is still on jira_issues.
comment on column public.jira_field_changes.from_value is
  'Changelog "from" (account id(s) for user fields). from_string is the display text.';

create index if not exists jira_field_changes_issue_field_idx
  on public.jira_field_changes (issue_key, field, changed_at);
create index if not exists jira_field_changes_field_idx
  on public.jira_field_changes (field, changed_at);


-- ----------------------------------------------------------------------------
-- Config: people (roster)
-- ----------------------------------------------------------------------------
create table if not exists public.people (
  id                 bigint generated always as identity primary key,
  jira_account_id    text,
  front_teammate_id  text,
  display_name       text not null,
  team               text,
  role               text,
  active_from        date,
  active_to          date,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint people_has_identity check (jira_account_id is not null or front_teammate_id is not null),
  constraint people_role_lowercase check (role is null or role = lower(role)),
  constraint people_active_range check (active_from is null or active_to is null or active_to > active_from)
);

comment on table  public.people is
  'Roster: decides who appears in reports, their display name, team and role. One row per stint; a team or role change is a new row with a new active_from. People not on the roster are grouped under "Other".';
comment on column public.people.team is 'Free text, e.g. PH, US.';
comment on column public.people.role is 'Lower case, e.g. qa, design, product, dev. Views filter on it (UX review credit = design).';
comment on column public.people.active_from is 'First day of the stint (inclusive, America/New_York). NULL = since always.';
comment on column public.people.active_to   is 'Day after the stint ends (exclusive). NULL = still active.';

create unique index if not exists people_jira_stint_uq
  on public.people (jira_account_id, coalesce(active_from, '-infinity'::date))
  where jira_account_id is not null;
create unique index if not exists people_front_stint_uq
  on public.people (front_teammate_id, coalesce(active_from, '-infinity'::date))
  where front_teammate_id is not null;


-- ----------------------------------------------------------------------------
-- Config: owner_overrides
-- ----------------------------------------------------------------------------
create table if not exists public.owner_overrides (
  issue_key         text primary key,
  owner_account_id  text not null,
  reason            text,
  set_by            text,
  set_at            timestamptz not null default now()
);

comment on table public.owner_overrides is
  'Owner = Jira creator unless a row here says otherwise. No FK to jira_issues so an override can be entered before the issue is ingested.';


-- ----------------------------------------------------------------------------
-- Config: status_map
-- ----------------------------------------------------------------------------
-- A status can play more than one role (Done is both a QA pass target and a
-- final status), so a status may have several rows, one per stage.
-- Matching rule (see pace_status_has_stage): a row with status_id matches on
-- the Jira status id; a row with status_id NULL matches on the status name,
-- case-insensitively and trimmed.
create table if not exists public.status_map (
  id           bigint generated always as identity primary key,
  project_key  text not null,
  status_id    text,
  status_name  text not null,
  stage        text not null,
  notes        text,
  created_at   timestamptz not null default now(),
  constraint status_map_stage_check check (stage in (
    'qa', 'qa_pass', 'qa_pass_candidate', 'dev', 'code_review', 'ux_review',
    'elaboration', 'ready_candidate', 'backlog', 'done'
  ))
);

comment on table public.status_map is
  'Maps Jira statuses per project to metric stages. PBSCR = "Playbook SaaS - Scrum", APP = "PlayBook App". status_id NULL = match on name, case-insensitively.';
comment on column public.status_map.stage is
  'qa | qa_pass | qa_pass_candidate (undecided pass status, plan §8 q6) | dev | code_review | ux_review | elaboration | ready_candidate | backlog | done';

create unique index if not exists status_map_name_stage_uq
  on public.status_map (project_key, lower(btrim(status_name)), stage);
create unique index if not exists status_map_id_stage_uq
  on public.status_map (project_key, status_id, stage)
  where status_id is not null;

-- Seed by name only; status ids get filled in once ingestion shows them.
insert into public.status_map (project_key, status_name, stage, notes)
select p.project_key, s.status_name, s.stage, s.notes
from (values ('PBSCR'), ('APP')) as p(project_key)
cross join (values
  ('Quality Assurance', 'qa',                null),
  ('Push Staging',      'qa_pass',           null),
  ('Done',              'qa_pass',           null),
  ('Done',              'done',              null),
  ('Push Production',   'qa_pass_candidate', 'Pass status still open, plan §8 q6'),
  ('Staging Test',      'qa_pass_candidate', 'Pass status still open, plan §8 q6'),
  ('In Progress',       'dev',               null),
  ('Code Review',       'code_review',       null),
  ('Design/UX Review',  'ux_review',         null),
  ('Elaboration',       'elaboration',       null),
  ('Waiting for Epic',  'backlog',           null)
) as s(status_name, stage, notes)
on conflict do nothing;

insert into public.status_map (project_key, status_name, stage, notes) values
  ('PBSCR', 'Open',             'ready_candidate',   'PBSCR ready state: Elaboration -> Open, plan §6 P'),
  ('APP',   'To Do',            'ready_candidate',   'APP ready state: Elaboration -> To Do, plan §6 P'),
  ('APP',   'APP Code Review',  'code_review',       null),
  ('APP',   'Push App Staging', 'qa_pass_candidate', 'Pass status still open, plan §8 q6')
on conflict do nothing;


-- ----------------------------------------------------------------------------
-- Config: business_holidays
-- ----------------------------------------------------------------------------
create table if not exists public.business_holidays (
  day   date primary key,
  name  text not null
);

comment on table public.business_holidays is
  'Weekdays that are not business days (America/New_York). Intentionally empty until the team agrees on a holiday calendar; add rows by hand. Weekends are excluded by pace_is_business_day itself.';


-- ----------------------------------------------------------------------------
-- Ops: sync_runs
-- ----------------------------------------------------------------------------
create table if not exists public.sync_runs (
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
  constraint sync_runs_mode_check check (mode in ('incremental', 'full', 'backfill')),
  constraint sync_runs_status_check check (status in ('running', 'success', 'partial', 'error'))
);

comment on table  public.sync_runs is
  'One row per ingestion run. status running with an old started_at = crashed.';
comment on column public.sync_runs.status is
  'running | success | partial (some issues failed, see failed_keys) | error (error holds the message).';
comment on column public.sync_runs.failed_keys is
  'Issue keys that could not be fetched or written in this run (status partial).';
comment on column public.sync_runs.jql is 'The JQL the run used, for replaying it.';
comment on column public.sync_runs.source is 'e.g. jira, front.';
comment on column public.sync_runs.watermark is
  'Highest Jira "updated" (or Front event time) fully ingested by this run. The next incremental run starts from the last successful watermark.';

create index if not exists sync_runs_source_started_idx on public.sync_runs (source, started_at desc);


-- ----------------------------------------------------------------------------
-- RLS: service role only (no policies)
-- ----------------------------------------------------------------------------
alter table public.jira_issues             enable row level security;
alter table public.jira_status_transitions enable row level security;
alter table public.jira_field_changes      enable row level security;
alter table public.people                  enable row level security;
alter table public.owner_overrides         enable row level security;
alter table public.status_map              enable row level security;
alter table public.business_holidays       enable row level security;
alter table public.sync_runs               enable row level security;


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
    from public.status_map m
    where m.project_key = p_project_key
      and m.stage = p_stage
      and (
        (m.status_id is not null and m.status_id = p_status_id)
        or (m.status_id is null and lower(btrim(m.status_name)) = lower(btrim(p_status_name)))
      )
  )
$$;


-- ----------------------------------------------------------------------------
-- Business calendar (America/New_York)
-- ----------------------------------------------------------------------------
-- A business day is Monday to Friday and not in business_holidays.

create or replace function public.pace_is_business_day(p_day date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select extract(isodow from p_day) < 6
     and not exists (select 1 from public.business_holidays h where h.day = p_day)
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
      raise exception 'pace_business_day_back: no business day found near % (check business_holidays)', p_day;
    end if;
  end loop;
end
$$;

-- pace_business_days(p_start, p_end): elapsed business days between two
-- instants, as a fraction, in America/New_York.
--   * Each business day counts as 1.0 in total, prorated by the share of
--     that local day covered by [p_start, p_end). A day's length is its real
--     local length, so the 23 h and 25 h DST days still count as 1.0.
--   * Weekends and business_holidays contribute 0.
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
  tz          constant text := 'America/New_York';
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
-- All boundaries are local midnights in America/New_York, returned as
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
  tz       constant text := 'America/New_York';
  k        text := lower(btrim(p_kind));
  d        date;
  monday   date;
  s        date;
  e        date;
  clip     boolean := false;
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
      s := d;                                        e := d + 1;  clip := true;
    when 'day' then
      s := public.pace_business_day_back(d - 1, 1);  e := d;
    when 'prior_day' then
      s := public.pace_business_day_back(d - 1, 2);  e := public.pace_business_day_back(d - 1, 1);
    when 'w7' then
      s := public.pace_business_day_back(d, 7);      e := d + 1;  clip := true;
    when 'prior_w7' then
      s := public.pace_business_day_back(d, 14);     e := public.pace_business_day_back(d, 7);
    when 'w28' then
      s := public.pace_business_day_back(d, 28);     e := d + 1;  clip := true;
    when 'prior_w28' then
      s := public.pace_business_day_back(d, 56);     e := public.pace_business_day_back(d, 28);
    when 'full_week' then
      s := monday;                                   e := monday + 7;  clip := true;
    when 'mid_week' then
      s := monday;                                   e := monday + 3;  clip := true;
    else
      raise exception 'pace_window: unknown kind %', p_kind
        using hint = 'today, day, prior_day, w7, prior_w7, w28, prior_w28, full_week, prior_full_week, mid_week, prior_mid_week';
  end case;

  window_start := s::timestamp at time zone tz;
  window_end   := e::timestamp at time zone tz;
  if clip and window_end > p_as_of then
    window_end := p_as_of;
  end if;
  return next;
end
$$;
