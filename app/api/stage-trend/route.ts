import { NextResponse, type NextRequest } from "next/server"
import { dataSourceKind } from "@/lib/pace/source"
import { getStageTrend, isTrendGrain, isTrendKind, isTrendRange } from "@/lib/pace/trends"

// Trend series for the Code Review and PRD/Docs charts (migration 012).
// Signed-in users only (proxy.ts). ?kind=code-review|documentation&grain=day|week|month&range=1m|3m|1y
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const kind = q.get("kind")
  const grain = q.get("grain") ?? "week"
  const range = q.get("range") ?? "3m"
  if (!isTrendKind(kind) || !isTrendGrain(grain) || !isTrendRange(range) || (grain === "day" && range === "1y")) {
    return NextResponse.json({ error: "Bad kind, grain or range" }, { status: 400 })
  }
  if (dataSourceKind() === "none") {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 })
  }
  try {
    const points = await getStageTrend(kind, grain, range)
    return NextResponse.json({ points })
  } catch (err) {
    console.error("stage-trend", kind, grain, range, err)
    return NextResponse.json({ error: "Trend query failed" }, { status: 500 })
  }
}
