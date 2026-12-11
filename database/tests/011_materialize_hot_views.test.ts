/**
 * Tests for database/migrations/011_materialize_hot_views.sql (on top of 009
 * and 010).
 *
 * Same PGlite harness as 009/010 (real Postgres in WASM, in memory):
 *
 *   npx tsx database/tests/011_materialize_hot_views.test.ts
 *
 * Two databases get the same data: `plain` has 009 + 010 only (the plain
 * views, always live), `mat` has 009 + 010 + 011. Every QA / Product
 * function must return exactly the same rows on both after a refresh, and
 * `mat` must only move when a sync run finishes (or the status map /
 * holidays change).
 */
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS = join(__dirname, '..', 'migrations')
const sql009 = readFileSync(join(MIGRATIONS, '009_raw_jira_schema.sql'), 'utf8')
const sql010 = readFileSync(join(MIGRATIONS, '010_pace_metric_views.sql'), 'utf8')
const sql011 = readFileSync(join(MIGRATIONS, '011_materialize_hot_views.sql'), 'utf8')

const MATVIEWS = [
  'pace_transitions',
  'pace_status_intervals',
  'pace_issue_milestones',
  'pace_time_to_done',
  'pace_qa_events',
]
const PLAIN_VIEWS = ['pace_qa_credit_events', 'pace_prd_ready_events', 'pace_issues', 'pace_status_stages']

