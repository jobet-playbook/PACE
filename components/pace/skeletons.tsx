/**
 * Placeholders shown while a tab, or a slow QA section, streams in. Server-safe.
 */
import { Skeleton } from "@/components/ui/skeleton"
import { Card } from "./ui"

/** A card-shaped placeholder: title bar, answer line and a body block. */
export function CardSkeleton({ label, bodyClassName = "h-48" }: { label: string; bodyClassName?: string }) {
  return (
    <Card label={label} className="motion-safe:animate-in motion-safe:fade-in">
      <div aria-busy="true">
        <span className="sr-only">Loading {label}…</span>
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-2.5 h-4 w-3/4" />
        <Skeleton className={`mt-5 w-full ${bodyClassName}`} />
      </div>
    </Card>
  )
}

/** The KPI tiles and quality strip at the top of the QA Team view. */
export function SnapshotSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">Loading the snapshot…</span>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-xl border border-border bg-card px-5 py-[18px]">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-3 h-8 w-20" />
            <Skeleton className="mt-3 h-3 w-36" />
          </div>
        ))}
      </div>
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  )
}

/** Whole-tab placeholder while a tab's first data loads. */
export function TabSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <span className="sr-only">Loading…</span>
      <div>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="mt-2 h-4 w-72" />
      </div>
      <Skeleton className="h-9 w-96 max-w-full" />
      <SnapshotSkeleton />
      <CardSkeleton label="section" bodyClassName="h-64" />
    </div>
  )
}
