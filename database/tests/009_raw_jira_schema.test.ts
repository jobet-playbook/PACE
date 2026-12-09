/**
 * Test harness for database/migrations/009_raw_jira_schema.sql.
 *
 * Runs the migration in PGlite (real Postgres compiled to WASM, in memory),
 * so it needs no Docker, psql or hosted database.
 *
 *   pnpm test:db
 *   # or: npx tsx database/tests/009_raw_jira_schema.test.ts
 *
 * Proves that the migration applies on a fresh database, is safe to re-run
 * (also with data present), keeps the new tables and functions service-role
 * only, enforces its checks (roster stints, changelog fields), and that
 * the calendar helpers give hand-checked answers, including weekends and the
 * 2026 DST changes (2026-03-08 and 2026-11-01), under two session timezones.
 */
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATION = join(__dirname, '..', 'migrations', '009_raw_jira_schema.sql')
const sql = readFileSync(MIGRATION, 'utf8')

const NEW_TABLES = [
  'pace_jira_issues',
  'pace_jira_status_transitions',
  'pace_jira_field_changes',
  'pace_people',
  'pace_owner_overrides',
  'pace_status_map',
  'pace_business_holidays',
  'pace_sync_runs',
]
const STATUS_MAP_SEED_ROWS = 27 // 11 statuses x 2 projects + 5 project-specific
// Every pace_* function, with the argument list used to call it.
const FUNCTIONS: [string, string][] = [
  ['pace_tz', 'public.pace_tz()'],
  ['pace_status_has_stage', "public.pace_status_has_stage('PBSCR', null, 'Done', 'done')"],
  ['pace_is_business_day', "public.pace_is_business_day('2026-03-09')"],
  ['pace_business_day_back', "public.pace_business_day_back('2026-03-09', 1)"],
  ['pace_business_days', "public.pace_business_days('2026-03-09T12:00Z', '2026-03-10T12:00Z')"],
  ['pace_window', "(select window_start from public.pace_window('w7', '2026-03-10T16:00Z'))"],
]

let passed = 0
const failures: string[] = []

async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn()
    passed++
    console.log(`  ok   ${name}`)
  } catch (err) {
    failures.push(name)
    console.log(`  FAIL ${name}\n       ${(err as Error).message.split('\n').join('\n       ')}`)
  }
}

const iso = (v: unknown) => new Date(v as string | Date).toISOString()

async function one<T = Record<string, unknown>>(db: PGlite, q: string, params: unknown[] = []) {
  const res = await db.query<T>(q, params)
  assert.equal(res.rows.length, 1, `expected one row from: ${q}`)
  return res.rows[0]
}

async function window(db: PGlite, kind: string, asOf: string) {
  const r = await one<{ window_start: Date; window_end: Date }>(
    db,
    'select window_start, window_end from public.pace_window($1, $2::timestamptz)',
    [kind, asOf],
  )
  return [iso(r.window_start), iso(r.window_end)]
}

async function bizDays(db: PGlite, start: string, end: string) {
  const r = await one<{ d: string | null }>(
    db,
    'select public.pace_business_days($1::timestamptz, $2::timestamptz)::text as d',
    [start, end],
  )
  return r.d === null ? null : Number(r.d)
}

