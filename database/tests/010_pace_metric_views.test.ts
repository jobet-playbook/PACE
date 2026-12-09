/**
 * Tests for database/migrations/010_pace_metric_views.sql (on top of 009).
 *
 * Same PGlite harness as 009 (real Postgres in WASM, in memory):
 *
 *   npx tsx database/tests/010_pace_metric_views.test.ts
 *
 * Synthetic fixtures (all times America/New_York, March 2026 crosses the
 * 2026-03-08 spring DST change; Thanksgiving 2026-11-26 is a holiday):
 *
 *   PBSCR-1   5 SP, epic via parent    QA -> In Progress -> QA -> Push Staging -> Done
 *   PBSCR-2   unpointed, no epic, High QA -> In Progress -> QA, still in QA
 *   PBSCR-3   8 SP, epic via epic_key  Open -> QA -> Done
 *   PBSCR-4   13 SP, epic              -> QA, still in QA
 *   PBSCR-5   unpointed, no epic       -> QA -> Push Staging
 *   PBSCR-7   13 SP, epic              -> QA -> Push Staging
 *   PBSCR-6   13 SP bug, Thanksgiving  -> QA -> Done
 *   APP-1     3 SP                     -> QA -> Push App Staging (candidate, not a pass)
 *   APP-2     8 SP                     -> QA -> Push Staging
 *   PBSCR-2x / APP-2x                  Product "ready" fixtures
 *   PBSCR-30..32                       epic resolution via parent_issue_type
 *
 * Soft deletes are checked by setting deleted_at on PBSCR-1, PBSCR-2 and
 * PBSCR-20, then restoring them. Edge cases (same-timestamp moves, issues
 * that start in QA, repeat passes, odd story points, type/priority spelling,
 * roster stint changes) use temporary issues PBSCR-40.. or a rolled-back
 * transaction, so the shared fixtures above stay as they are.
 */
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS = join(__dirname, '..', 'migrations')
const sql009 = readFileSync(join(MIGRATIONS, '009_raw_jira_schema.sql'), 'utf8')
const sql010 = readFileSync(join(MIGRATIONS, '010_pace_metric_views.sql'), 'utf8')

