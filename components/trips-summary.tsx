"use client"

import { useState } from "react"
import { cn } from "@/lib/utils"
import { Card, CardTitle, Answer, Strong, SampleTag } from "@/components/pace/ui"
import { TripsLineChart } from "@/components/pace-line-chart"
import {
  tripsTeams,
  devTeamMembers,
  DEV_2025_MONTHLY_BASELINE,
  type TripsLetterTeam,
  type TripsMemberPace,
  type DevMemberPace,
} from "@/lib/dashboard-data"

const dayOptions = [7, 14, 30] as const
type DayWindow = (typeof dayOptions)[number]

// Same colours as the series in the TRIPS trend chart.
const letterSwatch: Record<string, string> = {
  T: "var(--color-chart-1)",
  R: "var(--color-chart-3)",
  I: "var(--color-chart-4)",
  P: "var(--color-chart-2)",
  S: "var(--color-chart-5)",
  Dev: "var(--color-muted-foreground)",
}

// ========================================
// % diff vs 60-day average
// ========================================

function computeDelta(currentPace: number, avg60DailyPace: number, days: number): number | null {
  if (avg60DailyPace <= 0) return null
  const expectedPace = avg60DailyPace * days
  if (expectedPace === 0) return null
  return ((currentPace - expectedPace) / expectedPace) * 100
}

function Delta({ delta, suffix }: { delta: number | null; suffix?: string }) {
  if (delta === null) return <span className="text-muted-foreground">–</span>
  const up = delta >= 0
  return (
    <span className={cn("tabular-nums", up ? "text-good" : "text-bad")}>
      {up ? "↑" : "↓"} {Math.abs(delta).toFixed(0)}%{suffix ? <span className="text-muted-foreground"> {suffix}</span> : null}
    </span>
  )
}

function isTbd(team: { members: { name: string }[] }) {
  return team.members.length === 1 && team.members[0].name === "TBD"
}

interface TripsSummaryProps {
  testingMembers?: TripsMemberPace[]
  crMembers?: TripsMemberPace[]
  docMembers?: TripsMemberPace[]
  supportMembers?: TripsMemberPace[]
}

