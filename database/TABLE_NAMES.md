# Database Table Names - With `pace_` Prefix

## ✅ All Tables Now Have `pace_` Prefix

All 10 tables in the normalized schema now use the `pace_` prefix for easy identification and to avoid conflicts with existing Supabase tables.

### Complete Table List

| # | Table Name | Purpose |
|---|------------|---------|
| 1 | `pace_qa_team_members` | QA team member information |
| 2 | `pace_qa_daily_reports` | Daily report metadata |
| 3 | `pace_qa_daily_member_stats` | Daily performance per member |
| 4 | `pace_qa_tickets` | Ticket master data |
| 5 | `pace_qa_ticket_completions` | Historical ticket completions |
| 6 | `pace_qa_wip_tickets` | Current WIP snapshots |
| 7 | `pace_qa_rollback_windows` | Time window aggregations |
| 8 | `pace_qa_30day_summary` | 30-day aggregated metrics |
| 9 | `pace_qa_member_30day_throughput` | Per-member 30-day stats |
| 10 | `pace_qa_insights` | AI-generated insights |

### Raw Jira, config and ops tables (migration `009_raw_jira_schema.sql`, AI-1289)

Service role only: RLS on with no policies, no grants to `anon` or `authenticated`.

| # | Table Name | Purpose |
|---|------------|---------|
| 1 | `pace_jira_issues` | Latest state of each Jira issue (PBSCR, APP), upsert on `issue_key` |
| 2 | `pace_jira_status_transitions` | Every status change from the Jira changelog |
| 3 | `pace_jira_field_changes` | Assignee, story points and developer changes from the changelog |
| 4 | `pace_people` | Roster, one row per stint (no overlapping stints per person) |
| 5 | `pace_owner_overrides` | Ticket owner when it is not the Jira creator |
| 6 | `pace_status_map` | Jira status to metric stage, per project |
| 7 | `pace_business_holidays` | Weekdays that are not business days |
| 8 | `pace_sync_runs` | One row per ingestion run, with its watermark |

Helper functions (service role only): `pace_tz()`, `pace_status_has_stage(...)`, `pace_is_business_day(date)`, `pace_business_day_back(date, n)`, `pace_business_days(start, end)`, `pace_window(kind, as_of)`.

### Metric views and functions (migration `010_pace_metric_views.sql`, AI-1289)

Read-only, over the 009 tables. Plain views are `security_invoker`; materialized views (011) can't be, so they rely on grants. Views and functions are service role only. Soft-deleted issues drop out of every metric.

Migration `011_materialize_hot_views.sql` stores the five hot views as materialized views (same names; 010 definitions kept as `*_source` views). They refresh when a `pace_sync_runs` row gets `finished_at`, and when `pace_status_map` or `pace_business_holidays` changes; each refresh is logged in `pace_derived_refreshes`. After any other hand edit to the raw tables, or a change to `pace_qa_pass_includes_candidates()`, run `select public.pace_refresh_derived();`.

| Name | Kind | Purpose |
|------|------|---------|
| `pace_qa_pass_includes_candidates()` | function | Switch: whether `qa_pass_candidate` statuses count as QA passes (`false` today) |
| `pace_is_qa_pass(project, status_id, status_name)` | function | Whether a status is a QA pass, following the switch |
| `pace_status_stages` | view | Every status seen in the data with its stage flags |
| `pace_transitions` | materialized view (011) | Status transitions with `seq` (ties ordered by numeric `history_id`), stage flags and event classes |
| `pace_status_intervals` | materialized view (011) | Which status each issue was in, `[entered_at, left_at)` |
| `pace_issues` | view | Live issues with resolved epic, size bucket (`<1`, `1-3`, `4-7`, `8-12`, `13+`, `unpointed`) and owner |
| `pace_issue_milestones` | materialized view (011) | Per issue: first QA entry (created_at if it started in QA), first pass after it, first and last done |
| `pace_qa_events` | materialized view (011) | QA entries, passes and pushbacks; pass rows carry `pass_count` and `pace_sp` |
| `pace_qa_credit_events` | view | Passes and pushbacks with the author's roster stint on the day of the move |
| `pace_qa_backlog(grain, from, project, as_of)` | function | QA backlog over time per day or week, with passes and weeks of output |
| `pace_qa_tester_passes(start, end, project)` | function | Passes, pushbacks, SP mix and Pace SP per tester (one row per roster stint) |
| `pace_qa_team_passes(start, end, project)` | function | The same aggregates per roster team, off-roster authors under `Other` |
| `pace_qa_wip(as_of, project)` | function | Issues in QA at `as_of` (exclusive, like a window end): R.Age (since the latest QA entry), Age (since the first), aging and critical flags, Ret. (pushbacks), assignee, developers (deduplicated) and the first developer |
| `pace_qa_wip_by_epic(as_of, project)` | function | Epics with tickets in QA, ordered by aging count then ticket count |
| `pace_time_to_done` | materialized view (011) | Per done issue: created → done, created → first QA, first QA → first pass (business days) |
| `pace_time_to_done_summary(group_by, start, end, project)` | function | p50/p90 of those durations by type, project, priority or size |
| `pace_qa_to_pass(start, end, project)` | function | Per issue with a pass in the window: first QA entry → that pass, with credit (roster stint) and Pace SP |
| `pace_qa_period_window(kind, as_of)` | function | `pace_window()` kinds plus `week` (= `w7`), `month` (= `w28`), `bd30` (30 business days back), `calendar_week` (Monday → as_of) and `calendar_month` (1st → as_of) |
| `pace_qa_snapshot_range(start, end, project)` | function | QA tab KPIs in one row: SP throughput, Pace SP, assigned volume, Q-Cycle, T-Cycle, R-Age, return rate, escaped defects, critical bugs open/resolved, WIP count / SP / aging at the end |
| `pace_qa_snapshot(kind, as_of, project)` | function | The same row for a named window (`w7`, `prior_w7`, `w28`, `prior_w28`, `week`, `month`, `bd30`, `calendar_week`, ...) |
| `pace_qa_leaderboard(period, as_of, project)` | function | Per tester for any period kind (`today`, rolling `week` / `month`, `bd30`, `calendar_week`, ...): tickets, SP, first/repeat passes with SP, Pace SP, avg QA-to-pass, churn % |
| `pace_qa_trend_periods(grain, range, as_of)` | function | The chart periods per day, week or month over `1m`, `3m` or `1y` (day over `1y` is rejected) |
| `pace_qa_trend(grain, range, as_of, project)` | function | The snapshot row per period |
| `pace_qa_tester_trend(account, grain, range, as_of, project)` | function | One tester per period: tickets, SP, Pace SP, first/repeat passes, avg QA-to-pass, pass and pushback events, return rate |
| `pace_prd_ready_events` | view | First "ready for dev" move per ticket, with owner and roster status |
| `pace_prd_ready_by_owner(start, end, project)` | function | Ready for Dev per owner and team, off-roster owners under `Other` |