const VIEWS = [
  'pace_status_stages',
  'pace_transitions',
  'pace_status_intervals',
  'pace_issues',
  'pace_qa_events',
  'pace_qa_credit_events',
  'pace_issue_milestones',
  'pace_time_to_done',
  'pace_prd_ready_events',
]
const FUNCTION_CALLS = [
  `select * from public.pace_qa_backlog('day', '2026-03-02', null, '2026-03-14 12:00 America/New_York')`,
  `select * from public.pace_qa_tester_passes('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_team_passes('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_to_pass('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_wip('2026-03-10 12:00 America/New_York')`,
  `select * from public.pace_qa_wip_by_epic('2026-03-10 12:00 America/New_York')`,
  `select * from public.pace_time_to_done_summary('project')`,
  `select * from public.pace_prd_ready_by_owner('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_period_window('month', '2026-03-13 17:00 America/New_York')`,
  `select * from public.pace_qa_snapshot_range('2026-03-01', '2026-04-01')`,
  `select * from public.pace_qa_snapshot('w7', '2026-03-13 17:00 America/New_York')`,
  `select * from public.pace_qa_leaderboard('week', '2026-03-13 17:00 America/New_York')`,
  `select * from public.pace_qa_trend('week', '1m', '2026-03-13 17:00 America/New_York')`,
  `select * from public.pace_qa_trend_periods('week', '1m', '2026-03-13 17:00 America/New_York')`,
  `select * from public.pace_qa_tester_trend('qa-ann', 'week', '1m', '2026-03-13 17:00 America/New_York')`,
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

/** Numbers come back as strings (numeric) or numbers; normalise. */
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

const NY = 'America/New_York'
const ny = (local: string) => `${local} ${NY}`

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Issue = {
  key: string
  type: string
  sp: number | null
  created: string // local NY
  priority?: string
  epicKey?: string
  parentKey?: string
  parentSummary?: string
  parentType?: string
  creator?: string
  summary?: string
  initial?: string // status before the first transition
}
type Move = [at: string, from: string, to: string, author: string]

function issueSql(i: Issue, moves: Move[]) {
  const project = i.key.split('-')[0]
  const status = moves.length ? moves[moves.length - 1][2] : (i.initial ?? 'Open')
  const lit = (v: string | number | null | undefined) =>
    v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`
  const lastAt = moves.length ? moves[moves.length - 1][0] : i.created
  let out = `insert into public.pace_jira_issues (issue_key, issue_id, project_key, issue_type, status, priority, summary,
      parent_key, parent_issue_type, parent_summary, epic_key, creator_account_id, story_points, created_at, updated_at)
    values (${lit(i.key)}, ${lit(i.key)}, ${lit(project)}, ${lit(i.type)}, ${lit(status)}, ${lit(i.priority ?? 'Medium')},
      ${lit(i.summary ?? i.key)}, ${lit(i.parentKey)}, ${lit(i.parentType)}, ${lit(i.parentSummary)}, ${lit(i.epicKey)}, ${lit(i.creator ?? 'acc-dev')},
      ${lit(i.sp)}, '${ny(i.created)}', '${ny(lastAt)}');\n`
  moves.forEach(([at, from, to, author], idx) => {
    out += `insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, author_account_id,
        author_display_name, from_status, to_status)
      values (${lit(i.key)}, 'h${idx + 1}', '${ny(at)}', ${lit(author)}, ${lit(author + ' (jira)')}, ${lit(from)}, ${lit(to)});\n`
  })
  return out
}

/** Insert temporary issues, run fn, then delete them (transitions cascade). */
async function withIssues(db: PGlite, sql: string, keys: string[], fn: () => Promise<void>) {
  await db.exec(sql)
  try {
    await fn()
  } finally {
    await db.query('delete from public.pace_jira_issues where issue_key = any($1)', [keys])
  }
}

/** Run fn inside a transaction that is always rolled back. */
async function rolledBack(db: PGlite, fn: () => Promise<void>) {
  await db.exec('begin')
  try {
    await fn()
  } finally {
    await db.exec('rollback')
  }
}

const QA = 'Quality Assurance'
const IP = 'In Progress'

const FIXTURES = [
  `insert into public.pace_people (jira_account_id, display_name, team, role, active_from, active_to) values
     ('qa-ana',  'Ana',  'PH', 'qa',      null,         null),
     ('qa-ben',  'Ben',  'US', 'qa',      null,         null),
     ('pm-cara', 'Cara', 'US', 'product', '2025-01-01', null),
     ('pm-dan',  'Dan',  'US', 'product', '2025-01-01', '2026-03-01'),
     ('pm-eve',  'Eve',  'PH', 'product', '2025-06-01', null);
   insert into public.pace_business_holidays (day, name) values ('2026-11-26', 'Thanksgiving');
   insert into public.pace_owner_overrides (issue_key, owner_account_id, reason) values ('PBSCR-23', 'pm-eve', 'test');`,
  issueSql({ key: 'PBSCR-100', type: 'Epic', sp: null, created: '2026-01-05 09:00', summary: 'Checkout revamp' }, []),
  issueSql({ key: 'PBSCR-1', type: 'Story', sp: 5, created: '2026-03-02 09:00', parentKey: 'PBSCR-100', parentType: 'Epic', parentSummary: 'Checkout revamp' }, [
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
  issueSql({ key: 'PBSCR-3', type: 'Story', sp: 8, created: '2026-03-02 09:00', epicKey: 'PBSCR-100', priority: 'Low' }, [
    ['2026-03-06 09:00', 'Open', QA, 'dev-x'],
    ['2026-03-11 09:00', QA, 'Done', 'qa-ana'],
  ]),
  issueSql({ key: 'PBSCR-4', type: 'Story', sp: 13, created: '2026-03-02 09:00', parentKey: 'PBSCR-100', priority: 'Low' }, [
    ['2026-03-09 09:00', 'Open', QA, 'dev-x'],
  ]),
  issueSql({ key: 'PBSCR-5', type: 'Story', sp: null, created: '2026-03-02 09:00' }, [
    ['2026-03-09 09:00', IP, QA, 'dev-x'],
    ['2026-03-12 09:00', QA, 'Push Staging', 'qa-ben'],
  ]),
  issueSql({ key: 'PBSCR-7', type: 'Story', sp: 13, created: '2026-03-02 09:00', parentKey: 'PBSCR-100' }, [
    ['2026-03-02 10:00', 'Open', QA, 'dev-x'],
    ['2026-03-11 12:00', QA, 'Push Staging', 'qa-ana'],
  ]),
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
  // Product "ready" fixtures (none of these touch QA).
  issueSql({ key: 'PBSCR-20', type: 'Story', sp: 3, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-03 10:00', 'Elaboration', 'Open', 'pm-x'],
  ]),
  issueSql({ key: 'PBSCR-21', type: 'Bug', sp: null, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-04 10:00', 'Elaboration', 'Open', 'pm-x'],
    ['2026-03-05 10:00', 'Open', 'Elaboration', 'pm-x'],
    ['2026-03-10 10:00', 'Elaboration', 'Open', 'pm-x'],
  ]),
  issueSql({ key: 'PBSCR-22', type: 'Story', sp: 5, created: '2026-02-20 09:00', creator: 'pm-dan' }, [
    ['2026-03-04 10:00', 'Elaboration', 'Open', 'pm-x'],
  ]),
  issueSql({ key: 'PBSCR-23', type: 'Story', sp: 8, created: '2026-02-20 09:00', creator: 'pm-dan' }, [
    ['2026-03-05 10:00', 'Elaboration', 'Open', 'pm-x'],
  ]),
  issueSql({ key: 'PBSCR-24', type: 'Story', sp: 2, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-05 10:00', 'Elaboration', IP, 'pm-x'],
  ]),
  issueSql({ key: 'APP-20', type: 'Story', sp: 2, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-05 10:00', 'To Do', IP, 'dev-x'],
  ]),
  issueSql({ key: 'APP-21', type: 'Story', sp: 5, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-03 10:00', 'Elaboration', 'To Do', 'pm-x'],
    ['2026-03-10 10:00', 'To Do', IP, 'dev-x'],
  ]),
  issueSql({ key: 'APP-22', type: 'Bug', sp: 1, created: '2026-02-20 09:00', creator: 'pm-cara' }, [
    ['2026-03-03 10:00', IP, 'APP Code Review', 'dev-x'],
    ['2026-03-04 10:00', 'APP Code Review', IP, 'dev-x'],
  ]),
  // Epic resolution via parent_issue_type (no transitions).
  issueSql({ key: 'PBSCR-30', type: 'Story', sp: 1, created: '2026-03-02 09:00', parentKey: 'PBSCR-900',
    parentType: 'Epic', parentSummary: 'Remote epic' }, []),
  issueSql({ key: 'PBSCR-31', type: 'Sub-task', sp: 1, created: '2026-03-02 09:00', parentKey: 'PBSCR-1',
    parentType: 'Story', parentSummary: 'PBSCR-1' }, []),
  issueSql({ key: 'PBSCR-32', type: 'Sub-task', sp: 1, created: '2026-03-02 09:00', parentKey: 'PBSCR-901',
    parentType: 'Story', parentSummary: 'Story not ingested' }, []),
].join('\n')

// ---------------------------------------------------------------------------

async function main() {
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

  console.log('Migration')

  await check('applies on top of 009, twice (empty database)', async () => {
    await db.exec(sql010)
    await db.exec(sql010)
  })

  await check('views are security_invoker', async () => {
    const r = await rows(
      db,
      `select c.relname, c.reloptions from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'v' and c.relname = any($1)`,
      [VIEWS],
    )
    assert.equal(r.length, VIEWS.length)
    for (const v of r) {
      assert.ok((v.reloptions as string[] | null)?.includes('security_invoker=true'), `${v.relname} not security_invoker`)
    }
  })

  await check('loads fixtures, then re-applies with data present', async () => {
    await db.exec(FIXTURES)
    await db.exec(sql010)
    const r = await rows(db, 'select count(*)::int as n from public.pace_jira_issues')
    assert.equal(r[0].n, 21)
  })

  console.log('\nBase views')

  await check('pace_issues: epic resolution, size buckets, owner override', async () => {
    const r = await rows(
      db,
      `select issue_key, epic_key, epic_name, size_bucket, owner_account_id, owner_source
       from public.pace_issues where issue_key = any($1) order by issue_key`,
      [['PBSCR-1', 'PBSCR-2', 'PBSCR-3', 'PBSCR-4', 'APP-1', 'PBSCR-23']],
    )
    const by = Object.fromEntries(r.map((x) => [x.issue_key, x]))
    assert.equal(by['PBSCR-1'].epic_key, 'PBSCR-100')
    assert.equal(by['PBSCR-1'].epic_name, 'Checkout revamp')
    assert.equal(by['PBSCR-3'].epic_key, 'PBSCR-100')
    assert.equal(by['PBSCR-2'].epic_key, null)
    assert.equal(by['PBSCR-1'].size_bucket, '4-7')
    assert.equal(by['PBSCR-2'].size_bucket, 'unpointed')
    assert.equal(by['PBSCR-3'].size_bucket, '8-12')
    assert.equal(by['PBSCR-4'].size_bucket, '13+')
    assert.equal(by['APP-1'].size_bucket, '1-3')
    assert.equal(by['PBSCR-23'].owner_account_id, 'pm-eve')
    assert.equal(by['PBSCR-23'].owner_source, 'override')
  })

  await check('size buckets follow floor(SP): 0 and fractions below 1 are <1, labels match ranges', async () => {
    const sps: [string, number][] = [['PBSCR-44', 0], ['PBSCR-45', 0.5], ['PBSCR-46', 3.5], ['PBSCR-47', 7], ['PBSCR-48', 12.5]]
    await withIssues(
      db,
      sps.map(([key, sp]) => issueSql({ key, type: 'Story', sp, created: '2026-03-02 09:00' }, [])).join('\n'),
      sps.map(([k]) => k),
      async () => {
        const r = await rows(db, `select issue_key, size_bucket from public.pace_issues where issue_key = any($1) order by 1`, [
          sps.map(([k]) => k),
        ])
        assert.deepEqual(
          r.map((x) => [x.issue_key, x.size_bucket]),
          [['PBSCR-44', '<1'], ['PBSCR-45', '<1'], ['PBSCR-46', '1-3'], ['PBSCR-47', '4-7'], ['PBSCR-48', '8-12']],
        )
      },
    )
  })

  await check('pace_issues: parent_issue_type decides the epic', async () => {
    const r = await rows(
      db,
      `select issue_key, epic_key, epic_name from public.pace_issues where issue_key = any($1) order by issue_key`,
      [['PBSCR-30', 'PBSCR-31', 'PBSCR-32']],
    )
    assert.deepEqual(
      r.map((x) => [x.issue_key, x.epic_key, x.epic_name]),
      [
        ['PBSCR-30', 'PBSCR-900', 'Remote epic'], // Epic parent, not ingested
        ['PBSCR-31', 'PBSCR-100', 'Checkout revamp'], // Story parent -> its epic
        ['PBSCR-32', null, null], // Story parent not ingested: not taken for an epic
      ],
    )
  })

  await check('pace_status_intervals: bouncing ticket has two QA stints, the last one open', async () => {
    const r = await rows(
      db,
      `select entered_at, left_at from public.pace_status_intervals
       where issue_key = 'PBSCR-2' and is_qa order by seq`,
    )
    assert.equal(r.length, 2)
    assert.equal(new Date(r[1].entered_at as string).toISOString(), '2026-03-05T17:00:00.000Z')
    assert.equal(r[1].left_at, null)
  })

  await check('same changed_at: history_id orders as a number (h9 before h10)', async () => {
    await withIssues(
      db,
      `${issueSql({ key: 'PBSCR-41', type: 'Story', sp: 2, created: '2026-03-02 09:00' }, [])}
       update public.pace_jira_issues set status = 'Push Staging' where issue_key = 'PBSCR-41';
       insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, author_account_id, from_status, to_status)
       values ('PBSCR-41', '10', '${ny('2026-03-03 10:00')}', 'qa-ana', '${QA}', 'Push Staging'),
              ('PBSCR-41', '9',  '${ny('2026-03-03 10:00')}', 'dev-x', 'Open', '${QA}');`,
      ['PBSCR-41'],
      async () => {
        const t = await rows(db, `select seq, history_id from public.pace_transitions where issue_key = 'PBSCR-41' order by seq`)
        assert.deepEqual(t.map((x) => [num(x.seq), x.history_id]), [[1, '9'], [2, '10']])
        const iv = await rows(
          db,
          `select status_name, left_at from public.pace_status_intervals where issue_key = 'PBSCR-41' order by seq desc limit 1`,
        )
        assert.deepEqual([iv[0].status_name, iv[0].left_at], ['Push Staging', null])
        const ev = await rows(db, `select event, pass_count from public.pace_qa_events where issue_key = 'PBSCR-41' order by seq`)
        assert.deepEqual(ev.map((x) => [x.event, x.pass_count]), [['entry', null], ['pass', 1]])
      },
    )
  })

  console.log('\nQA events')

  await check('bouncing ticket PBSCR-1: two entries, one pushback (Ana), one pass (Ben)', async () => {
    const r = await rows(
      db,
      `select event, author_account_id from public.pace_qa_events where issue_key = 'PBSCR-1' order by changed_at`,
    )
    assert.deepEqual(
      r.map((x) => `${x.event}:${x.author_account_id}`),
      ['entry:dev-x', 'pushback:qa-ana', 'entry:dev-x', 'pass:qa-ben'],
    )
  })

  await check('Pace SP: pass_count = pushbacks in the cycle + 1, pace_sp = SP / pass_count', async () => {
    const r = await rows(db, `select pass_count, pace_sp from public.pace_qa_events where issue_key = 'PBSCR-1' and event = 'pass'`)
    assert.deepEqual([r[0].pass_count, num(r[0].pace_sp)], [2, 2.5])
    const unp = await rows(db, `select pass_count, pace_sp from public.pace_qa_events where issue_key = 'PBSCR-5' and event = 'pass'`)
    assert.deepEqual([unp[0].pass_count, unp[0].pace_sp], [1, null])
    // Two QA cycles: the second pass counts only the pushback after the first pass.
    await withIssues(
      db,
      issueSql({ key: 'PBSCR-49', type: 'Story', sp: 6, created: '2026-03-02 09:00' }, [
        ['2026-03-02 10:00', 'Open', QA, 'dev-x'],
        ['2026-03-02 12:00', QA, IP, 'qa-ana'],
        ['2026-03-02 14:00', IP, QA, 'dev-x'],
        ['2026-03-03 09:00', QA, 'Push Staging', 'qa-ana'],
        ['2026-03-04 09:00', 'Push Staging', QA, 'dev-x'],
        ['2026-03-04 12:00', QA, IP, 'qa-ana'],
        ['2026-03-04 15:00', IP, QA, 'dev-x'],
        ['2026-03-05 09:00', QA, IP, 'qa-ana'],
        ['2026-03-05 12:00', IP, QA, 'dev-x'],
        ['2026-03-06 09:00', QA, 'Done', 'qa-ben'],
      ]),
      ['PBSCR-49'],
      async () => {
        const p = await rows(
          db,
          `select pass_count, pace_sp from public.pace_qa_events where issue_key = 'PBSCR-49' and event = 'pass' order by seq`,
        )
        assert.deepEqual(p.map((x) => [x.pass_count, num(x.pace_sp)]), [[2, 3], [3, 2]])
      },
    )
  })

  await check('qa_pass_candidate (Push App Staging) is not a pass by default', async () => {
    const r = await rows(db, `select event from public.pace_qa_events where issue_key = 'APP-1' order by changed_at`)
    assert.deepEqual(r.map((x) => x.event), ['entry'])
  })

  console.log('\nQA backlog over time')

  const asOf = ny('2026-03-14 12:00')

  await check('day grain: end-of-day backlog and passes', async () => {
    const r = await rows(
      db,
      `select period_start::text as d, backlog, passes from public.pace_qa_backlog('day', '2026-03-02', null, $1)`,
      [asOf],
    )
    const got = Object.fromEntries(r.map((x) => [x.d, [x.backlog, x.passes]]))
    assert.deepEqual(got, {
      '2026-03-02': [1, 0],
      '2026-03-03': [3, 0],
      '2026-03-04': [2, 0],
      '2026-03-05': [5, 0],
      '2026-03-06': [5, 0],
      '2026-03-07': [5, 0],
      '2026-03-08': [5, 0],
      '2026-03-09': [6, 1],
      '2026-03-10': [5, 1],
      '2026-03-11': [3, 2],
      '2026-03-12': [2, 1],
      '2026-03-13': [2, 0],
      '2026-03-14': [2, 0],
    })
  })

  await check('week grain: aligns to Monday, clips the current week to as_of, weeks of output', async () => {
    const r = await rows(
      db,
      `select period_start::text as s, period_end::text as e, snapshot_at, backlog, backlog_sp, backlog_unpointed,
              passes, passes_trailing_4w, avg_weekly_passes_4w, weeks_of_output
       from public.pace_qa_backlog('week', '2026-03-04', null, $1)`,
      [asOf],
    )
    assert.equal(r.length, 2)
    assert.equal(r[0].s, '2026-03-02')
    assert.equal(r[0].e, '2026-03-09')
    assert.equal(r[0].backlog, 5)
    assert.equal(r[0].passes, 0)
    assert.equal(r[0].weeks_of_output, null, 'no passes yet: ratio is NULL, not a division error')
    assert.equal(new Date(r[1].snapshot_at as string).toISOString(), '2026-03-14T16:00:00.000Z')
    // PBSCR-2 (unpointed) and PBSCR-4 (13 SP) still in QA.
    assert.deepEqual([r[1].backlog, num(r[1].backlog_sp), r[1].backlog_unpointed], [2, 13, 1])
    assert.equal(r[1].passes, 5)
    assert.equal(r[1].passes_trailing_4w, 5)
    assert.equal(num(r[1].avg_weekly_passes_4w), 1.25)
    assert.equal(num(r[1].weeks_of_output), 1.6)
  })

  await check('project filter', async () => {
    const q = `select backlog, passes, weeks_of_output
               from public.pace_qa_backlog('week', '2026-03-09', $1, $2)`
    const pb = (await rows(db, q, ['PBSCR', asOf]))[0]
    assert.deepEqual([pb.backlog, pb.passes, num(pb.weeks_of_output)], [2, 4, 2])
    const app = (await rows(db, q, ['APP', asOf]))[0]
    assert.deepEqual([app.backlog, app.passes, num(app.weeks_of_output)], [0, 1, 0])
  })

  await check('unknown grain raises', async () => {
    await assert.rejects(db.query(`select * from public.pace_qa_backlog('month')`), /unknown grain/)
  })

  console.log('\nQA passes per tester')

  const testers = async (start: string, end: string, project: string | null = null) =>
    Object.fromEntries(
      (
        await rows(db, 'select * from public.pace_qa_tester_passes($1, $2, $3)', [start, end, project])
      ).map((x) => [x.author_account_id, x]),
    )

  await check('passes, pushbacks, SP >= 8 / >= 13 shares over pointed passes, unpointed, team', async () => {
    const t = await testers(ny('2026-03-02 00:00'), ny('2026-03-14 00:00'))
    assert.deepEqual(Object.keys(t).sort(), ['qa-ana', 'qa-ben'])
    const ana = t['qa-ana']
    assert.deepEqual(
      [ana.display_name, ana.team, ana.role, ana.on_roster, ana.passes, ana.pushbacks, num(ana.pass_sp)],
      ['Ana', 'PH', 'qa', true, 3, 2, 29],
    )
    assert.equal(num(ana.pace_sp), 29)
    assert.deepEqual(
      [ana.pointed_passes, ana.unpointed_passes, ana.passes_sp_ge8, num(ana.share_sp_ge8), ana.passes_sp_ge13, num(ana.share_sp_ge13)],
      [3, 0, 3, 1, 1, 0.3333],
    )
    const ben = t['qa-ben']
    assert.deepEqual(
      [ben.team, ben.passes, ben.pushbacks, num(ben.pass_sp), ben.pointed_passes, ben.unpointed_passes, ben.passes_sp_ge8, num(ben.share_sp_ge8)],
      ['US', 2, 0, 5, 1, 1, 0, 0],
    )
    assert.equal(num(ben.pace_sp), 2.5) // PBSCR-1: 5 SP / (1 pushback + 1); PBSCR-5 unpointed adds nothing
  })

  await check('roster stint is resolved per event: a mid-window change splits the tester by team', async () => {
    await rolledBack(db, async () => {
      // Ana leaves PH on 03-09 and joins US the same day; her pushbacks are 03-04, her passes 03-10/03-11.
      await db.exec(`update public.pace_people set active_to = '2026-03-09' where jira_account_id = 'qa-ana';
                     insert into public.pace_people (jira_account_id, display_name, team, role, active_from)
                     values ('qa-ana', 'Ana', 'US', 'qa', '2026-03-09')`)
      const r = await rows(
        db,
        `select author_account_id, team, passes, pushbacks from public.pace_qa_tester_passes($1, $2)
         where author_account_id = 'qa-ana' order by team`,
        [ny('2026-03-02 00:00'), ny('2026-03-14 00:00')],
      )
      assert.deepEqual(r.map((x) => [x.team, x.passes, x.pushbacks]), [['PH', 0, 2], ['US', 3, 0]])
      const teams = await rows(db, `select team, testers, passes, pushbacks from public.pace_qa_team_passes($1, $2)`, [
        ny('2026-03-02 00:00'),
        ny('2026-03-14 00:00'),
      ])
      assert.deepEqual(teams.map((x) => [x.team, x.testers, x.passes, x.pushbacks]), [['US', 2, 5, 0], ['PH', 1, 0, 2]])
    })
  })

  await check('team rollup: same aggregates per team, off-roster authors under Other', async () => {
    const q = `select * from public.pace_qa_team_passes($1, $2)`
    const args = [ny('2026-03-02 00:00'), ny('2026-03-14 00:00')]
    const r = await rows(db, q, args)
    assert.deepEqual(
      r.map((x) => [x.team, x.testers, x.passes, x.pushbacks, num(x.pass_sp), x.pointed_passes, x.unpointed_passes,
        x.passes_sp_ge8, num(x.share_sp_ge8), x.passes_sp_ge13, num(x.share_sp_ge13), num(x.pace_sp)]),
      [
        ['PH', 1, 3, 2, 29, 3, 0, 3, 1, 1, 0.3333, 29],
        ['US', 1, 2, 0, 5, 1, 1, 0, 0, 0, 0, 2.5],
      ],
    )
    await rolledBack(db, async () => {
      // Ana's stint ends on 03-09: her later passes fall to Other, listed last.
      await db.exec(`update public.pace_people set active_to = '2026-03-09' where jira_account_id = 'qa-ana'`)
      const o = await rows(db, q, args)
      assert.deepEqual(o.map((x) => [x.team, x.passes, x.pushbacks]), [['US', 2, 0], ['PH', 0, 2], ['Other', 3, 0]])
      const ana = await rows(
        db,
        `select display_name, team, on_roster, passes from public.pace_qa_tester_passes($1, $2)
         where author_account_id = 'qa-ana' and not on_roster`,
        args,
      )
      assert.deepEqual(ana.map((x) => [x.display_name, x.team, x.on_roster, x.passes]), [['qa-ana (jira)', null, false, 3]])
    })
  })

  await check('project filter (APP only)', async () => {
    const t = await testers(ny('2026-03-02 00:00'), ny('2026-03-14 00:00'), 'APP')
    assert.deepEqual(Object.keys(t), ['qa-ana'])
    assert.equal(t['qa-ana'].passes, 1)
  })

  await check('w7 / prior_w7 via pace_window (AI-462 core metric)', async () => {
    const q = `select t.author_account_id, t.passes, t.pushbacks
               from public.pace_window($1, $2::timestamptz) w,
                    public.pace_qa_tester_passes(w.window_start, w.window_end) t order by 1`
    // Fri 03-13 18:00: w7 = Thu 03-05 00:00 -> as_of; prior_w7 = Tue 02-24 -> Thu 03-05.
    const w7 = await rows(db, q, ['w7', ny('2026-03-13 18:00')])
    assert.deepEqual(w7.map((x) => [x.author_account_id, x.passes, x.pushbacks]), [['qa-ana', 3, 0], ['qa-ben', 2, 0]])
    const prior = await rows(db, q, ['prior_w7', ny('2026-03-13 18:00')])
    assert.deepEqual(prior.map((x) => [x.author_account_id, x.passes, x.pushbacks]), [['qa-ana', 0, 2]])
  })

  await check('pass switch: flipping pace_qa_pass_includes_candidates() counts Push App Staging', async () => {
    await db.exec(`create or replace function public.pace_qa_pass_includes_candidates()
                   returns boolean language sql immutable set search_path = '' as $$ select true $$`)
    try {
      const t = await testers(ny('2026-03-02 00:00'), ny('2026-03-14 00:00'))
      assert.equal(t['qa-ben'].passes, 3)
    } finally {
      await db.exec(sql010) // re-apply restores the default (false)
    }
    const t = await testers(ny('2026-03-02 00:00'), ny('2026-03-14 00:00'))
    assert.equal(t['qa-ben'].passes, 2)
  })

  console.log('\nQA WIP and epics')

  await check('WIP age counts from the last QA entry (bounced ticket), aging and critical', async () => {
    const r = await rows(db, `select * from public.pace_qa_wip($1)`, [ny('2026-03-12 12:00')])
    const by = Object.fromEntries(r.map((x) => [x.issue_key, x]))
    assert.deepEqual(Object.keys(by).sort(), ['PBSCR-2', 'PBSCR-4'])
    // Thu 03-05 12:00 -> Thu 03-12 12:00 across DST = 5.0, not from the first entry (03-03).
    assert.equal(num(by['PBSCR-2'].age_business_days), 5)
    assert.equal(by['PBSCR-2'].is_aging, true)
    assert.equal(by['PBSCR-2'].is_critical, true)
    assert.equal(num(by['PBSCR-4'].age_business_days), 3.125)
    assert.equal(by['PBSCR-4'].is_critical, false)
  })

  await check('epics with most tickets in QA; no epic grouped; SP null-safe', async () => {
    const r = await rows(db, `select * from public.pace_qa_wip_by_epic($1)`, [ny('2026-03-10 12:00')])
    assert.equal(r.length, 2)
    assert.deepEqual(
      [r[0].epic_key, r[0].epic_name, r[0].tickets_in_qa, r[0].aging_count, num(r[0].sp_total), r[0].unpointed,
        num(r[0].oldest_age_business_days)],
      ['PBSCR-100', 'Checkout revamp', 3, 1, 34, 0, 6.083333],
    )
    assert.deepEqual(
      [r[1].epic_key, r[1].epic_name, r[1].tickets_in_qa, r[1].aging_count, r[1].sp_total, r[1].unpointed,
        num(r[1].oldest_age_business_days)],
      [null, 'No epic', 2, 1, null, 2, 3],
    )
    const app = await rows(db, `select * from public.pace_qa_wip_by_epic($1, 'APP')`, [ny('2026-03-10 12:00')])
    assert.equal(app.length, 0)
  })

  await check('epics stuck in QA: ordered by aging_count before ticket count', async () => {
    const stuck = ['PBSCR-42', 'PBSCR-43']
    await withIssues(
      db,
      stuck
        .map((key) => issueSql({ key, type: 'Story', sp: 2, created: '2026-03-02 09:00', epicKey: 'PBSCR-950' }, [
          ['2026-03-02 10:00', 'Open', QA, 'dev-x'],
        ]))
        .join('\n'),
      stuck,
      async () => {
        const r = await rows(db, `select * from public.pace_qa_wip_by_epic($1)`, [ny('2026-03-10 12:00')])
        assert.deepEqual(
          r.map((x) => [x.epic_key, x.tickets_in_qa, x.aging_count]),
          [['PBSCR-950', 2, 2], ['PBSCR-100', 3, 1], [null, 2, 1]],
        )
      },
    )
  })

  console.log('\nTime to done')

  await check('per issue: created -> done and first QA -> first pass (DST and holiday)', async () => {
    const r = await rows(
      db,
      `select issue_key, created_to_done_business_days as c, to_qa_business_days as t, qa_to_pass_business_days as q
       from public.pace_time_to_done order by issue_key`,
    )
    assert.deepEqual(
      r.map((x) => [x.issue_key, num(x.c), num(x.t), num(x.q)]),
      [
        ['PBSCR-1', 6.041667, 1.041667, 4], // spring DST weekend; bounce does not reset first QA entry
        ['PBSCR-3', 7, 4, 3],
        ['PBSCR-6', 4, 2, 2], // Thanksgiving skipped
      ],
    )
  })

  await check('summary by project, size and type with p50/p90', async () => {
    const byProject = await rows(db, `select * from public.pace_time_to_done_summary('project')`)
    assert.deepEqual(
      byProject.map((x) => [x.group_key, x.done_count, num(x.created_to_done_p50), num(x.created_to_done_p90),
        x.to_qa_measured_count, num(x.to_qa_p50), num(x.to_qa_p90),
        x.qa_measured_count, num(x.qa_to_pass_p50), num(x.qa_to_pass_p90)]),
      [['PBSCR', 3, 6.04, 6.81, 3, 2, 3.6, 3, 3, 3.8]],
    )
    const bySize = await rows(db, `select group_key, done_count from public.pace_time_to_done_summary('size')`)
    assert.deepEqual(bySize.map((x) => [x.group_key, x.done_count]), [['4-7', 1], ['8-12', 1], ['13+', 1]])
    const byType = await rows(
      db,
      `select group_key, done_count from public.pace_time_to_done_summary('type', $1, $2)`,
      [ny('2026-03-01 00:00'), ny('2026-04-01 00:00')],
    )
    assert.deepEqual(byType.map((x) => [x.group_key, x.done_count]), [['Story', 2]])
    await assert.rejects(db.query(`select * from public.pace_time_to_done_summary('assignee')`), /unknown group_by/)
  })

  await check('summary merges issue type and priority case- and space-insensitively', async () => {
    const keys = ['PBSCR-50', 'PBSCR-51']
    await withIssues(
      db,
      issueSql({ key: 'PBSCR-50', type: 'Critical bug', priority: 'high', sp: 1, created: '2026-03-02 09:00' }, [
        ['2026-03-03 09:00', 'Open', 'Done', 'dev-x'],
      ]) +
        issueSql({ key: 'PBSCR-51', type: ' Critical Bug', priority: 'High ', sp: 1, created: '2026-03-02 09:00' }, [
          ['2026-03-04 09:00', 'Open', 'Done', 'dev-x'],
        ]),
      keys,
      async () => {
        const win = [ny('2026-03-01 00:00'), ny('2026-04-01 00:00')]
        const t = await rows(db, `select group_key, done_count from public.pace_time_to_done_summary('type', $1, $2)`, win)
        assert.deepEqual(t.map((x) => [x.group_key, x.done_count]), [['Critical Bug', 2], ['Story', 2]])
        const p = await rows(db, `select group_key, done_count from public.pace_time_to_done_summary('priority', $1, $2)`, win)
        assert.deepEqual(p.map((x) => [x.group_key, x.done_count]), [['High', 2], ['Low', 1], ['Medium', 1]])
      },
    )
  })

  await check('issue already in QA at creation: QA starts at created_at, first pass never before it', async () => {
    // Starts in QA, passes 03-03, comes back 03-04, passes again (Done) 03-06. With "first QA
    // entry" alone, QA would start 03-04, after the first pass: a negative duration.
    await withIssues(
      db,
      issueSql({ key: 'PBSCR-40', type: 'Story', sp: 6, created: '2026-03-02 09:00' }, [
        ['2026-03-03 09:00', QA, 'Push Staging', 'qa-ana'],
        ['2026-03-04 09:00', 'Push Staging', QA, 'dev-x'],
        ['2026-03-06 09:00', QA, 'Done', 'qa-ben'],
      ]),
      ['PBSCR-40'],
      async () => {
        const r = await rows(
          db,
          `select started_in_qa, first_qa_at, first_pass_at, created_to_done_business_days as c,
                  to_qa_business_days as t, qa_to_pass_business_days as q
           from public.pace_time_to_done where issue_key = 'PBSCR-40'`,
        )
        assert.equal(r[0].started_in_qa, true)
        assert.equal(new Date(r[0].first_qa_at as string).toISOString(), '2026-03-02T14:00:00.000Z')
        assert.equal(new Date(r[0].first_pass_at as string).toISOString(), '2026-03-03T14:00:00.000Z')
        assert.deepEqual([num(r[0].c), num(r[0].t), num(r[0].q)], [4, 0, 1])
      },
    )
  })

  await check('pace_qa_to_pass: measured to the pass inside the window, not the first or latest pass', async () => {
    await withIssues(
      db,
      issueSql({ key: 'PBSCR-40', type: 'Story', sp: 6, created: '2026-03-02 09:00' }, [
        ['2026-03-03 09:00', QA, 'Push Staging', 'qa-ana'],
        ['2026-03-04 09:00', 'Push Staging', QA, 'dev-x'],
        ['2026-03-05 09:00', QA, IP, 'qa-ana'],
        ['2026-03-05 12:00', IP, QA, 'dev-x'],
        ['2026-03-06 09:00', QA, 'Done', 'qa-ben'],
      ]),
      ['PBSCR-40'],
      async () => {
        const q = `select issue_key, passed_by_account_id as by, pass_count, pace_sp, to_qa_business_days as t,
                          qa_to_pass_business_days as d
                   from public.pace_qa_to_pass($1, $2) where issue_key = $3`
        const late = await rows(db, q, [ny('2026-03-06 00:00'), ny('2026-03-07 00:00'), 'PBSCR-40'])
        assert.deepEqual(late.map((x) => [x.by, x.pass_count, num(x.pace_sp), num(x.t), num(x.d)]), [['qa-ben', 2, 3, 0, 4]])
        const early = await rows(db, q, [ny('2026-03-03 00:00'), ny('2026-03-04 00:00'), 'PBSCR-40'])
        assert.deepEqual(early.map((x) => [x.by, x.pass_count, num(x.d)]), [['qa-ana', 1, 1]])
        // Two passes in one window: the first one in the window.
        const both = await rows(db, q, [ny('2026-03-01 00:00'), ny('2026-04-01 00:00'), 'PBSCR-40'])
        assert.deepEqual(both.map((x) => [x.by, num(x.d)]), [['qa-ana', 1]])
        const all = await rows(db, `select issue_key from public.pace_qa_to_pass($1, $2)`, [
          ny('2026-03-02 00:00'),
          ny('2026-03-14 00:00'),
        ])
        assert.deepEqual(all.map((x) => x.issue_key), ['APP-2', 'PBSCR-1', 'PBSCR-3', 'PBSCR-40', 'PBSCR-5', 'PBSCR-7'])
      },
    )
  })

  console.log('\nQA tab: snapshot, leaderboard, trend, issue lists')

  // Hand-checked over [Mon 03-02, Sat 03-14). All fixtures below are created
  // Mon 03-02 09:00; business days are 24h fractions of local days.
  const KPI = `tickets_passed, sp_passed, unpointed_passed, pace_sp, pass_events, pushback_events, return_rate_pct,
               assigned_tickets, assigned_sp, assigned_unpointed, q_cycle_bd, q_cycle_count, t_cycle_bd, t_cycle_count,
               r_age_bd, r_age_count, escaped_defects, critical_bugs_open, critical_bugs_resolved,
               wip_tickets, wip_sp, wip_unpointed, wip_aging`
  const kpi = (r: Row) =>
    KPI.split(',').map((c) => {
      const v = r[c.trim()]
      return typeof v === 'boolean' ? v : num(v)
    })

  await check('snapshot over a range: throughput, pace, volume, cycles, R-Age, return rate', async () => {
    const r = await rows(db, `select ${KPI} from public.pace_qa_snapshot_range($1, $2)`, [
      ny('2026-03-02 00:00'),
      ny('2026-03-14 00:00'),
    ])
    assert.deepEqual(kpi(r[0]), [
      // Passed once each: PBSCR-1 (5, pass 2), 3 (8), 5 (unpointed), 7 (13), APP-2 (8).
      // SP 34; pace 2.5 + 8 + 13 + 8 = 31.5. APP-1 Push App Staging is not a pass.
      5, 34, 1, 31.5,
      // 5 pass moves, 2 pushbacks (PBSCR-1, PBSCR-2): 2 / 7 = 28.57 %.
      5, 2, 28.57,
      // Entered QA: PBSCR-1 (twice, counted once), 2, 3, 4, 5, 7, APP-1, APP-2.
      // SP 5 + 8 + 13 + 13 + 3 + 8 = 50, 2 unpointed.
      8, 50, 2,
      // Q-Cycle (as the app): tickets in QA at the end (Sat 03-14 00:00) are PBSCR-2 and 4;
      // created -> first QA entry move: 1+3/24 and 5 -> 6.125 / 2 = 3.0625.
      3.06, 2,
      // T-Cycle created -> first Done: PBSCR-1 6+1/24, PBSCR-3 7 -> 6.5208.
      6.52, 2,
      // R-Age: both pushbacks 1 bd after their QA entry.
      1, 2,
      0, 0, 0,
      // WIP at the end: PBSCR-2 (unpointed, QA since Thu 03-05 12:00 -> 6.5 bd) and PBSCR-4
      // (13 SP, since Mon 03-09 09:00 -> 4 + 15/24 bd): both aging.
      2, 13, 1, 2,
    ])
  })

  await check('snapshot by kind: w7 vs prior_w7 (Fri 03-13 17:00)', async () => {
    const asOfFri = ny('2026-03-13 17:00')
    const w7 = await rows(db, `select window_start, ${KPI} from public.pace_qa_snapshot('w7', $1)`, [asOfFri])
    // w7 starts Thu 03-05 00:00: all five passes, no pushback.
    assert.equal(new Date(w7[0].window_start as string).toISOString(), new Date('2026-03-05T05:00:00Z').toISOString())
    assert.deepEqual(kpi(w7[0]).slice(0, 7), [5, 34, 1, 31.5, 5, 0, 0])
    const prior = await rows(db, `select ${KPI} from public.pace_qa_snapshot('prior_w7', $1)`, [asOfFri])
    assert.deepEqual(kpi(prior[0]), [
      // [Tue 02-24, Thu 03-05): no pass, sums NULL not 0; two pushbacks -> 100 %.
      0, null, 0, null, 0, 2, 100,
      // Entered: PBSCR-1, 2, 7, APP-1 -> SP 5 + 13 + 3 = 21, 1 unpointed.
      4, 21, 1,
      // In QA at Thu 03-05 00:00: PBSCR-7 (created -> QA 1/24) and APP-1 (2): Q-Cycle 1.0208;
      // nothing done.
      1.02, 2, null, 0,
      1, 2,
      0, 0, 0,
      // WIP: 13 + 3 SP; PBSCR-7 in QA 2 + 14/24 bd, APP-1 15/24: neither aging.
      2, 16, 0, 0,
    ])
    const empty = await rows(db, `select ${KPI} from public.pace_qa_snapshot('w28', $1)`, [ny('2026-02-01 12:00')])
    assert.deepEqual(kpi(empty[0]), [0, null, 0, null, 0, 0, null, 0, null, 0, null, 0, null, 0, null, 0, 0, 0, 0, 0, null, 0, 0])
    const app = await rows(db, `select tickets_passed, assigned_tickets from public.pace_qa_snapshot('w28', $1, 'APP')`, [asOfFri])
    assert.deepEqual([app[0].tickets_passed, app[0].assigned_tickets], [1, 2])
  })

  await check('escaped defects (moves into In Progress only) and critical bugs (Critical / Highest)', async () => {
    await rolledBack(db, async () => {
      // A dev status not named In Progress: moving into it from Done is not an escaped defect.
      await db.exec(`insert into public.pace_status_map (project_key, status_name, stage) values ('PBSCR', 'Blocked', 'dev')`)
      await db.exec(
        [
          // High bug reopened from Done Fri 03-06: escaped, but High is not critical (as the app).
          issueSql({ key: 'PBSCR-60', type: 'Bug', sp: 3, created: '2026-03-02 09:00', priority: 'High' }, [
            ['2026-03-03 09:00', 'Open', QA, 'dev-x'],
            ['2026-03-04 09:00', QA, 'Done', 'qa-ana'],
            ['2026-03-06 09:00', 'Done', IP, 'dev-x'],
          ]),
          // "Critical Bug" type at Medium priority, never moved: the type does not matter any more.
          issueSql({ key: 'PBSCR-61', type: ' critical  BUG', sp: null, created: '2026-03-02 09:00' }, []),
          // Highest: back from Push Staging Fri 03-06, then Done Tue 03-10: critical, resolved at the end.
          issueSql({ key: 'PBSCR-62', type: 'Bug', sp: 2, created: '2026-03-02 09:00', priority: 'Highest' }, [
            ['2026-03-03 09:00', IP, QA, 'dev-x'],
            ['2026-03-05 09:00', QA, 'Push Staging', 'qa-ben'],
            ['2026-03-06 09:00', 'Push Staging', IP, 'dev-x'],
            ['2026-03-09 09:00', IP, QA, 'dev-x'],
            ['2026-03-10 09:00', QA, 'Done', 'qa-ben'],
          ]),
          // Low, back from Push Staging Mon 03-09: escaped, not critical.
          issueSql({ key: 'PBSCR-63', type: 'Bug', sp: 1, created: '2026-03-02 09:00', priority: 'Low' }, [
            ['2026-03-09 09:00', 'Push Staging', IP, 'dev-x'],
          ]),
          // Critical (a Story: the type does not matter), reopened Mon 03-09 and still in progress: open.
          issueSql({ key: 'PBSCR-64', type: 'Story', sp: 5, created: '2026-03-02 09:00', priority: 'critical' }, [
            ['2026-03-03 09:00', 'Open', QA, 'dev-x'],
            ['2026-03-04 09:00', QA, 'Done', 'qa-ana'],
            ['2026-03-09 09:00', 'Done', IP, 'dev-x'],
          ]),
          // Highest, Done -> Blocked (dev stage, not In Progress) and Push Staging -> Code Review: not escaped.
          issueSql({ key: 'PBSCR-65', type: 'Bug', sp: 1, created: '2026-03-02 09:00', priority: 'Highest' }, [
            ['2026-03-03 09:00', 'Done', 'Blocked', 'dev-x'],
            ['2026-03-04 09:00', 'Blocked', 'Push Staging', 'dev-x'],
            ['2026-03-05 09:00', 'Push Staging', 'Code Review', 'dev-x'],
          ]),
        ].join('\n'),
      )
      const q = `select escaped_defects, critical_bugs_open, critical_bugs_resolved from public.pace_qa_snapshot_range($1, $2)`
      const r = await rows(db, q, [ny('2026-03-02 00:00'), ny('2026-03-14 00:00')])
      // Escaped: 60, 62, 63, 64. Critical: 62 (Done at the end -> resolved), 64 (In Progress -> open).
      assert.deepEqual([r[0].escaped_defects, r[0].critical_bugs_open, r[0].critical_bugs_resolved], [4, 1, 1])
      // Window ending Sat 03-07 00:00: escaped 60 and 62; 62 is In Progress then -> open.
      const e = await rows(db, q, [ny('2026-03-02 00:00'), ny('2026-03-07 00:00')])
      assert.deepEqual([e[0].escaped_defects, e[0].critical_bugs_open, e[0].critical_bugs_resolved], [2, 1, 0])
    })
  })

  await check('trend bucket boundary: a Done move at exactly the bucket end belongs to the next bucket', async () => {
    await rolledBack(db, async () => {
      // Highest, reopened Wed 03-04 09:00, back in QA 12:00, Done at exactly Thu 03-05 00:00.
      await db.exec(
        issueSql({ key: 'PBSCR-67', type: 'Bug', sp: 2, created: '2026-03-02 09:00', priority: 'Highest' }, [
          ['2026-03-03 09:00', 'Open', QA, 'dev-x'],
          ['2026-03-03 15:00', QA, 'Done', 'qa-ana'],
          ['2026-03-04 09:00', 'Done', IP, 'dev-x'],
          ['2026-03-04 12:00', IP, QA, 'dev-x'],
          ['2026-03-05 00:00', QA, 'Done', 'qa-ana'],
        ]),
      )
      const r = await rows(
        db,
        `select period_start::text as p, escaped_defects, critical_bugs_open, critical_bugs_resolved, wip_tickets
           from public.pace_qa_trend('day', '1m', $1) where period_start in ('2026-03-04', '2026-03-05') order by 1`,
        [ny('2026-03-13 17:00')],
      )
      assert.deepEqual(
        r.map((x) => [x.p, x.escaped_defects, x.critical_bugs_open, x.critical_bugs_resolved, x.wip_tickets]),
        [
          // Wed 03-04: escaped and still in QA at its end (the Done move is at the end, not before it):
          // open 1, resolved 0. WIP at 03-05 00:00 = PBSCR-7, APP-1 and PBSCR-67.
          ['2026-03-04', 1, 1, 0, 3],
          // Thu 03-05: no escape that day; PBSCR-67 left QA at its start. WIP at 03-06 00:00:
          // PBSCR-1, 2, 7, APP-1, APP-2.
          ['2026-03-05', 0, 0, 0, 5],
        ],
      )
    })
  })

  await check('leaderboard week (rolling w7, as the app): tickets, SP, FP / RP, pace, cycle, churn per tester', async () => {
    const r = await rows(db, `select * from public.pace_qa_leaderboard('week', $1)`, [ny('2026-03-13 17:00')])
    // week = w7: Thu 03-05 00:00 (7th business day back) -> as_of.
    assert.equal(new Date(r[0].window_start as string).toISOString(), new Date('2026-03-05T05:00:00Z').toISOString())
    for (const x of r) assert.equal((x.fp_tickets as number) + (x.rp_tickets as number), x.tickets)
    assert.deepEqual(
      r.map((x) => [
        x.author_account_id, x.display_name, x.team, x.tickets, num(x.sp), x.unpointed,
        x.fp_tickets, num(x.fp_sp), x.rp_tickets, num(x.rp_sp), num(x.pace_sp), num(x.avg_cycle_bd), num(x.churn_pct),
      ]),
      [
        // Ana: PBSCR-3 (QA Fri 03-06 09:00 -> Wed 03-11 09:00 = 3), PBSCR-7 (Mon 03-02 10:00 ->
        // Wed 03-11 12:00 = 7 + 2/24), APP-2 (Thu 03-05 -> Tue 03-10 = 3): 13.0833 / 3 = 4.36.
        ['qa-ana', 'Ana', 'PH', 3, 29, 0, 3, 29, 0, null, 29, 4.36, 0],
        // Ben: PBSCR-1 repeat pass (5 SP, pace 2.5; first QA Tue 03-03 10:00 -> Mon 03-09 10:00 = 4),
        // PBSCR-5 first pass, unpointed (Mon 03-09 -> Thu 03-12 = 3): cycle 3.5, churn 1 / 2.
        ['qa-ben', 'Ben', 'US', 2, 5, 1, 1, null, 1, 5, 2.5, 3.5, 50],
      ],
    )
  })

  await check('leaderboard today and month; ticket totals match the snapshot', async () => {
    const today = await rows(db, `select author_account_id, tickets, sp from public.pace_qa_leaderboard('today', $1)`, [
      ny('2026-03-11 17:00'),
    ])
    assert.deepEqual(today.map((x) => [x.author_account_id, x.tickets, num(x.sp)]), [['qa-ana', 2, 21]])
    const month = await rows(db, `select window_start, tickets from public.pace_qa_leaderboard('month', $1)`, [
      ny('2026-03-13 17:00'),
    ])
    // month = w28: Wed 02-04 00:00 (28th business day back; the test has no February holidays).
    assert.equal(new Date(month[0].window_start as string).toISOString(), new Date('2026-02-04T05:00:00Z').toISOString())
    const snap = await rows(db, `select tickets_passed from public.pace_qa_snapshot('month', $1)`, [ny('2026-03-13 17:00')])
    assert.equal(month.reduce((n, x) => n + (x.tickets as number), 0), snap[0].tickets_passed)
    assert.equal(snap[0].tickets_passed, 5)
    // pace_qa_to_pass carries the roster stint of the pass.
    const p = await rows(db, `select passed_by_name, passed_by_team, passed_by_on_roster from public.pace_qa_to_pass($1, $2)
                              where issue_key = 'PBSCR-7'`, [ny('2026-03-01 00:00'), ny('2026-04-01 00:00')])
    assert.deepEqual([p[0].passed_by_name, p[0].passed_by_team, p[0].passed_by_on_roster], ['Ana', 'PH', true])
  })

  await check('calendar_week / calendar_month keep the calendar periods; bd30 is 30 business days back', async () => {
    const asOfFri = ny('2026-03-13 17:00')
    const start = async (kind: string) =>
      new Date((await rows(db, `select window_start from public.pace_qa_period_window($1, $2)`, [kind, asOfFri]))[0]
        .window_start as string).toISOString()
    assert.equal(await start('calendar_week'), '2026-03-09T04:00:00.000Z') // Monday, after the DST change
    assert.equal(await start('calendar_month'), '2026-03-01T05:00:00.000Z')
    assert.equal(await start('bd30'), '2026-02-02T05:00:00.000Z') // two business days before w28's Wed 02-04
    // Calendar week: same five passes (all on Mon 03-09 or later), split as the rolling week.
    const cw = await rows(db, `select author_account_id, tickets from public.pace_qa_leaderboard('calendar_week', $1)`, [asOfFri])
    assert.deepEqual(cw.map((x) => [x.author_account_id, x.tickets]), [['qa-ana', 3], ['qa-ben', 2]])
    // As of Mon 03-16 12:00 the calendar week has no pass; the rolling week (from Fri 03-06) has all five.
    const mon = ny('2026-03-16 12:00')
    const cal = await rows(db, `select tickets_passed from public.pace_qa_snapshot('calendar_week', $1)`, [mon])
    const roll = await rows(db, `select tickets_passed from public.pace_qa_snapshot('week', $1)`, [mon])
    assert.deepEqual([cal[0].tickets_passed, roll[0].tickets_passed], [0, 5])
    // bd30 snapshot: window end is as_of; the five passes.
    const b = await rows(db, `select window_end, tickets_passed from public.pace_qa_snapshot('bd30', $1)`, [asOfFri])
    assert.deepEqual([new Date(b[0].window_end as string).toISOString(), b[0].tickets_passed], ['2026-03-13T21:00:00.000Z', 5])
  })

  await check('trend: week grain over 1m aligns to Monday and clips the last week to as_of', async () => {
    const asOfFri = ny('2026-03-13 17:00')
    const r = await rows(db, `select *, period_start::text as p from public.pace_qa_trend('week', '1m', $1)`, [asOfFri])
    // 1m back from Fri 03-13 is Fri 02-13 -> week of Mon 02-09; five weeks.
    assert.deepEqual(r.map((x) => x.p), [
      '2026-02-09', '2026-02-16', '2026-02-23', '2026-03-02', '2026-03-09',
    ])
    const [w0302, w0309] = [r[3], r[4]]
    // Week of 03-02: no pass yet, both pushbacks (100 %), six tickets entered QA (37 SP, PBSCR-2 unpointed).
    assert.deepEqual(
      [w0302.tickets_passed, w0302.pushback_events, num(w0302.return_rate_pct), w0302.assigned_tickets, num(w0302.assigned_sp)],
      [0, 2, 100, 6, 37],
    )
    // Week of 03-09, clipped to as_of: the five passes; PBSCR-4 and PBSCR-5 entered.
    assert.equal(new Date(w0309.window_end as string).toISOString(), new Date('2026-03-13T21:00:00Z').toISOString())
    assert.deepEqual(
      [w0309.tickets_passed, num(w0309.sp_passed), num(w0309.pace_sp), num(w0309.return_rate_pct), w0309.assigned_tickets],
      [5, 34, 31.5, 0, 2],
    )
    const days = await rows(db, `select count(*)::int as n from public.pace_qa_trend('day', '1m', $1)`, [asOfFri])
    assert.equal(days[0].n, 29) // 02-13 .. 03-13
    const months = await rows(db, `select period_start::text as p, tickets_passed from public.pace_qa_trend('month', '3m', $1)`, [asOfFri])
    assert.deepEqual(
      months.map((x) => [x.p, x.tickets_passed]),
      [['2025-12-01', 0], ['2026-01-01', 0], ['2026-02-01', 0], ['2026-03-01', 5]],
    )
    await assert.rejects(db.query(`select * from public.pace_qa_trend('hour', '1m', $1)`, [asOfFri]), /unknown grain/)
    await assert.rejects(db.query(`select * from public.pace_qa_trend('week', '2w', $1)`, [asOfFri]), /unknown range/)
    await assert.rejects(db.query(`select * from public.pace_qa_trend('day', '1y', $1)`, [asOfFri]), /day grain over 1y/)
    await assert.rejects(db.query(`select * from public.pace_qa_tester_trend('qa-ana', 'day', '1y', $1)`, [asOfFri]), /day grain over 1y/)
    // Week over 1y stays allowed: Mon 2025-03-10 (week of Thu 2025-03-13) .. Mon 2026-03-09 = 53 weeks.
    const yw = await rows(db, `select count(*)::int as n from public.pace_qa_trend_periods('week', '1y', $1)`, [asOfFri])
    assert.equal(yw[0].n, 53)
  })

  await check('WIP issue list: Age from first QA entry, Ret., assignee and developer names', async () => {
    await rolledBack(db, async () => {
      await db.exec(`update public.pace_jira_issues
                       set assignee_account_id = 'qa-ana', developer_account_ids = '{dev-x,qa-ben}'
                     where issue_key = 'PBSCR-2'`)
      const r = await rows(db, `select * from public.pace_qa_wip($1)`, [ny('2026-03-12 12:00')])
      const by = Object.fromEntries(r.map((x) => [x.issue_key, x]))
      // PBSCR-2: first QA Tue 03-03 12:00 -> Thu 03-12 12:00 = 7 (R.Age from 03-05 stays 5), one pushback.
      const b2 = by['PBSCR-2']
      assert.deepEqual(
        [num(b2.age_since_first_qa_bd), num(b2.age_business_days), b2.return_count, b2.assignee_name, b2.developer_names],
        [7, 5, 1, 'Ana', 'Ben'], // dev-x is not on the roster: id kept, name left out
      )
      assert.deepEqual(b2.developer_account_ids, ['dev-x', 'qa-ben'])
      const b4 = by['PBSCR-4']
      assert.deepEqual(
        [num(b4.age_since_first_qa_bd), b4.return_count, b4.assignee_account_id, b4.assignee_name, b4.developer_names],
        [3.125, 0, null, null, null],
      )
      assert.deepEqual([b4.developer_account_ids, b4.developer_account_id, b4.developer_name], [[], null, null])
    })
  })

  await check('WIP developers: duplicates removed in first-seen order; first developer columns', async () => {
    await rolledBack(db, async () => {
      await db.exec(`update public.pace_jira_issues set developer_account_ids = '{qa-ben,dev-x,qa-ben,qa-ana,dev-x}'
                     where issue_key = 'PBSCR-2';
                     update public.pace_jira_issues set developer_account_ids = '{dev-x,qa-ana,dev-x}'
                     where issue_key = 'PBSCR-4'`)
      const r = await rows(db, `select * from public.pace_qa_wip($1) where issue_key in ('PBSCR-2', 'PBSCR-4') order by issue_key`,
        [ny('2026-03-12 12:00')])
      assert.deepEqual(
        r.map((x) => [x.issue_key, x.developer_account_ids, x.developer_names, x.developer_account_id, x.developer_name]),
        [
          ['PBSCR-2', ['qa-ben', 'dev-x', 'qa-ana'], 'Ben, Ana', 'qa-ben', 'Ben'],
          // dev-x first and not on the roster: id kept, name NULL.
          ['PBSCR-4', ['dev-x', 'qa-ana'], 'Ana', 'dev-x', null],
        ],
      )
    })
  })

  await check('WIP and Q-Cycle at the window end: end exclusive; created-in-QA tickets left out of Q-Cycle', async () => {
    await rolledBack(db, async () => {
      // Created in QA (no transitions): in WIP, but no QA entry move, so not in Q-Cycle (as the app).
      await db.exec(issueSql({ key: 'PBSCR-68', type: 'Story', sp: 2, created: '2026-03-10 09:00', initial: QA }, []))
      const q = `select q_cycle_bd, q_cycle_count, wip_tickets, wip_sp, wip_unpointed, wip_aging
                   from public.pace_qa_snapshot_range($1, $2)`
      const r = await rows(db, q, [ny('2026-03-02 00:00'), ny('2026-03-14 00:00')])
      // PBSCR-68 in QA Tue 03-10 09:00 -> Sat 00:00 = 3 + 15/24 bd: aging too.
      assert.deepEqual([num(r[0].q_cycle_bd), r[0].q_cycle_count, r[0].wip_tickets, num(r[0].wip_sp), r[0].wip_unpointed,
        r[0].wip_aging], [3.06, 2, 3, 15, 1, 3])
      // End exactly at PBSCR-4's QA entry (Mon 03-09 09:00): not in WIP yet; PBSCR-1 still is (passes 10:00).
      const w = await rows(db, `select issue_key from public.pace_qa_wip($1) order by 1`, [ny('2026-03-09 09:00')])
      assert.deepEqual(w.map((x) => x.issue_key), ['APP-2', 'PBSCR-1', 'PBSCR-2', 'PBSCR-3', 'PBSCR-7'])
    })
  })

  await check('per-tester trend: passes credited to the author, FP / RP, events, return rate', async () => {
    const asOfFri = ny('2026-03-13 17:00')
    const t = `select period_start::text as p, tickets_passed, sp_passed, unpointed_passed, pace_sp, fp_tickets, rp_tickets,
                      avg_cycle_bd, pass_events, pushback_events, return_rate_pct
                 from public.pace_qa_tester_trend($1, 'week', '1m', $2) where period_start >= '2026-03-02' order by 1`
    const shape = (x: Row) => [x.p, x.tickets_passed, num(x.sp_passed), x.unpointed_passed, num(x.pace_sp), x.fp_tickets,
      x.rp_tickets, num(x.avg_cycle_bd), x.pass_events, x.pushback_events, num(x.return_rate_pct)]
    const ana = await rows(db, t, ['qa-ana', asOfFri])
    assert.deepEqual(ana.map(shape), [
      // Week of 03-02: Ana pushed back PBSCR-1 and 2, passed nothing -> 100 %.
      ['2026-03-02', 0, null, 0, null, 0, 0, null, 0, 2, 100],
      // Week of 03-09: PBSCR-3 (8), PBSCR-7 (13), APP-2 (8), all first pass; cycle 4.36 (leaderboard).
      ['2026-03-09', 3, 29, 0, 29, 3, 0, 4.36, 3, 0, 0],
    ])
    const ben = await rows(db, t, ['qa-ben', asOfFri])
    assert.deepEqual(ben.map(shape), [
      ['2026-03-02', 0, null, 0, null, 0, 0, null, 0, 0, null],
      // PBSCR-1 repeat pass (5 SP, pace 2.5) and PBSCR-5 (unpointed); cycle (4 + 3) / 2.
      ['2026-03-09', 2, 5, 1, 2.5, 1, 1, 3.5, 2, 0, 0],
    ])
    const all = await rows(db, `select count(*)::int as n from public.pace_qa_tester_trend('nobody', 'week', '1m', $1)`, [asOfFri])
    assert.equal(all[0].n, 5) // every period, zero counts
  })

  console.log('\nProduct: Ready for Dev')

  await check('ready events: first move only, APP dev entry, no pushbacks, PBSCR dev entry ignored', async () => {
    const r = await rows(
      db,
      `select issue_key, rule, to_char(ready_at at time zone 'America/New_York', 'MM-DD') as d, owner_account_id, owner_active
       from public.pace_prd_ready_events order by issue_key`,
    )
    assert.deepEqual(
      r.map((x) => [x.issue_key, x.rule, x.d, x.owner_account_id, x.owner_active]),
      [
        ['APP-20', 'dev_entry', '03-05', 'pm-cara', true],
        ['APP-21', 'elaboration_to_ready', '03-03', 'pm-cara', true],
        ['PBSCR-20', 'elaboration_to_ready', '03-03', 'pm-cara', true],
        ['PBSCR-21', 'elaboration_to_ready', '03-04', 'pm-cara', true],
        ['PBSCR-22', 'elaboration_to_ready', '03-04', 'pm-dan', false],
        ['PBSCR-23', 'elaboration_to_ready', '03-05', 'pm-eve', true],
      ],
    )
  })

  const owners = async (kind: string, asOfLocal: string, project: string | null = null) =>
    rows(
      db,
      `select o.* from public.pace_window($1, $2::timestamptz) w,
              public.pace_prd_ready_by_owner(w.window_start, w.window_end, $3) o order by o.owner_account_id`,
      [kind, ny(asOfLocal), project],
    )

  const ownerRow = (x: Row) => [x.owner_account_id, x.display_name, x.team, x.tickets, x.story_tickets, x.other_tickets,
    num(x.sp_total), num(x.story_sp), num(x.other_sp), x.unpointed]

  await check('per owner (full_week): override credited, inactive owner under Other, SP and unpointed', async () => {
    const r = await owners('full_week', '2026-03-06 17:00')
    assert.deepEqual(r.map(ownerRow), [
      ['pm-cara', 'Cara', 'US', 4, 3, 1, 10, 10, null, 1],
      ['pm-eve', 'Eve', 'PH', 1, 1, 0, 8, 8, null, 0],
      [null, 'Other', null, 1, 1, 0, 5, 5, null, 0], // PBSCR-22: Dan left the roster on 03-01
    ])
  })

  await check('per owner: empty roster puts everything under Other; a stint change splits by team', async () => {
    await rolledBack(db, async () => {
      await db.exec('delete from public.pace_people')
      const r = await owners('full_week', '2026-03-06 17:00')
      assert.deepEqual(r.map(ownerRow), [[null, 'Other', null, 6, 5, 1, 23, 23, null, 1]])
    })
    await rolledBack(db, async () => {
      // Cara moves from US to PH on 03-04: APP-21 / PBSCR-20 (03-03) stay US, PBSCR-21 / APP-20 go to PH.
      await db.exec(`update public.pace_people set active_to = '2026-03-04' where jira_account_id = 'pm-cara';
                     insert into public.pace_people (jira_account_id, display_name, team, role, active_from)
                     values ('pm-cara', 'Cara', 'PH', 'product', '2026-03-04')`)
      const r = await owners('full_week', '2026-03-06 17:00')
      assert.deepEqual(
        r.filter((x) => x.owner_account_id === 'pm-cara').map((x) => [x.team, x.tickets]).sort(),
        [['PH', 2], ['US', 2]],
      )
    })
  })

  await check('per owner: project filter and the next week (no double counting)', async () => {
    const app = await owners('full_week', '2026-03-06 17:00', 'APP')
    assert.deepEqual(app.map((x) => [x.owner_account_id, x.tickets, num(x.sp_total)]), [['pm-cara', 2, 7]])
    const next = await owners('full_week', '2026-03-13 17:00')
    assert.deepEqual(next, [])
  })

  console.log('\nSoft deletes')

  await check('soft-deleted issues drop out of every view and metric', async () => {
    const gone = ['PBSCR-1', 'PBSCR-2', 'PBSCR-20']
    await db.query(`update public.pace_jira_issues set deleted_at = now() where issue_key = any($1)`, [gone])
    try {
      for (const v of VIEWS.filter((v) => v !== 'pace_status_stages')) {
        const r = await rows(db, `select count(*)::int as n from public.${v} where issue_key = any($1)`, [gone])
        assert.equal(r[0].n, 0, `${v} still has soft-deleted issues`)
      }
      const wip = await rows(db, `select issue_key from public.pace_qa_wip($1)`, [ny('2026-03-12 12:00')])
      assert.deepEqual(wip.map((x) => x.issue_key), ['PBSCR-4'])
      const day = await rows(
        db,
        `select backlog from public.pace_qa_backlog('day', '2026-03-05', null, $1) order by period_start limit 1`,
        [asOf],
      )
      assert.equal(day[0].backlog, 3)
      const t = await testers(ny('2026-03-02 00:00'), ny('2026-03-14 00:00'))
      assert.equal(t['qa-ben'].passes, 1)
      assert.equal(t['qa-ana'].pushbacks, 0)
      const done = await rows(db, `select issue_key from public.pace_time_to_done order by 1`)
      assert.deepEqual(done.map((x) => x.issue_key), ['PBSCR-3', 'PBSCR-6'])
      const o = await owners('full_week', '2026-03-06 17:00')
      assert.equal(o.find((x) => x.owner_account_id === 'pm-cara')?.tickets, 3)
    } finally {
      await db.query(`update public.pace_jira_issues set deleted_at = null where issue_key = any($1)`, [gone])
    }
    const t = await testers(ny('2026-03-02 00:00'), ny('2026-03-14 00:00'))
    assert.equal(t['qa-ben'].passes, 2)
  })

  console.log('\nAccess')

  await check('anon and authenticated cannot read views or call functions; service_role can', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`)
      try {
        for (const v of VIEWS) {
          await assert.rejects(db.query(`select count(*) from public.${v}`), /permission denied/, `${role} reads ${v}`)
        }
        for (const q of FUNCTION_CALLS) {
          await assert.rejects(db.query(q), /permission denied/, `${role}: ${q}`)
        }
      } finally {
        await db.exec('reset role')
      }
    }
    await db.exec('set role service_role')
    try {
      const r = await rows(db, 'select count(*)::int as n from public.pace_qa_events')
      assert.ok((r[0].n as number) > 0)
      for (const q of FUNCTION_CALLS) await db.query(q)
    } finally {
      await db.exec('reset role')
    }
  })

  // 009 also revokes the base tables and helpers from anon, so a stray grant
  // on the views alone fails with "permission denied". Grant those too here,
  // so RLS (security_invoker) is what stops anon.
  const BASE_TABLES = ['pace_jira_issues', 'pace_jira_status_transitions', 'pace_owner_overrides', 'pace_people', 'pace_status_map']
    .map((t) => `public.${t}`)
    .join(', ')
  const BASE_FUNCTIONS = `public.pace_tz(), public.pace_status_has_stage(text, text, text, text),
                          public.pace_business_days(timestamptz, timestamptz)`

  await check('even with a stray grant, RLS (security_invoker) gives anon zero rows', async () => {
    await db.exec(`grant select on ${VIEWS.map((v) => `public.${v}`).join(', ')} to anon;
                   grant select on ${BASE_TABLES} to anon;
                   grant execute on function ${BASE_FUNCTIONS} to anon;
                   grant execute on function public.pace_qa_tester_passes(timestamptz, timestamptz, text),
                                             public.pace_is_qa_pass(text, text, text),
                                             public.pace_qa_pass_includes_candidates() to anon`)
    await db.exec('set role anon')
    try {
      for (const q of [
        'select * from public.pace_qa_events',
        'select * from public.pace_issues',
        `select * from public.pace_qa_tester_passes('2026-01-01', '2027-01-01')`,
      ]) {
        assert.equal((await rows(db, q)).length, 0, q)
      }
    } finally {
      await db.exec('reset role')
      await db.exec(`revoke select on ${BASE_TABLES} from anon;
                     revoke execute on function ${BASE_FUNCTIONS} from anon`)
      await db.exec(sql010) // re-apply revokes the stray grants on the views and functions
    }
    await db.exec('set role anon')
    try {
      await assert.rejects(db.query('select * from public.pace_qa_events'), /permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })

  await check('results do not depend on the session timezone', async () => {
    await db.exec(`set timezone = 'Asia/Manila'`)
    try {
      const r = await rows(
        db,
        `select backlog, passes from public.pace_qa_backlog('day', '2026-03-11', null, $1) order by period_start limit 1`,
        [asOf],
      )
      assert.deepEqual([r[0].backlog, r[0].passes], [3, 2])
      const w = await rows(db, `select age_business_days from public.pace_qa_wip($1) where issue_key = 'PBSCR-2'`, [
        ny('2026-03-12 12:00'),
      ])
      assert.equal(num(w[0].age_business_days), 5)
      const m = await rows(db, `select window_start from public.pace_qa_period_window('calendar_month', $1)`, [ny('2026-03-13 17:00')])
      assert.equal(new Date(m[0].window_start as string).toISOString(), new Date('2026-03-01T05:00:00Z').toISOString())
      const t = await rows(db, `select period_start::text as p from public.pace_qa_trend('week', '1m', $1) limit 1`, [ny('2026-03-13 17:00')])
      assert.equal(t[0].p, '2026-02-09')
    } finally {
      await db.exec(`set timezone = 'UTC'`)
    }
  })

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
