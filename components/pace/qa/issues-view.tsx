/**
 * Issues subtab: tickets in QA now (pace_qa_wip), with all / critical / aging
 * filters. The member filter narrows to one assignee.
 */
import type { WipTicket } from "@/lib/pace/qa"
import { cn } from "@/lib/utils"
import { Answer, Card, CardTitle, Empty, Segmented, Strong, fmt } from "../ui"
import { qaHref, type IssueFilter, type QaParams } from "./params"

/** Account id -> Jira display name, for people not on the pace_people roster. */
export type NameMap = Record<string, string>

function person(name: string | null, id: string | null, names: NameMap) {
  if (name) return <span>{name}</span>
  if (!id) return <span className="text-muted-foreground">–</span>
  if (names[id]) return <span title="Not on the pace_people roster">{names[id]}</span>
  return (
    <span className="text-muted-foreground" title={`Jira account ${id}`}>
      Not on roster
    </span>
  )
}

function ageClass(d: number | null) {
  if (d === null) return "text-muted-foreground"
  if (d > 10) return "font-semibold text-bad"
  if (d > 5) return "font-semibold text-warn"
  return ""
}

export function filterIssues(wip: WipTicket[], filter: IssueFilter, member?: string) {
  return wip.filter(
    (t) =>
      (!member || t.assigneeId === member) &&
      (filter === "all" || (filter === "critical" ? t.isCritical : t.isAging)),
  )
}

export function IssuesView({ wip, p, names = {} }: { wip: WipTicket[]; p: QaParams; names?: NameMap }) {
  const mine = filterIssues(wip, "all", p.member)
  const rows = filterIssues(mine, p.issues)
    .slice()
    .sort((a, b) => (b.ageBd ?? -1) - (a.ageBd ?? -1))
  const counts = {
    all: mine.length,
    critical: mine.filter((t) => t.isCritical).length,
    aging: mine.filter((t) => t.isAging).length,
  }
  return (
    <Card label="Issues in QA">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <CardTitle>Tickets in QA now</CardTitle>
        <Segmented
          label="Filter"
          size="md"
          items={(
            [
              ["all", `All ${counts.all}`],
              ["critical", `Critical ${counts.critical}`],
              ["aging", `Aging ${counts.aging}`],
            ] as const
          ).map(([k, l]) => ({ label: l, href: qaHref(p, { issues: k }), on: k === p.issues }))}
        />
      </div>
      <Answer>
        <Strong>{counts.all}</Strong> in QA, <Strong>{counts.aging}</Strong> aging, <Strong>{counts.critical}</Strong> critical.
        Age counts business days since the ticket first entered QA; R.Age since it last entered.
      </Answer>
      {rows.length === 0 ? (
        <Empty title={counts.all === 0 ? "Nothing in QA right now" : "No tickets match this filter"}>
          {counts.all === 0
            ? "Tickets show here while their status is in the QA column."
            : "Switch to All to see every ticket in QA."}
        </Empty>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
                {["Key", "Age", "R.Age", "SP", "Assignee", "Developer", "Ret.", "Status", "Summary"].map((h, i) => (
                  <th
                    key={h}
                    className={cn("whitespace-nowrap border-b border-border px-3 py-2.5 font-medium", i >= 1 && i <= 3 && "text-right", i === 6 && "text-right")}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.key}>
                  <td className="whitespace-nowrap border-b border-border p-3 font-medium">
                    {t.key}
                    {t.isCritical ? (
                      <span className="ml-1.5 rounded bg-bad-bg px-1.5 py-0.5 text-[11px] font-semibold text-bad">CRIT</span>
                    ) : null}
                  </td>
                  <td className={cn("tnum border-b border-border p-3 text-right", ageClass(t.ageBd))}>{fmt.dec(t.ageBd)}</td>
                  <td className="tnum border-b border-border p-3 text-right text-muted-foreground">{fmt.dec(t.recentAgeBd)}</td>
                  <td className="tnum border-b border-border p-3 text-right">{t.sp === null ? "?" : fmt.sp(t.sp)}</td>
                  <td className="whitespace-nowrap border-b border-border p-3">{person(t.assigneeName, t.assigneeId, names)}</td>
                  <td className="whitespace-nowrap border-b border-border p-3">{person(t.developerName, t.developerId, names)}</td>
                  <td className={cn("tnum border-b border-border p-3 text-right", t.returnCount > 1 && "text-rp")}>{t.returnCount}</td>
                  <td className="whitespace-nowrap border-b border-border p-3">
                    <span className="rounded-full bg-pill-qa-bg px-2 py-0.5 text-xs font-medium text-pill-qa-fg">{t.status ?? "QA"}</span>
                  </td>
                  <td className="max-w-[360px] truncate border-b border-border p-3 text-muted-foreground" title={t.summary ?? undefined}>
                    {t.summary ?? "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
