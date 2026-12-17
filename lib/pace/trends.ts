/**
 * Typed reads of the migration-012 trend functions (Code Review and PRD/Docs
 * Trend charts). Server-only: every call goes through lib/pace/source.ts.
 */
import { rpc } from "./source"

export type TrendKind = "code-review" | "documentation"
export type TrendGrain = "day" | "week" | "month"
export type TrendRange = "1m" | "3m" | "1y"

/** One period of a stage trend. Fields a kind has no data for are null. */
export interface StagePoint {
  periodStart: string
  /** Tickets that passed review (CR) or reached ready for dev (Docs). */
  tickets: number
  storyPoints: number
  unpointed: number
  /** CR only: SP / (returns in the period + 1), per ticket. */
  paceSp: number | null
  /** CR only: median business days in review before a pass. */
  medianCycleBd: number | null
  /** CR only: returns / (passes + returns) * 100. */
  returnRatePct: number | null
}

const n = (v: unknown): number => (v === null || v === undefined || v === "" ? 0 : Number(v))
const nn = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v))

export function isTrendKind(v: unknown): v is TrendKind {
  return v === "code-review" || v === "documentation"
}
export function isTrendGrain(v: unknown): v is TrendGrain {
  return v === "day" || v === "week" || v === "month"
}
export function isTrendRange(v: unknown): v is TrendRange {
  return v === "1m" || v === "3m" || v === "1y"
}

export async function getStageTrend(kind: TrendKind, grain: TrendGrain, range: TrendRange): Promise<StagePoint[]> {
  if (grain === "day" && range === "1y") throw new Error("Daily points over a year are not supported")
  const args = { p_grain: grain, p_range: range }
  if (kind === "code-review") {
    const rows = await rpc("pace_cr_trend", args)
    return rows.map((r) => ({
      periodStart: String(r.period_start),
      tickets: n(r.tickets),
      storyPoints: n(r.story_points),
      unpointed: n(r.unpointed),
      paceSp: nn(r.pace_sp),
      medianCycleBd: nn(r.median_cycle_bd),
      returnRatePct: nn(r.return_rate_pct),
    }))
  }
  const rows = await rpc("pace_prd_ready_trend", args)
  return rows.map((r) => ({
    periodStart: String(r.period_start),
    tickets: n(r.tickets),
    storyPoints: n(r.story_points),
    unpointed: n(r.unpointed),
    paceSp: null,
    medianCycleBd: null,
    returnRatePct: null,
  }))
}
