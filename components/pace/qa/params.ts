import type { Grain, LeaderPeriod, Project, Range, SplitBy } from "@/lib/pace/qa"

export type QaView = "team" | "individual" | "issues" | "escaped" | "insights"
export type Series = "sp" | "pace" | "cycle" | "volume" | "return"
export type IssueFilter = "all" | "critical" | "aging"
export type BacklogMode = "tickets" | "weeks"

export interface QaParams {
  view: QaView
  project?: Project
  member?: string
  series: Series
  range: Range
  grain: Grain
  lb: LeaderPeriod
  split: SplitBy
  backlog: BacklogMode
  issues: IssueFilter
}

const DEFAULTS: QaParams = {
  view: "team",
  series: "sp",
  range: "3m",
  grain: "week",
  lb: "week",
  split: "type",
  backlog: "tickets",
  issues: "all",
}

type SP = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
function pick<T extends string>(v: string | undefined, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback
}

/** pace_qa_trend rejects day grain over a 1y range; fall back to weekly. */
export function trendGrainFor(range: Range, grain: Grain): Grain {
  return range === "1y" && grain === "day" ? "week" : grain
}

export function parseQaParams(sp: SP): QaParams {
  const member = one(sp.member)
  const range = pick(one(sp.range), ["1m", "3m", "1y"] as const, DEFAULTS.range)
  const grain = trendGrainFor(range, pick(one(sp.grain), ["day", "week", "month"] as const, DEFAULTS.grain))
  return {
    view: pick(one(sp.view), ["team", "individual", "issues", "escaped", "insights"], DEFAULTS.view),
    project: pick(one(sp.project), ["PBSCR", "APP", "all"] as const, "all") === "all" ? undefined : (one(sp.project) as Project),
    member: member && member.length <= 128 ? member : undefined,
    series: pick(one(sp.series), ["sp", "pace", "cycle", "volume", "return"], DEFAULTS.series),
    range,
    grain,
    lb: pick(one(sp.lb), ["today", "week", "month"], DEFAULTS.lb),
    split: pick(one(sp.split), ["type", "priority", "project", "size"], DEFAULTS.split),
    backlog: pick(one(sp.backlog), ["tickets", "weeks"], DEFAULTS.backlog),
    issues: pick(one(sp.issues), ["all", "critical", "aging"], DEFAULTS.issues),
  }
}

/** Link to the QA tab with some params changed. Defaults are left out of the URL. */
export function qaHref(p: QaParams, patch: Partial<QaParams> = {}): string {
  const next = { ...p, ...patch }
  const q = new URLSearchParams({ tab: "qa" })
  for (const k of Object.keys(DEFAULTS) as (keyof QaParams)[]) {
    if (next[k] !== DEFAULTS[k]) q.set(k, String(next[k]))
  }
  if (next.project) q.set("project", next.project)
  if (next.member) q.set("member", next.member)
  return `/?${q.toString()}`
}
