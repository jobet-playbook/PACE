/**
 * The four AI-1289 questions, each a card with a one-line answer:
 * backlog over time, big-ticket share, epics stuck in QA, time to done.
 */
import type { ReactNode } from "react"
import type { BacklogPoint, EpicWip, PassShare, TimeToDone, WipTicket } from "@/lib/pace/qa"
import { Bar, BarLineChart } from "../charts"
import { Answer, Card, CardTitle, Chips, Empty, Legend, Strong, TextLink, fmt } from "../ui"
import { qaHref, type QaParams } from "./params"
import { cn } from "@/lib/utils"

const NO_HISTORY = "Fills in once the n8n Jira ingest has loaded history into the pace_jira_* tables."

export function BacklogCard({ points, wip, p }: { points: BacklogPoint[]; wip: WipTicket[]; p: QaParams }) {
  const weeks = p.backlog === "weeks"
  const hasData = points.some((x) => x.backlog > 0 || x.passes > 0)
  const first = points.find((x) => x.backlog > 0) ?? points[0]
  const last = points[points.length - 1]
  const over5 = wip.filter((t) => (t.ageBd ?? 0) > 5).length
  const label = (i: number) => fmt.shortDate(points[i].periodStart)
  return (
    <Card label="Is QA keeping up?">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardTitle>Is QA keeping up?</CardTitle>
        <Chips
          label="Show backlog as"
          shape="box"
          items={[
            { label: "Tickets", href: qaHref(p, { backlog: "tickets" }), on: !weeks },
            { label: "Weeks of output", href: qaHref(p, { backlog: "weeks" }), on: weeks },
          ]}
        />
      </div>
      {!hasData || !last ? (
        <>
          <Answer>QA backlog at the end of each week over the last 6 months, against the passes that week.</Answer>
          <Empty title="No backlog history yet" compact>
            {NO_HISTORY}
          </Empty>
        </>
      ) : (
        <>
          <Answer>
            {last.backlog > (first?.backlog ?? 0) ? "Backlog grew" : last.backlog < (first?.backlog ?? 0) ? "Backlog shrank" : "Backlog held"} from{" "}
            {first?.backlog ?? 0} to {last.backlog} since {fmt.shortDate(first?.periodStart ?? last.periodStart)}
            {over5 > 0 ? (
              <>
                ; <Strong>{over5} {over5 === 1 ? "ticket has" : "tickets have"} been in QA more than 5 business days</Strong>
              </>
            ) : (
              <>; nothing has been in QA more than 5 business days</>
            )}
            .
          </Answer>
          {weeks ? (
            <BarLineChart
              bars={points.map((x) => x.weeksOfOutput ?? 0)}
              labels={points.map((_, i) => label(i))}
              describe="Weekly QA backlog in weeks of output (backlog divided by the 4-week average of passes)"
              barTitle={(v, i) => `Week of ${label(i)}: ${v.toFixed(2)} weeks of output`}
            />
          ) : (
            <BarLineChart
              bars={points.map((x) => x.backlog)}
              line={points.map((x) => x.passes)}
              labels={points.map((_, i) => label(i))}
              describe="Weekly QA backlog in tickets with a line for passes that week"
              barTitle={(v, i) => `Week of ${label(i)}: ${v} in QA at week end (${fmt.sp(points[i].backlogSp)} SP)`}
              lineTitle={(v, i) => `Week of ${label(i)}: ${v} passed`}
            />
          )}
          <div className="mt-2.5 flex flex-wrap gap-4 text-xs text-muted-foreground">
            {weeks ? (
              <Legend items={[{ label: "Backlog ÷ 4-week avg passes", swatch: "var(--bar-new)" }]} />
            ) : (
              <Legend
                items={[
                  { label: "In QA at week end", swatch: "var(--bar-new)" },
                  { label: "Passed that week", swatch: "var(--foreground)", line: true },
                ]}
              />
            )}
            <span className="tnum ml-auto">
              {last.weeksOfOutput === null ? "no recent passes" : `${last.weeksOfOutput.toFixed(1)} weeks of output`}
            </span>
          </div>
        </>
      )}
    </Card>
  )
}

