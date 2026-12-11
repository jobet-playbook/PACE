"use client"

/**
 * The tab strip. Highlights a clicked tab straight away, before the server
 * answers, so a slow tab never looks like the click was missed. The highlight
 * falls back to `current` as soon as the page for the new tab arrives.
 */
import Link from "next/link"
import { useEffect, useState, type MouseEvent } from "react"
import { cn } from "@/lib/utils"
import { TABS, type TabId } from "./tabs"

export function HeaderTabs({ current }: { current: TabId }) {
  const [clicked, setClicked] = useState<TabId | null>(null)
  // Any change of `current` (the clicked tab arriving, back/forward, another
  // link) makes the click stale: reset it during render, no effect needed.
  const [seen, setSeen] = useState(current)
  if (seen !== current) {
    setSeen(current)
    setClicked(null)
  }
  // A click whose navigation never lands (cancelled, failed, or redirected to
  // sign-in) would otherwise leave the clicked tab pulsing: give up after 20s.
  useEffect(() => {
    if (clicked === null) return
    const t = setTimeout(() => setClicked(null), 20_000)
    return () => clearTimeout(t)
  }, [clicked])
  const active = clicked ?? current
  const pending = active !== current

  const onClick = (id: TabId) => (e: MouseEvent<HTMLAnchorElement>) => {
    // Let modified clicks (new tab / window) through without changing the highlight.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    setClicked(id)
  }

  return (
    <nav aria-label="PACE areas" aria-busy={pending || undefined} className="mx-auto flex max-w-[1680px] flex-wrap gap-0.5 px-1.5 pt-2.5 sm:px-[18px]">
      {TABS.map((t) => {
        const on = t.id === active
        return (
          <Link
            key={t.id}
            href={t.id === "trips" ? "/" : `/?tab=${t.id}`}
            onClick={onClick(t.id)}
            aria-current={t.id === current ? "page" : undefined}
            className={cn(
              "flex min-h-11 items-center gap-2 px-3.5 text-sm",
              on ? "font-semibold text-foreground shadow-[inset_0_-2px_0_var(--brand)]" : "font-medium text-muted-foreground hover:text-foreground",
              on && pending && "motion-safe:animate-pulse",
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
  )
}
