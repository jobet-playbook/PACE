"use client"

import { useState, useMemo } from "react"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import {
  Table,
  TableHeader,
  TableHead,
  TableRow,
  TableBody,
  TableCell,
} from "@/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
// Static data imports removed — Support tab now uses only live data
import type { SupportIssue, SupportPriority, SupportStatus } from "@/lib/dashboard-data"
import type { SupportMetricsData } from "@/lib/support-workflow"
import {
  Headphones,
  HelpCircle,
  CheckCircle,
  Clock,
  AlertTriangle,
  Users,
  Trophy,
  XCircle,
  Hourglass,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { PageHeader, Kpi, Strong, Empty } from "@/components/pace/ui"


const priorityColors: Record<SupportPriority, string> = {
  Critical: "bg-destructive text-destructive-foreground",
  High: "bg-chart-5 text-card",
  Medium: "bg-chart-4 text-card",
  Low: "bg-muted text-muted-foreground",
}

const statusColors: Record<SupportStatus, string> = {
  Resolved: "border-chart-2 text-chart-2",
  Open: "border-destructive text-destructive",
  "In Progress": "border-chart-4 text-chart-4",
  "Pending Client": "border-muted-foreground text-muted-foreground",
}

function StatusIcon({ status }: { status: SupportStatus }) {
  switch (status) {
    case "Resolved":
      return <CheckCircle className="size-3 text-chart-2" />
    case "Open":
      return <XCircle className="size-3 text-destructive" />
    case "In Progress":
      return <Hourglass className="size-3 text-chart-4" />
    case "Pending Client":
      return <Clock className="size-3 text-muted-foreground" />
  }
}

interface SupportDashboardProps {
  liveData?: SupportMetricsData | null
  loading?: boolean
  error?: string | null
}

export function SupportDashboard({ liveData, loading, error }: SupportDashboardProps = {}) {
  const [filterAssignee, setFilterAssignee] = useState("all")
  const [filterStatus, setFilterStatus] = useState("all")
  const [filterPriority, setFilterPriority] = useState("all")

  // Map live data to existing UI types when available
  const issuesData: SupportIssue[] = useMemo(() => {
    if (!liveData) return []
    // Deduplicate by frontConversationId (Front can return dupes across pages)
    const seen = new Set<string>()
    return liveData.issues
      .filter(i => {
        const key = i.frontConversationId
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .map(i => ({
        id: i.frontConversationId ?? i.id,
        clientName: i.clientName,
        summary: i.summary,
        priority: i.priority,
        weight: i.weight,
        status: i.status,
        assignee: i.assignee,
        dateOpened: i.dateOpened,
        dateResolved: i.dateResolved,
        hoursToResolve: i.hoursToResolve,
        exceeds24Hours: i.exceeds24Hours,
      }))
  }, [liveData])

  const memberStats = useMemo(() => {
    if (!liveData) return []
    return liveData.member_stats
  }, [liveData])

  const paceSummary = useMemo(() => {
    if (liveData) {
      // Live data is always for the configured window; use for all windows
      const over24Count = liveData.issues.filter(i => i.exceeds24Hours).length
      const openCount = liveData.issues.filter(i => i.status !== 'Resolved').length
      return {
        totalWeightedPace: liveData.overall.total_pace_points ?? liveData.total_tickets_resolved ?? 0,
        issuesSolved: liveData.total_tickets_resolved ?? 0,
        avgResolutionHours: liveData.overall.avg_cycle_time ?? 0,
        over24HourCount: over24Count,
        openIssues: openCount,
      }
    }
    return {
      totalWeightedPace: 0,
      issuesSolved: 0,
      avgResolutionHours: 0,
      over24HourCount: 0,
      openIssues: 0,
    }
  }, [liveData])

  const windowDays = liveData?.window_days ?? 7

  const allAssignees = useMemo(() => {
    return Array.from(new Set(issuesData.map((i) => i.assignee))).sort()
  }, [issuesData])

  const filteredIssues = useMemo(() => {
    return issuesData.filter((issue) => {
      if (filterAssignee !== "all" && issue.assignee !== filterAssignee) return false
      if (filterStatus !== "all" && issue.status !== filterStatus) return false
      if (filterPriority !== "all" && issue.priority !== filterPriority) return false
      // Skip time-window filter for live data (already windowed by API)
      if (!liveData) {
        return true
      }
      return true
    })
  }, [issuesData, filterAssignee, filterStatus, filterPriority, liveData])

  const unresolvedIssues = filteredIssues.filter((i) => i.status !== "Resolved")
  const over24HourIssues = filteredIssues.filter((i) => i.exceeds24Hours)

  if (loading) {
    return (
      <div className="flex items-center justify-center h-96">
        <p className="text-muted-foreground">Loading Support data...</p>
      </div>
    )
  }

  return (
    <TooltipProvider>
      <div className="flex flex-col gap-5">
        <PageHeader
          title="Support"
          right={
            <Tooltip>
              <TooltipTrigger asChild>
                <button className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted-foreground hover:text-foreground">
                  <HelpCircle className="size-4" />
                  How pace is counted
                </button>
              </TooltipTrigger>
              <TooltipContent side="left" className="max-w-xs p-3 text-xs">
                <p className="font-semibold mb-1.5">How Support pace is counted</p>
                <ul className="space-y-1 text-muted-foreground">
                  <li className="flex items-start gap-1.5">
                    <CheckCircle className="size-3 mt-0.5 text-chart-2 shrink-0" />
                    <span><strong>Weighted issues:</strong> each issue has a 1-10 weight based on complexity and impact</span>
                  </li>
                  <li className="flex items-start gap-1.5">
                    <CheckCircle className="size-3 mt-0.5 text-chart-2 shrink-0" />
                    <span><strong>Pace = sum of weights</strong> of fully resolved issues</span>
                  </li>
                  <li className="flex items-start gap-1.5">
                    <AlertTriangle className="size-3 mt-0.5 text-destructive shrink-0" />
                    <span><strong>24h threshold:</strong> issues that took longer than 24 hours to resolve are flagged</span>
                  </li>
                </ul>
              </TooltipContent>
            </Tooltip>
          }
        >
          {!liveData ? (
            <>Support tickets come from Front, and that connection did not answer.</>
          ) : paceSummary.issuesSolved === 0 ? (
            <>No support tickets were resolved in the last {windowDays} days.</>
          ) : (
            <>
              The team resolved <Strong>{paceSummary.issuesSolved} tickets</Strong> in the last {windowDays} days, worth{" "}
              <Strong>{paceSummary.totalWeightedPace} pace points</Strong>.{" "}
              {paceSummary.over24HourCount > 0
                ? `${paceSummary.over24HourCount} took longer than 24 hours.`
                : "None took longer than 24 hours."}
            </>
          )}
        </PageHeader>

        {!liveData ? (
          <Empty title="Support data is not connected">
            {error ? <>The support route said: <i>{error}</i>. </> : null}
            Once Front answers, resolved tickets, weighted pace and response times show here.
          </Empty>
        ) : (
        <>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Kpi label="Weighted pace" value={paceSummary.totalWeightedPace} unit="pts" foot={`last ${windowDays} days`} />
          <Kpi label="Tickets resolved" value={paceSummary.issuesSolved} foot={`last ${windowDays} days`} />
          <Kpi label="Average time to resolve" value={paceSummary.issuesSolved ? paceSummary.avgResolutionHours : "–"} unit={paceSummary.issuesSolved ? "h" : undefined} foot="per resolved ticket" />
          <Kpi
            label="Took over 24 hours"
            value={paceSummary.over24HourCount}
            tone={paceSummary.over24HourCount > 0 ? "bad" : undefined}
            foot="see the Over 24h tab"
          />
          <Kpi label="Still open" value={paceSummary.openIssues} tone={paceSummary.openIssues > 3 ? "warn" : undefined} foot="not yet resolved" />
        </div>

        {/* Subtabs */}
        <Tabs defaultValue="team" className="gap-3">
          <TabsList className="h-8">
            <TabsTrigger value="team" className="gap-1 px-3 text-[13px]">
              <Users className="size-3" />
              <span>Team Performance</span>
            </TabsTrigger>
            <TabsTrigger value="issues" className="gap-1 px-3 text-[13px]">
              <Headphones className="size-3" />
              <span>All Issues</span>
              <span className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 bg-muted text-muted-foreground text-[11px] font-semibold tabular-nums">
                {filteredIssues.length}
              </span>
            </TabsTrigger>
            <TabsTrigger value="unresolved" className="gap-1 px-3 text-[13px]">
              <XCircle className="size-3" />
              <span>Unresolved</span>
              {unresolvedIssues.length > 0 && (
                <span className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 bg-destructive text-destructive-foreground text-[11px] font-semibold tabular-nums">
                  {unresolvedIssues.length}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="over24h" className="gap-1 px-3 text-[13px]">
              <Clock className="size-3" />
              <span>Over 24h</span>
              {over24HourIssues.length > 0 && (
                <span className="ml-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 bg-chart-5 text-card text-[11px] font-semibold tabular-nums">
                  {over24HourIssues.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          {/* Team Performance Tab */}
          <TabsContent value="team">
            <Card className="px-5 py-4 gap-0">
              <div className="flex items-center gap-1.5 mb-2">
                <Trophy className="size-3 text-primary" />
                <p className="text-[13px] font-semibold text-muted-foreground">
                  Support Team Leaderboard
                </p>
              </div>
              {memberStats.length === 0 ? (
                <Empty title="Nobody resolved a ticket yet" compact>
                  The leaderboard fills in as tickets are resolved in Front.
                </Empty>
              ) : (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="text-xs h-7 font-semibold">Team Member</TableHead>
                    <TableHead className="text-xs h-7 font-semibold text-center">Issues Solved</TableHead>
                    <TableHead className="text-xs h-7 font-semibold text-center">Weighted Pace</TableHead>
                    <TableHead className="text-xs h-7 font-semibold text-center">Avg Resolution</TableHead>
                    <TableHead className="text-xs h-7 font-semibold text-center">Over 24h</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {memberStats
                    .slice()
                    .sort((a, b) => b.weightedPace - a.weightedPace)
                    .map((member, idx) => (
                      <TableRow key={member.name} className="hover:bg-muted/30">
                        <TableCell className="text-[13px] py-1.5 font-medium">
                          <div className="flex items-center gap-1.5">
                            {idx === 0 && <Trophy className="size-3 text-chart-4" />}
                            {member.name}
                          </div>
                        </TableCell>
                        <TableCell className="text-[13px] py-1.5 text-center tabular-nums font-semibold">
                          {member.issuesSolved}
                        </TableCell>
                        <TableCell className="text-[13px] py-1.5 text-center tabular-nums font-bold text-primary">
                          {member.weightedPace}
                        </TableCell>
                        <TableCell className="text-[13px] py-1.5 text-center tabular-nums">
                          {member.avgResolutionHours > 0 ? `${member.avgResolutionHours}h` : "-"}
                        </TableCell>
                        <TableCell className="text-[13px] py-1.5 text-center tabular-nums">
                          <span className={cn("font-semibold", member.over24HourCount > 0 ? "text-destructive" : "text-chart-2")}>
                            {member.over24HourCount}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
              )}
            </Card>
          </TabsContent>

          {/* All Issues Tab */}
          <TabsContent value="issues">
            <IssuesTable
              issues={filteredIssues}
              title="All Support Issues"
              filterAssignee={filterAssignee}
              setFilterAssignee={setFilterAssignee}
              filterStatus={filterStatus}
              setFilterStatus={setFilterStatus}
              filterPriority={filterPriority}
              setFilterPriority={setFilterPriority}
              allAssignees={allAssignees}
            />
          </TabsContent>

          {/* Unresolved Tab */}
          <TabsContent value="unresolved">
            <IssuesTable
              issues={unresolvedIssues}
              title="Unresolved Issues"
              filterAssignee={filterAssignee}
              setFilterAssignee={setFilterAssignee}
              filterStatus={filterStatus}
              setFilterStatus={setFilterStatus}
              filterPriority={filterPriority}
              setFilterPriority={setFilterPriority}
              allAssignees={allAssignees}
            />
          </TabsContent>

          {/* Over 24h Tab */}
          <TabsContent value="over24h">
            <IssuesTable
              issues={over24HourIssues}
              title="Issues Exceeding 24 Hour Resolution"
              filterAssignee={filterAssignee}
              setFilterAssignee={setFilterAssignee}
              filterStatus={filterStatus}
              setFilterStatus={setFilterStatus}
              filterPriority={filterPriority}
              setFilterPriority={setFilterPriority}
              allAssignees={allAssignees}
            />
          </TabsContent>
        </Tabs>
        </>
        )}
      </div>
    </TooltipProvider>
  )
}

interface IssuesTableProps {
  issues: SupportIssue[]
  title: string
  filterAssignee: string
  setFilterAssignee: (v: string) => void
  filterStatus: string
  setFilterStatus: (v: string) => void
  filterPriority: string
  setFilterPriority: (v: string) => void
  allAssignees: string[]
}

function IssuesTable({
  issues,
  title,
  filterAssignee,
  setFilterAssignee,
  filterStatus,
  setFilterStatus,
  filterPriority,
  setFilterPriority,
  allAssignees,
}: IssuesTableProps) {
  return (
    <Card className="px-5 py-4 gap-0">
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <p className="text-[13px] font-semibold text-muted-foreground">
          {title} ({issues.length})
        </p>
        <div className="flex items-center gap-2">
          <Select value={filterAssignee} onValueChange={setFilterAssignee}>
            <SelectTrigger className="h-6 w-[130px] text-[13px]">
              <SelectValue placeholder="Assignee" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Assignees</SelectItem>
              {allAssignees.map((a) => (
                <SelectItem key={a} value={a}>{a}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filterStatus} onValueChange={setFilterStatus}>
            <SelectTrigger className="h-6 w-[120px] text-[13px]">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="Resolved">Resolved</SelectItem>
              <SelectItem value="Open">Open</SelectItem>
              <SelectItem value="In Progress">In Progress</SelectItem>
              <SelectItem value="Pending Client">Pending Client</SelectItem>
            </SelectContent>
          </Select>
          <Select value={filterPriority} onValueChange={setFilterPriority}>
            <SelectTrigger className="h-6 w-[100px] text-[13px]">
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="Critical">Critical</SelectItem>
              <SelectItem value="High">High</SelectItem>
              <SelectItem value="Medium">Medium</SelectItem>
              <SelectItem value="Low">Low</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="max-h-[400px] overflow-y-auto">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="text-xs h-7 font-semibold">ID</TableHead>
              <TableHead className="text-xs h-7 font-semibold">Client</TableHead>
              <TableHead className="text-xs h-7 font-semibold">Summary</TableHead>
              <TableHead className="text-xs h-7 font-semibold text-center">Priority</TableHead>
              <TableHead className="text-xs h-7 font-semibold text-center">Weight</TableHead>
              <TableHead className="text-xs h-7 font-semibold text-center">Status</TableHead>
              <TableHead className="text-xs h-7 font-semibold">Assignee</TableHead>
              <TableHead className="text-xs h-7 font-semibold">Opened</TableHead>
              <TableHead className="text-xs h-7 font-semibold text-center">Hours</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {issues.map((issue, idx) => (
              <TableRow key={idx} className={cn("hover:bg-muted/30", issue.exceeds24Hours && "bg-destructive/5")}>
                <TableCell className="text-[13px] py-1.5 font-medium text-primary">{issue.id}</TableCell>
                <TableCell className="text-[13px] py-1.5 font-medium">{issue.clientName}</TableCell>
                <TableCell className="text-[13px] py-1.5 max-w-[200px] truncate" title={issue.summary}>
                  {issue.summary}
                </TableCell>
                <TableCell className="text-[13px] py-1.5 text-center">
                  <Badge className={cn("text-[13px] px-1.5 py-0", priorityColors[issue.priority])}>
                    {issue.priority}
                  </Badge>
                </TableCell>
                <TableCell className="text-[13px] py-1.5 text-center font-bold tabular-nums">{issue.weight}</TableCell>
                <TableCell className="text-[13px] py-1.5 text-center">
                  <div className="flex items-center justify-center gap-1">
                    <StatusIcon status={issue.status} />
                    <Badge variant="outline" className={cn("text-[13px] px-1.5 py-0", statusColors[issue.status])}>
                      {issue.status}
                    </Badge>
                  </div>
                </TableCell>
                <TableCell className="text-[13px] py-1.5">{issue.assignee}</TableCell>
                <TableCell className="text-[13px] py-1.5 tabular-nums text-muted-foreground">{issue.dateOpened}</TableCell>
                <TableCell className="text-[13px] py-1.5 text-center tabular-nums">
                  {issue.hoursToResolve !== null ? (
                    <span className={cn("font-semibold", issue.exceeds24Hours ? "text-destructive" : "text-foreground")}>
                      {issue.hoursToResolve}h
                      {issue.exceeds24Hours && <AlertTriangle className="size-2.5 inline ml-0.5 text-destructive" />}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">-</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {issues.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="text-center text-[13px] py-4 text-muted-foreground">
                  No issues matching current filters
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </Card>
  )
}
