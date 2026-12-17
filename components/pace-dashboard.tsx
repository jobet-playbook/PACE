"use client"

import { useState, useMemo } from "react"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { MetricCard, MetricValue } from "@/components/metric-card"
import { TicketTable } from "@/components/ticket-table"
import { TeamDailyPerformance, IndividualPerformance } from "@/components/daily-performance"
import { PaceLineChart } from "@/components/pace-line-chart"
import { AIInsights } from "@/components/ai-insights"
import { EscapedBugsTable } from "@/components/escaped-bugs"
import type { SnapshotMetrics, Ticket, TeamMemberPerformance, AIInsight, EscapedBug } from "@/lib/dashboard-data"
import type { TrendKind } from "@/lib/pace/trends"
import { Users, User, AlertCircle, Sparkles, ShieldAlert } from "lucide-react"
import { PageHeader, Kpi, Strong, Empty } from "@/components/pace/ui"

interface PaceDashboardTabProps {
  label: string
  dashboardType: TrendKind
  metrics: SnapshotMetrics
  criticalTickets: Ticket[]
  agingTickets: Ticket[]
  dailyPerformance: {
    today: { date: string; tickets: number; sp: number; firstPass: number; firstPassSP: number; repeatPass: number; repeatPassSP: number }
    previous: { date: string; tickets: number; sp: number; firstPass: number; firstPassSP: number; repeatPass: number; repeatPassSP: number }
    last30BD: { tickets: number; sp: number; firstPass: number; repeatPass: number; repeatPassSP: number }
  }
  teamMembers: TeamMemberPerformance[]
  allMembers: string[]
  allStatuses: string[]
  throughputLabel?: string
  paceLabel?: string
  volumeLabel?: string
  qCycleLabel?: string
  tCycleLabel?: string
  rAgeLabel?: string
  defectsLabel?: string
  critBugsLabel?: string
  performanceTitle?: string
  critTableTitle?: string
  agingTableTitle?: string
  agingThreshold?: string
  aiInsights?: AIInsight[]
  escapedBugs?: EscapedBug[]
  showEscapedBugs?: boolean
}

