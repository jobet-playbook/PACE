import { signOutAction } from "@/app/actions/auth"
import { HeaderTabs } from "./header-tabs"
import type { TabId } from "./tabs"
import { ThemeToggle } from "./theme-toggle"

export { TABS, type TabId } from "./tabs"

export function PaceHeader({ current, now }: { current: TabId; now: Date }) {
  const day = now.toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "America/New_York",
  })
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-x-5 gap-y-2 px-5 pt-3.5 sm:px-8">
        <span className="flex items-center gap-2.5 text-lg font-bold">
          <span className="size-3.5 rounded bg-brand" aria-hidden />
          PACE Dashboard
        </span>
        <span className="text-[13px] text-muted-foreground">
          {day} · as of {time} ET
        </span>
        <div className="ml-auto flex gap-2">
          <ThemeToggle />
          <form action={signOutAction}>
            <button
              type="submit"
              className="min-h-9 rounded-lg border border-border bg-card px-3 text-[13px] text-foreground hover:bg-sunken"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
      <HeaderTabs current={current} />
    </header>
  )
}
