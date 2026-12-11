/**
 * QA tab (server component). Every number comes from the migration-010
 * functions through lib/pace/qa.ts; nothing here talks to Jira.
 */
import { Suspense, type ReactNode } from "react"
import {
  getBacklog,
  getLeaderboard,
  getSnapshot,
  getTeamPasses,
  getTesterPasses,
  getTesterTrend,
  getTimeToDone,
  getTrend,
  getWip,
  getWipByEpic,
  daysBefore,
  windowEnd,
  type LeaderRow,
} from "@/lib/pace/qa"
import { dataSourceKind } from "@/lib/pace/source"
import { cn } from "@/lib/utils"
import { CardSkeleton, SnapshotSkeleton } from "../skeletons"
import { Card, Empty, Segmented, Strong, Answer, CardTitle, TextLink, fmt } from "../ui"
import { BacklogCard, BigTicketsCard, StuckEpicsCard, TimeToDoneCard } from "./deeper-views"
import { IssuesView, filterIssues, type NameMap } from "./issues-view"
import { MemberNotFound, TesterDetail, TesterPicker } from "./individual-view"
import { parseQaParams, qaHref, type QaParams, type QaView } from "./params"
import { LeaderboardSection, SnapshotSection, TrendSection, teamLabel } from "./team-view"


function Dropdown({ label, current, items }: { label: string; current: string; items: { label: string; href: string; on: boolean }[] }) {
  return (
    <details key={current} className="relative">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-[13px] hover:border-brand-soft">
        <span className="text-muted-foreground">{label}:</span> <span className="font-medium">{current}</span>
        <span aria-hidden className="text-muted-foreground">▾</span>
      </summary>
      <div className="absolute right-0 z-20 mt-1 max-h-80 min-w-48 overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-lg">
        {items.map((it) => (
          <a
            key={it.href}
            href={it.href}
            aria-current={it.on ? "true" : undefined}
            className={cn("block rounded-md px-3 py-2 text-[13px] hover:bg-sunken", it.on && "font-semibold text-brand")}
          >
            {it.label}
          </a>
        ))}
      </div>
    </details>
  )
}

function SourceNote() {
  const kind = dataSourceKind()
  const text = {
    supabase: null,
    fixture: "Dev data: in-process PGlite with migrations 009 + 010 and a generated seed (no roster).",
    "fixture-roster": "Dev data: in-process PGlite with migrations 009 + 010, a generated seed and a sample roster.",
    empty: "Dev data: in-process PGlite with migrations 009 + 010 and no rows.",
    none: "No data source: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set.",
  }[kind]
  return text ? <p className="mt-6 text-center text-xs text-muted-foreground">{text}</p> : null
}

function ErrorCard({ error }: { error: unknown }) {
  return (
    <Card label="Error">
      <Empty title="The QA numbers could not be loaded">
        {error instanceof Error ? error.message : "Unknown error"}. The other tabs still work.
      </Empty>
    </Card>
  )
}

// The Team view's sections stream in separately: leaderboard and the fast
// deeper views render first; the snapshot tiles, trend chart and time-to-done
// card (the slowest functions) each wait in their own boundary. Each boundary
// is keyed on the params its data depends on, so changing one of them shows
// that section's skeleton instead of leaving stale numbers on screen.

async function SnapshotBlock({ p }: { p: QaParams }) {
  let data: Awaited<ReturnType<typeof getSnapshot>>[]
  try {
    data = await Promise.all([
      getSnapshot("w7", p.project),
      getSnapshot("prior_w7", p.project),
      getSnapshot("w28", p.project),
      getSnapshot("prior_w28", p.project),
    ])
  } catch (error) {
    console.error("[qa-tab] snapshot", error)
    return <ErrorCard error={error} />
  }
  const [w7, prior7, w28, prior28] = data
  return <SnapshotSection w7={w7} prior7={prior7} w28={w28} prior28={prior28} p={p} />
}

