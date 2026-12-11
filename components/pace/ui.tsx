/**
 * Small presentational pieces for the C3 layout (docs/design/Pace.dc.html).
 * Server-safe: no hooks, no client state. Interactions are plain links that
 * change the URL's search params.
 */
import Link from "next/link"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export function Card({ className, children, label }: { className?: string; children: ReactNode; label?: string }) {
  return (
    <section aria-label={label} className={cn("rounded-xl border border-border bg-card px-6 py-[22px]", className)}>
      {children}
    </section>
  )
}

export function CardTitle({ children }: { children: ReactNode }) {
  return <h2 className="m-0 text-base font-semibold tracking-[-0.01em]">{children}</h2>
}

/** The one-line answer under a card title. Wrap the key phrase in <Strong>. */
export function Answer({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 text-sm leading-normal text-muted-foreground">{children}</p>
}

export function Strong({ children }: { children: ReactNode }) {
  return <b className="font-semibold text-foreground">{children}</b>
}

/** Segmented control (range, grain, period). */
export function Segmented({
  label,
  items,
  size = "sm",
}: {
  label: string
  items: { label: string; href: string; on: boolean }[]
  size?: "sm" | "md"
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-lg bg-sunken p-[3px]">
      {items.map((it) => (
        <Link
          key={it.label}
          href={it.href}
          scroll={false}
          aria-current={it.on ? "true" : undefined}
          className={cn(
            "flex items-center rounded-md px-2.5",
            size === "sm" ? "min-h-7 text-xs" : "min-h-[30px] px-3 text-[13px]",
            it.on ? "bg-pill-on font-semibold text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08)]" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {it.label}
        </Link>
      ))}
    </div>
  )
}

/** Chip group (series, split). Selected chip is filled with the accent. */
export function Chips({
  label,
  items,
  shape = "pill",
}: {
  label: string
  items: { label: string; href: string; on: boolean }[]
  shape?: "pill" | "box"
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {items.map((it) => (
        <Link
          key={it.label}
          href={it.href}
          scroll={false}
          aria-current={it.on ? "true" : undefined}
          className={cn(
            "flex items-center border px-3 text-[13px]",
            shape === "pill" ? "min-h-8 rounded-2xl" : "min-h-[30px] rounded-lg",
            it.on ? "border-brand bg-brand text-white dark:text-[#0F1115]" : "border-border bg-card text-foreground hover:border-brand-soft",
          )}
        >
          {it.label}
        </Link>
      ))}
    </div>
  )
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex min-h-10 items-center text-sm text-link hover:underline">
      {children}
    </Link>
  )
}

/** A deliberate "nothing here yet" block: what is empty, and why. */
export function Empty({ title, children, compact }: { title: string; children?: ReactNode; compact?: boolean }) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-sunken/60 text-center",
        compact ? "mt-4 px-4 py-6" : "mt-4 px-6 py-10",
      )}
    >
      <div className="mb-2 flex size-8 items-center justify-center rounded-full bg-brand-wash text-brand" aria-hidden>
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M2 12.5h12M4 10V7M8 10V4.5M12 10V8" strokeLinecap="round" />
        </svg>
      </div>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {children ? <p className="mt-1 max-w-md text-[13px] leading-normal text-muted-foreground">{children}</p> : null}
    </div>
  )
}

/** A tab's title, its one-line answer, and its controls on the right. */
export function PageHeader({
  title,
  tag,
  children,
  right,
}: {
  title: string
  tag?: ReactNode
  children?: ReactNode
  right?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 max-w-3xl">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em]">{title}</h1>
          {tag}
        </div>
        {children ? <p className="mt-1 text-sm leading-normal text-muted-foreground">{children}</p> : null}
      </div>
      {right ? <div className="flex flex-wrap items-center gap-2">{right}</div> : null}
    </div>
  )
}

/** A headline figure: label, big value, and a line of context under it. */
export function Kpi({
  label,
  value,
  unit,
  foot,
  tone,
}: {
  label: string
  value: ReactNode
  unit?: string
  foot?: ReactNode
  tone?: "good" | "bad" | "warn" | "muted"
}) {
  return (
    <div className="rounded-xl border border-border bg-card px-5 py-4">
      <div className="truncate text-[13px] text-muted-foreground">{label}</div>
      <div className={cn("mt-2 text-[28px] font-semibold leading-none tracking-[-0.02em] tabular-nums", tone && toneClass[tone])}>
        {value}
        {unit ? <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span> : null}
      </div>
      {foot ? <div className="mt-2 text-[13px] text-muted-foreground">{foot}</div> : null}
    </div>
  )
}

/** Marks figures that are placeholders, not read from a real source. */
export function SampleTag({ title = "Static numbers, not read from a real source yet" }: { title?: string }) {
  return (
    <span className="rounded-full bg-sunken px-2 py-0.5 text-[13px] font-medium text-muted-foreground" title={title}>
      sample data
    </span>
  )
}

/** A note across the top of a tab: what is real and what is not. */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-brand-wash px-4 py-3 text-[13px] leading-normal text-foreground">
      {children}
    </div>
  )
}

export function Legend({ items }: { items: { label: string; swatch: string; line?: boolean }[] }) {
  return (
    <>
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center">
          <span
            className={cn("mr-1.5 inline-block", it.line ? "h-0.5 w-3.5" : "size-2.5 rounded-[2px]")}
            style={{ background: it.swatch }}
          />
          {it.label}
        </span>
      ))}
    </>
  )
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export const fmt = {
  int: (v: number | null | undefined) => (v === null || v === undefined ? "–" : Math.round(v).toLocaleString("en-US")),
  dec: (v: number | null | undefined, d = 1) =>
    v === null || v === undefined ? "–" : v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }),
  sp: (v: number | null | undefined) =>
    v === null || v === undefined ? "–" : v.toLocaleString("en-US", { maximumFractionDigits: 1 }),
  pct: (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${Math.round(v)}%`),
  share: (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${Math.round(v * 100)}%`),
  days: (v: number | null | undefined) => (v === null || v === undefined ? "–" : `${v.toFixed(1)} d`),
  shortDate: (iso: string) =>
    new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "America/New_York",
    }),
  monthYear: (iso: string) =>
    new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", {
      month: "short",
      year: "2-digit",
      timeZone: "America/New_York",
    }),
}

/** "↑ 6 vs prior 7d" with a colour that knows whether up is good. */
export function delta(
  now: number | null,
  prior: number | null,
  opts: { higherIsBetter: boolean; unit?: string; digits?: number; suffix?: string },
): { text: string; tone: "good" | "bad" | "warn" | "muted" } {
  const suffix = opts.suffix ?? "vs prior 7d"
  if (now === null || prior === null) return { text: `no prior data`, tone: "muted" }
  const d = now - prior
  const digits = opts.digits ?? 0
  const mag = Math.abs(d).toFixed(digits)
  if (Number(mag) === 0) return { text: `same as prior 7d`, tone: "muted" }
  const up = d > 0
  const good = up === opts.higherIsBetter
  return { text: `${up ? "↑" : "↓"} ${mag}${opts.unit ?? ""} ${suffix}`, tone: good ? "good" : "bad" }
}

export const toneClass = {
  good: "text-good",
  bad: "text-bad",
  warn: "text-warn",
  muted: "text-muted-foreground",
} as const
