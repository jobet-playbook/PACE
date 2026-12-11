/**
 * Typed reads of the migration-010 QA functions. Server-only: every call goes
 * through lib/pace/source.ts (service-role rpc in production).
 *
 * Numbers are normalised here (PostgREST and PGlite disagree on numeric vs
 * string), so the UI can trust number | null.
 */
import { rpc, type Row } from "./source"

const n = (v: unknown): number => (v === null || v === undefined || v === "" ? 0 : Number(v))
const nn = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v))
const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))

const HOUR = 3_600_000
const DAY = 86_400_000

/**
 * End of a rolling window: `now` rounded up to the next whole hour. Passing
 * this (and starts from daysBefore) keeps the rpc cache keys identical for an
 * hour; rounding up, not down, so nothing that already happened is left out.
 */
export function windowEnd(now: Date): Date {
  return new Date(Math.ceil(now.getTime() / HOUR) * HOUR)
}

/**
 * Start of a rolling window that ends at `end` (from windowEnd): `days` before
 * the hour `end` was rounded up from, so the window still covers the full last
 * `days` days and is at most an hour longer, never shorter at the old edge.
 */
export function daysBefore(end: Date, days: number): string {
  return new Date(end.getTime() - HOUR - days * DAY).toISOString()
}

export type Project = "PBSCR" | "APP"
export type Grain = "day" | "week" | "month"
export type Range = "1m" | "3m" | "1y"
export type LeaderPeriod = "today" | "week" | "month"
export type SplitBy = "type" | "priority" | "project" | "size"

export interface Snapshot {
  windowStart: string
  windowEnd: string
  ticketsPassed: number
  spPassed: number
  unpointedPassed: number
  paceSp: number
  passEvents: number
  pushbackEvents: number
  returnRatePct: number | null
  assignedTickets: number
  assignedSp: number
  assignedUnpointed: number
  qCycleBd: number | null
  tCycleBd: number | null
  rAgeBd: number | null
  escapedDefects: number
  criticalBugsOpen: number
  criticalBugsResolved: number
  wipTickets: number
  wipSp: number
  wipUnpointed: number
  wipAging: number
}

function snapshot(r: Row): Snapshot {
  return {
    windowStart: String(r.window_start),
    windowEnd: String(r.window_end),
    ticketsPassed: n(r.tickets_passed),
    spPassed: n(r.sp_passed),
    unpointedPassed: n(r.unpointed_passed),
    paceSp: n(r.pace_sp),
    passEvents: n(r.pass_events),
    pushbackEvents: n(r.pushback_events),
    returnRatePct: nn(r.return_rate_pct),
    assignedTickets: n(r.assigned_tickets),
    assignedSp: n(r.assigned_sp),
    assignedUnpointed: n(r.assigned_unpointed),
    qCycleBd: nn(r.q_cycle_bd),
    tCycleBd: nn(r.t_cycle_bd),
    rAgeBd: nn(r.r_age_bd),
    escapedDefects: n(r.escaped_defects),
    criticalBugsOpen: n(r.critical_bugs_open),
    criticalBugsResolved: n(r.critical_bugs_resolved),
    wipTickets: n(r.wip_tickets),
    wipSp: n(r.wip_sp),
    wipUnpointed: n(r.wip_unpointed),
    wipAging: n(r.wip_aging),
  }
}

export type SnapshotKind = "today" | "w7" | "prior_w7" | "w28" | "prior_w28"

export async function getSnapshot(kind: SnapshotKind, project?: Project): Promise<Snapshot | null> {
  const rows = await rpc("pace_qa_snapshot", { p_kind: kind, p_project_key: project })
  return rows[0] ? snapshot(rows[0]) : null
}

export interface TrendPoint extends Snapshot {
  periodStart: string
  periodEnd: string
}

export async function getTrend(grain: Grain, range: Range, project?: Project): Promise<TrendPoint[]> {
  const rows = await rpc("pace_qa_trend", { p_grain: grain, p_range: range, p_project_key: project })
  return rows.map((r) => ({ ...snapshot(r), periodStart: String(r.period_start), periodEnd: String(r.period_end) }))
}

export interface LeaderRow {
  accountId: string
  name: string
  team: string | null
  onRoster: boolean
  tickets: number
  sp: number
  unpointed: number
  fpTickets: number
  fpSp: number
  rpTickets: number
  rpSp: number
  paceSp: number
  avgCycleBd: number | null
  churnPct: number | null
}