async function main() {
  const db = await PGlite.create({ extensions: { btree_gist } })

  // Supabase roles the migration's RLS posture is about. service_role
  // bypasses RLS on Supabase; anon/authenticated get the default table grants
  // Supabase gives them, so RLS is the only thing keeping them out.
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `)

  console.log('Migration')

  await check('applies on a fresh database', async () => {
    await db.exec(sql)
  })

  await check('re-runs cleanly (second apply)', async () => {
    await db.exec(sql)
  })

  await check('creates all tables with RLS on and no policies', async () => {
    const res = await db.query<{ relname: string; relrowsecurity: boolean; policies: number }>(
      `select c.relname, c.relrowsecurity,
              (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1)`,
      [NEW_TABLES],
    )
    assert.deepEqual(res.rows.map((r) => r.relname).sort(), [...NEW_TABLES].sort())
    for (const r of res.rows) {
      assert.equal(r.relrowsecurity, true, `RLS off on ${r.relname}`)
      assert.equal(r.policies, 0, `${r.relname} has policies`)
    }
  })

  await check('creates the helper functions', async () => {
    const res = await db.query<{ proname: string }>(
      `select distinct proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and proname like 'pace\\_%' order by 1`,
    )
    assert.deepEqual(res.rows.map((r) => r.proname), [
      'pace_business_day_back',
      'pace_business_days',
      'pace_is_business_day',
      'pace_status_has_stage',
      'pace_tz',
      'pace_window',
    ])
    const tz = await one<{ tz: string }>(db, 'select public.pace_tz() as tz')
    assert.equal(tz.tz, 'America/New_York')
  })

  await check(`seeds pace_status_map once (${STATUS_MAP_SEED_ROWS} rows after two applies)`, async () => {
    const r = await one<{ n: number }>(db, 'select count(*)::int as n from public.pace_status_map')
    assert.equal(r.n, STATUS_MAP_SEED_ROWS)
  })

  await check('stores data; missing story points stay NULL; developer array round-trips', async () => {
    await db.exec(`
      insert into public.pace_jira_issues (issue_key, issue_id, project_key, issue_type, status, created_at, updated_at,
                                      story_points, developer_account_ids)
      values ('PBSCR-1', '10001', 'PBSCR', 'Story', 'Open', '2026-03-02T15:00Z', '2026-03-09T15:00Z', null, '{acc-dev-1,acc-dev-2}'),
             ('APP-1',   '20001', 'APP',   'Critical bug', 'To Do', '2026-03-02T15:00Z', '2026-03-09T15:00Z', 5, default);
      insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, author_account_id,
                                                  from_status, from_status_id, to_status, to_status_id)
      values ('PBSCR-1', 'h1', '2026-03-09T15:00Z', 'acc-pm', 'Elaboration', '1', 'Open', '2');
      insert into public.pace_jira_field_changes (issue_key, history_id, field, field_id, changed_at, from_value, to_value)
      values ('PBSCR-1', 'h1', 'assignee', 'assignee', '2026-03-09T15:00Z', null, 'acc-dev-1');
      insert into public.pace_sync_runs (source, mode, watermark, issues_upserted) values ('jira', 'backfill', '2026-03-09T15:00Z', 2);
    `)
    const r = await one<{ sp: string | null; devs: string[]; app_devs: string[] }>(
      db,
      `select (select story_points from public.pace_jira_issues where issue_key = 'PBSCR-1') as sp,
              (select developer_account_ids from public.pace_jira_issues where issue_key = 'PBSCR-1') as devs,
              (select developer_account_ids from public.pace_jira_issues where issue_key = 'APP-1') as app_devs`,
    )
    assert.equal(r.sp, null)
    assert.deepEqual(r.devs, ['acc-dev-1', 'acc-dev-2'])
    assert.deepEqual(r.app_devs, [])
  })

  await check('rejects a transition for an unknown issue (FK) and a bad sync mode', async () => {
    await assert.rejects(
      db.exec(`insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at)
               values ('NOPE-1', 'h', now())`),
    )
    await assert.rejects(db.exec(`insert into public.pace_sync_runs (source, mode) values ('jira', 'hourly')`))
  })

  await check('changelog upsert on (issue_key, history_id, field_id) does not duplicate', async () => {
    // Same history re-ingested (e.g. after a field was added to the n8n filter):
    // the upsert updates the existing row instead of adding a second one.
    for (const to of ['acc-dev-1', 'acc-dev-9']) {
      await db.query(
        `insert into public.pace_jira_field_changes (issue_key, history_id, field, field_id, changed_at, to_value)
         values ('PBSCR-1', 'h1', 'assignee', 'assignee', '2026-03-09T15:00Z', $1)
         on conflict (issue_key, history_id, field_id) do update set to_value = excluded.to_value`,
        [to],
      )
      await db.exec(`
        insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, to_status, to_status_id)
        values ('PBSCR-1', 'h1', '2026-03-09T15:00Z', 'Open', '2')
        on conflict (issue_key, history_id, field_id) do update set to_status = excluded.to_status`)
    }
    const r = await one<{ f: number; t: number; to_value: string; field_id: string }>(
      db,
      `select (select count(*)::int from public.pace_jira_field_changes where issue_key = 'PBSCR-1' and history_id = 'h1') as f,
              (select count(*)::int from public.pace_jira_status_transitions where issue_key = 'PBSCR-1' and history_id = 'h1') as t,
              (select to_value from public.pace_jira_field_changes where issue_key = 'PBSCR-1' and history_id = 'h1') as to_value,
              (select field_id from public.pace_jira_status_transitions where issue_key = 'PBSCR-1' and history_id = 'h1') as field_id`,
    )
    assert.deepEqual(r, { f: 1, t: 1, to_value: 'acc-dev-9', field_id: 'status' })
    // A plain insert on the same key is rejected (no silent duplicate).
    await assert.rejects(
      db.exec(`insert into public.pace_jira_field_changes (issue_key, history_id, field, field_id, changed_at)
               values ('PBSCR-1', 'h1', 'assignee', 'assignee', now())`),
    )
    // A different field in the same history is its own row.
    await db.exec(`insert into public.pace_jira_field_changes (issue_key, history_id, field, field_id, changed_at, to_value)
                   values ('PBSCR-1', 'h1', 'story_points', 'customfield_10028', '2026-03-09T15:00Z', '3')`)
    await db.exec(`delete from public.pace_jira_field_changes where field_id = 'customfield_10028'`)
    // Status rows only ever carry field_id 'status'.
    await assert.rejects(
      db.exec(`insert into public.pace_jira_status_transitions (issue_key, history_id, field_id, changed_at)
               values ('PBSCR-1', 'h2', 'assignee', now())`),
    )
  })

  await check('pace_sync_runs.status defaults to running and rejects a bad value', async () => {
    const r = await one<{ status: string; failed_keys: string[] | null }>(
      db,
      `insert into public.pace_sync_runs (source, mode, jira_api_calls, n8n_execution_id, jql)
       values ('jira', 'full', 0, 'exec-1', 'project in (PBSCR, APP)') returning status, failed_keys`,
    )
    assert.deepEqual(r, { status: 'running', failed_keys: null })
    await db.exec(`update public.pace_sync_runs set status = 'partial', failed_keys = '{PBSCR-7}' where n8n_execution_id = 'exec-1'`)
    await assert.rejects(
      db.exec(`update public.pace_sync_runs set status = 'done' where n8n_execution_id = 'exec-1'`),
      /pace_sync_runs_status_check/,
    )
    await assert.rejects(db.exec(`insert into public.pace_sync_runs (source, mode, status) values ('jira', 'full', 'failed')`))
    await db.exec(`delete from public.pace_sync_runs where n8n_execution_id = 'exec-1'`)
  })

  await check('pace_jira_issues has nullable soft-delete columns and a live-rows partial index', async () => {
    const cols = await db.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `select column_name, data_type, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'pace_jira_issues' and column_name in ('last_seen_at', 'deleted_at')
       order by 1`,
    )
    assert.deepEqual(cols.rows, [
      { column_name: 'deleted_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
      { column_name: 'last_seen_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
    ])
    const idx = await one<{ def: string }>(
      db,
      `select indexdef as def from pg_indexes where schemaname = 'public' and indexname = 'pace_jira_issues_live_project_status_idx'`,
    )
    assert.match(idx.def, /WHERE \(deleted_at IS NULL\)/)
    await db.exec(`update public.pace_jira_issues set deleted_at = now() where issue_key = 'APP-1'`)
    const live = await one<{ n: number }>(db, 'select count(*)::int as n from public.pace_jira_issues where deleted_at is null')
    assert.equal(live.n, 1)
    await db.exec(`update public.pace_jira_issues set deleted_at = null where issue_key = 'APP-1'`)
  })

  await check('third apply with data present keeps the data', async () => {
    await db.exec(sql)
    const r = await one<{ i: number; t: number; f: number; s: number; m: number }>(
      db,
      `select (select count(*)::int from public.pace_jira_issues) as i,
              (select count(*)::int from public.pace_jira_status_transitions) as t,
              (select count(*)::int from public.pace_jira_field_changes) as f,
              (select count(*)::int from public.pace_sync_runs) as s,
              (select count(*)::int from public.pace_status_map) as m`,
    )
    assert.deepEqual(r, { i: 2, t: 1, f: 1, s: 1, m: STATUS_MAP_SEED_ROWS })
  })

  await check('anon and authenticated have no table access; service_role does', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`)
      try {
        for (const t of NEW_TABLES) {
          await assert.rejects(db.query(`select count(*) from public.${t}`), /permission denied/, `${role} can read ${t}`)
        }
        await assert.rejects(
          db.exec(`insert into public.pace_owner_overrides (issue_key, owner_account_id) values ('PBSCR-1', 'x')`),
          /permission denied/,
          `${role} can write pace_owner_overrides`,
        )
      } finally {
        await db.exec('reset role')
      }
    }
    await db.exec('set role service_role')
    try {
      const r = await one<{ n: number }>(db, 'select count(*)::int as n from public.pace_jira_issues')
      assert.equal(r.n, 2)
    } finally {
      await db.exec('reset role')
    }
  })

  await check('anon and authenticated have no grants on the identity sequences', async () => {
    const r = await one<{ n: number }>(
      db,
      `select count(*)::int as n
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest(array['anon', 'authenticated']) as r(role)
        where c.relkind = 'S' and n.nspname = 'public' and c.relname like 'pace\\_%'
          and (has_sequence_privilege(r.role, c.oid, 'usage')
               or has_sequence_privilege(r.role, c.oid, 'select')
               or has_sequence_privilege(r.role, c.oid, 'update'))`,
    )
    assert.equal(r.n, 0)
  })

  await check('installs btree_gist into an extensions schema when one exists (Supabase layout)', async () => {
    const fresh = await PGlite.create({ extensions: { btree_gist } })
    try {
      await fresh.exec('create schema extensions')
      await fresh.exec(sql)
      const r = await one<{ s: string }>(
        fresh,
        `select n.nspname as s from pg_extension e join pg_namespace n on n.oid = e.extnamespace
          where e.extname = 'btree_gist'`,
      )
      assert.equal(r.s, 'extensions')
      await fresh.exec(`insert into public.pace_people (jira_account_id, display_name, active_from)
                        values ('acc-x', 'X', '2026-01-01')`)
      await assert.rejects(
        fresh.exec(`insert into public.pace_people (jira_account_id, display_name, active_from)
                    values ('acc-x', 'X again', '2026-02-01')`),
        /exclusion|conflicting key/,
      )
    } finally {
      await fresh.close()
    }
  })

  await check('anon and authenticated cannot execute any pace_* function; service_role can', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`)
      try {
        for (const [name, call] of FUNCTIONS) {
          await assert.rejects(db.query(`select ${call}`), /permission denied/, `${role} can execute ${name}`)
        }
      } finally {
        await db.exec('reset role')
      }
    }
    await db.exec('set role service_role')
    try {
      for (const [, call] of FUNCTIONS) {
        await db.query(`select ${call}`)
      }
    } finally {
      await db.exec('reset role')
    }
    // PUBLIC has no EXECUTE either (Postgres grants it by default).
    const r = await one<{ n: number }>(
      db,
      `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'pace\\_%' and has_function_privilege('public', p.oid, 'execute')`,
    )
    assert.equal(r.n, 0)
  })

  await check('pace_people rejects overlapping stints and allows adjacent ones', async () => {
    try {
      await db.exec(`
        insert into public.pace_people (jira_account_id, front_teammate_id, display_name, role, active_from, active_to)
        values ('acc-1', 'tea-1', 'Ana', 'qa', '2026-01-01', '2026-03-01'),
               ('acc-1', 'tea-1', 'Ana', 'dev', '2026-03-01', null)`)
      // Overlaps the open-ended second stint (same Jira id).
      await assert.rejects(
        db.exec(`insert into public.pace_people (jira_account_id, display_name, active_from, active_to)
                 values ('acc-1', 'Ana', '2026-06-01', '2026-07-01')`),
        /pace_people_jira_no_overlap/,
      )
      // Overlap on the Front id alone.
      await assert.rejects(
        db.exec(`insert into public.pace_people (front_teammate_id, display_name, active_from)
                 values ('tea-1', 'Ana', '2026-02-15')`),
        /pace_people_front_no_overlap/,
      )
      // A NULL active_from means since always, so it overlaps the first stint.
      await assert.rejects(
        db.exec(`insert into public.pace_people (jira_account_id, display_name, active_to)
                 values ('acc-1', 'Ana', '2026-01-02')`),
        /pace_people_jira_no_overlap/,
      )
      // Adjacent stint before the first one is fine; so is another person.
      await db.exec(`
        insert into public.pace_people (jira_account_id, display_name, active_from, active_to)
        values ('acc-1', 'Ana', '2025-06-01', '2026-01-01'),
               ('acc-2', 'Ben', '2026-01-01', null)`)
      const cols = await db.query(
        `select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'pace_people' and column_name = 'updated_at'`,
      )
      assert.equal(cols.rows.length, 0, 'pace_people.updated_at should be gone')
    } finally {
      await db.exec('delete from public.pace_people')
    }
  })

  await check('pace_jira_field_changes only accepts known field / field_id pairs', async () => {
    const ins = (field: string, fieldId: string) =>
      db.exec(`insert into public.pace_jira_field_changes (issue_key, history_id, field, field_id, changed_at)
               values ('PBSCR-1', 'h-check', '${field}', '${fieldId}', now())`)
    try {
      await assert.rejects(ins('priority', 'priority'), /pace_jira_field_changes_field_check/)
      await assert.rejects(ins('assignee', 'customfield_10028'), /pace_jira_field_changes_field_id_check/)
      await assert.rejects(ins('developer', 'customfield_10028'), /pace_jira_field_changes_field_id_check/)
      await assert.rejects(ins('story_points', 'story_points'), /pace_jira_field_changes_field_id_check/)
      await ins('story_points', 'customfield_10028')
      await ins('developer', 'customfield_10034')
    } finally {
      await db.exec(`delete from public.pace_jira_field_changes where history_id = 'h-check'`)
    }
  })

  await check('pace_jira_issues rejects negative story points and has parent type/summary columns', async () => {
    await assert.rejects(
      db.exec(`insert into public.pace_jira_issues (issue_key, issue_id, project_key, created_at, updated_at, story_points)
               values ('PBSCR-NEG', '1', 'PBSCR', now(), now(), -1)`),
      /pace_jira_issues_story_points_check/,
    )
    await db.exec(`update public.pace_jira_issues set story_points = 0 where issue_key = 'APP-1'`)
    await db.exec(`update public.pace_jira_issues set story_points = 5 where issue_key = 'APP-1'`)
    const cols = await db.query<{ column_name: string; is_nullable: string }>(
      `select column_name, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'pace_jira_issues'
         and column_name in ('parent_issue_type', 'parent_summary') order by 1`,
    )
    assert.deepEqual(cols.rows, [
      { column_name: 'parent_issue_type', is_nullable: 'YES' },
      { column_name: 'parent_summary', is_nullable: 'YES' },
    ])
  })

  await check('pace_status_map seed does not bring back a deleted row on re-run', async () => {
    await db.exec(`delete from public.pace_status_map where project_key = 'APP' and status_name = 'Staging Test'`)
    await db.exec(sql)
    const r = await one<{ n: number; gone: number }>(
      db,
      `select (select count(*)::int from public.pace_status_map) as n,
              (select count(*)::int from public.pace_status_map where project_key = 'APP' and status_name = 'Staging Test') as gone`,
    )
    assert.deepEqual(r, { n: STATUS_MAP_SEED_ROWS - 1, gone: 0 })
    await db.exec(`insert into public.pace_status_map (project_key, status_name, stage)
                   values ('APP', 'Staging Test', 'qa_pass_candidate')`)
  })

  await check('pace_status_has_stage matches names case-insensitively, per project, and ids when set', async () => {
    const cases: [string, string | null, string, string, boolean][] = [
      ['PBSCR', null, 'quality assurance', 'qa', true],
      ['PBSCR', '999', '  QUALITY ASSURANCE ', 'qa', true],
      ['PBSCR', null, 'Done', 'qa_pass', true],
      ['PBSCR', null, 'done', 'done', true],
      ['APP', null, 'Push Production', 'qa_pass', false],
      ['APP', null, 'push production', 'qa_pass_candidate', true],
      ['PBSCR', null, 'Open', 'ready_candidate', true],
      ['APP', null, 'Open', 'ready_candidate', false],
      ['APP', null, 'to do', 'ready_candidate', true],
      ['APP', null, 'In Progress', 'ready_candidate', true],
      ['APP', null, 'In Progress', 'dev', true],
      ['PBSCR', null, 'In Progress', 'ready_candidate', false],
      ['PBSCR', null, 'APP Code Review', 'code_review', false],
      ['APP', null, 'APP Code Review', 'code_review', true],
    ]
    for (const [project, id, name, stage, expected] of cases) {
      const r = await one<{ ok: boolean }>(db, 'select public.pace_status_has_stage($1, $2, $3, $4) as ok', [
        project, id, name, stage,
      ])
      assert.equal(r.ok, expected, `${project} ${name} -> ${stage}`)
    }
    // Once a status id is known, an id row matches by id regardless of name.
    await db.exec(`insert into public.pace_status_map (project_key, status_id, status_name, stage)
                   values ('PBSCR', '10042', 'Quality Assurance (renamed)', 'qa')`)
    const r = await one<{ ok: boolean }>(db, `select public.pace_status_has_stage('PBSCR', '10042', 'QA v2', 'qa') as ok`)
    assert.equal(r.ok, true)
    await db.exec(`delete from public.pace_status_map where status_id = '10042'`)
  })

  for (const sessionTz of ['UTC', 'Asia/Manila']) {
    console.log(`\nCalendar helpers (session timezone ${sessionTz})`)
    await db.exec(`set timezone = '${sessionTz}'`)

    await check('pace_business_days: hand-checked cases', async () => {
      const NY = 'America/New_York'
      const cases: [string, string, string, number | null][] = [
        ['same business day, 09:00 -> 15:00', `2026-03-09 09:00 ${NY}`, `2026-03-09 15:00 ${NY}`, 0.25],
        ['Mon 00:00 -> next Mon 00:00', `2026-03-02 00:00 ${NY}`, `2026-03-09 00:00 ${NY}`, 5],
        ['weekend only', `2026-03-07 10:00 ${NY}`, `2026-03-08 20:00 ${NY}`, 0],
        ['Fri noon -> Mon noon across spring DST (2026-03-08)', `2026-03-06 12:00 ${NY}`, `2026-03-09 12:00 ${NY}`, 1],
        ['Fri 00:00 -> Tue 00:00 across spring DST', `2026-03-06 00:00 ${NY}`, `2026-03-10 00:00 ${NY}`, 2],
        ['Fri noon -> Mon noon across fall DST (2026-11-01)', `2026-10-30 12:00 ${NY}`, `2026-11-02 12:00 ${NY}`, 1],
        ['UTC inputs: Fri 17:00Z -> Mon 16:00Z is Fri/Mon noon NY', '2026-03-06T17:00Z', '2026-03-09T16:00Z', 1],
        ['reversed range is negative', `2026-03-09 12:00 ${NY}`, `2026-03-06 12:00 ${NY}`, -1],
        ['zero-length range', `2026-03-09 12:00 ${NY}`, `2026-03-09 12:00 ${NY}`, 0],
      ]
      for (const [label, s, e, expected] of cases) {
        assert.equal(await bizDays(db, s, e), expected, label)
      }
      const r = await one<{ d: string | null }>(db, 'select public.pace_business_days(null, now())::text as d')
      assert.equal(r.d, null, 'null input')
    })

    await check('pace_business_days and pace_window skip pace_business_holidays', async () => {
      await db.exec(`insert into public.pace_business_holidays (day, name) values ('2026-11-26', 'Thanksgiving')`)
      try {
        // Thanksgiving week: Mon-Fri minus Thursday.
        assert.equal(await bizDays(db, '2026-11-23 00:00 America/New_York', '2026-11-30 00:00 America/New_York'), 4)
        // 'day' on Fri 11-27 skips Thursday: last business day before is Wed 11-25.
        assert.deepEqual(await window(db, 'day', '2026-11-27 07:00 America/New_York'), [
          '2026-11-25T05:00:00.000Z',
          '2026-11-27T05:00:00.000Z',
        ])
      } finally {
        await db.exec(`delete from public.pace_business_holidays where day = '2026-11-26'`)
      }
      assert.equal(await bizDays(db, '2026-11-23 00:00 America/New_York', '2026-11-30 00:00 America/New_York'), 5)
    })

    await check('pace_window: hand-checked windows', async () => {
      // [kind, as_of, expected start, expected end]
      const cases: [string, string, string, string][] = [
        // Tue 2026-03-10 12:00 EDT: 7 business days back incl. today = Mon 03-02 (EST),
        // spanning a weekend and the spring DST change.
        ['w7', '2026-03-10 12:00 America/New_York', '2026-03-02T05:00:00.000Z', '2026-03-10T16:00:00.000Z'],
        ['prior_w7', '2026-03-10 12:00 America/New_York', '2026-02-19T05:00:00.000Z', '2026-03-02T05:00:00.000Z'],
        ['w28', '2026-03-10 12:00 America/New_York', '2026-01-30T05:00:00.000Z', '2026-03-10T16:00:00.000Z'],
        ['prior_w28', '2026-03-10 12:00 America/New_York', '2025-12-23T05:00:00.000Z', '2026-01-30T05:00:00.000Z'],
        // Saturday as_of: w7 = the previous 7 weekdays, up to as_of.
        ['w7', '2026-03-14 10:00 America/New_York', '2026-03-05T05:00:00.000Z', '2026-03-14T14:00:00.000Z'],
        // Monday after spring DST: 'day' = Fri 00:00 EST -> Mon 00:00 EDT (weekend included).
        ['day', '2026-03-09 07:00 America/New_York', '2026-03-06T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
        ['prior_day', '2026-03-09 07:00 America/New_York', '2026-03-05T05:00:00.000Z', '2026-03-06T05:00:00.000Z'],
        ['today', '2026-03-09 07:00 America/New_York', '2026-03-09T04:00:00.000Z', '2026-03-09T11:00:00.000Z'],
        // The 9/25 Product report: Fri 2026-09-25 17:00 EDT.
        ['full_week', '2026-09-25 17:00 America/New_York', '2026-09-21T04:00:00.000Z', '2026-09-25T21:00:00.000Z'],
        ['prior_full_week', '2026-09-25 17:00 America/New_York', '2026-09-14T04:00:00.000Z', '2026-09-18T21:00:00.000Z'],
        ['mid_week', '2026-09-23 13:00 America/New_York', '2026-09-21T04:00:00.000Z', '2026-09-23T17:00:00.000Z'],
        ['mid_week', '2026-09-25 17:00 America/New_York', '2026-09-21T04:00:00.000Z', '2026-09-24T04:00:00.000Z'],
        ['prior_mid_week', '2026-09-23 13:00 America/New_York', '2026-09-14T04:00:00.000Z', '2026-09-16T17:00:00.000Z'],
        // Fall DST (2026-11-01): the week of 10-26 starts in EDT; as_of Sunday 11-01 noon EST.
        ['full_week', '2026-11-01 12:00 America/New_York', '2026-10-26T04:00:00.000Z', '2026-11-01T17:00:00.000Z'],
        // Tue 11-03 10:00 EST: this week starts in EST, prior week (as_of - 7 days) in EDT.
        ['full_week', '2026-11-03 10:00 America/New_York', '2026-11-02T05:00:00.000Z', '2026-11-03T15:00:00.000Z'],
        ['prior_full_week', '2026-11-03 10:00 America/New_York', '2026-10-26T04:00:00.000Z', '2026-10-27T14:00:00.000Z'],
        // A completed week, re-run on the following Sunday: whole Mon -> Mon.
        ['full_week', '2026-09-27 23:00 America/New_York', '2026-09-21T04:00:00.000Z', '2026-09-28T03:00:00.000Z'],
      ]
      for (const [kind, asOf, start, end] of cases) {
        assert.deepEqual(await window(db, kind, asOf), [start, end], `${kind} @ ${asOf}`)
      }
    })

    await check('pace_window: business-day lengths of the rolling windows', async () => {
      const asOf = '2026-03-10 12:00 America/New_York'
      const len = async (kind: string) => {
        const r = await one<{ d: string }>(
          db,
          `select public.pace_business_days(window_start, window_end)::text as d from public.pace_window($1, $2::timestamptz)`,
          [kind, asOf],
        )
        return Number(r.d)
      }
      assert.equal(await len('w7'), 6.5) // 6 full days + Tuesday until noon
      assert.equal(await len('prior_w7'), 7)
      assert.equal(await len('w28'), 27.5)
      assert.equal(await len('prior_w28'), 28)
      assert.equal(await len('day'), 1)
    })

    await check('pace_window: unknown kind raises', async () => {
      await assert.rejects(db.query(`select * from public.pace_window('fortnight', now())`), /unknown kind/)
    })
  }

  await db.close()

  console.log(`\n${passed} passed, ${failures.length} failed`)
  if (failures.length) {
    console.log(failures.map((f) => `  - ${f}`).join('\n'))
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
