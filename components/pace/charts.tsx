/**
 * Server-rendered SVG charts for the QA tab. No client JS: hover detail comes
 * from SVG <title> elements, sizes are percentages so they stretch with the card.
 */
import { fmt } from "./ui"

function niceMax(v: number) {
  if (v <= 0) return 1
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  const m = v / p
  const step = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10
  return step * p
}

function ticks(max: number) {
  return [max, (max * 2) / 3, max / 3].map((t) => (max >= 10 ? Math.round(t) : Math.round(t * 10) / 10))
}

/** Evenly spaced x-axis labels: first, middle, last (or every label if few). */
function xLabels(labels: string[]) {
  if (labels.length <= 4) return labels
  const mid = Math.floor((labels.length - 1) / 2)
  return [labels[0], labels[mid], labels[labels.length - 1]]
}

export function AreaLineChart({
  values,
  labels,
  describe,
  format = (v) => fmt.sp(v),
  height = 200,
}: {
  values: (number | null)[]
  labels: string[]
  describe: string
  format?: (v: number | null) => string
  height?: number
}) {
  const W = 1000
  const H = height
  const real = values.map((v) => v ?? 0)
  const max = niceMax(Math.max(...real, 0) * 1.1)
  const n = values.length
  const x = (i: number) => (n <= 1 ? W / 2 : (i * W) / (n - 1))
  const y = (v: number) => H - (v / max) * (H - 8)
  const line = real.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
  const area = `0,${H} ${line} ${W},${H}`
  return (
    <div>
      <div role="img" aria-label={describe} className="relative mt-4 border-b border-border" style={{ height }}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
          {ticks(max).map((t) => (
            <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} className="stroke-track" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          <polygon points={area} className="fill-brand-wash" />
          <polyline
            points={line}
            fill="none"
            className="stroke-brand"
            strokeWidth="2.5"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {values.map((v, i) => (
            <rect key={i} x={x(i) - W / Math.max(n, 2) / 2} y="0" width={W / Math.max(n, 2)} height={H} fill="transparent">
              <title>{`${labels[i]}: ${format(v)}`}</title>
            </rect>
          ))}
        </svg>
        {ticks(max).map((t) => (
          <span
            key={t}
            className="tnum pointer-events-none absolute left-0 -translate-y-full pb-0.5 text-[11px] text-muted-foreground"
            style={{ top: `${(y(t) / H) * 100}%` }}
          >
            {format(t)}
          </span>
        ))}
      </div>
      <div className="tnum mt-2 flex justify-between text-xs text-muted-foreground">
        {xLabels(labels).map((l, i) => (
          <span key={`${l}-${i}`}>{l}</span>
        ))}
      </div>
    </div>
  )
}

/** Weekly backlog bars with an optional "passed that week" line. */
export function BarLineChart({
  bars,
  line,
  labels,
  describe,
  barTitle,
  lineTitle,
  height = 140,
}: {
  /** null = no value for that period; drawn as a gap, not a zero bar. */
  bars: (number | null)[]
  line?: number[]
  labels: string[]
  describe: string
  barTitle: (v: number, i: number) => string
  lineTitle?: (v: number, i: number) => string
  height?: number
}) {
  const W = 1000
  const H = height
  const max = niceMax(Math.max(...bars.map((v) => v ?? 0), ...(line ?? []), 0) * 1.08)
  const n = bars.length
  const slot = W / Math.max(n, 1)
  const gap = Math.min(10, slot * 0.25)
  const y = (v: number) => H - (v / max) * H
  const linePts = line?.map((v, i) => `${(i * slot + slot / 2).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
  return (
    <div>
      <div role="img" aria-label={describe} className="relative mt-4 border-b border-border" style={{ height }}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
          {bars.map((v, i) =>
            v === null ? null : (
            <rect key={i} x={i * slot + gap / 2} y={y(v)} width={slot - gap} height={H - y(v)} className="fill-bar-new" rx="2">
              <title>{barTitle(v, i)}</title>
            </rect>
            ),
          )}
          {linePts ? (
            <polyline
              points={linePts}
              fill="none"
              className="stroke-foreground"
              strokeWidth="1.75"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {line && lineTitle
            ? line.map((v, i) => (
                <rect key={`h${i}`} x={i * slot} y="0" width={slot} height={Math.max(0, y(bars[i] ?? 0))} fill="transparent">
                  <title>{lineTitle(v, i)}</title>
                </rect>
              ))
            : null}
        </svg>
        <span className="tnum pointer-events-none absolute left-0 top-0 text-[11px] text-muted-foreground">{fmt.sp(max)}</span>
      </div>
      <div className="tnum mt-2 flex justify-between text-xs text-muted-foreground">
        {xLabels(labels).map((l, i) => (
          <span key={`${l}-${i}`}>{l}</span>
        ))}
      </div>
    </div>
  )
}

export function Bar({ pct, tone = "brand", height = 10 }: { pct: number; tone?: "brand" | "soft"; height?: number }) {
  return (
    <div className="rounded-full bg-track" style={{ height }}>
      <div
        className={tone === "brand" ? "rounded-full bg-brand" : "rounded-full bg-brand-soft"}
        style={{ height, width: `${Math.max(0, Math.min(100, pct))}%` }}
      />
    </div>
  )
}