async function TrendBlock({ p }: { p: QaParams }) {
  let trend: Awaited<ReturnType<typeof getTrend>>
  try {
    trend = await getTrend(p.grain, p.range, p.project)
  } catch (error) {
    console.error("[qa-tab] trend", error)
    return <ErrorCard error={error} />
  }
  return <TrendSection trend={trend} p={p} />
}

async function TimeToDoneBlock({ p, since }: { p: QaParams; since: string }) {
  let rows: Awaited<ReturnType<typeof getTimeToDone>>
  try {
    rows = await getTimeToDone(p.split, since, p.project)
  } catch (error) {
    console.error("[qa-tab] time to done", error)
    return <ErrorCard error={error} />
  }
  return <TimeToDoneCard rows={rows} p={p} sinceLabel="last 6 months" />
}

async function TeamView({ p, now }: { p: QaParams; now: Date }) {
  // Rounded to the hour so the cached rpc keys repeat (lib/pace/source.ts).
  const endAt = windowEnd(now)
  const end = endAt.toISOString()
  const since = daysBefore(endAt, 182)
  const [leaders, wip, backlog, epics, teams, testers] = await Promise.all([
    getLeaderboard(p.lb, p.project),
    getWip(p.project),
    getBacklog(since.slice(0, 10), p.project),
    getWipByEpic(p.project),
    getTeamPasses(daysBefore(endAt, 90), end, p.project),
    getTesterPasses(daysBefore(endAt, 90), end, p.project),
  ])
  const proj = p.project ?? "all"
  return (
    <div className="flex flex-col gap-4">
      <Suspense key={`snapshot|${proj}`} fallback={<SnapshotSkeleton />}>
        <SnapshotBlock p={p} />
      </Suspense>
      <Suspense key={`trend|${proj}|${p.grain}|${p.range}`} fallback={<CardSkeleton label="Trend" bodyClassName="h-64" />}>
        <TrendBlock p={p} />
      </Suspense>
      <LeaderboardSection rows={leaders} p={p} />
      <h2 className="mt-4 text-[13px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Deeper views</h2>
      <div className="grid gap-4 lg:grid-cols-2">
        <BacklogCard points={backlog} wip={wip} p={p} />
        <BigTicketsCard teams={teams} testers={testers} windowLabel="last 90 days" />
        <StuckEpicsCard epics={epics} p={p} />
        <Suspense key={`ttd|${proj}|${p.split}`} fallback={<CardSkeleton label="Time to done" />}>
          <TimeToDoneBlock p={p} since={since} />
        </Suspense>
      </div>
    </div>
  )
}

async function IndividualView({ p, month, names }: { p: QaParams; month: LeaderRow[]; names: NameMap }) {
  if (!p.member) return <TesterPicker rows={month} p={p} />
  const [trend, week, wip] = await Promise.all([
    getTesterTrend(p.member, p.grain, p.range, p.project),
    getLeaderboard("week", p.project),
    getWip(p.project),
  ])
  const m = month.find((r) => r.accountId === p.member)
  const mine = filterIssues(wip, "all", p.member)
  const name = m?.name ?? mine.find((t) => t.assigneeName)?.assigneeName ?? names[p.member] ?? null
  if (!m && mine.length === 0 && !trend.some((t) => t.passEvents > 0)) return <MemberNotFound p={p} />
  return (
    <TesterDetail
      name={name ?? "Not on roster"}
      team={m ? teamLabel(m.team, m.onRoster) : "Other"}
      trend={trend}
      week={week.find((r) => r.accountId === p.member)}
      month={m}
      wip={wip}
      names={names}
      p={p}
    />
  )
}

async function EscapedView({ p }: { p: QaParams }) {
  const w28 = await getSnapshot("w28", p.project)
  return (
    <Card label="Escaped bugs">
      <CardTitle>Escaped bugs</CardTitle>
      <Answer>
        <Strong>{fmt.int(w28?.escapedDefects ?? 0)}</Strong> tickets moved from a final status back to In Progress in the
        last 28 business days; <Strong>{fmt.int((w28?.criticalBugsOpen ?? 0) + (w28?.criticalBugsResolved ?? 0))}</Strong> of them
        Critical or Highest, <Strong>{fmt.int(w28?.criticalBugsOpen ?? 0)}</Strong> still open.
      </Answer>
      <Empty title="The ticket list is not available yet">
        Migration 010 counts escaped defects but has no function that lists them. Adding one is a follow-up.
      </Empty>
    </Card>
  )
}