export function TripsSummary({ testingMembers, crMembers, docMembers, supportMembers }: TripsSummaryProps) {
  const [days, setDays] = useState<DayWindow>(7)

  // Live members replace the static ones where a live source exists.
  const liveOverrides: Record<string, TripsMemberPace[] | undefined> = {
    T: testingMembers,
    R: crMembers,
    P: docMembers,
    S: supportMembers,
  }

  const teams = tripsTeams.map((team) => {
    const liveMembers = liveOverrides[team.key]
    return liveMembers ? { ...team, members: liveMembers } : team
  })

  const letterTotals = teams.map((team) => {
    const totalPace = team.members.reduce((s, m) => s + m.pace[days], 0)
    const totalSP = team.members.reduce((s, m) => s + m.sp[days], 0)
    const totalTix = team.members.reduce((s, m) => s + m.tickets[days], 0)
    const totalAvg60Daily = team.members.reduce((s, m) => s + m.avg60DailyPace, 0)
    return {
      team,
      totalPace,
      totalSP,
      totalTix,
      delta: computeDelta(totalPace, totalAvg60Daily, days),
      tbd: isTbd(team),
      // No live source answered (missing or errored), so these are the static placeholder people.
      // A live source with nobody in it is still live: it counts as 0.
      sample: !isTbd(team) && liveOverrides[team.key] === undefined,
    }
  })

  // The headline counts live letters only; sample letters would inflate it.
  const liveTotals = letterTotals.filter((l) => !l.tbd && !l.sample)
  const sampleLetters = letterTotals.filter((l) => l.sample).map((l) => l.team.key)
  const tripsTotal = liveTotals.reduce((s, l) => s + l.totalPace, 0)
  const tripsDelta = computeDelta(
    tripsTotal,
    liveTotals.reduce((s, l) => s + l.team.members.reduce((a, m) => a + m.avg60DailyPace, 0), 0),
    days,
  )
  const devTotal = devTeamMembers.reduce((s, m) => s + m.pace[days], 0)
  const devDelta = computeDelta(devTotal, devTeamMembers.reduce((s, m) => s + m.avg60DailyPace, 0), days)
  const devMultiple = devTeamMembers.length ? devTotal / ((DEV_2025_MONTHLY_BASELINE / 30) * days * devTeamMembers.length) : 0

  return (
    <div className="flex flex-col gap-5">
      {/* Title + range */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em]">TRIPS pace</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            The team moved <Strong>{tripsTotal.toFixed(1)} SP</Strong> in the last {days} days
            {tripsDelta !== null ? (
              <>
                , <Delta delta={tripsDelta} suffix="vs the 60-day average" />
              </>
            ) : null}
            .
            {sampleLetters.length ? (
              <> {sampleLetters.join(", ")} {sampleLetters.length === 1 ? "shows" : "show"} sample data and {sampleLetters.length === 1 ? "is" : "are"} not counted.</>
            ) : null}
          </p>
        </div>
        <div role="group" aria-label="Range" className="flex gap-0.5 rounded-lg bg-sunken p-[3px]">
          {dayOptions.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              aria-pressed={days === d}
              className={cn(
                "flex min-h-[30px] items-center rounded-md px-3 text-[13px]",
                days === d
                  ? "bg-pill-on font-semibold text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08)]"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Last {d} days
            </button>
          ))}
        </div>
      </div>

      {/* KPI tiles: one per letter, then Dev */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {letterTotals.map((lt) => (
          <Tile
            key={lt.team.key}
            swatch={letterSwatch[lt.team.key]}
            letter={lt.team.key}
            name={lt.team.label.replace(/^[A-Z] - /, "")}
            muted={lt.tbd}
            sample={lt.sample}
            value={lt.tbd ? "–" : lt.totalPace.toFixed(1)}
            foot={lt.tbd ? <span className="text-muted-foreground">Not tracked yet</span> : <Delta delta={lt.delta} suffix="vs 60d" />}
            sub={lt.tbd ? null : `${lt.totalSP} SP · ${lt.totalTix} tickets`}
          />
        ))}
        <Tile
          swatch={letterSwatch.Dev}
          letter="D"
          name="Software dev"
          sample
          value={devTotal.toFixed(1)}
          foot={<Delta delta={devDelta} suffix="vs 60d" />}
          sub={
            <span className={devMultiple >= 1 ? "text-good" : "text-bad"}>
              {devMultiple.toFixed(2)}× the 2025 baseline
            </span>
          }
        />
      </div>

      {/* Trend, full width */}
      <TripsLineChart />

      {/* Team tables, two per row on wide screens */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {letterTotals
          .filter((lt) => !lt.tbd)
          .map((lt) => (
            <TeamTable key={`${lt.team.key}-${days}`} team={lt.team} days={days} swatch={letterSwatch[lt.team.key]} sample={lt.sample} />
          ))}
        <DevTable key={`dev-${days}`} devMembers={devTeamMembers} days={days} />
      </div>
    </div>
  )
}

// ========================================
// KPI tile
// ========================================

function Tile({
  swatch,
  letter,
  name,
  value,
  foot,
  sub,
  muted,
  sample,
}: {
  swatch: string
  letter: string
  name: string
  value: string
  foot: React.ReactNode
  sub: React.ReactNode
  muted?: boolean
  sample?: boolean
}) {
  return (
    <div className={cn("rounded-xl border border-border bg-card px-5 py-4", muted && "bg-sunken/50")}>
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <span
          className="flex size-5 items-center justify-center rounded-[5px] text-[13px] font-bold text-white dark:text-[#0F1115]"
          style={{ background: muted ? "var(--color-muted-foreground)" : swatch }}
          aria-hidden
        >
          {letter}
        </span>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {sample ? <SampleTag /> : null}
      </div>
      <div className={cn("mt-2 text-[28px] font-semibold leading-none tracking-[-0.02em] tabular-nums", muted && "text-muted-foreground")}>
        {value}
        {!muted ? <span className="ml-1 text-sm font-normal text-muted-foreground">SP</span> : null}
      </div>
      <div className="mt-2 text-[13px]">{foot}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  )
}

// ========================================
// Team tables
// ========================================

const th = "px-3 py-2 text-xs font-medium text-muted-foreground"
const td = "px-3 py-2 text-[13px] tabular-nums"

function useActiveSplit<T extends { name: string; pace: Record<number, number>; sp: Record<number, number>; tickets: Record<number, number> }>(
  members: T[],
  days: DayWindow,
) {
  const [showAll, setShowAll] = useState(false)
  const sorted = [...members].sort((a, b) => b.pace[days] - a.pace[days])
  const active = sorted.filter((m) => m.pace[days] > 0 || m.sp[days] > 0 || m.tickets[days] > 0)
  const hidden = sorted.length - Math.min(active.length, TOP_ROWS)
  // hidden counts against the collapsed view, so it stays stable while expanded
  return { rows: showAll ? sorted : active.slice(0, TOP_ROWS), hidden, showAll, setShowAll }
}

// Long teams show their top people; the rest (including anyone idle) is one click away.
const TOP_ROWS = 8

function MoreToggle({ hidden, showAll, onToggle }: { hidden: number; showAll: boolean; onToggle: () => void }) {
  if (hidden === 0) return null
  return (
    <button type="button" onClick={onToggle} className="mt-2 min-h-9 text-[13px] text-link hover:underline">
      {showAll ? "Show top people only" : `Show ${hidden} more`}
    </button>
  )
}

function TableHead({ swatch, title, sub, tag }: { swatch: string; title: string; sub: string; tag?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <CardTitle>
          <span className="mr-2 inline-block size-2.5 rounded-[3px] align-middle" style={{ background: swatch }} aria-hidden />
          {title}
        </CardTitle>
        <Answer>{sub}</Answer>
      </div>
      {tag}
    </div>
  )
}

function TeamTable({ team, days, swatch, sample }: { team: TripsLetterTeam; days: DayWindow; swatch: string; sample?: boolean }) {
  const { rows, hidden, showAll, setShowAll } = useActiveSplit(team.members, days)
  const totalPace = team.members.reduce((s, m) => s + m.pace[days], 0)
  const totalSP = team.members.reduce((s, m) => s + m.sp[days], 0)
  const totalTix = team.members.reduce((s, m) => s + m.tickets[days], 0)
  const totalDelta = computeDelta(totalPace, team.members.reduce((s, m) => s + m.avg60DailyPace, 0), days)

  return (
    <Card label={team.label}>
      <TableHead swatch={swatch} title={team.label.replace(" - ", " · ")} sub={team.fullLabel} tag={sample ? <SampleTag /> : undefined} />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">Nobody logged work in the last {days} days.</p>
      ) : (
        <table className="mt-3 w-full">
          <thead>
            <tr className="border-b border-border text-right">
              <th className={cn(th, "pl-0 text-left")}>Member</th>
              <th className={th}>Pace</th>
              <th className={th}>vs 60d</th>
              <th className={th}>SP</th>
              <th className={cn(th, "pr-0")}>Tickets</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.name} className="border-b border-border/60 text-right last:border-0">
                <td className={cn(td, "pl-0 text-left font-medium")}>{m.name}</td>
                <td className={cn(td, "font-semibold")}>{m.pace[days].toFixed(1)}</td>
                <td className={td}>
                  <Delta delta={computeDelta(m.pace[days], m.avg60DailyPace, days)} />
                </td>
                <td className={cn(td, "text-muted-foreground")}>{m.sp[days]}</td>
                <td className={cn(td, "pr-0 text-muted-foreground")}>{m.tickets[days]}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border text-right font-semibold">
              <td className={cn(td, "pl-0 text-left")}>Team total</td>
              <td className={td}>{totalPace.toFixed(1)}</td>
              <td className={td}>
                <Delta delta={totalDelta} />
              </td>
              <td className={td}>{totalSP}</td>
              <td className={cn(td, "pr-0")}>{totalTix}</td>
            </tr>
          </tfoot>
        </table>
      )}
      <MoreToggle hidden={hidden} showAll={showAll} onToggle={() => setShowAll(!showAll)} />
    </Card>
  )
}

