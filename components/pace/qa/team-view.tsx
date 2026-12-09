import type { LeaderRow, Snapshot, TrendPoint } from "@/lib/pace/qa"
import { AreaLineChart } from "../charts"
import { Answer, Card, CardTitle, Chips, Empty, Segmented, Strong, TextLink, delta, fmt, toneClass } from "../ui"
import { qaHref, trendGrainFor, type QaParams, type Series } from "./params"
import { cn } from "@/lib/utils"

// ---------------------------------------------------------------------------
// Today's snapshot
// ---------------------------------------------------------------------------

export function SnapshotSection({
  w7,
  prior7,
  w28,
  prior28,
  p,
}: {
  w7: Snapshot | null
  prior7: Snapshot | null
  w28: Snapshot | null
  prior28: Snapshot | null
  p: QaParams
}) {
  const v = (s: Snapshot | null, f: (s: Snapshot) => number | null) => (s ? f(s) : null)
  const kpis = [
    {
      label: "SP throughput",
      value: fmt.sp(v(w7, (s) => s.spPassed)),
      unit: "SP · 7d",
      d: delta(v(w7, (s) => s.spPassed), v(prior7, (s) => s.spPassed), { higherIsBetter: true }),
      foot: `${w7?.ticketsPassed ?? 0} tickets${w7?.unpointedPassed ? ` (${w7.unpointedPassed} unpointed)` : ""} · 28 BD: ${fmt.sp(v(w28, (s) => s.spPassed))} SP · prior 28 BD: ${fmt.sp(v(prior28, (s) => s.spPassed))}`,
    },
    {
      label: "QA PACE",
      value: fmt.sp(v(w7, (s) => s.paceSp)),
      unit: "pace SP · 7d",
      d: delta(v(w7, (s) => s.paceSp), v(prior7, (s) => s.paceSp), { higherIsBetter: true }),
      foot: `28 BD: ${fmt.sp(v(w28, (s) => s.paceSp))} · prior 28 BD: ${fmt.sp(v(prior28, (s) => s.paceSp))}`,
    },
    {
      label: "Assigned to QA",
      value: fmt.int(v(w7, (s) => s.assignedTickets)),
      unit: "tickets · 7d",
      // More work arriving is neither good nor bad: show it as a warning colour when it rises.
      d: (() => {
        const d = delta(v(w7, (s) => s.assignedTickets), v(prior7, (s) => s.assignedTickets), { higherIsBetter: false })
        return d.tone === "bad" ? { ...d, tone: "warn" as const } : d.tone === "good" ? { ...d, tone: "muted" as const } : d
      })(),
      foot: `${fmt.sp(v(w7, (s) => s.assignedSp))} SP · 28 BD: ${fmt.int(v(w28, (s) => s.assignedTickets))} tickets`,
    },
    {
      label: "Return rate",
      value: fmt.pct(v(w7, (s) => s.returnRatePct)),
      unit: "7d",
      d: delta(v(w7, (s) => s.returnRatePct), v(prior7, (s) => s.returnRatePct), { higherIsBetter: false, unit: " pts" }),
      foot: `28 BD: ${fmt.pct(v(w28, (s) => s.returnRatePct))} · prior 28 BD: ${fmt.pct(v(prior28, (s) => s.returnRatePct))}`,
    },
  ]
  const cycles = [
    { label: "Q-Cycle", hint: "created → QA", now: w7?.qCycleBd ?? null, prior: prior7?.qCycleBd ?? null },
    { label: "T-Cycle", hint: "created → done", now: w7?.tCycleBd ?? null, prior: prior7?.tCycleBd ?? null },
    { label: "R-Age", hint: "QA pushback age", now: w7?.rAgeBd ?? null, prior: prior7?.rAgeBd ?? null },
  ]
  return (
    <section aria-label="Today's snapshot">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
        <h2 className="m-0 text-base font-semibold">Today&apos;s snapshot</h2>
        <span className="text-[13px] text-muted-foreground">
          Last 7 business days, with the last 28 business days and the prior period for context
        </span>
      </div>
      <div className="grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(240px,1fr))]">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-border bg-card px-5 py-[18px]">
            <div className="text-[13px] text-muted-foreground">{k.label}</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="tnum text-[32px] font-bold tracking-[-0.02em]">{k.value}</span>
              <span className="text-[13px] text-muted-foreground">{k.unit}</span>
            </div>
            <div className={cn("mt-1 text-[13px]", toneClass[k.d.tone])}>{k.d.text}</div>
            <div className="tnum mt-2.5 border-t border-border pt-2.5 text-xs text-muted-foreground">{k.foot}</div>
          </div>
        ))}
      </div>
      <div className="mt-3.5 grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(360px,1fr))]">
        <div className="rounded-xl border border-border bg-card px-5 py-[18px]">
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] text-muted-foreground">Cycle times · business days, average</span>
            <span className="text-xs text-muted-foreground">vs prior 7d</span>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-3">
            {cycles.map((c) => {
              const d = delta(c.now, c.prior, { higherIsBetter: false, digits: 1, suffix: "" })
              return (
                <div key={c.label}>
                  <div className="text-xs font-semibold text-muted-foreground">{c.label}</div>
                  <div className="tnum mt-1 text-2xl font-bold">{c.now === null ? "–" : c.now.toFixed(1)}</div>
                  <div className={cn("text-xs", toneClass[d.tone])}>{c.now === null ? "nothing measured" : d.text}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{c.hint}</div>
                </div>
              )
            })}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card px-5 py-[18px]">
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] text-muted-foreground">Quality · last 28 business days</span>
            <a href={qaHref(p, { view: "escaped" })} className="text-[13px] text-link hover:underline">
              Escaped bugs →
            </a>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-3">
            <div>
              <div className="text-xs font-semibold text-muted-foreground">Escaped defects</div>
              <div className="tnum mt-1 text-2xl font-bold">{fmt.int(w28?.escapedDefects)}</div>
              <div className="text-xs text-muted-foreground">{fmt.int(prior28?.escapedDefects)} in prior 28 BD</div>
            </div>
            <div>
              <div className="text-xs font-semibold text-muted-foreground">Crit bugs open</div>
              <div className={cn("tnum mt-1 text-2xl font-bold", (w28?.criticalBugsOpen ?? 0) > 0 && "text-bad")}>
                {fmt.int(w28?.criticalBugsOpen)}
              </div>
              <div className="text-xs text-muted-foreground">escaped, Critical or Highest</div>
            </div>
            <div>
              <div className="text-xs font-semibold text-muted-foreground">Crit bugs resolved</div>
              <div className="tnum mt-1 text-2xl font-bold">{fmt.int(w28?.criticalBugsResolved)}</div>
              <div className="text-xs text-muted-foreground">{fmt.int(prior28?.criticalBugsResolved)} in prior 28 BD</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Trend
