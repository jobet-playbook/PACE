/**
 * Individual subtab. Without a member: one card per tester who passed
 * something this month. With a member: their trend (pace_qa_tester_trend),
 * this week / month numbers and what they have in QA now.
 */
import type { LeaderRow, TesterTrendPoint, WipTicket } from "@/lib/pace/qa"
import { AreaLineChart } from "../charts"
import { Answer, Card, CardTitle, Empty, Segmented, Strong, TextLink, fmt } from "../ui"
import { IssuesView, type NameMap } from "./issues-view"
import { qaHref, type QaParams } from "./params"
import { teamLabel } from "./team-view"

export function TesterPicker({ rows, p }: { rows: LeaderRow[]; p: QaParams }) {
  const sorted = [...rows].sort((a, b) => b.sp - a.sp)
  return (
    <Card label="Testers">
      <CardTitle>Pick a tester</CardTitle>
      <Answer>Everyone with a QA pass in the last month. Open one to see their trend and their tickets in QA.</Answer>
      {sorted.length === 0 ? (
        <Empty title="No testers with passes this month">
          Testers appear once they move a ticket out of QA. The roster (pace_people) adds teams and names.
        </Empty>
      ) : (
        <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          {sorted.map((r) => (
            <a
              key={r.accountId}
              href={qaHref(p, { view: "individual", member: r.accountId })}
              className="rounded-lg border border-border p-4 hover:border-brand-soft"
            >
              <div className="font-semibold">{r.name}</div>
              <div className="text-xs text-muted-foreground">{teamLabel(r.team, r.onRoster)}</div>
              <div className="tnum mt-2 text-sm">
                <Strong>{fmt.sp(r.sp)}</Strong> SP · {r.tickets} tix · {fmt.days(r.avgCycleBd)}
              </div>
            </a>
          ))}
        </div>
      )}
    </Card>
  )
}

export function TesterDetail({
  name,
  team,
  trend,
  week,
  month,
  wip,
  names,
  p,
}: {
  names: NameMap
  name: string
  team: string
  trend: TesterTrendPoint[]
  week: LeaderRow | undefined
  month: LeaderRow | undefined
  wip: WipTicket[]
  p: QaParams
}) {
  const labels = trend.map((t) => (p.grain === "month" ? fmt.monthYear(t.periodStart) : fmt.shortDate(t.periodStart)))
  const hasData = trend.some((t) => t.passEvents > 0)
  const stats = [
    { label: "SP this week", value: fmt.sp(week?.sp ?? 0) },
    { label: "SP this month", value: fmt.sp(month?.sp ?? 0) },
    { label: "Avg cycle (month)", value: fmt.days(month?.avgCycleBd ?? null) },
    { label: "Churn (month)", value: fmt.pct(month?.churnPct ?? null) },
  ]
  return (
    <div className="flex flex-col gap-4">
      <Card label="Tester">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <CardTitle>
            {name} <span className="text-sm font-normal text-muted-foreground">{team}</span>
          </CardTitle>
          <div className="ml-auto flex gap-3">
            <Segmented
              label="Range"
              items={(["1m", "3m", "1y"] as const).map((r) => ({ label: r, href: qaHref(p, { range: r }), on: r === p.range }))}
            />
            <Segmented
              label="Grain"
              items={(["day", "week", "month"] as const).map((g) => ({
                label: g[0].toUpperCase() + g.slice(1),
                href: qaHref(p, { grain: g }),
                on: g === p.grain,
              }))}
            />
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          {stats.map((s) => (
            <div key={s.label} className="rounded-lg bg-sunken px-4 py-3">
              <div className="text-xs text-muted-foreground">{s.label}</div>
              <div className="tnum mt-1 text-xl font-semibold">{s.value}</div>
            </div>
          ))}
        </div>
        {hasData ? (
          <AreaLineChart
            values={trend.map((t) => t.spPassed)}
            labels={labels}
            describe={`${name}: SP passed per ${p.grain}`}
          />
        ) : (
          <Empty title={`No passes for ${name} in this range`} compact>
            Try a longer range.
          </Empty>
        )}
        <div className="mt-2">
          <TextLink href={qaHref(p, { view: "individual", member: undefined })}>← All testers</TextLink>
        </div>
      </Card>
      <IssuesView wip={wip} p={p} names={names} />
    </div>
  )
}

export function MemberNotFound({ p }: { p: QaParams }) {
  return (
    <Card label="Tester">
      <Empty title="No QA activity for this person">
        They have no passes in the last month and nothing in QA. <a className="text-link" href={qaHref(p, { member: undefined })}>Clear the filter</a>.
      </Empty>
    </Card>
  )
}

