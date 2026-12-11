import { Suspense } from "react"
import { PaceHeader, TABS, type TabId } from "@/components/pace/header"
import { LegacyTabs, type LegacyTab } from "@/components/pace/legacy-tabs"
import { QaTab } from "@/components/pace/qa/qa-tab"
import { TabSkeleton } from "@/components/pace/skeletons"
import { getTripsTesters } from "@/lib/pace/qa"
import type { TripsMemberPace } from "@/lib/dashboard-data"

// The page renders on every request, but the metric function results it shows
// are cached for up to five minutes (lib/pace/source.ts), so the numbers can be
// that old.
export const dynamic = "force-dynamic"

type SP = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

async function TabBody({ tab, sp, now }: { tab: TabId; sp: SP; now: Date }) {
  if (tab === "qa") return <QaTab searchParams={sp} now={now} />
  let testingMembers: TripsMemberPace[] | undefined
  if (tab === "trips") {
    try {
      testingMembers = await getTripsTesters(now)
    } catch (error) {
      console.error("[trips] testers", error)
    }
  }
  return <LegacyTabs tab={tab as LegacyTab} testingMembers={testingMembers} />
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  const raw = one(sp.tab)
  const tab: TabId = TABS.some((t) => t.id === raw) ? (raw as TabId) : "trips"
  const now = new Date()
  // A loading.tsx would not show again for a search-params-only navigation
  // (same segment), so the tab body gets its own boundary. Keying it on the tab
  // and the QA view/project/member makes those switches show the skeleton at
  // once; smaller QA changes (grain, series, ...) keep the old view until the
  // new one is ready and have their own keyed boundaries inside the QA tab.
  const bodyKey = tab === "qa" ? ["qa", one(sp.view), one(sp.project), one(sp.member)].join("|") : tab

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PaceHeader current={tab} now={now} />
      <main className="mx-auto max-w-[1680px] px-5 py-[26px] sm:px-8">
        <Suspense key={bodyKey} fallback={<TabSkeleton />}>
          <TabBody tab={tab} sp={sp} now={now} />
        </Suspense>
      </main>
    </div>
  )
}