// ---------------------------------------------------------------------------

// additive: per-period values can be averaged as-is. Cycle times and return
// rates are per-ticket ratios, so a plain mean across periods would mislead.
const SERIES: Record<Series, { label: string; unit: string; additive: boolean; pick: (t: TrendPoint) => number | null; format: (v: number | null) => string }> = {
  sp: { label: "SP throughput", additive: true, unit: "SP", pick: (t) => t.spPassed, format: fmt.sp },
  pace: { label: "Pace", additive: true, unit: "pace SP", pick: (t) => t.paceSp, format: fmt.sp },
  cycle: { label: "Cycle time", additive: false, unit: "BD (T-Cycle)", pick: (t) => t.tCycleBd, format: (v) => (v === null ? "–" : v.toFixed(1)) },
  volume: { label: "Volume", additive: true, unit: "tickets assigned", pick: (t) => t.assignedTickets, format: fmt.int },
  return: { label: "Return rate", additive: false, unit: "%", pick: (t) => t.returnRatePct, format: fmt.pct },
}
const GRAIN_WORD = { day: "day", week: "week", month: "month" } as const

export function TrendSection({ trend, p }: { trend: TrendPoint[]; p: QaParams }) {
  const s = SERIES[p.series]
  const values = trend.map(s.pick)
  const labels = trend.map((t) => (p.grain === "month" ? fmt.monthYear(t.periodStart) : fmt.shortDate(t.periodStart)))
  const measured = values.filter((v): v is number => v !== null)
  const hasData = trend.some((t) => t.passEvents > 0 || t.assignedTickets > 0)
  // The last period is still running, so leave it out of the average.
  const complete = values.slice(0, -1).filter((v): v is number => v !== null)
  const avg = s.additive && complete.length ? complete.reduce((a, b) => a + b, 0) / complete.length : null
  const last = values.length ? values[values.length - 1] : null
  return (
    <Card label="Trend">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <CardTitle>Trend</CardTitle>
        <Chips
          label="Series"
          items={(Object.keys(SERIES) as Series[]).map((k) => ({ label: SERIES[k].label, href: qaHref(p, { series: k }), on: k === p.series }))}
        />
        <div className="ml-auto flex gap-3">
          <Segmented
            label="Range"
            items={(["1m", "3m", "1y"] as const).map((r) => ({ label: r, href: qaHref(p, { range: r, grain: trendGrainFor(r, p.grain) }), on: r === p.range }))}
          />
          <Segmented
            label="Grain"
            items={(
              [
                ["day", "Daily"],
                ["week", "Weekly"],
                ["month", "Monthly"],
              ] as const
            )
              .filter(([g]) => trendGrainFor(p.range, g) === g)
              .map(([g, l]) => ({ label: l, href: qaHref(p, { grain: g }), on: g === p.grain }))}
          />
        </div>
      </div>
      {hasData && measured.length ? (
        <>
          <Answer>
            {s.label} per {GRAIN_WORD[p.grain]}
            {avg !== null ? (
              <>
                . <Strong>Averaging {s.format(avg)} {s.unit === "%" ? "" : s.unit}</Strong> over the last {complete.length} full{" "}
                {GRAIN_WORD[p.grain]}s
              </>
            ) : null}
            ; this {GRAIN_WORD[p.grain]} so far: {s.format(last)}
            {s.unit === "%" ? "" : ` ${s.unit}`}.
          </Answer>
          <AreaLineChart
            values={values}
            labels={labels}
            format={s.format}
            describe={`${s.label} per ${GRAIN_WORD[p.grain]} over ${p.range}, from ${labels[0]} to ${labels[labels.length - 1]}`}
          />
        </>
      ) : (
        <Empty title="No data in this range yet">
          The trend fills in once Jira history is in the pace_jira_* tables. Try a longer range, or check that the n8n
          ingest has run.
        </Empty>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Leaderboard
// ---------------------------------------------------------------------------

export function teamLabel(team: string | null, onRoster: boolean) {
  return onRoster && team ? team : "Other"
}

export function LeaderboardSection({ rows, p }: { rows: LeaderRow[]; p: QaParams }) {
  const sorted = [...rows].sort((a, b) => b.sp - a.sp || b.tickets - a.tickets)
  const periodWord = { today: "today", week: "this week", month: "this month" }[p.lb]
  return (
    <Card label="Leaderboard">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <CardTitle>Leaderboard</CardTitle>
        <Segmented
          label="Period"
          size="md"
          items={(
            [
              ["today", "Today"],
              ["week", "This week"],
              ["month", "This month"],
            ] as const
          ).map(([k, l]) => ({ label: l, href: qaHref(p, { lb: k }), on: k === p.lb }))}
        />
        <span className="ml-auto text-[13px] text-muted-foreground">
          <b className="text-good">FP</b> first pass · <b className="text-rp">RP</b> repeat pass
        </span>
      </div>
      {sorted.length === 0 ? (
        <Empty title={`No QA passes ${periodWord}`} compact>
          Testers appear here as soon as a ticket moves out of QA to a pass status.
        </Empty>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
                <th className="w-10 border-b border-border px-3 py-2.5 font-medium">#</th>
                <th className="border-b border-border px-3 py-2.5 font-medium">Tester</th>
                <th className="border-b border-border px-3 py-2.5 text-right font-medium">Tix</th>
                <th className="border-b border-border px-3 py-2.5 text-right font-medium">SP</th>
                <th className="w-[28%] border-b border-border px-3 py-2.5 font-medium">FP / RP</th>
                <th className="border-b border-border px-3 py-2.5 text-right font-medium">Avg cycle</th>
                <th className="border-b border-border px-3 py-2.5 text-right font-medium">Churn</th>
              </tr>
            </thead>
            <tbody className="text-sm">
              {sorted.map((r, i) => {
                const total = r.fpTickets + r.rpTickets
                const fpW = total ? (r.fpTickets / total) * 100 : 0
                return (
                  <tr key={r.accountId} className={cn(i === 0 && "bg-row-top")}>
                    <td className="tnum border-b border-border p-3 font-semibold text-muted-foreground">{i + 1}</td>
                    <td className={cn("border-b border-border p-3", i === 0 && "font-semibold")}>
                      <a href={qaHref(p, { view: "individual", member: r.accountId })} className="hover:underline">
                        {r.name}
                      </a>{" "}
                      <span className="text-xs font-normal text-muted-foreground">{teamLabel(r.team, r.onRoster)}</span>
                    </td>
                    <td className="tnum border-b border-border p-3 text-right">{r.tickets}</td>
                    <td className="tnum border-b border-border p-3 text-right font-semibold">
                      {fmt.sp(r.sp)}
                      {r.unpointed ? <span className="ml-1 text-xs font-normal text-muted-foreground">+{r.unpointed}?</span> : null}
                    </td>
                    <td className="border-b border-border p-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-2 flex-1 overflow-hidden rounded bg-track">
                          <div className="bg-good" style={{ width: `${fpW}%` }} />
                          <div className="bg-rp" style={{ width: `${total ? 100 - fpW : 0}%` }} />
                        </div>
                        <span className="tnum whitespace-nowrap text-[13px]">
                          <span className="text-good">{r.fpTickets}</span> / <span className="text-rp">{r.rpTickets}</span>
                        </span>
                      </div>
                    </td>
                    <td className="tnum border-b border-border p-3 text-right">{fmt.days(r.avgCycleBd)}</td>
                    <td className={cn("tnum border-b border-border p-3 text-right", (r.churnPct ?? 0) >= 20 && "text-bad")}>
                      {fmt.pct(r.churnPct)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <TextLink href={qaHref(p, { view: "individual" })}>Open each tester&apos;s card in Individual →</TextLink>
    </Card>
  )
}