export function PaceDashboardTab({
  label,
  dashboardType,
  metrics,
  criticalTickets,
  agingTickets,
  dailyPerformance: perfData,
  teamMembers,
  allMembers,
  allStatuses,
  throughputLabel = "SP Throughput",
  paceLabel,
  volumeLabel,
  qCycleLabel = "Q-Cycle",
  tCycleLabel = "T-Cycle Time (To Done)",
  rAgeLabel,
  defectsLabel = "[Beta] Escaped Defects (Last 7 Days)",
  critBugsLabel = "Crit Bugs (Last 7 Days)",
  performanceTitle,
  critTableTitle = "Critical Tickets",
  agingTableTitle,
  agingThreshold = "Age > 3 BD",
  aiInsights = [],
  escapedBugs = [],
  showEscapedBugs = false,
}: PaceDashboardTabProps) {
  const [filterMember, setFilterMember] = useState("all")
  const [filterStatus, setFilterStatus] = useState("all")

  const finalPaceLabel = paceLabel ?? `${label} PACE`
  const finalVolumeLabel = volumeLabel ?? `Assigned to ${label} Volume (Last 7 Days)`
  const finalRageLabel = rAgeLabel ?? `R-Age Cycle Time (${label} Pushback)`
  const finalPerfTitle = performanceTitle ?? `Daily ${label} Performance`
  const finalAgingTitle = agingTableTitle ?? `Aging in ${label} (${agingThreshold})`

  const filteredCritical = useMemo(() => {
    if (!criticalTickets || !Array.isArray(criticalTickets)) return []
    return criticalTickets.filter(t => {
      if (filterMember !== "all" && t.assignee !== filterMember) return false
      if (filterStatus !== "all" && t.status !== filterStatus) return false
      return true
    })
  }, [criticalTickets, filterMember, filterStatus])

  const filteredAging = useMemo(() => {
    if (!agingTickets || !Array.isArray(agingTickets)) return []
    return agingTickets.filter(t => {
      if (filterMember !== "all" && t.assignee !== filterMember) return false
      if (filterStatus !== "all" && t.status !== filterStatus) return false
      return true
    })
  }, [agingTickets, filterMember, filterStatus])

  const totalIssues = filteredCritical.length + filteredAging.length

  // Headline figures: the last 7 days against the 7 before.
  const week = perfData.today
  const sp7 = metrics.spThroughput.last7
  const spDelta = metrics.spThroughput.prior7 > 0 ? metrics.spThroughput.last7Delta : null
  const firstPassRate = week.tickets > 0 ? (week.firstPass / week.tickets) * 100 : null
  const priorFirstPassRate = perfData.previous.tickets > 0 ? (perfData.previous.firstPass / perfData.previous.tickets) * 100 : null
  const allIssues = (criticalTickets?.length ?? 0) + (agingTickets?.length ?? 0)

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={label}
        right={
          <>
        <Select value={filterMember} onValueChange={setFilterMember}>
          <SelectTrigger className="h-9 w-[180px] text-[13px]">
            <SelectValue placeholder="Team Member" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Team Members</SelectItem>
            {allMembers.map(m => (
              <SelectItem key={m} value={m}>{m}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="h-9 w-[160px] text-[13px]">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            {allStatuses.map(s => (
              <SelectItem key={s} value={s}>{s}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {(filterMember !== "all" || filterStatus !== "all") && (
          <button
            className="text-[13px] text-primary hover:text-primary/80 font-medium underline underline-offset-2"
            onClick={() => { setFilterMember("all"); setFilterStatus("all") }}
          >
            Clear
          </button>
        )}
          </>
        }
      >
        <Strong>{sp7} SP</Strong> went through {label} in the last 7 days
        {spDelta !== null ? (
          <>
            , <span className={spDelta >= 0 ? "text-good" : "text-bad"}>{spDelta >= 0 ? "↑" : "↓"} {Math.abs(Math.round(spDelta))}%</span> vs the 7 days before
          </>
        ) : null}
        .{" "}
        {firstPassRate !== null ? (
          <>
            <Strong>{week.firstPass} of {week.tickets}</Strong> tickets passed on the first try.
          </>
        ) : (
          <>No tickets reached {label} this week.</>
        )}
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi
          label="Story points, last 7 days"
          value={sp7}
          unit="SP"
          foot={`${metrics.spThroughput.prior7} SP the 7 days before`}
        />
        <Kpi
          label="Tickets, last 7 days"
          value={week.tickets}
          foot={`${perfData.previous.tickets} the 7 days before`}
        />
        <Kpi
          label="Passed on the first try"
          value={firstPassRate === null ? "–" : `${Math.round(firstPassRate)}%`}
          foot={
            priorFirstPassRate === null
              ? `${week.repeatPass} needed another pass`
              : `${Math.round(priorFirstPassRate)}% the 7 days before`
          }
        />
        <Kpi
          label="Open issues"
          value={allIssues}
          tone={allIssues > 0 ? "warn" : undefined}
          foot={allIssues > 0 ? "Re-entered or aging tickets, see Issues" : "Nothing re-entered or aging"}
        />
      </div>

      {/* Inner Subtabs */}
      <Tabs defaultValue="team" className="gap-3">
        <TabsList className="h-9 bg-sunken">
          <TabsTrigger value="team" className="gap-1 px-3 text-[13px]">
            <Users className="size-3" />
            <span>Team Metrics</span>
          </TabsTrigger>
          <TabsTrigger value="individual" className="gap-1 px-3 text-[13px]">
            <User className="size-3" />
            <span>Individual Metrics</span>
          </TabsTrigger>
          <TabsTrigger value="issues" className="gap-1 px-3 text-[13px]">
            <AlertCircle className="size-3" />
            <span>Issues</span>
            {totalIssues > 0 && (
              <span className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 bg-destructive text-destructive-foreground text-[11px] font-semibold tabular-nums">
                {totalIssues}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="ai-insights" className="gap-1 px-3 text-[13px]">
            <Sparkles className="size-3" />
            <span>AI Insights</span>
            {aiInsights.length > 0 && (
              <span className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 bg-chart-2 text-card text-[11px] font-semibold tabular-nums">
                {aiInsights.length}
              </span>
            )}
          </TabsTrigger>
          {showEscapedBugs && (
            <TabsTrigger value="escaped-bugs" className="gap-1 px-3 text-[13px]">
              <ShieldAlert className="size-3" />
              <span>Escaped Bugs</span>
              {escapedBugs.length > 0 && (
                <span className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 bg-destructive text-destructive-foreground text-[11px] font-semibold tabular-nums">
                  {escapedBugs.length}
                </span>
              )}
            </TabsTrigger>
          )}
        </TabsList>

        {/* ==================== TEAM METRICS ==================== */}
        <TabsContent value="team">
          <div className="flex flex-col gap-4">
            {/* Snapshot Cards */}
            <div>
              <h2 className="mb-2.5 text-base font-semibold tracking-[-0.01em]">All metrics</h2>
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                <MetricCard title={throughputLabel}>
                  <MetricValue label="Last 7 Days" value={`${metrics.spThroughput.last7} SP`} delta={metrics.spThroughput.last7Delta} prior={metrics.spThroughput.prior7} />
                  <MetricValue label="Last 28 Days" value={`${metrics.spThroughput.last28} SP`} delta={metrics.spThroughput.last28Delta} prior={metrics.spThroughput.prior28} />
                </MetricCard>

                <MetricCard title={finalPaceLabel}>
                  <MetricValue label="Last 7 Days" value={`${metrics.pace.last7} SP`} />
                  <MetricValue label="Last 28 Days" value={`${metrics.pace.last28} SP`} />
                </MetricCard>

                <MetricCard title={finalVolumeLabel}>
                  <MetricValue label="Total Tickets" value={`${metrics.assignedVolume.totalTickets} tickets`} />
                  <MetricValue label="Total SP" value={`${metrics.assignedVolume.totalSP} SP`} />
                </MetricCard>

                <MetricCard title={qCycleLabel} accentLabel={`To ${label}`}>
                  <MetricValue label="7d" value={metrics.qCycle.last7} unit="bd" small />
                  <MetricValue label="28d" value={metrics.qCycle.last28} unit="bd" small />
                </MetricCard>

                <MetricCard title={tCycleLabel}>
                  <MetricValue label="7d" value={metrics.tCycle.last7 ?? "---"} unit={metrics.tCycle.last7 ? "bd" : undefined} small />
                  <MetricValue label="28d" value={metrics.tCycle.last28} unit="bd" small />
                </MetricCard>

                <MetricCard title={finalRageLabel}>
                  <MetricValue label="7d" value={metrics.rAgeCycle.last7} unit="bd" small />
                  <MetricValue label="28d" value={metrics.rAgeCycle.last28} unit="bd" small />
                </MetricCard>
              </div>

              <div className="grid grid-cols-2 gap-2 mt-2">
                <MetricCard title={defectsLabel}>
                  <MetricValue label="" value={metrics.escapedDefects} />
                </MetricCard>
                <MetricCard title={critBugsLabel}>
                  <MetricValue label="Open" value={metrics.critBugs.open} className={metrics.critBugs.open > 0 ? "text-destructive" : ""} />
                  <MetricValue label="Resolved" value={metrics.critBugs.resolved} />
                </MetricCard>
              </div>
            </div>

            {/* Trend Chart */}
            <PaceLineChart kind={dashboardType} />

            {/* Team Daily Performance + Leaderboard */}
            <TeamDailyPerformance
              teamData={perfData}
              members={teamMembers}
              title={finalPerfTitle}
            />
          </div>
        </TabsContent>

        {/* ==================== INDIVIDUAL METRICS ==================== */}
        <TabsContent value="individual">
          <div className="flex flex-col gap-3">
            <h3 className="m-0 text-base font-semibold tracking-[-0.01em]">Individual breakdown</h3>
            <IndividualPerformance
              members={teamMembers}
              todayDate={perfData.today.date}
              filterMember={filterMember}
            />
          </div>
        </TabsContent>

        {/* ==================== ISSUES ==================== */}
        <TabsContent value="issues">
          <div className="flex flex-col gap-4">
            {filteredCritical.length === 0 && filteredAging.length === 0 ? (
              <Empty title={criticalTickets.length + agingTickets.length === 0 ? "No open issues" : "No issues match these filters"}>
                {criticalTickets.length + agingTickets.length === 0
                  ? `Nothing has re-entered ${label} or sat in it for more than 3 business days.`
                  : "Clear the team member or status filter to see them all."}
              </Empty>
            ) : (
              <>
                <TicketTable tickets={filteredCritical} title={critTableTitle} variant="critical" />
                <TicketTable tickets={filteredAging} title={finalAgingTitle} variant="aging" />
              </>
            )}
          </div>
        </TabsContent>

        {/* ==================== AI INSIGHTS ==================== */}
        <TabsContent value="ai-insights">
          <AIInsights insights={aiInsights} filterMember={filterMember} />
        </TabsContent>

        {/* ==================== ESCAPED BUGS (QA only) ==================== */}
        {showEscapedBugs && (
          <TabsContent value="escaped-bugs">
            <EscapedBugsTable bugs={escapedBugs} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}