function InsightsView() {
  return (
    <Card label="AI insights">
      <CardTitle>AI insights</CardTitle>
      <Empty title="Not built yet">
        Written summaries of the week will read from the same metric functions as the Team view. Until then, the Team
        view&apos;s one-line answers cover the main questions.
      </Empty>
    </Card>
  )
}

export async function QaTab({ searchParams, now }: { searchParams: Record<string, string | string[] | undefined>; now: Date }) {
  const p = parseQaParams(searchParams)
  let body: ReactNode
  let month: LeaderRow[] = []
  let issueCount = 0
  try {
    const [m, wip] = await Promise.all([getLeaderboard("month", p.project), getWip(p.project)])
    month = m
    // Leaderboard names are Jira display names, so they also cover people
    // who are not on the roster yet (pace_qa_wip leaves those names null).
    const names: NameMap = Object.fromEntries(m.map((r) => [r.accountId, r.name]))
    issueCount = filterIssues(wip, "all", p.member).length
    switch (p.view) {
      case "team":
        body = await TeamView({ p, now })
        break
      case "individual":
        body = await IndividualView({ p, month, names })
        break
      case "issues":
        body = <IssuesView wip={wip} p={p} names={names} />
        break
      case "escaped":
        body = await EscapedView({ p })
        break
      case "insights":
        body = <InsightsView />
        break
    }
  } catch (error) {
    console.error("[qa-tab]", error)
    body = <ErrorCard error={error} />
  }

  const people = [...month].sort((a, b) => a.name.localeCompare(b.name))
  const memberName = p.member ? (people.find((r) => r.accountId === p.member)?.name ?? "Selected") : "Everyone"
  const views: [QaView, string][] = [
    ["team", "Team"],
    ["individual", "Individual"],
    ["issues", "Issues"],
    ["escaped", "Escaped bugs"],
    ["insights", "AI insights"],
  ]

  return (
    <div>
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="m-0 text-[26px] font-semibold tracking-[-0.02em]">QA PACE</h1>
          <p className="mt-1 text-sm text-muted-foreground">Daily QA performance · {p.project ?? "PBSCR + APP"}</p>
        </div>
        <div className="ml-auto flex gap-2">
          <Dropdown
            label="Team member"
            current={memberName}
            items={[
              { label: "Everyone", href: qaHref(p, { member: undefined }), on: !p.member },
              ...people.map((r) => ({
                label: `${r.name} · ${teamLabel(r.team, r.onRoster)}`,
                href: qaHref(p, { member: r.accountId, view: p.view === "issues" ? "issues" : "individual" }),
                on: r.accountId === p.member,
              })),
            ]}
          />
          <Dropdown
            label="Project"
            current={p.project ?? "All"}
            items={[
              { label: "All", href: qaHref(p, { project: undefined }), on: !p.project },
              { label: "PBSCR", href: qaHref(p, { project: "PBSCR" }), on: p.project === "PBSCR" },
              { label: "APP", href: qaHref(p, { project: "APP" }), on: p.project === "APP" },
            ]}
          />
        </div>
      </div>
      <nav aria-label="QA views" className="mt-5 mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          label="QA views"
          size="md"
          items={views.map(([k, l]) => ({
            label: k === "issues" && issueCount ? `${l} ${issueCount}` : l,
            href: qaHref(p, { view: k }),
            on: k === p.view,
          }))}
        />
        {p.member ? <TextLink href={qaHref(p, { member: undefined })}>Clear member filter</TextLink> : null}
      </nav>
      {body}
      <SourceNote />
    </div>
  )
}