Added by migration `011_materialize_hot_views.sql` ("derived" = the materialized views built from the raw tables):

| Name | Kind | Purpose |
|------|------|---------|
| `pace_transitions_source`, `pace_status_intervals_source`, `pace_issue_milestones_source`, `pace_time_to_done_source`, `pace_qa_events_source` | view | 010's definitions word for word; each materialized view of the same name minus `_source` is built from them |
| `pace_derived_refreshes` | table | One row per refresh: reason, start, finish, error |
| `pace_refresh_derived(reason)` | function | Refreshes the five materialized views in dependency order and logs the run |
| `pace_refresh_derived_safe(reason)` | function | Same, but catches and logs errors (including timeouts) so the caller still succeeds |
| `pace_refresh_derived_on_finish()` | trigger function | On `pace_sync_runs`: refreshes when `finished_at` goes from null to set |
| `pace_refresh_derived_on_config()` | trigger function | On `pace_status_map` / `pace_business_holidays` changes |

### Views (Also Prefixed)

| View Name | Purpose |
|-----------|---------|
| `vw_qa_member_performance_7d` | Last 7 days team member performance |
| `vw_qa_wip_summary` | Current WIP tickets summary |
| `vw_qa_throughput_trend` | 30-day throughput trends |

### Functions

| Function Name | Purpose |
|---------------|---------|
| `calculate_member_pace(member_id, days)` | Calculate member pace for any time window |
| `get_latest_report_summary()` | Get latest report overview |

## 🔍 Easy Searching in Supabase

With the `pace_` prefix, you can now:

1. **Search for all PACE tables**: Filter by `pace_` in the Supabase Table Editor
2. **Distinguish from other tables**: Your PACE tables won't mix with other project tables
3. **Organize better**: All related tables are grouped together alphabetically

### Example Searches in Supabase SQL Editor:

```sql
-- List all PACE tables
SELECT tablename 
FROM pg_tables 
WHERE schemaname = 'public' 
  AND tablename LIKE 'pace_%'
ORDER BY tablename;

-- Check table sizes
SELECT 
  tablename,
  pg_size_pretty(pg_total_relation_size('public.' || tablename)) AS size
FROM pg_tables
WHERE schemaname = 'public' 
  AND tablename LIKE 'pace_%'
ORDER BY pg_total_relation_size('public.' || tablename) DESC;
```

## ✅ No Conflicts Guaranteed

### Why This Won't Break Anything:

1. **New table names**: All tables use the `pace_` prefix, so they won't conflict with:
   - Your existing `pace_qa_metrics` table (different name)
   - Any other tables in your Supabase project
   - Supabase system tables (use different schemas)

2. **Isolated schema**: These tables are completely separate from your current setup

3. **Safe to test**: You can run the schema script without affecting existing data

### Your Current Table:
- `pace_qa_metrics` (existing single-table structure)

### New Tables:
- `pace_qa_team_members`
- `pace_qa_daily_reports`
- `pace_qa_daily_member_stats`
- `pace_qa_tickets`
- `pace_qa_ticket_completions`
- `pace_qa_wip_tickets`
- `pace_qa_rollback_windows`
- `pace_qa_30day_summary`
- `pace_qa_member_30day_throughput`
- `pace_qa_insights`

**No overlap = No conflicts!** ✅

## 🚀 Next Steps

1. **Review the schema**: Check `database/schema.sql` to see all prefixed table names
2. **Run the schema**: Execute in Supabase SQL Editor to create tables
3. **Test safely**: New tables won't affect your existing `pace_qa_metrics` table
4. **Migrate when ready**: Use the migration script to move data from old to new structure

## 📝 Migration Notes

When you're ready to migrate:
- The migration script will need to be updated with the new table names
- Your existing `pace_qa_metrics` table will remain untouched during migration
- You can run both schemas in parallel for testing
- Only drop the old table after verifying the new schema works

## 🔐 Security

All `pace_*` tables have Row Level Security (RLS) enabled with no policies, and
`anon` and `authenticated` have no table, sequence or function grants (migrations
008 and 009). Only the service role reads or writes them; the app reads through
server-side code with the service-role key.