const AS_OF = '2026-03-13 17:00 America/New_York'
const FUNCTION_CALLS = [
  `select * from public.pace_qa_backlog('day', '2026-03-02', null, '2026-03-14 12:00 America/New_York')`,
  `select * from public.pace_qa_backlog('week', '2026-01-01', 'PBSCR', '2026-12-10 12:00 America/New_York')`,
  `select * from public.pace_qa_tester_passes('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_team_passes('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_to_pass('2026-03-01', '2026-12-31')`,
  `select * from public.pace_qa_wip('2026-03-10 12:00 America/New_York')`,
  `select * from public.pace_qa_wip('2026-03-20 12:00 America/New_York', 'PBSCR')`,
  `select * from public.pace_qa_wip_by_epic('2026-03-10 12:00 America/New_York')`,
  `select * from public.pace_time_to_done_summary('project')`,
  `select * from public.pace_time_to_done_summary('size', '2026-03-01', '2026-12-31')`,
  `select * from public.pace_prd_ready_by_owner('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_snapshot_range('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_snapshot('w7', '${AS_OF}')`,
  `select * from public.pace_qa_snapshot('prior_w7', '${AS_OF}')`,
  `select * from public.pace_qa_snapshot('month', '${AS_OF}', 'APP')`,
  `select * from public.pace_qa_leaderboard('month', '${AS_OF}')`,
  `select * from public.pace_qa_trend('week', '1m', '${AS_OF}')`,
  `select * from public.pace_qa_trend('day', '1m', '${AS_OF}')`,
  `select * from public.pace_qa_trend('month', '1y', '2026-12-10 12:00 America/New_York')`,
  `select * from public.pace_qa_tester_trend('qa-ana', 'week', '1m', '${AS_OF}')`,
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

type Row = Record<string, unknown>

async function rows(db: PGlite, q: string, params: unknown[] = []) {
  return (await db.query<Row>(q, params)).rows
}

/** Every function's rows, as JSON, in the order the function returns them. */
async function snapshot(db: PGlite) {
  const out: Record<string, string> = {}
  for (const q of FUNCTION_CALLS) out[q] = JSON.stringify(await rows(db, q))
  return out
}

async function assertSameOutputs(a: PGlite, b: PGlite, what: string) {
  const [x, y] = [await snapshot(a), await snapshot(b)]
  for (const q of FUNCTION_CALLS) assert.equal(y[q], x[q], `${what}: ${q}`)
}

/** Rows in one relation and not the other (both directions), counted. */
async function diffCount(db: PGlite, a: string, b: string) {
  const r = await rows(
    db,
    `select (select count(*) from (select * from public.${a} except all select * from public.${b}) x)::int
          + (select count(*) from (select * from public.${b} except all select * from public.${a}) y)::int as n`,
  )
  return r[0].n as number
}

const refreshCount = async (db: PGlite) =>
  (await rows(db, `select count(*)::int as n from public.pace_derived_refreshes where error is null`))[0].n as number

// ---------------------------------------------------------------------------
// Fixtures (times America/New_York)
// ---------------------------------------------------------------------------

const NY = 'America/New_York'
const ny = (local: string) => `${local} ${NY}`
const QA = 'Quality Assurance'
const IP = 'In Progress'

type Move = [at: string, from: string, to: string, author: string]
type Issue = {
  key: string
  type: string
  sp: number | null
  created: string
  priority?: string
  epicKey?: string
  creator?: string
}

function issueSql(i: Issue, moves: Move[], historyBase = 1) {
  const project = i.key.split('-')[0]
  const lit = (v: string | number | null | undefined) =>
    v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`
  const status = moves.length ? moves[moves.length - 1][2] : 'Open'
  let out = `insert into public.pace_jira_issues (issue_key, issue_id, project_key, issue_type, status, priority, summary,
      epic_key, creator_account_id, story_points, created_at, updated_at)
    values (${lit(i.key)}, ${lit(i.key)}, ${lit(project)}, ${lit(i.type)}, ${lit(status)}, ${lit(i.priority ?? 'Medium')},
      ${lit(i.key)}, ${lit(i.epicKey)}, ${lit(i.creator ?? 'acc-dev')}, ${lit(i.sp)}, '${ny(i.created)}', '${ny(i.created)}')
    on conflict (issue_key) do update set status = excluded.status;\n`
  moves.forEach(([at, from, to, author], idx) => {
    out += `insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, author_account_id,
        author_display_name, from_status, to_status)
      values (${lit(i.key)}, '${historyBase + idx}', '${ny(at)}', ${lit(author)}, ${lit(author + ' (jira)')}, ${lit(from)}, ${lit(to)});\n`
  })
  return out
}

const FIXTURES = [
  `insert into public.pace_people (jira_account_id, display_name, team, role, active_from, active_to) values
     ('qa-ana',  'Ana',  'PH', 'qa',      null,         null),
     ('qa-ben',  'Ben',  'US', 'qa',      null,         null),
     ('pm-cara', 'Cara', 'US', 'product', '2025-01-01', null);
   insert into public.pace_owner_overrides (issue_key, owner_account_id, reason) values ('PBSCR-20', 'pm-cara', 'test');`,
  issueSql({ key: 'PBSCR-100', type: 'Epic', sp: null, created: '2026-01-05 09:00' }, []),
  issueSql({ key: 'PBSCR-1', type: 'Story', sp: 5, created: '2026-03-02 09:00', epicKey: 'PBSCR-100' }, [
    ['2026-03-02 10:00', 'Open', IP, 'dev-x'],
    ['2026-03-03 10:00', IP, QA, 'dev-x'],
    ['2026-03-04 10:00', QA, IP, 'qa-ana'],
    ['2026-03-05 10:00', IP, QA, 'dev-x'],
    ['2026-03-09 10:00', QA, 'Push Staging', 'qa-ben'],
    ['2026-03-10 10:00', 'Push Staging', 'Done', 'deployer'],
  ]),
  issueSql({ key: 'PBSCR-2', type: 'Story', sp: null, created: '2026-03-02 09:00', priority: 'High' }, [
    ['2026-03-02 11:00', 'Open', IP, 'dev-x'],
    ['2026-03-03 12:00', IP, QA, 'dev-x'],
    ['2026-03-04 12:00', QA, IP, 'qa-ana'],
    ['2026-03-05 12:00', IP, QA, 'dev-x'],
  ]),
  issueSql({ key: 'PBSCR-3', type: 'Story', sp: 8, created: '2026-03-02 09:00', epicKey: 'PBSCR-100', priority: 'Critical' }, [
    ['2026-03-06 09:00', 'Open', QA, 'dev-x'],
    ['2026-03-11 09:00', QA, 'Done', 'qa-ana'],
    ['2026-03-12 09:00', 'Done', IP, 'dev-x'], // escaped defect
  ]),
  issueSql({ key: 'PBSCR-4', type: 'Bug', sp: 13, created: '2026-03-02 09:00' }, [['2026-03-09 09:00', 'Open', QA, 'dev-x']]),
  issueSql({ key: 'PBSCR-6', type: 'Bug', sp: 13, created: '2026-11-23 09:00' }, [
    ['2026-11-25 09:00', IP, QA, 'dev-x'],
    ['2026-11-30 09:00', QA, 'Done', 'qa-ana'],
  ]),
  issueSql({ key: 'APP-1', type: 'Bug', sp: 3, created: '2026-03-02 09:00' }, [
    ['2026-03-04 09:00', 'To Do', QA, 'dev-x'],
    ['2026-03-06 09:00', QA, 'Push App Staging', 'qa-ben'],
  ]),
  issueSql({ key: 'APP-2', type: 'Story', sp: 8, created: '2026-03-02 09:00' }, [
    ['2026-03-05 09:00', 'To Do', QA, 'dev-x'],
    ['2026-03-10 09:00', QA, 'Push Staging', 'qa-ana'],
  ]),
  issueSql({ key: 'PBSCR-20', type: 'Story', sp: 3, created: '2026-02-20 09:00', creator: 'pm-x' }, [
    ['2026-03-03 10:00', 'Elaboration', 'Open', 'pm-x'],
  ]),
  issueSql({ key: 'APP-20', type: 'Story', sp: 2, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-05 10:00', 'To Do', IP, 'dev-x'],
  ]),
].join('\n')

// A later ingest: a new ticket, and PBSCR-2 finally passes.
const SECOND_SYNC = [
  issueSql({ key: 'PBSCR-8', type: 'Story', sp: 2, created: '2026-03-09 09:00' }, [
    ['2026-03-09 12:00', 'Open', QA, 'dev-x'],
    ['2026-03-12 12:00', QA, 'Push Staging', 'qa-ana'],
  ]),
  issueSql({ key: 'PBSCR-2', type: 'Story', sp: null, created: '2026-03-02 09:00' }, [
    ['2026-03-11 15:00', QA, 'Push Staging', 'qa-ben'],
  ], 10),
].join('\n')

// ---------------------------------------------------------------------------

async function newDb() {
  const db = await PGlite.create({ extensions: { btree_gist } })
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  `)
  await db.exec(sql009)
  await db.exec(sql010)
  return db
}

