"use client"

import { useEffect, useMemo, useState } from "react"
import { Card } from "@/components/ui/card"
import { SampleTag } from "@/components/pace/ui"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts"
import { generateTripsChartData, type DateRange, type TimeWindow } from "@/lib/chart-data"
import type { StagePoint, TrendKind } from "@/lib/pace/trends"
import { Calendar, Clock } from "lucide-react"

// ============================================================
// Pace Tab Line Chart (Code Review / PRD-Docs), read from Jira via
// /api/stage-trend (migration 012). Team-wide: the functions have no
// per-person split yet.
// ============================================================

type SeriesKey = "storyPoints" | "paceSp" | "medianCycleBd" | "tickets" | "returnRatePct" | "unpointed" | "storyTickets"

const SERIES: Record<TrendKind, { key: SeriesKey; label: string; color: string }[]> = {
  "code-review": [
    { key: "storyPoints", label: "SP passed review", color: "var(--color-chart-1)" },
    { key: "paceSp", label: "Pace (SP weighted by attempt)", color: "var(--color-chart-2)" },
    { key: "medianCycleBd", label: "Median days in review", color: "var(--color-chart-3)" },
    { key: "tickets", label: "Tickets passed", color: "var(--color-chart-4)" },
    { key: "returnRatePct", label: "Return rate %", color: "var(--color-chart-5)" },
    { key: "unpointed", label: "Passed without SP", color: "var(--color-muted-foreground)" },
  ],
  documentation: [
    { key: "storyPoints", label: "SP ready for dev", color: "var(--color-chart-1)" },
    { key: "tickets", label: "Tickets ready for dev", color: "var(--color-chart-4)" },
    { key: "storyTickets", label: "Stories ready for dev", color: "var(--color-chart-2)" },
    { key: "unpointed", label: "Ready without SP", color: "var(--color-chart-5)" },
  ],
}

const DESCRIPTION: Record<TrendKind, string> = {
  "code-review":
    "Moves out of Code Review, from Jira. A return is a move back to In Progress; every other move out counts as a pass (mostly to UX review or QA, a few to Waiting for Epic or Closed). Pace weights SP 1.0 on the first attempt, 0.33 on the second, 0.25 on the third. Whole team.",
  documentation: "Tickets reaching ready for dev for the first time, from Jira. Whole team.",
}

const GRAIN: Record<TimeWindow, "day" | "week" | "month"> = { daily: "day", weekly: "week", monthly: "month" }
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function periodLabel(iso: string, window: TimeWindow): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number)
  if (window === "monthly") return `${MONTHS[m - 1]} '${String(y).slice(2)}`
  const md = `${MONTHS[m - 1]} ${d}`
  return window === "weekly" ? `wk of ${md}` : md
}

interface PaceLineChartProps {
  kind: TrendKind
}

type State = { status: "loading" } | { status: "error" } | { status: "ok"; points: StagePoint[] }

