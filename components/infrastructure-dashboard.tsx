"use client"

import { infraPaceItems, infraHealthMetrics, awsClientMetrics, type InfraPaceItem } from "@/lib/dashboard-data"
import { Card, CardTitle, Answer, Kpi, Notice, PageHeader, SampleTag, Strong } from "@/components/pace/ui"
import { cn } from "@/lib/utils"

// Nothing on this tab is read from a real source yet: the items, health
// figures and AWS clients are placeholders from lib/dashboard-data. Every
// figure is computed from the items shown, so the tiles and the list agree.

const typeSwatch: Record<InfraPaceItem["type"], string> = {
  "RICE Ticket": "var(--color-chart-1)",
  "Jira Task": "var(--color-chart-3)",
  "Weekly Summary": "var(--color-chart-2)",
}

const th = "px-3 py-2 text-xs font-medium text-muted-foreground"
const td = "px-3 py-2 text-[13px] tabular-nums"

function spOf(type: InfraPaceItem["type"]) {
  return infraPaceItems.filter((i) => i.type === type).reduce((s, i) => s + i.sp, 0)
}

export function InfrastructureDashboard() {
  const items = [...infraPaceItems].sort((a, b) => toIso(b.completedDate).localeCompare(toIso(a.completedDate)))
  const totalSP = items.reduce((s, i) => s + i.sp, 0)

  const totalRevenue = awsClientMetrics.reduce((s, c) => s + c.monthlyRevenue, 0)
  const totalAwsCost = awsClientMetrics.reduce((s, c) => s + c.awsCost, 0)
  const avgCostPercent = totalRevenue > 0 ? (totalAwsCost / totalRevenue) * 100 : 0

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Infrastructure" tag={<SampleTag />}>
        Infrastructure pace sums the story points of RICE tickets, CTO-approved Jira tasks and weekly review items.
      </PageHeader>

      <Notice>
        <Strong>Not connected yet.</Strong> Everything on this tab is sample data, so the layout can be reviewed:
        the items are not read from Jira, and the health and AWS figures are not read from monitoring or billing.
      </Notice>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi label="Infrastructure pace" value={totalSP} unit="SP" foot={`${items.length} items`} />
        <Kpi label="RICE tickets" value={spOf("RICE Ticket")} unit="SP" foot="accepted by the Docs team" />
        <Kpi label="Jira tasks" value={spOf("Jira Task")} unit="SP" foot="approved by the CTO" />
        <Kpi label="Weekly review items" value={spOf("Weekly Summary")} unit="SP" foot="from weekly reviews" />
      </div>

      <Card label="Infrastructure pace items">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>Pace items</CardTitle>
            <Answer>
              <Strong>{items.length} items</Strong> worth {totalSP} SP, newest first.
            </Answer>
          </div>
          <SampleTag />
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-border text-left">
                <th className={cn(th, "pl-0")}>Item</th>
                <th className={th}>Description</th>
                <th className={th}>Type</th>
                <th className={th}>Owner</th>
                <th className={cn(th, "text-right")}>SP</th>
                <th className={cn(th, "pr-0 text-right")}>Done</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-border/60 last:border-0">
                  <td className={cn(td, "pl-0 font-medium")}>{item.id}</td>
                  <td className={td}>{item.description}</td>
                  <td className={td}>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block size-2 rounded-[2px]" style={{ background: typeSwatch[item.type] }} aria-hidden />
                      {item.type}
                    </span>
                  </td>
                  <td className={cn(td, "text-muted-foreground")}>{item.assignee}</td>
                  <td className={cn(td, "text-right font-semibold")}>{item.sp}</td>
                  <td className={cn(td, "pr-0 text-right text-muted-foreground")}>{item.completedDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card label="Infrastructure health">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle>Health</CardTitle>
              <Answer>Errors, response time and uptime against the period before.</Answer>
            </div>
            <SampleTag />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3">
            {infraHealthMetrics.map((m) => {
              const change = m.previous !== 0 ? ((m.current - m.previous) / m.previous) * 100 : 0
              const good = m.isGoodWhenLow ? change < 0 : change > 0
              return (
                <div key={m.label} className="rounded-lg bg-sunken/60 px-4 py-3">
                  <div className="text-[13px] text-muted-foreground">{m.label}</div>
                  <div className="mt-1 text-xl font-semibold tabular-nums">
                    {m.current.toLocaleString("en-US")}
                    {m.unit !== "count" ? <span className="ml-1 text-sm font-normal text-muted-foreground">{m.unit}</span> : null}
                  </div>
                  <div className={cn("mt-1 text-[13px] tabular-nums", change === 0 ? "text-muted-foreground" : good ? "text-good" : "text-bad")}>
                    {change > 0 ? "↑" : change < 0 ? "↓" : ""} {Math.abs(change).toFixed(1)}% <span className="text-muted-foreground">vs before</span>
                  </div>
                </div>
              )
            })}
          </div>
        </Card>

        <Card label="AWS cost by client">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle>AWS cost by client</CardTitle>
              <Answer>
                AWS costs <Strong>{avgCostPercent.toFixed(1)}% of revenue</Strong> across {awsClientMetrics.length} clients. Above 10% shows in red.
              </Answer>
            </div>
            <SampleTag />
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border text-right">
                  <th className={cn(th, "pl-0 text-left")}>Client</th>
                  <th className={th}>Revenue a month</th>
                  <th className={th}>AWS cost</th>
                  <th className={cn(th, "pr-0")}>% of revenue</th>
                </tr>
              </thead>
              <tbody>
                {awsClientMetrics.map((c) => (
                  <tr key={c.clientName} className="border-b border-border/60 text-right last:border-0">
                    <td className={cn(td, "pl-0 text-left font-medium")}>{c.clientName}</td>
                    <td className={td}>${c.monthlyRevenue.toLocaleString("en-US")}</td>
                    <td className={td}>${c.awsCost.toLocaleString("en-US")}</td>
                    <td className={cn(td, "pr-0 font-semibold", c.costAsPercentOfRevenue > 10 ? "text-bad" : "text-good")}>
                      {c.costAsPercentOfRevenue.toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border text-right font-semibold">
                  <td className={cn(td, "pl-0 text-left")}>Total</td>
                  <td className={td}>${totalRevenue.toLocaleString("en-US")}</td>
                  <td className={td}>${totalAwsCost.toLocaleString("en-US")}</td>
                  <td className={cn(td, "pr-0", avgCostPercent > 10 ? "text-bad" : "text-good")}>{avgCostPercent.toFixed(1)}%</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      </div>
    </div>
  )
}

/** "02/20/26" → "2026-02-20", for sorting. */
function toIso(mmddyy: string) {
  const [mm, dd, yy] = mmddyy.split("/")
  return `20${yy}-${mm}-${dd}`
}