export async function getLeaderboard(period: LeaderPeriod, project?: Project): Promise<LeaderRow[]> {
  const rows = await rpc("pace_qa_leaderboard", { p_period: period, p_project_key: project })
  return rows.map((r) => ({
    accountId: String(r.author_account_id),
    name: s(r.display_name) ?? String(r.author_account_id),
    team: s(r.team),
    onRoster: r.on_roster === true,
    tickets: n(r.tickets),
    sp: n(r.sp),
    unpointed: n(r.unpointed),
    fpTickets: n(r.fp_tickets),
    fpSp: n(r.fp_sp),
    rpTickets: n(r.rp_tickets),
    rpSp: n(r.rp_sp),
    paceSp: n(r.pace_sp),
    avgCycleBd: nn(r.avg_cycle_bd),
    churnPct: nn(r.churn_pct),
  }))
}

export interface TesterTrendPoint {
  periodStart: string
  periodEnd: string
  ticketsPassed: number
  spPassed: number
  paceSp: number
  fpTickets: number
  rpTickets: number
  avgCycleBd: number | null
  passEvents: number
  pushbackEvents: number
  returnRatePct: number | null
}

export async function getTesterTrend(accountId: string, grain: Grain, range: Range, project?: Project) {
  const rows = await rpc("pace_qa_tester_trend", {
    p_account_id: accountId,
    p_grain: grain,
    p_range: range,
    p_project_key: project,
  })
  return rows.map(
    (r): TesterTrendPoint => ({
      periodStart: String(r.period_start),
      periodEnd: String(r.period_end),
      ticketsPassed: n(r.tickets_passed),
      spPassed: n(r.sp_passed),
      paceSp: n(r.pace_sp),
      fpTickets: n(r.fp_tickets),
      rpTickets: n(r.rp_tickets),
      avgCycleBd: nn(r.avg_cycle_bd),
      passEvents: n(r.pass_events),
      pushbackEvents: n(r.pushback_events),
      returnRatePct: nn(r.return_rate_pct),
    }),
  )
}

export interface WipTicket {
  key: string
  project: string
  type: string | null
  priority: string | null
  summary: string | null
  sp: number | null
  sizeBucket: string | null
  epicKey: string | null
  epicName: string | null
  status: string | null
  ageBd: number | null
  recentAgeBd: number | null
  isAging: boolean
  isCritical: boolean
  returnCount: number
  assigneeId: string | null
  assigneeName: string | null
  developerId: string | null
  developerName: string | null
}

export async function getWip(project?: Project): Promise<WipTicket[]> {
  const rows = await rpc("pace_qa_wip", { p_project_key: project })
  return rows.map((r) => ({
    key: String(r.issue_key),
    project: String(r.project_key),
    type: s(r.issue_type),
    priority: s(r.priority),
    summary: s(r.summary),
    sp: nn(r.story_points),
    sizeBucket: s(r.size_bucket),
    epicKey: s(r.epic_key),
    epicName: s(r.epic_name),
    status: s(r.status_name),
    ageBd: nn(r.age_since_first_qa_bd),
    recentAgeBd: nn(r.age_business_days),
    isAging: r.is_aging === true,
    isCritical: r.is_critical === true,
    returnCount: n(r.return_count),
    assigneeId: s(r.assignee_account_id),
    assigneeName: s(r.assignee_name),
    developerId: s(r.developer_account_id),
    developerName: s(r.developer_name),
  }))
}

export interface EpicWip {
  epicKey: string | null
  epicName: string
  tickets: number
  aging: number
  sp: number
  unpointed: number
  oldestAgeBd: number | null
}

export async function getWipByEpic(project?: Project): Promise<EpicWip[]> {
  const rows = await rpc("pace_qa_wip_by_epic", { p_project_key: project })
  return rows.map((r) => ({
    epicKey: s(r.epic_key),
    epicName: s(r.epic_name) ?? "No epic",
    tickets: n(r.tickets_in_qa),
    aging: n(r.aging_count),
    sp: n(r.sp_total),
    unpointed: n(r.unpointed),
    oldestAgeBd: nn(r.oldest_age_business_days),
  }))
}

export interface BacklogPoint {
  periodStart: string
  backlog: number
  backlogSp: number
  passes: number
  avgWeeklyPasses4w: number | null
  weeksOfOutput: number | null
}