export function PaceLineChart({ kind }: PaceLineChartProps) {
  const [range, setRange] = useState<DateRange>("3m")
  const [window, setWindow] = useState<TimeWindow>("weekly")
  const series = SERIES[kind]
  const [activeSeries, setActiveSeries] = useState<SeriesKey[]>(["storyPoints", "tickets"])
  const [state, setState] = useState<State>({ status: "loading" })

  useEffect(() => {
    const ctrl = new AbortController()
    setState({ status: "loading" })
    fetch(`/api/stage-trend?kind=${kind}&grain=${GRAIN[window]}&range=${range}`, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const body = (await res.json()) as { points?: unknown }
        if (!Array.isArray(body.points)) throw new Error("Unexpected response")
        setState({ status: "ok", points: body.points as StagePoint[] })
      })
      .catch((err: unknown) => {
        if ((err as Error).name !== "AbortError") setState({ status: "error" })
      })
    return () => ctrl.abort()
  }, [kind, window, range])

  const data = useMemo(
    () => (state.status === "ok" ? state.points.map((p) => ({ ...p, label: periodLabel(p.periodStart, window) })) : []),
    [state, window],
  )
  // A period with only returns still has something to show (its return rate).
  const empty = state.status === "ok" && data.every((p) => p.tickets === 0 && !p.returnEvents)

  const toggleSeries = (key: SeriesKey) => {
    setActiveSeries(prev =>
      prev.includes(key) ? (prev.length > 1 ? prev.filter(k => k !== key) : prev) : [...prev, key]
    )
  }

  const changeRange = (v: DateRange) => {
    setRange(v)
    // Daily points over a year are not supported by the trend functions.
    if (v === "1y" && window === "daily") setWindow("weekly")
  }

  return (
    <Card className="gap-0 rounded-xl px-6 py-[22px] shadow-none">
      {/* Chart Header + Filters */}
      <div className="flex flex-col gap-2 mb-3">
        <div>
          <h2 className="m-0 text-base font-semibold tracking-[-0.01em]">Trend</h2>
          <p className="mt-1 text-sm text-muted-foreground">{DESCRIPTION[kind]}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Calendar className="size-3 text-muted-foreground" />
            <Select value={range} onValueChange={(v) => changeRange(v as DateRange)}>
              <SelectTrigger className="h-7 w-[110px] text-[13px]" aria-label="Range">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1m">Last 1 Month</SelectItem>
                <SelectItem value="3m">Last 3 Months</SelectItem>
                <SelectItem value="1y">Last Year</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-1.5">
            <Clock className="size-3 text-muted-foreground" />
            <Select value={window} onValueChange={(v) => setWindow(v as TimeWindow)}>
              <SelectTrigger className="h-7 w-[100px] text-[13px]" aria-label="Grouping">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily" disabled={range === "1y"}>Daily</SelectItem>
                <SelectItem value="weekly">Weekly</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Series Toggles */}
        <div className="flex flex-wrap gap-1.5">
          {series.map(s => (
            <button
              key={s.key}
              type="button"
              aria-pressed={activeSeries.includes(s.key)}
              onClick={() => toggleSeries(s.key)}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[13px] font-medium transition-colors"
              style={{
                backgroundColor: activeSeries.includes(s.key) ? `color-mix(in oklab, ${s.color} 13%, transparent)` : "var(--color-muted)",
                color: activeSeries.includes(s.key) ? s.color : "var(--color-muted-foreground)",
                border: `1px solid ${activeSeries.includes(s.key) ? s.color : "var(--color-border)"}`,
              }}
            >
              <span
                className="size-1.5 rounded-full"
                style={{ backgroundColor: activeSeries.includes(s.key) ? s.color : "var(--color-muted-foreground)" }}
              />
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* Chart */}
      <div className="h-[260px] w-full">
        {state.status === "loading" ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading trend…</div>
        ) : state.status === "error" ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            The trend did not load. Reload the page; if it stays empty, check the latest Jira ingest run.
          </div>
        ) : empty ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            Nothing in this range yet.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: "var(--color-muted-foreground)" }}
                tickLine={false}
                axisLine={{ stroke: "var(--color-border)" }}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={{ fontSize: 11, fill: "var(--color-muted-foreground)" }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                contentStyle={{
                  fontSize: 12,
                  backgroundColor: "var(--color-card)",
                  borderColor: "var(--color-border)",
                  borderRadius: 6,
                }}
              />
              <Legend
                wrapperStyle={{ fontSize: 12 }}
                iconType="plainline"
                iconSize={12}
              />
              {series
                .filter(s => activeSeries.includes(s.key))
                .map(s => (
                  <Line
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={s.label}
                    stroke={s.color}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 3 }}
                    connectNulls
                  />
                ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  )
}

// ============================================================
// TRIPS Summary Line Chart
// ============================================================

const tripsSeriesConfig = [
  { key: "T", label: "T - Testing", color: "var(--color-chart-1)" },
  { key: "R", label: "R - Review", color: "var(--color-chart-3)" },
  { key: "I", label: "I - Infra", color: "var(--color-chart-4)" },
  { key: "P", label: "P - PRD/Docs", color: "var(--color-chart-2)" },
  { key: "S", label: "S - Support", color: "var(--color-chart-5)" },
  { key: "Dev", label: "Dev Pace", color: "#666" },
]

