# PACE Re-architecture & Data-Fix Plan

_Status: draft for review · 2026-09-29 · reference report: `pace-report-sept-28.pdf` (Product Team PACE Report, 9/25/2026 full-week, n8n execution 1370383)_

## 1. Decisions so far

| Topic | Decision |
|---|---|
| Source of truth | **n8n stays the source.** It talks to Jira and Front. PACE does not call Jira or Front directly anymore. |
| Scope | Rebuild the **data layer**. Keep Next.js, Supabase and the existing UI. Covers **T, R, P, S**. |
| "Ready for Dev" | **Counted when a ticket moves into the ready status during the window.** No longer based on current status or created date. |
| Owner | **Creator + roster + override.** Credit goes to the Jira creator. A roster table maps accounts to display names and teams and decides who appears. An override table handles exceptions. |
| n8n changes | **None yet.** Everything in this doc was read only. n8n edits happen in Phase 2, after sign-off. |
| Code Review credit | **Developer** (`customfield_10034`). |
| Support pace points | **Fixed rules** (the deterministic 1–7 heuristic in `lib/support-workflow.ts`). No AI scoring. |
| UX review credit | **Provisional:** keep the n8n rule (whoever moves the ticket out of `Design/UX Review`). Revisit once the roster exists. |
| Bugs/tasks in Ready | **Provisional:** keep the n8n rule, but require the move into the ready status (Open / To Do) to happen inside the window. |

## 2. What exists today

There are two parallel implementations of every metric. Their definitions differ, and each has its own bugs.

| Area | n8n workflow | State | PACE app code | Agree? |
|---|---|---|---|---|
| **T** QA | `[AI-462] QA Metrics Agent` (`Fc2JMU73HeBgpmLQ`) | Active, daily 07:00 America/New_York. **Every recent run fails:** its Gemini model (`gemini-3-pro-preview`) returns 404/503, so no QA email has gone out. | `lib/jira-workflow.ts`, counted status `Quality Assurance` | **No.** Different final statuses, different credit rules, different cycle-time definitions (see §3). |
| **R** Code Review | `Code Review Pace Agent` (`LX2JkfCSeCJXO9Mh`) | Inactive, never ran, scheduled path miswired | `lib/code-review-workflow.ts` (CR-Cycle, T-Cycle, 1.0/0.33/0.25 weighting) | **No.** n8n counts tickets *created* in the window that are *currently* in Code Review. No cycle times. |
| **P** Product | `Product Team PACE Agent V1` (`kVwHgHHkb1nJwYKh`) | **Active**, Wed 13:00 + Fri 17:00 America/New_York, sends the email | `lib/documentation-workflow.ts` (Ready = moved into `In Progress`) | **No.** Different ready definitions, different owner rules. The app has no UX Reviews and no Unclassified. |
| P (old) | `(deprecated) "Ready for Dev" Pace Agent` (`tgKJGkCtbWip8e2g`) | Inactive | The P tab was modelled on this one | Partly |
| **S** Support | `Support Pace Agent` (`lLgqYPSIGZbc4bhB`) | Inactive, manual only, test subject line | `lib/support-workflow.ts` (heuristic 1–7 score) | **No.** n8n uses Gemini for attribution and scoring. The app uses a heuristic. |
| Shared | `[COMPONENT] Get Tickets` (`2g5bgLwfzeFTHxqx`) | Active sub-workflow | `lib/jira-client.ts` | n8n paginates correctly. **The app does not.** |
| Shared | `[COMPONENT] Get Changelogs` (`w6BsCzS0POfddKek`) | Active sub-workflow | — | Paginates correctly. Keeps status changes only. |

None of the n8n workflows write to Supabase. Every result goes out by email only. PACE fills its Supabase tables (`pace_qa_*`, `pace_cr_*`, `pace_doc_*`, `pace_support_*`) from its own TypeScript re-implementation.

## 3. Audit of the 9/25 Product report

The report is internally consistent: the cards and table totals match (26 / 2 / 10). But these per-ticket and per-owner numbers are wrong. Root causes were confirmed against the workflow code and execution 1370383.

