/**
 * Deterministic fake Jira history for local development (PACE_DATA_SOURCE=fixture).
 *
 * Generates issues and status transitions relative to `now`, so the dashboard
 * always has a "today", a last 7 days and a backlog since Jan 1. The same seed
 * gives the same data for the same day. Nothing here runs in production.
 */

const QA = "Quality Assurance"
const IP = "In Progress"
const DAY = 86_400_000

export const DEV_TESTERS = [
  { id: "qa-ana", name: "Ana Reyes", team: "PH" },
  { id: "qa-ben", name: "Ben Cruz", team: "PH" },
  { id: "qa-cai", name: "Cai Santos", team: "PH" },
  { id: "qa-jordan", name: "Jordan Lee", team: "US" },
  { id: "qa-sush", name: "Sush Patel", team: "US" },
]
const DEVS = [
  { id: "dev-xu", name: "Dev Xu" },
  { id: "dev-yara", name: "Yara Diaz" },
  { id: "dev-zed", name: "Zed Ortiz" },
]
const EPICS = [
  { key: "PBSCR-900", summary: "Checkout revamp" },
  { key: "PBSCR-901", summary: "Club onboarding" },
  { key: "PBSCR-902", summary: "Payments reconciliation" },
  { key: "APP-900", summary: "Mobile schedule" },
]
const WORDS = [
  "Fix", "Add", "Update", "Refactor", "Show", "Hide", "Validate", "Export", "Sync", "Retry",
]
const THINGS = [
  "roster CSV import", "invoice PDF footer", "coach invite email", "team schedule view", "refund flow",
  "parent sign-up form", "Stripe webhook retries", "registration waitlist", "season archive", "push notifications",
  "club logo upload", "discount codes", "attendance report", "payment plan reminders", "admin audit log",
]

function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const lit = (v: string | number | null | undefined) =>
  v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`

/** Move a timestamp off the weekend and into 14:00-22:00 UTC (business hours in New York). */
function workTime(ms: number, r: () => number) {
  const d = new Date(ms)
  const dow = d.getUTCDay()
  if (dow === 6) d.setUTCDate(d.getUTCDate() + 2)
  if (dow === 0) d.setUTCDate(d.getUTCDate() + 1)
  d.setUTCHours(14 + Math.floor(r() * 8), Math.floor(r() * 60), 0, 0)
  return d.getTime()
}

export function devSeedSql(now: Date, opts: { roster: boolean }) {
  const r = rng(20261210)
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const nowMs = now.getTime()
  const start = Date.UTC(now.getUTCFullYear() - (now.getUTCMonth() === 0 ? 1 : 0), 0, 1) - 30 * DAY
  const span = nowMs - start
  const out: string[] = []

  if (opts.roster) {
    out.push(
      `insert into public.pace_people (jira_account_id, display_name, team, role) values ` +
        [
          ...DEV_TESTERS.map((t) => `(${lit(t.id)}, ${lit(t.name)}, ${lit(t.team)}, 'qa')`),
          ...DEVS.map((d) => `(${lit(d.id)}, ${lit(d.name)}, 'PH', 'dev')`),
        ].join(", ") +
        ";",
    )
  }

  for (const e of EPICS) {
    out.push(
      `insert into public.pace_jira_issues (issue_key, issue_id, project_key, issue_type, status, priority, summary, created_at, updated_at)
       values (${lit(e.key)}, ${lit(e.key)}, ${lit(e.key.split("-")[0])}, 'Epic', 'In Progress', 'Medium', ${lit(e.summary)},
       '${new Date(start).toISOString()}', '${new Date(start).toISOString()}');`,
    )
  }

  const N = 520
  for (let n = 0; n < N; n++) {
    const project = r() < 0.72 ? "PBSCR" : "APP"
    const key = `${project}-${1000 + n}`
    const type = r() < 0.62 ? "Story" : r() < 0.7 ? "Bug" : "Task"
    const priority = r() < 0.08 ? "Highest" : r() < 0.2 ? "High" : r() < 0.85 ? "Medium" : "Low"
    const sp = r() < 0.18 ? null : pick([1, 2, 2, 3, 3, 3, 5, 5, 5, 8, 8, 13])
    const epic = project === "APP" ? (r() < 0.4 ? EPICS[3] : null) : r() < 0.55 ? pick(EPICS.slice(0, 3)) : null
    const tester = pick(DEV_TESTERS)
    const dev = pick(DEVS)
    // The last 40 issues are created recently, so some of them are still in QA.
    const created =
      n >= N - 40 ? workTime(nowMs - (4 + r() * 25) * DAY, r) : workTime(start + (n / (N - 40)) * (span - 20 * DAY), r)

    const moves: [number, string, string, string][] = []
    let t = workTime(created + (0.5 + r() * 2) * DAY, r)
    moves.push([t, "To Do", IP, dev.id])
    t = workTime(t + (1 + r() * 5 + (sp ?? 3) * 0.4) * DAY, r)
    moves.push([t, IP, QA, dev.id])
    const pushbacks = r() < 0.22 ? (r() < 0.25 ? 2 : 1) : 0
    for (let p = 0; p < pushbacks; p++) {
      t = workTime(t + (0.5 + r() * 2) * DAY, r)
      moves.push([t, QA, IP, tester.id])
      t = workTime(t + (0.5 + r() * 2) * DAY, r)
      moves.push([t, IP, QA, dev.id])
    }
    t = workTime(t + (0.3 + r() * 3.5 + (sp ?? 2) * 0.25) * DAY, r)
    if (project === "PBSCR") {
      moves.push([t, QA, "Push Staging", tester.id])
      t = workTime(t + (0.5 + r() * 2) * DAY, r)
      moves.push([t, "Push Staging", "Done", "deployer"])
    } else {
      moves.push([t, QA, "Done", tester.id])
    }
    const kept = moves.filter(([at]) => at < nowMs)
    const status = kept.length ? kept[kept.length - 1][2] : "To Do"
    const updated = kept.length ? kept[kept.length - 1][0] : created
    const summary = `${pick(WORDS)} ${pick(THINGS)}`

    out.push(
      `insert into public.pace_jira_issues (issue_key, issue_id, project_key, issue_type, status, priority, summary,
         parent_key, parent_issue_type, parent_summary, epic_key, creator_account_id, assignee_account_id,
         developer_account_ids, story_points, created_at, updated_at, resolution_date)
       values (${lit(key)}, ${lit(key)}, ${lit(project)}, ${lit(type)}, ${lit(status)}, ${lit(priority)}, ${lit(summary)},
         ${lit(epic?.key)}, ${epic ? "'Epic'" : "null"}, ${lit(epic?.summary)}, ${lit(epic?.key)}, ${lit(dev.id)}, ${lit(tester.id)},
         array[${lit(dev.id)}]::text[], ${lit(sp)}, '${new Date(created).toISOString()}', '${new Date(updated).toISOString()}',
         ${status === "Done" ? `'${new Date(updated).toISOString()}'` : "null"});`,
    )
    kept.forEach(([at, from, to, author], i) => {
      const who = [...DEV_TESTERS, ...DEVS].find((p) => p.id === author)?.name ?? "Deploy Bot"
      out.push(
        `insert into public.pace_jira_status_transitions (issue_key, history_id, changed_at, author_account_id, author_display_name, from_status, to_status)
         values (${lit(key)}, 'h${i + 1}', '${new Date(at).toISOString()}', ${lit(author)}, ${lit(who)}, ${lit(from)}, ${lit(to)});`,
      )
    })
  }
  return out.join("\n")
}
