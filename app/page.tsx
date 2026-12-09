import { PaceHeader, TABS, type TabId } from "@/components/pace/header"
import { LegacyTabs, type LegacyTab } from "@/components/pace/legacy-tabs"
import { QaTab } from "@/components/pace/qa/qa-tab"
import { getTripsTesters } from "@/lib/pace/qa"
import type { TripsMemberPace } from "@/lib/dashboard-data"

// Every request reads fresh numbers from the metric functions.
export const dynamic = "force-dynamic"

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const raw = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab
  const tab: TabId = TABS.some((t) => t.id === raw) ? (raw as TabId) : "trips"
  const now = new Date()

  let testingMembers: TripsMemberPace[] = []
  if (tab === "trips") {
    try {
      testingMembers = await getTripsTesters(now)
    } catch (error) {
      console.error("[trips] testers", error)
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <PaceHeader current={tab} now={now} />
      <main className="mx-auto max-w-[1240px] px-8 py-[26px]">
        {tab === "qa" ? (
          <QaTab searchParams={sp} now={now} />
        ) : (
          <LegacyTabs tab={tab as LegacyTab} testingMembers={testingMembers} />
        )}
      </main>
    </div>
  )
}