/** Run the same SQL on both databases. */
async function both(plain: PGlite, mat: PGlite, sql: string) {
  await plain.exec(sql)
  await mat.exec(sql)
}

async function main() {
  const plain = await newDb()
  const mat = await newDb()

  console.log('Migration')

  await check('applies on top of 010 with no data, twice', async () => {
    const empty = await newDb()
    try {
      await empty.exec(sql011)
      await empty.exec(sql011)
      const r = await rows(empty, 'select count(*)::int as n from public.pace_transitions')
      assert.equal(r[0].n, 0)
      await empty.query(`select * from public.pace_qa_snapshot('w7', now())`)
    } finally {
      await empty.close()
    }
  })

  await both(plain, mat, FIXTURES)
  const before = await snapshot(mat)

  await check('applies with data present, twice; functions return what the plain views gave', async () => {
    await mat.exec(sql011)
    await mat.exec(sql011)
    const after = await snapshot(mat)
    for (const q of FUNCTION_CALLS) assert.equal(after[q], before[q], q)
    // Not trivial: PBSCR-1, PBSCR-3, APP-2 pass (APP-1 is only a candidate); PBSCR-2, PBSCR-4 in QA.
    const s = await rows(mat, `select tickets_passed, pushback_events, wip_tickets, t_cycle_count, escaped_defects
                               from public.pace_qa_snapshot_range('2026-03-01', '2026-04-01')`)
    assert.deepEqual(s[0], { tickets_passed: 3, pushback_events: 2, wip_tickets: 2, t_cycle_count: 2, escaped_defects: 1 })
  })

  await check('the five hot views are materialized; credit / ready events stay plain views', async () => {
    const r = await rows(
      mat,
      `select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = any($1) order by 1`,
      [[...MATVIEWS, ...PLAIN_VIEWS, ...MATVIEWS.map((v) => `${v}_source`)]],
    )
    const kind = Object.fromEntries(r.map((x) => [x.relname, x.relkind]))
    for (const v of MATVIEWS) {
      assert.equal(kind[v], 'm', v)
      assert.equal(kind[`${v}_source`], 'v', `${v}_source`)
    }
    for (const v of PLAIN_VIEWS) assert.equal(kind[v], 'v', v)
  })

  await check('each materialized view equals its source view', async () => {
    for (const v of MATVIEWS) assert.equal(await diffCount(mat, v, `${v}_source`), 0, v)
  })

  await check('each materialized view equals the plain 010 view in the other database', async () => {
    for (const v of MATVIEWS) {
      const a = JSON.stringify(await rows(mat, `select * from public.${v} order by 1, 2, 3`))
      const b = JSON.stringify(await rows(plain, `select * from public.${v} order by 1, 2, 3`))
      assert.equal(a, b, v)
    }
  })

  console.log('\nRefresh')

  await check('raw writes do not move the materialized views until a sync run finishes', async () => {
    await both(plain, mat, SECOND_SYNC)
    await mat.exec(`insert into public.pace_sync_runs (source, mode) values ('jira', 'incremental')`)
    await mat.exec(`update public.pace_sync_runs set transitions_upserted = 3 where finished_at is null`)
    const n = await refreshCount(mat)
    assert.equal(n, 0, 'no refresh yet')
    assert.ok((await diffCount(mat, 'pace_transitions', 'pace_transitions_source')) > 0, 'matview is stale')
    const stale = await snapshot(mat)
    for (const q of FUNCTION_CALLS) assert.equal(stale[q], before[q], `still the old numbers: ${q}`)
  })

  await check('finishing the sync run refreshes; outputs then match the plain views', async () => {
    await mat.exec(`update public.pace_sync_runs set status = 'success', finished_at = now() where finished_at is null`)
    assert.equal(await refreshCount(mat), 1)
    const r = await rows(mat, `select reason, duration_ms from public.pace_derived_refreshes`)
    assert.equal(r[0].reason, 'sync_run')
    for (const v of MATVIEWS) assert.equal(await diffCount(mat, v, `${v}_source`), 0, v)
    await assertSameOutputs(plain, mat, 'after sync')
    const s = await rows(mat, `select tickets_passed from public.pace_qa_snapshot_range('2026-03-01', '2026-04-01')`)
    assert.equal(s[0].tickets_passed, 5)
  })

  await check('updating an already finished run does not refresh again', async () => {
    await mat.exec(`update public.pace_sync_runs set error = 'note' where finished_at is not null`)
    assert.equal(await refreshCount(mat), 1)
  })

  await check('closing several runs in one statement refreshes once', async () => {
    await mat.exec(`insert into public.pace_sync_runs (source, mode) values ('jira', 'full'), ('jira', 'full')`)
    await mat.exec(`update public.pace_sync_runs set status = 'error', finished_at = now() where finished_at is null`)
    assert.equal(await refreshCount(mat), 2)
  })

  await check('soft delete + finished run: issue drops out on both', async () => {
    await both(plain, mat, `update public.pace_jira_issues set deleted_at = now() where issue_key = 'PBSCR-1'`)
    await mat.exec(`insert into public.pace_sync_runs (source, mode) values ('jira', 'full')`)
    await mat.exec(`update public.pace_sync_runs set status = 'success', finished_at = now() where finished_at is null`)
    await assertSameOutputs(plain, mat, 'after soft delete')
    await both(plain, mat, `update public.pace_jira_issues set deleted_at = null where issue_key = 'PBSCR-1'`)
    await mat.exec(`select public.pace_refresh_derived('test')`)
    await assertSameOutputs(plain, mat, 'after restore')
  })

  await check('pace_status_map and pace_business_holidays changes refresh on their own', async () => {
    const n = await refreshCount(mat)
    // Count Push App Staging as a pass on APP: APP-1 becomes a pass.
    await both(plain, mat, `insert into public.pace_status_map (project_key, status_name, stage) values ('APP', 'Push App Staging', 'qa_pass')`)
    assert.equal(await refreshCount(mat), n + 1)
    await both(plain, mat, `insert into public.pace_business_holidays (day, name) values ('2026-11-26', 'Thanksgiving'), ('2026-03-04', 'Test')`)
    assert.equal(await refreshCount(mat), n + 2)
    await assertSameOutputs(plain, mat, 'after config change')
    const s = await rows(mat, `select tickets_passed from public.pace_qa_snapshot_range('2026-03-01', '2026-04-01', 'APP')`)
    assert.equal(s[0].tickets_passed, 2)
  })

  await check('a failing refresh does not fail the sync-run update; it is logged', async () => {
    await mat.exec('begin')
    try {
      await mat.exec(`create or replace function public.pace_refresh_derived(p_reason text default 'manual')
                      returns void language plpgsql security definer set search_path = '' as
                      $$ begin raise exception 'boom'; end $$`)
      await mat.exec(`insert into public.pace_sync_runs (source, mode) values ('jira', 'incremental')`)
      await mat.exec(`update public.pace_sync_runs set status = 'success', finished_at = now() where finished_at is null`)
      const r = await rows(mat, `select count(*)::int as n from public.pace_sync_runs where finished_at is null`)
      assert.equal(r[0].n, 0, 'run closed')
      const e = await rows(mat, `select reason, error from public.pace_derived_refreshes where error is not null`)
      assert.equal(e.length, 1)
      assert.match(e[0].error as string, /boom/)
    } finally {
      await mat.exec('rollback')
    }
  })

  await check('the refresh keeps readers unblocked (CONCURRENTLY needs the unique indexes)', async () => {
    for (const v of MATVIEWS) {
      const r = await rows(
        mat,
        `select count(*)::int as n from pg_index x where x.indrelid = $1::regclass and x.indisunique and x.indpred is null`,
        [`public.${v}`],
      )
      assert.ok((r[0].n as number) >= 1, v)
    }
  })

  console.log('\nAccess')

  await check('anon and authenticated cannot read the materialized views, sources or log; service_role can', async () => {
    const rels = [...MATVIEWS, ...MATVIEWS.map((v) => `${v}_source`), 'pace_qa_credit_events', 'pace_prd_ready_events', 'pace_derived_refreshes']
    for (const role of ['anon', 'authenticated']) {
      await mat.exec(`set role ${role}`)
      try {
        for (const v of rels) {
          await assert.rejects(mat.query(`select count(*) from public.${v}`), /permission denied/, `${role} reads ${v}`)
        }
        await assert.rejects(mat.query(`select public.pace_refresh_derived()`), /permission denied/, `${role} refreshes`)
      } finally {
        await mat.exec('reset role')
      }
    }
    await mat.exec('set role service_role')
    try {
      for (const v of rels) await mat.query(`select count(*) from public.${v}`)
      for (const q of FUNCTION_CALLS) await mat.query(q)
      await mat.query(`select public.pace_refresh_derived('service_role')`)
    } finally {
      await mat.exec('reset role')
    }
    await assertSameOutputs(plain, mat, 'after service_role refresh')
  })

  await plain.close()
  await mat.close()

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