export async function getBacklog(from: string, project?: Project): Promise<BacklogPoint[]> {
  const rows = await rpc("pace_qa_backlog", { p_grain: "week", p_from: from, p_project_key: project })
  return rows.map((r) => ({
    periodStart: String(r.period_start),
    backlog: n(r.backlog),
    backlogSp: n(r.backlog_sp),
    passes: n(r.passes),
    avgWeeklyPasses4w: nn(r.avg_weekly_passes_4w),
    weeksOfOutput: nn(r.weeks_of_output),
  }))
}

export interface PassShare {
  key: string
  label: string
  team: string | null
  onRoster: boolean
  passes: number
  passSp: number
  pointedPasses: number
  ge8: number
  shareGe8: number | null
  ge13: number
  shareGe13: number | null
  paceSp: number
}

export async function getTeamPasses(start: string, end: string, project?: Project): Promise<PassShare[]> {
  const rows = await rpc("pace_qa_team_passes", { p_start: start, p_end: end, p_project_key: project })
  return rows.map((r) => ({
    key: String(r.team),
    label: String(r.team),
    team: String(r.team),
    onRoster: r.team !== "Other",
    passes: n(r.passes),
    passSp: n(r.pass_sp),
    pointedPasses: n(r.pointed_passes),
    ge8: n(r.passes_sp_ge8),
    shareGe8: nn(r.share_sp_ge8),
    ge13: n(r.passes_sp_ge13),
    shareGe13: nn(r.share_sp_ge13),
    paceSp: n(r.pace_sp),
  }))
}

export async function getTesterPasses(start: string, end: string, project?: Project): Promise<PassShare[]> {
  const rows = await rpc("pace_qa_tester_passes", { p_start: start, p_end: end, p_project_key: project })
  return rows.map((r) => ({
    key: String(r.author_account_id),
    label: s(r.display_name) ?? String(r.author_account_id),
    team: s(r.team),
    onRoster: r.on_roster === true,
    passes: n(r.passes),
    passSp: n(r.pass_sp),
    pointedPasses: n(r.pointed_passes),
    ge8: n(r.passes_sp_ge8),
    shareGe8: nn(r.share_sp_ge8),
    ge13: n(r.passes_sp_ge13),
    shareGe13: nn(r.share_sp_ge13),
    paceSp: n(r.pace_sp),
  }))
}

export interface TimeToDone {
  group: string
  doneCount: number
  createdToDoneP50: number | null
  createdToDoneP90: number | null
  toQaP50: number | null
  qaToPassP50: number | null
}

export async function getTimeToDone(by: SplitBy, start: string, project?: Project): Promise<TimeToDone[]> {
  const rows = await rpc("pace_time_to_done_summary", { p_group_by: by, p_start: start, p_project_key: project })
  return rows.map((r) => ({
    group: String(r.group_key),
    doneCount: n(r.done_count),
    createdToDoneP50: nn(r.created_to_done_p50),
    createdToDoneP90: nn(r.created_to_done_p90),
    toQaP50: nn(r.to_qa_p50),
    qaToPassP50: nn(r.qa_to_pass_p50),
  }))
}

/**
 * TRIPS "Testing" members: per tester pace / SP / tickets over the rolling
 * 7, 14 and 30 days, plus the 60-day average daily pace.
 */
export async function getTripsTesters(now = new Date()) {
  const endAt = windowEnd(now)
  const end = endAt.toISOString()
  const [w7, w14, w30, w60] = await Promise.all(
    [7, 14, 30, 60].map((d) => getTesterPasses(daysBefore(endAt, d), end)),
  )
  const ids = Array.from(new Set([...w7, ...w14, ...w30].map((r) => r.key)))
  const by = (rows: PassShare[], id: string) => rows.find((r) => r.key === id)
  return ids.map((id) => {
    const a = by(w7, id), b = by(w14, id), c = by(w30, id), d = by(w60, id)
    return {
      name: (a ?? b ?? c)!.label,
      pace: { 7: a?.paceSp ?? 0, 14: b?.paceSp ?? 0, 30: c?.paceSp ?? 0 },
      sp: { 7: a?.passSp ?? 0, 14: b?.passSp ?? 0, 30: c?.passSp ?? 0 },
      tickets: { 7: a?.passes ?? 0, 14: b?.passes ?? 0, 30: c?.passes ?? 0 },
      avg60DailyPace: (d?.paceSp ?? 0) / 60,
    }
  })
}