export function BigTicketsCard({
  teams,
  testers,
  windowLabel,
}: {
  teams: PassShare[]
  testers: PassShare[]
  windowLabel: string
}) {
  const rosterTeams = teams.filter((t) => t.onRoster)
  const useTeams = rosterTeams.length > 0
  const groups = (useTeams ? teams : testers.filter((t) => t.pointedPasses > 0)).slice(0, 6)
  const maxShare = Math.max(0.4, ...groups.map((g) => g.shareGe8 ?? 0))
  let answer: ReactNode = `Share of each group's pointed passes that were 8+ and 13+ SP, ${windowLabel}.`
  if (useTeams && rosterTeams.length >= 2) {
    const [a, b] = [...rosterTeams].sort((x, y) => (y.shareGe8 ?? 0) - (x.shareGe8 ?? 0))
    const ratio = (a.shareGe8 ?? 0) / Math.max(b.shareGe8 ?? 0, 0.0001)
    answer = (
      <>
        {a.label} pass{" "}
        <Strong>
          {ratio >= 1.15 ? `${ratio.toFixed(1)}× the share` : "about the same share"}
        </Strong>{" "}
        of 8+ SP tickets as {b.label} ({fmt.share(a.shareGe8)} vs {fmt.share(b.shareGe8)}, {windowLabel}).
      </>
    )
  } else if (groups.length) {
    const all = teams.reduce((s, t) => ({ ge8: s.ge8 + t.ge8, pointed: s.pointed + t.pointedPasses }), { ge8: 0, pointed: 0 })
    answer = (
      <>
        <Strong>{all.pointed ? fmt.share(all.ge8 / all.pointed) : "–"} of pointed passes were 8+ SP</Strong> {windowLabel}. Team
        split needs the pace_people roster, so testers are shown one by one.
      </>
    )
  }
  return (
    <Card label="Who takes the big tickets?">
      <CardTitle>Who takes the big tickets?</CardTitle>
      <Answer>{answer}</Answer>
      {groups.length === 0 ? (
        <Empty title="No pointed passes in this window" compact>
          {NO_HISTORY}
        </Empty>
      ) : (
        <div className="mt-[18px] flex flex-col gap-4">
          {groups.map((g) => (
            <div key={g.key}>
              <div className="flex justify-between text-sm">
                <span className="font-semibold">{g.label}</span>
                <span className="tnum text-muted-foreground">
                  {g.passes} passes{g.pointedPasses < g.passes ? ` · ${g.pointedPasses} pointed` : ""}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-[36px_1fr_44px] items-center gap-x-2.5 gap-y-2 text-[13px]">
                <span className="text-muted-foreground">8+</span>
                <Bar pct={((g.shareGe8 ?? 0) / maxShare) * 100} />
                <span className="tnum text-right">{fmt.share(g.shareGe8)}</span>
                <span className="text-muted-foreground">13+</span>
                <Bar pct={((g.shareGe13 ?? 0) / maxShare) * 100} tone="soft" />
                <span className="tnum text-right">{fmt.share(g.shareGe13)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

export function StuckEpicsCard({ epics, p }: { epics: EpicWip[]; p: QaParams }) {
  const rows = [...epics].sort((a, b) => b.aging - a.aging || b.tickets - a.tickets).slice(0, 6)
  const totalAging = epics.reduce((s, e) => s + e.aging, 0)
  const max = Math.max(1, ...rows.map((e) => e.tickets))
  const worst = rows[0]
  return (
    <Card label="Where is work stuck?">
      <CardTitle>Where is work stuck?</CardTitle>
      <Answer>
        {rows.length === 0 ? (
          "Epics with the most tickets aging in QA (3+ business days since they last entered QA)."
        ) : totalAging === 0 ? (
          <>
            <Strong>Nothing is aging in QA</Strong> right now; {epics.reduce((s, e) => s + e.tickets, 0)} tickets are in QA across{" "}
            {epics.length} {epics.length === 1 ? "epic" : "epics"}.
          </>
        ) : (
          <>
            <Strong>
              {totalAging} {totalAging === 1 ? "ticket is" : "tickets are"} aging in QA
            </Strong>{" "}
            (3+ business days); the most in {worst.epicName}.
          </>
        )}
      </Answer>
      {rows.length === 0 ? (
        <Empty title="Nothing is in QA" compact>
          No tickets sit in a QA status right now, or the ingest hasn&apos;t loaded any yet.
        </Empty>
      ) : (
        <div className="mt-3 flex flex-col">
          {rows.map((e) => (
            <div
              key={e.epicKey ?? "none"}
              className="grid min-h-11 grid-cols-[minmax(0,1fr)_120px_64px] items-center gap-3 border-b border-border text-sm"
            >
              <span className="truncate" title={e.epicKey ? `${e.epicKey} · ${e.epicName}` : e.epicName}>
                {e.epicName}
              </span>
              <div className="flex h-2 overflow-hidden rounded bg-track" title={`${e.aging} aging of ${e.tickets} in QA`}>
                <div className="bg-warn" style={{ width: `${(e.aging / max) * 100}%` }} />
                <div className="bg-bar-new" style={{ width: `${((e.tickets - e.aging) / max) * 100}%` }} />
              </div>
              <span className="tnum text-right">
                <b className={cn(e.aging >= 3 ? "text-bad" : e.aging > 0 ? "text-warn" : "text-muted-foreground")}>{e.aging}</b>{" "}
                <span className="text-muted-foreground">/ {e.tickets}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TextLink href={qaHref(p, { view: "issues", issues: "aging" })}>See tickets in Issues →</TextLink>
        {rows.length ? (
          <span className="text-xs text-muted-foreground">
            <Legend
              items={[
                { label: "aging", swatch: "var(--warn)" },
                { label: "in QA", swatch: "var(--bar-new)" },
              ]}
            />
          </span>
        ) : null}
      </div>
    </Card>
  )
}

const SPLIT_LABEL = { type: "type", priority: "priority", project: "project", size: "size" } as const

export function TimeToDoneCard({ rows, p, sinceLabel }: { rows: TimeToDone[]; p: QaParams; sinceLabel: string }) {
  const measured = rows.filter((r) => r.createdToDoneP50 !== null && r.doneCount > 0)
  const sorted = [...measured].sort((a, b) => (b.createdToDoneP50 ?? 0) - (a.createdToDoneP50 ?? 0))
  const max = Math.max(1, ...sorted.map((r) => r.createdToDoneP50 ?? 0))
  const slow = sorted[0]
  const fast = sorted[sorted.length - 1]
  return (
    <Card label="How long does done take?">
      <CardTitle>How long does done take?</CardTitle>
      <Answer>
        T-Cycle median (created → done, business days) by {SPLIT_LABEL[p.split]}, {sinceLabel}.
        {slow && fast && slow !== fast && (fast.createdToDoneP50 ?? 0) > 0 ? (
          <>
            {" "}
            <Strong>
              {slow.group} takes{" "}
              {(slow.createdToDoneP50! / fast.createdToDoneP50!) >= 1.15
                ? `${(slow.createdToDoneP50! / fast.createdToDoneP50!).toFixed(1)}× as long as ${fast.group}`
                : `about as long as ${fast.group}`}
              .
            </Strong>
          </>
        ) : null}
      </Answer>
      <div className="mt-3.5">
        <Chips
          label="Break down by"
          shape="box"
          items={(
            [
              ["type", "Type"],
              ["priority", "Priority"],
              ["project", "Project"],
              ["size", "Size"],
            ] as const
          ).map(([k, l]) => ({ label: l, href: qaHref(p, { split: k }), on: k === p.split }))}
        />
      </div>
      {sorted.length === 0 ? (
        <Empty title="No finished tickets yet" compact>
          {NO_HISTORY}
        </Empty>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          {sorted.slice(0, 8).map((r) => (
            <div
              key={r.group}
              className="grid grid-cols-[minmax(56px,110px)_1fr_104px] items-center gap-3 text-sm"
              title={`p90 ${fmt.days(r.createdToDoneP90)} · to QA ${fmt.days(r.toQaP50)} · QA to pass ${fmt.days(r.qaToPassP50)}`}
            >
              <span className="truncate">{r.group}</span>
              <Bar pct={((r.createdToDoneP50 ?? 0) / max) * 100} />
              <span className="tnum text-right">
                <b className="font-semibold">{fmt.days(r.createdToDoneP50)}</b>{" "}
                <span className="text-muted-foreground">· {r.doneCount}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}