| # | What the report shows | Root cause |
|---|---|---|
| a | charlson: 3 Ready in the table, only 2 in the detail list | APP-2491 has type `Critical bug` (lower-case b). The table counts it, but the detail filter checks `=== "Critical Bug"`, so it drops out. Its 5 SP are also lost, because SP only counts for Stories. |
| b | Muskan "11 UX tickets, 97 SP" vs "6 tickets · 11 reviews" | The column counts review *events*, not tickets. A "reviewer" is whoever moved the ticket out of `Design/UX Review`, not necessarily the designer. The UX window starts 9/17 00:00, but the story window starts 9/18 17:00. |
| c | PBSCR-11594 (created by Josh) credited to Corbin | Owner = author of the *last* Elaboration→Open move, with no date check. Corbin did that move on 9/11. The ticket reappeared this week because Max moved it to In Progress, so Corbin was credited twice. |
| d | "Assignee" shows Ryan on APP-2378 / APP-2396 | Not a bug. The label is the real assignee *at run time*. The ticket was reassigned to Dylan after the run. The "Assignee:" line does print twice per row, which is a template bug. |
| e | Unestimated stories show 0 SP | `customfield_10028 ?? customfield_10016 ?? 0`. There is no "missing estimate" flag. Bug and task SP are ignored entirely (PBSCR-11740 = 3, PBSCR-11745 = 5, APP-2491 = 5). |
| f | Elaboration and Unclassified tickets are never listed | The detail list keeps `classification === 'Ready For Dev'` only. |
| g | PBSCR-10536 "Ready" but Jira says `Open` | By design: in PBSCR, `Open` after Elaboration *is* the ready state. However, bugs and tasks count as Ready even when they're in Code Review, QA or **Done** (PBSCR-11736). |

Other defects in the same workflow:

- **"vs prior" deltas are wrong.** The bug/task filter reads `days`/`prior_days` from an input that doesn't carry them, so it falls back to 5/0 for *both* windows. The prior window kept 1 bug/task and the current window kept 18, so "−8 elaboration", "−4 unclassified", "+1 ready" are not comparable. The prior window is also classified using *today's* statuses.
- **Ready stories land in Unclassified.** A story that entered Elaboration from `Waiting for Epic` never gets an Open→Elaboration move. Examples: Muskan's PBSCR-11744, 11746, 11720, 11517 (34 SP).
- **APP owner is always the creator.** The owner rule only looks for Elaboration→Open, which APP never uses.
- **Tickets counted in multiple weeks.** A ticket counts again every week it touches Open, Elaboration or To Do.
- **UX totals computed but never shown.** 35 reviews this week vs 66 the prior week.
- **Mid-week prior UX window misaligned.** It uses `prior_days: 9`; it should be 7.
- **Timezone split.** Window dates are computed in America/New_York, but Jira evaluates them in the Jira credential owner's timezone.
- **No roster.** Any display name becomes a row, e.g. "Claude Tag", "charlson".

Findings shared across the other workflows:

- **Repeat pass never registers.** Pass-count logic can't go above 1 in the deprecated P workflow and in the Code Review workflow. The condition requires the tracked and target status sets to overlap, and they don't.
- **8-day windows.** `startOfDay(-7)`..`endOfDay(0)` covers 8 calendar days.
- **Changelog is status-only.** Assignee, Developer, SP and reporter history are discarded. "Who owned it at the time" can't be reconstructed.
- **Fragile Get Changelogs.** One deleted, forbidden or rate-limited ticket fails the whole call. Duplicate keys double-count.
- **Support workflow problems:**
  - A "Daily" report that covers 7 days, selected by activity rather than resolution time.
  - Cycle time runs to the *last message* instead of the resolved event.
  - P90 is biased low.
  - An AI parse failure silently scores every ticket 1.
  - Created time is lost in the merge.

## 4. PACE app problems (from the code audit)

These go away in the rebuild or are fixed in Phase 0:

