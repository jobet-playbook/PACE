import { Card } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import { ArrowUp, ArrowDown } from "lucide-react"

interface MetricCardProps {
  title: string
  children: React.ReactNode
  className?: string
  accentLabel?: string
}

export function MetricCard({ title, children, className, accentLabel }: MetricCardProps) {
  return (
    <Card className={cn("gap-2.5 px-5 py-4", className)}>
      <div className="flex items-center gap-1.5">
        <p className="text-[13px] font-medium text-muted-foreground leading-tight">{title}</p>
        {accentLabel && (
          <span className="rounded bg-primary/10 px-1 py-0.5 text-xs font-bold text-primary">{accentLabel}</span>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-4">
        {children}
      </div>
    </Card>
  )
}

interface MetricValueProps {
  label: string
  value: string | number
  unit?: string
  delta?: number
  prior?: number
  className?: string
  small?: boolean
}

export function MetricValue({ label, value, unit, delta, prior, className, small }: MetricValueProps) {
  return (
    <div className={cn("flex flex-col gap-0", className)}>
      {label && <span className="text-xs font-medium text-muted-foreground leading-tight">{label}</span>}
      <div className="flex items-baseline gap-1">
        <span className={cn("font-bold tabular-nums text-foreground", small ? "text-base" : "text-2xl leading-tight tracking-[-0.02em]")}>
          {value}
        </span>
        {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
        {delta !== undefined && delta !== 0 && (
          <span className={cn("flex items-center gap-0.5 text-[13px] font-semibold", delta > 0 ? "text-good" : "text-bad")}>
            {delta > 0 ? <ArrowUp className="size-2.5" /> : <ArrowDown className="size-2.5" />}
            {Math.abs(delta)}
          </span>
        )}
      </div>
      {prior !== undefined && (
        <span className="text-[13px] text-muted-foreground leading-tight">{"Prior: "}{prior}</span>
      )}
    </div>
  )
}