function DevTable({ devMembers, days }: { devMembers: DevMemberPace[]; days: DayWindow }) {
  const { rows, hidden, showAll, setShowAll } = useActiveSplit(devMembers, days)
  const perMemberBaseline = (DEV_2025_MONTHLY_BASELINE / 30) * days
  const totalPace = devMembers.reduce((s, m) => s + m.pace[days], 0)
  const totalSP = devMembers.reduce((s, m) => s + m.sp[days], 0)
  const totalTix = devMembers.reduce((s, m) => s + m.tickets[days], 0)
  const totalDelta = computeDelta(totalPace, devMembers.reduce((s, m) => s + m.avg60DailyPace, 0), days)
  const totalMultiple = devMembers.length ? totalPace / (perMemberBaseline * devMembers.length) : 0

  return (
    <Card label="Software dev pace">
      <TableHead
        swatch={letterSwatch.Dev}
        title="Software dev"
        sub={`2025 baseline: ${DEV_2025_MONTHLY_BASELINE} SP a month per developer`}
        tag={<SampleTag />}
      />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">Nobody logged work in the last {days} days.</p>
      ) : (
      <table className="mt-3 w-full">
        <thead>
          <tr className="border-b border-border text-right">
            <th className={cn(th, "pl-0 text-left")}>Developer</th>
            <th className={th}>Pace</th>
            <th className={th}>vs 60d</th>
            <th className={th}>SP</th>
            <th className={th}>Tickets</th>
            <th className={cn(th, "pr-0")}>× 2025</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const multiple = m.pace[days] / perMemberBaseline
            return (
              <tr key={m.name} className="border-b border-border/60 text-right last:border-0">
                <td className={cn(td, "pl-0 text-left font-medium")}>{m.name}</td>
                <td className={cn(td, "font-semibold")}>{m.pace[days].toFixed(1)}</td>
                <td className={td}>
                  <Delta delta={computeDelta(m.pace[days], m.avg60DailyPace, days)} />
                </td>
                <td className={cn(td, "text-muted-foreground")}>{m.sp[days]}</td>
                <td className={cn(td, "text-muted-foreground")}>{m.tickets[days]}</td>
                <td className={cn(td, "pr-0", multiple >= 1 ? "text-good" : "text-bad")}>{multiple.toFixed(2)}×</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-border text-right font-semibold">
            <td className={cn(td, "pl-0 text-left")}>Team total</td>
            <td className={td}>{totalPace.toFixed(1)}</td>
            <td className={td}>
              <Delta delta={totalDelta} />
            </td>
            <td className={td}>{totalSP}</td>
            <td className={td}>{totalTix}</td>
            <td className={cn(td, "pr-0", totalMultiple >= 1 ? "text-good" : "text-bad")}>{totalMultiple.toFixed(2)}×</td>
          </tr>
        </tfoot>
      </table>
      )}
      <MoreToggle hidden={hidden} showAll={showAll} onToggle={() => setShowAll(!showAll)} />
    </Card>
  )
}