export function TripsLineChart() {
  const [range, setRange] = useState<DateRange>("3m")
  const [window, setWindow] = useState<TimeWindow>("weekly")
  const [metric, setMetric] = useState<"pace" | "spThroughput" | "cycleTime" | "volume">("pace")
  const [activeSeries, setActiveSeries] = useState<string[]>(["T", "R", "P", "Dev"])

  const data = useMemo(
    () => generateTripsChartData(range, window, metric),
    [range, window, metric]
  )

  const toggleSeries = (key: string) => {
    setActiveSeries(prev =>
      prev.includes(key) ? (prev.length > 1 ? prev.filter(k => k !== key) : prev) : [...prev, key]
    )
  }

  return (
    <Card className="gap-0 rounded-xl px-6 py-[22px] shadow-none">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="m-0 flex items-center gap-2 text-base font-semibold tracking-[-0.01em]">
            TRIPS trend
            <SampleTag />
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">Pace per letter over time. Click a series to hide or show it.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Calendar className="size-3 text-muted-foreground" />
            <Select value={range} onValueChange={(v) => setRange(v as DateRange)}>
              <SelectTrigger className="h-9 w-[140px] text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1m">Last 1 Month</SelectItem>
                <SelectItem value="3m">Last 3 Months</SelectItem>
                <SelectItem value="1y">Last Year</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-1.5">
            <Clock className="size-3 text-muted-foreground" />
            <Select value={window} onValueChange={(v) => setWindow(v as TimeWindow)}>
              <SelectTrigger className="h-9 w-[110px] text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">Daily</SelectItem>
                <SelectItem value="weekly">Weekly</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Select value={metric} onValueChange={(v) => setMetric(v as typeof metric)}>
            <SelectTrigger className="h-9 w-[150px] text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="pace">Pace (SP)</SelectItem>
              <SelectItem value="spThroughput">SP Throughput</SelectItem>
              <SelectItem value="cycleTime">Cycle Time (bd)</SelectItem>
              <SelectItem value="volume">Volume (Tix)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap gap-1.5">
          {tripsSeriesConfig.map(s => (
            <button
              key={s.key}
              onClick={() => toggleSeries(s.key)}
              className="flex min-h-8 items-center gap-1.5 rounded-2xl px-3 text-[13px] font-medium transition-colors"
              style={{
                backgroundColor: activeSeries.includes(s.key) ? `color-mix(in oklab, ${s.color} 13%, transparent)` : "var(--color-muted)",
                color: activeSeries.includes(s.key) ? s.color : "var(--color-muted-foreground)",
                border: `1px solid ${activeSeries.includes(s.key) ? s.color : "var(--color-border)"}`,
              }}
            >
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: activeSeries.includes(s.key) ? s.color : "var(--color-muted-foreground)" }}
              />
              {s.label}
            </button>
          ))}
      </div>

      <div className="h-[340px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 12, fill: "var(--color-muted-foreground)" }}
              tickLine={false}
              axisLine={{ stroke: "var(--color-border)" }}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={{ fontSize: 12, fill: "var(--color-muted-foreground)" }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              contentStyle={{
                fontSize: 12,
                backgroundColor: "var(--color-card)",
                borderColor: "var(--color-border)",
                borderRadius: 6,
              }}
            />
            <Legend
              wrapperStyle={{ fontSize: 12 }}
              iconType="plainline"
              iconSize={12}
            />
            {tripsSeriesConfig
              .filter(s => activeSeries.includes(s.key))
              .map(s => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={s.color}
                  strokeWidth={s.key === "Dev" ? 2.5 : 1.5}
                  strokeDasharray={s.key === "Dev" ? "6 3" : undefined}
                  dot={false}
                  activeDot={{ r: 3 }}
                />
              ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  )
}
