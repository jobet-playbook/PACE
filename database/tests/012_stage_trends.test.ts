/**
 * Tests for database/migrations/012_stage_trends.sql (on top of 009, 010, 011).
 *
 *   npx tsx database/tests/012_stage_trends.test.ts
 *
 * Same PGlite harness as 009-011. A handful of hand-made tickets with known
 * code review and ready moves; each function's weekly rows are checked
 * against numbers worked out by hand.
 */
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS = join(__dirname, '..', 'migrations')
const read = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8')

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
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
const NY = 'America/New_York'
const lit = (v: string | number | null) => (v === null ? 'null' : typeof v === 'number' ? String(v) : `'${v}'`)

type Move = [at: string, from: string, to: string]
function issue(key: string, type: string, sp: number | null, created: string, moves: Move[], initial = 'Open') {
  const project = key.split('-')[0]
  const status = moves.length ? moves[moves.length - 1][2] : initial
  let out = `insert into public.pace_jira_issues (issue_key, issue_id, project_key, issue_type, status, priority, summary,
      creator_account_id, story_points, created_at, updated_at)
    values ('${key}', '${key}', '${project}', '${type}', '${status}', 'Medium', '${key}', 'acc-pm', ${lit(sp)},
      '${created} ${NY}', '${created} ${NY}');\n`
  moves.forEach(([at, from, to], i) => {
    out += `insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, author_account_id,
        author_display_name, from_status, to_status)
      values ('${key}', 'h${i + 1}', '${at} ${NY}', 'acc-rev', 'Reviewer', '${from}', '${to}');\n`
  })
  return out
}

// Week of Mon 2026-03-02 and week of Mon 2026-03-09; as_of Fri 2026-03-13 17:00.
const AS_OF = `2026-03-13 17:00 ${NY}`
const SEED = [
  // Passed review once in week 1 after 2 business days (Mon 10:00 -> Wed 10:00).
  issue('PBSCR-1', 'Story', 5, '2026-02-20 09:00', [
    ['2026-03-02 10:00', 'In Progress', 'Code Review'],
    ['2026-03-04 10:00', 'Code Review', 'Quality Assurance'],
  ]),
  // Returned once, then passed, both in week 1: second attempt, pace 3 * 0.33; cycle of the
  // passing stint is Fri 10:00 -> Fri 16:00 = 0.25 bd.
  issue('PBSCR-2', 'Story', 3, '2026-02-20 09:00', [
    ['2026-03-02 11:00', 'In Progress', 'Code Review'],
    ['2026-03-03 11:00', 'Code Review', 'In Progress'],
    ['2026-03-06 10:00', 'In Progress', 'Code Review'],
    ['2026-03-06 16:00', 'Code Review', 'Quality Assurance'],
  ]),
  // APP: internal CR -> CR move is not an exit; unpointed; passes in week 2
  // after 1 bd in 'Code Review' (Tue 10:00 -> Wed 10:00).
  issue('APP-1', 'Task', null, '2026-02-20 09:00', [
    ['2026-03-09 10:00', 'In Progress', 'APP Code Review'],
    ['2026-03-10 10:00', 'APP Code Review', 'Code Review'],
    ['2026-03-11 10:00', 'Code Review', 'Quality Assurance'],
  ]),
  // Returned in week 2 and never passed: a return with no ticket counted.
  issue('PBSCR-3', 'Bug', 8, '2026-02-20 09:00', [
    ['2026-03-10 10:00', 'In Progress', 'Code Review'],
    ['2026-03-12 10:00', 'Code Review', 'In Progress'],
  ]),
  // Returned in week 1, passed in week 2: still a second attempt in week 2
  // (returns count over the ticket's whole history), pace 2 * 0.33; the
  // passing stint is Tue 10:00 -> Wed 10:00 = 1 bd.
  issue('PBSCR-4', 'Story', 2, '2026-02-20 09:00', [
    ['2026-03-04 10:00', 'In Progress', 'Code Review'],
    ['2026-03-05 10:00', 'Code Review', 'In Progress'],
    ['2026-03-10 10:00', 'In Progress', 'Code Review'],
    ['2026-03-11 10:00', 'Code Review', 'Design/UX Review'],
  ]),
  // Ready moves (first one per ticket counts): one story in week 1, one task in week 2.
  issue('PBSCR-10', 'Story', 2, '2026-02-20 09:00', [
    ['2026-03-03 10:00', 'Elaboration', 'Open'],
    ['2026-03-10 10:00', 'Open', 'Elaboration'],
    ['2026-03-11 10:00', 'Elaboration', 'Open'],
  ], 'Elaboration'),
  issue('PBSCR-11', 'Task', null, '2026-02-20 09:00', [['2026-03-12 10:00', 'Elaboration', 'Open']], 'Elaboration'),
].join('\n')