1. **Security (Phase 0, independent of the rebuild).**
   - Migrations 004/005 grant the public anon key full read/write/delete on the support and doc tables.
   - Sync routes skip auth when `CRON_SECRET` is unset.
   - `api/test` logs auth headers, and `api/jira-test` is public.
   - Ticket PATCH passes the raw body to the DB.
2. **Hourly incremental sync corrupts data.** It sets `w28 = w7` and wipes prior/exclusions until the 11:00 full run.
3. **Jira search doesn't paginate.** `maxResults=1000` is ignored, so results are silently capped.
4. **Support rollover bug.** The incremental sync merges into yesterday's report after midnight, and there's no daily full support run.
5. **Three DB layers.** Prisma/SQLite (can't work on Vercel), an anon Supabase client, and ad-hoc service-role clients.
6. **Background writes and limits.**
   - `/live` routes fire DB writes without awaiting them.
   - No `maxDuration` on sync routes.
   - Next 16 async `params` are not awaited in two routes.
7. **Migration hygiene.**
   - Two migrations are numbered `004`.
   - 007's unique constraint fails on existing duplicates.
   - `schema.sql` drifts from the migrations.

## 5. Target architecture

```
                 ┌───────────────────────── n8n (source of truth) ─────────────────────────┐
 Jira ──────────►│ Ingest: Jira   (every 30–60 min, incremental by `updated`, full nightly)│
 Front ─────────►│ Ingest: Front  (every 30–60 min, incremental; resolved events)          │
                 │ Reports: Product / QA / CR / Support emails  ── read views, render HTML │
                 └───────────────┬───────────────────────────────────────▲─────────────────┘
                                 │ upsert raw facts (service role)       │ select from views
                                 ▼                                       │
                 ┌──────────────── Supabase (Postgres) ──────────────────┴─────────────────┐
                 │ raw:      jira_issues, jira_status_transitions, jira_field_changes,     │
                 │           front_conversations, front_events, front_messages_meta        │
                 │ config:   people (roster), owner_overrides, status_map, metric_windows  │
                 │ metrics:  SQL views / functions per area (single definition)            │
                 │ ops:      sync_runs (start, end, counts, error, cursor)                 │
                 │ RLS:      service_role writes; authenticated read on views only         │
                 └───────────────────────────────────┬─────────────────────────────────────┘
                                                     │ server-side reads only
                                                     ▼
                            PACE (Next.js, Google sign-in @callplaybook.com)
                            read-only dashboard; no Jira/Front clients, no Prisma
```

Principles:

1. **n8n moves data; SQL defines metrics.**
   - n8n stores *facts*: tickets, every status transition with timestamp and author, and Front events.
   - Every metric is a SQL view or function over those facts.
   - The dashboard and the n8n emails read the **same** views, so they can't disagree.
   - Fixing a definition means changing one migration, not two codebases.
2. **Transitions, not snapshots.** Counting "moved into X during the window" needs the full status history, which we'll have. Prior windows are computed from history, not from today's status.
3. **Explicit windows in one timezone.**
   - All timestamps are stored in UTC.
   - Windows are computed in `America/New_York` by a single SQL function, e.g. `pace_window('full_week', as_of)`.
   - They are half-open `[start, end)` ranges, with no `startOfDay(-7)` arithmetic and no dependence on the Jira user's timezone.
4. **Roster-driven people.**
   - `people(jira_account_id, front_teammate_id, display_name, team, role, active_from, active_to)`.
   - Owner = creator unless `owner_overrides` says otherwise.
   - People who aren't on the roster are grouped under "Other" rather than silently dropped.
5. **Missing data is visible.** Missing SP is `NULL`, not 0. Every view exposes `missing_sp_count`, and Unclassified and Elaboration tickets are listed.
6. **Idempotent ingestion.**
   - Upsert on natural keys: `issue_key`, `(issue_key, history_id, field_id)` (not the item position, which shifts with n8n's changelog field filter), and Front event id.
   - `sync_runs` records a watermark, so re-runs are safe and gaps are detectable.

### Raw schema sketch

```sql
pace_jira_issues (issue_key pk, issue_id, project_key, issue_type, status, status_category,
             parent_key, parent_issue_type, parent_summary,
             creator_account_id, reporter_account_id, assignee_account_id, developer_account_ids text[],
             story_points numeric null check (>= 0), priority, summary, created_at timestamptz, updated_at timestamptz,
             ingested_at timestamptz, last_seen_at timestamptz, deleted_at timestamptz)   -- views filter deleted_at is null
pace_jira_status_transitions (issue_key, history_id, field_id = 'status', changed_at timestamptz, author_account_id,
             from_status, to_status, from_status_id, to_status_id, primary key (issue_key, history_id, field_id))
pace_jira_field_changes (issue_key, history_id, field in (assignee, story_points, developer), field_id,
             from_value, to_value, changed_at, primary key (issue_key, history_id, field_id))   -- multi-value changes merged, comma-joined
pace_status_map (project_key, status_id, status_name, stage)   -- e.g. PBSCR/Open→'ready_candidate', Elaboration→'elaboration'
pace_people (jira_account_id, front_teammate_id, display_name, team, role, active_from, active_to)   -- no overlapping stints
pace_owner_overrides (issue_key pk, owner_account_id, reason, set_by, set_at)
pace_business_holidays (day pk, name), pace_sync_runs
front_conversations, front_events   -- deferred, not in 009
```

Status and type comparisons go through `status_map` using status **IDs**, case-insensitively. That fixes `Critical bug` vs `Critical Bug` and makes renamed statuses safe.

## 6. Canonical metric definitions (to confirm)

Each definition below becomes one SQL view. **Bold** items need a decision (see §8).

**P: Product**

- **Ready for Dev.** A ticket counts once per window when it moves into the project's ready status during the window:
  - PBSCR: Elaboration → Open.
  - APP: → In Progress, or Elaboration → To Do.
  - Credited to the **creator** (or the override).
  - Stories and bugs/tasks are shown separately. SP counts for **all types** that have it, and missing SP is flagged.
- **In Elaboration.** Moved into Elaboration during the window, plus a count of tickets currently sitting in Elaboration.
- **Unclassified.** Touched a tracked status in the window but matches neither rule above. **Every ticket is listed**, so the rule can be improved.
- **UX Reviews.** Moves out of `Design/UX Review` during the window. **Distinct tickets and review events are shown as separate columns.** SP counts once per ticket. Credit goes to **the person who made the move, restricted to roster role = design**.
- **vs prior.** The same view with `as_of − 7 days`, computed from history.

**R: Code Review.** Port the PACE app's definitions (CR-Cycle, T-Cycle, pass weighting 1.0/0.33/0.25), which are more complete than the n8n draft, onto transitions into and out of `Code Review`. Credit goes to the **developer** (`customfield_10034`). The field can hold several people, so each listed developer gets full credit. If it's empty, credit falls back to the assignee at the time the ticket entered Code Review. That needs assignee history, which is why `jira_field_changes` is in the schema.

**T: QA.** Proposed, taking the better half of each implementation:

- **Pass:** a move from `Quality Assurance` directly to a pass status during the window. Pass statuses: **`Push Staging`, `Done`** (the n8n daily branch). The app also counts `Push Production` and `Staging Test`, and n8n's weekly windows count only `Push Staging`. **To confirm.**
- **Credit:** the QA member who made the pass move (n8n rule). The app credits whoever moved the ticket *into* QA, which is usually the developer, so that rule is dropped.
- **Pushback:** a move from `Quality Assurance` to `In Progress`. Pass count = pushbacks + 1. Pace SP = SP / pass count (both implementations agree).
- **Cycle times:** in business days, America/New_York. To-QA (Q-Cycle) = created → first QA entry, averaged over the tickets in QA at the window end (as the app). QA-to-pass = first QA entry → the pass move in the window, not the latest pass in the ticket's whole history.
- **WIP and aging:** tickets currently in QA, with a project filter (n8n's has none). Aging = ≥ 3 business days since the latest QA entry.
- **Critical:** aging tickets with priority High or Highest.
- **Escaped defects** (app only): a move from a final status back to the status named `In Progress` (other dev statuses do not count). Keep it.
- **Critical bugs open / resolved** (app): escaped-defect tickets with priority Critical or Highest; resolved = in a done status at the window end, open = not.
- **Periods:** the leaderboard's and snapshot's `week` / `month` are rolling 7 / 28 business days (as the app); `calendar_week` / `calendar_month` keep Monday / the 1st. `bd30` = the last 30 business days (daily-performance cards).
- **RAG:** coded thresholds, not decided by an LLM.

Differences from the current app (migration 010 header has the same list):
- Credit goes to the author of the pass move (app: whoever moved the ticket into QA).
- Aging = ≥ 3 business days since the latest QA entry (app: > 3 since the first QA entry).
- The critical WIP list = aging tickets with priority High/Highest (app: Critical/Highest).
- Pass = the `qa_pass` stage only, `Push Staging` and `Done` (app also counts `Push Production` / `Staging Test`). Open question §8 q6.
- T-Cycle = created → first Done (app: latest QA entry → Done). Open question for Marx.
- R-Age = latest QA entry → pushback, averaged over pushbacks (app averages escaped-defect tickets). Open question.
- Leaderboard first pass = no pushback in the ticket's current QA cycle (app: none ever).
- Leaderboard cycle = first QA entry → the pass (app hard-codes 0).

Bugs to avoid in the port, from the n8n QA workflow:
- The completion date is taken from the last QA *entry*.
- The prompt labels every ticket a repeat pass.
- The target and WIP queries have no project filter.
- `status WAS "Quality Assurance"` admits tickets that never left QA directly.
- Windows are 8 days long, and the prior windows overlap the current ones.
- Averages of empty windows come out as NaN.
- It depends on a dead Gemini model.

**S: Support.**

- **Universe:** conversations whose `ticket_status_update → resolved` **event** falls in the window.
- **Cycle time:** created → resolved event.
- **Attribution:** Front assignee at resolution, then the roster, then the signature heuristic as a fallback.
- **Pace points:** the deterministic 1–7 heuristic from `lib/support-workflow.ts`, computed once per conversation at ingestion and stored with a `rules_version`. No AI scoring.
- Separate daily and weekly views.

## 7. Delivery phases

Each phase can ship on its own. Nothing touches n8n until Phase 2 is approved.

| Phase | Work | Done when |
|---|---|---|
| **0. Hotfixes** (app only) ✅ _code done 2026-09-29; migration 008 not yet applied_ | Migration `008_lockdown_rls.sql`: RLS on every `pace_*` table with all policies dropped, so only the service role can access them. Sync and cache-warm routes fail closed via `lib/cron-auth.ts`, a constant-time check. Deleted `api/test`, `api/jira-test`, the legacy `POST api/qa-metrics`, `api/qa-metrics-v2`, `api/dashboard/qa-live`, and the Prisma `tickets` / `team-members` routes and actions. Removed Prisma and the anon Supabase client. `/api/health` now pings Supabase. All crons are now daily `mode=full` runs (weekdays, 11:xx UTC). Vercel Hobby only allows daily crons, and the hourly crons added in `21926a9` had been making every production deploy fail since 2026-03-24. Full support runs also fix the day rollover. `.env` and `*.tsbuildinfo` are git-ignored. | Anon key can't read or write; all routes are behind Google sign-in or the cron secret. |
| **1. Raw schema** ✅ _code done 2026-12-09 (AI-1289): migration `009_raw_jira_schema.sql`, tested on PGlite with `pnpm test:db`; not applied. Tables carry the `pace_` prefix (`pace_jira_issues`, `pace_people`, ...). Deferred: Front raw tables (with Front ingestion), the `pace_people` seed, issue-type normalisation (Phase 3 views), renumbering and `schema.sql` regeneration. `metric_windows` is replaced by the `pace_window()` function._ | Migrations for the raw, config and ops tables in §5. Seed `people` from the current email owner list and PACE team members. Seed `status_map`. Renumber migrations; regenerate `schema.sql` from the DB. | Migrations apply cleanly on a fresh DB and on prod. |
| **2. n8n ingestion** (*needs approval to create workflows*) | Build **new** workflows `PACE Ingest: Jira` and `PACE Ingest: Front`, reusing `Get Tickets` / `Get Changelogs`. Harden Get Changelogs: continue-on-error per issue, retry on 429, dedupe keys, keep assignee/SP/developer changes. Upsert into Supabase and write `pace_sync_runs`. Backfill history since 2026-01-01. Existing report workflows stay untouched. | Raw tables hold history since 2026-01-01; hourly runs are incremental and idempotent. |
| **3. Metric views** 🟡 _QA + Product Ready done 2026-12-09 (AI-1289): migration `010_pace_metric_views.sql` (QA backlog over time, passes per tester with SP mix, WIP/epics in QA, time to done, pushbacks; Product Ready per owner), tested on PGlite with `pnpm test:db`; not applied. QA pass = `qa_pass` stage only, one-line switch `pace_qa_pass_includes_candidates()` (§8 q6). Also in 010: To-QA and window-aware QA-to-pass (`pace_qa_to_pass`), Pace SP per pass and per tester, team rollup (`pace_qa_team_passes`), aging count per epic, off-roster people under "Other". Everything the current QA tab shows: `pace_qa_snapshot` / `pace_qa_snapshot_range` (SP throughput, Pace SP, assigned volume, Q-Cycle, T-Cycle, R-Age, return rate, escaped defects, critical bugs open/resolved), `pace_qa_leaderboard` (today/week/month, first vs repeat pass, churn), `pace_qa_trend` (day/week/month over 1m/3m/1y) and the issue-list columns on `pace_qa_wip` (Age, R.Age, Ret., assignee, developer). Ready for Dev counts a ticket once ever (its first ready move), not once per window as §6 P says; pending sign-off with the reconciliation. Deferred: RAG thresholds, Product In Elaboration / Unclassified / UX Reviews, "vs prior" (callers use `pace_window('prior_…')` for now), and the `pace_people` roster seed. Still to do: R, S, and the 9/25 reconciliation._ | SQL views and functions per §6, plus `pace_window()`. Add a **reconciliation test**: rebuild the 9/25 full-week report from raw data and diff it against execution 1370383. Every difference must be explained by a §3 fix. | Diff report is reviewed and signed off. |
| **4. PACE reads views** | Replace the `/live` and `/sync` routes with read-only server queries on the views. Delete `jira-client`, the `*-workflow.ts`, `*-metrics-db.ts`, `cache-pool` and `qa-cache` files, Prisma, the legacy `dashboard/*`, `qa-metrics-v2` and `tickets` routes, and the hard-coded `dashboard-data.ts`. Remove the Vercel crons. Turn off `ignoreBuildErrors` and fix the type errors. | Dashboard renders from views only; build passes with type-checking on. |
| **5. Emails from views** (*needs approval to change n8n*) | Point the Product report at the views. It renders all buckets, both UX columns, missing SP, and a clear date range. Switch QA, CR and Support emails the same way. Run the old and new email side by side for 2 weeks, then archive the old workflows. | Two consecutive weeks where the email and the dashboard match exactly. |

## 8. Open questions

1. **UX review credit.** Provisionally the person who moved the ticket out of review (the n8n rule). Confirm once Phase 3 shows who actually makes those moves.
2. **Bugs/tasks in Product Ready.** Provisionally the n8n rule, limited to moves into Open / To Do inside the window. Confirm with the Phase 3 reconciliation.
3. **Roster owner.** Who maintains `people` and `owner_overrides`? This could be an admin page in PACE behind Google sign-in.
4. **Report cadence.** Keep Wed mid-week + Fri full-week for Product? What about the other areas?
5. **History depth.** Is a 120-day backfill enough? Are older trends needed? **AI-1289 needs history back to 2026-01-01**, so the Phase 2 backfill must reach at least that date, not 120 days.
6. **QA pass statuses.** `Push Staging` + `Done` (proposed), or also `Push Production` / `Staging Test` as the app counts today?
