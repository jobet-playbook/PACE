import Link from "next/link"
import { signOutAction } from "@/app/actions/auth"
import { cn } from "@/lib/utils"
import { ThemeToggle } from "./theme-toggle"

export const TABS = [
  { id: "trips", letter: "", label: "TRIPS Summary" },
  { id: "qa", letter: "T", label: "Testing / QA" },
  { id: "documentation", letter: "P", label: "PRD / Docs" },
  { id: "code-review", letter: "R", label: "Code Review" },
  { id: "infrastructure", letter: "I", label: "Infrastructure" },
  { id: "support", letter: "S", label: "Support" },
  { id: "client-md", letter: "", label: "Client.MD" },
  { id: "data-model", letter: "", label: "Data Model" },
] as const

export type TabId = (typeof TABS)[number]["id"]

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
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-8 pt-3.5">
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
      <nav aria-label="PACE areas" className="flex flex-wrap gap-0.5 px-6 pt-2.5">
        {TABS.map((t) => {
          const on = t.id === current
          return (
            <Link
              key={t.id}
              href={t.id === "trips" ? "/" : `/?tab=${t.id}`}
              aria-current={on ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center gap-2 px-3.5 text-sm",
                on ? "font-semibold text-foreground shadow-[inset_0_-2px_0_var(--brand)]" : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              {t.letter ? (
                <span
                  className={cn(
                    "inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md text-xs font-bold",
                    on ? "bg-brand text-white dark:text-[#0F1115]" : "bg-sunken text-muted-foreground",
                  )}
                >
                  {t.letter}
                </span>
              ) : null}
              {t.label}
            </Link>
          )
        })}
      </nav>
    </header>
  )
}