async function main() {
  const db = await PGlite.create({ extensions: { btree_gist } })
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  `)
  await db.exec(read('009_raw_jira_schema.sql'))
  await db.exec(read('010_pace_metric_views.sql'))
  await db.exec(read('011_materialize_hot_views.sql'))

  console.log('Migration')
  await check('applies on top of 011, twice', async () => {
    await db.exec(read('012_stage_trends.sql'))
    await db.exec(read('012_stage_trends.sql'))
  })

  await check('service role only', async () => {
    const r = (await db.query<Row>(
      `select p.proname,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd,
              has_function_privilege('service_role', p.oid, 'execute') as svc
       from pg_proc p where p.proname in ('pace_cr_trend', 'pace_prd_ready_trend')`,
    )).rows
    assert.equal(r.length, 2)
    for (const x of r) assert.deepEqual([x.anon, x.authd, x.svc], [false, false, true], String(x.proname))
  })

  await check('empty database gives zero rows per period, not an error', async () => {
    const r = (await db.query<Row>(`select * from public.pace_cr_trend('week', '1m', '${AS_OF}')`)).rows
    assert.ok(r.length >= 4)
    for (const x of r) assert.equal(num(x.tickets), 0)
  })

  await db.exec(SEED)
  await db.exec(`select public.pace_refresh_derived('test')`)

  console.log('pace_cr_trend')
  const cr = async (project: string | null = null) => {
    const r = (await db.query<Row>(
      `select period_start::text as ps, * from public.pace_cr_trend('week', '1m', '${AS_OF}', ${lit(project)})`,
    )).rows
    return new Map(r.map((x) => [String(x.ps), x]))
  }

  await check('week 1: two passed tickets, two returns', async () => {
    const w = (await cr()).get('2026-03-02')!
    assert.equal(num(w.tickets), 2)
    assert.equal(num(w.story_points), 8)
    assert.equal(num(w.unpointed), 0)
    assert.equal(num(w.pace_sp), 5.99) // 5 * 1.0 + 3 * 0.33
    assert.equal(num(w.forward_events), 2)
    assert.equal(num(w.return_events), 2)
    assert.equal(num(w.return_rate_pct), 50)
    assert.equal(num(w.median_cycle_bd), 1.13) // median of 2 and 0.25
  })

  await check('week 2: internal APP move is not an exit; earlier return still weights the pass', async () => {
    const w = (await cr()).get('2026-03-09')!
    assert.equal(num(w.tickets), 2)
    assert.equal(num(w.story_points), 2)
    assert.equal(num(w.unpointed), 1)
    assert.equal(num(w.pace_sp), 0.66) // PBSCR-4 on its second attempt; APP-1 unpointed
    assert.equal(num(w.forward_events), 2)
    assert.equal(num(w.return_events), 1)
    assert.equal(num(w.return_rate_pct), 33.3)
    assert.equal(num(w.median_cycle_bd), 1)
  })

  await check('runs as service_role (status map read through the helper)', async () => {
    await db.exec('set role service_role')
    try {
      const r = (await db.query<Row>(`select * from public.pace_cr_trend('week', '1m', '${AS_OF}')`)).rows
      assert.ok(r.length >= 4)
    } finally {
      await db.exec('reset role')
    }
  })

  await check('project filter', async () => {
    const w = (await cr('APP')).get('2026-03-02')!
    assert.equal(num(w.tickets), 0)
    assert.equal(num(w.return_rate_pct), null)
    assert.equal(num(w.median_cycle_bd), null)
    assert.equal(num((await cr('APP')).get('2026-03-09')!.tickets), 1)
  })

  console.log('pace_prd_ready_trend')
  await check('first ready move per ticket, by week', async () => {
    const r = (await db.query<Row>(`select period_start::text as ps, * from public.pace_prd_ready_trend('week', '1m', '${AS_OF}')`)).rows
    const m = new Map(r.map((x) => [String(x.ps), x]))
    const w1 = m.get('2026-03-02')!
    const w2 = m.get('2026-03-09')!
    assert.deepEqual([num(w1.tickets), num(w1.story_tickets), num(w1.story_points), num(w1.unpointed)], [1, 1, 2, 0])
    assert.deepEqual([num(w2.tickets), num(w2.story_tickets), num(w2.story_points), num(w2.unpointed)], [1, 0, 0, 1])
  })

  await check('day over 1y is refused like pace_qa_trend', async () => {
    await assert.rejects(db.query(`select * from public.pace_cr_trend('day', '1y', '${AS_OF}')`), /not supported/)
  })

  console.log(`\n${passed} passed, ${failures.length} failed`)
  if (failures.length) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
