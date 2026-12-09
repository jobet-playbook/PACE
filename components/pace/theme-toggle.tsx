"use client"

import { useTheme } from "next-themes"
import { useEffect, useState } from "react"

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const dark = mounted && resolvedTheme === "dark"
  return (
    <button
      type="button"
      aria-label="Switch light or dark mode"
      onClick={() => setTheme(dark ? "light" : "dark")}
      className="min-h-9 rounded-lg border border-border bg-card px-3 text-[13px] text-foreground hover:bg-sunken"
    >
      {/* Same width either way so the header doesn't jump on hydration. */}
      <span className="inline-block min-w-[3.6rem]">{mounted ? (dark ? "☀ Light" : "☾ Dark") : "Theme"}</span>
    </button>
  )
}
