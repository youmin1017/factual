import { formatAmount } from '#/lib/money'
import { chartScale, periodLabel, shortAmount } from '#/lib/report'
import { cn } from '#/lib/utils'
import type { Chart, ChartTone, ReportPeriod, ReportStep } from '#/lib/report'

// The reports' chart (ADR-238): a bar per period, each standing in a slot
// the page gives it, so on the desktop it is over its own column of the
// table and needs no axis of its own below. What the bars say is
// `chartOf`; the colours are the theme's two chart inks and 赤字.

const tones: Record<ChartTone, string> = {
  in: 'var(--chart-2)',
  out: 'var(--chart-1)',
  over: 'var(--destructive)',
}

/** The widest a bar gets; the rest of its slot is air. */
const BAR = 24
/** Between the parts of a bar. */
const GAP = 2
/** Room above and below the axis for its first and last labels. */
const EDGE = 10

/** A bar's part with its far end rounded, the end at the axis square. */
function partPath(
  x: number,
  width: number,
  from: number,
  to: number,
  round: boolean,
): string {
  const up = to < from
  const height = Math.abs(to - from)
  const r = round ? Math.min(4, height, width / 2) : 0
  const s = up ? 1 : -1
  return [
    `M${x} ${from}`,
    `V${to + s * r}`,
    `Q${x} ${to} ${x + r} ${to}`,
    `H${x + width - r}`,
    `Q${x + width} ${to} ${x + width} ${to + s * r}`,
    `V${from}`,
    'Z',
  ].join('')
}

export function ReportChart({
  chart,
  slots,
  width,
  height,
  minorUnits,
  axis,
}: {
  chart: Chart
  /** Where each period's bar stands. */
  slots: Array<{ left: number; width: number }>
  width: number
  height: number
  minorUnits: number
  /** Where the axis' lines start: past its labels. */
  axis: number
}) {
  const { low, high, ticks } = chartScale(chart, minorUnits)
  const y = (v: number) =>
    high === low
      ? height - EDGE
      : EDGE + ((high - v) / (high - low)) * (height - 2 * EDGE)
  const end = slots.at(-1)

  return (
    <svg
      width={width}
      height={height}
      aria-hidden
      className="block overflow-visible"
    >
      {ticks.map((t) => (
        <line
          key={t}
          x1={axis}
          x2={end ? end.left + end.width : width}
          y1={Math.round(y(t)) + 0.5}
          y2={Math.round(y(t)) + 0.5}
          stroke={t === 0 ? 'var(--muted-foreground)' : 'var(--rule)'}
          strokeOpacity={t === 0 ? 0.5 : 1}
        />
      ))}
      {chart.bars.map((bar, i) => {
        const slot = slots[i]
        const w = Math.min(BAR, Math.max(2, slot.width * 0.64))
        const x = slot.left + (slot.width - w) / 2
        // How far the line across a bar reaches past it.
        const over = Math.min(5, Math.max(1, (slot.width - w) / 2 - 2))
        let up = 0
        let down = 0
        const last = (sign: number) =>
          bar.parts.findLastIndex((p) => Math.sign(p.value) === sign)
        return (
          <g key={i}>
            {bar.parts.map((p, n) => {
              const from = p.value > 0 ? up : down
              const to = from + p.value
              if (p.value > 0) up = to
              else down = to
              // The surface shows between two parts of a bar.
              const gap = from === 0 ? 0 : p.value > 0 ? -GAP : GAP
              const a = y(from) + gap
              const b = y(to)
              // At least a hair, so a small amount is not nothing.
              const tip =
                Math.abs(b - y(from)) < 1.5
                  ? a - Math.sign(p.value) * 1.5
                  : p.value > 0
                    ? Math.min(a, b)
                    : Math.max(a, b)
              return (
                <path
                  key={n}
                  d={partPath(x, w, a, tip, n === last(Math.sign(p.value)))}
                  fill={tones[p.tone]}
                />
              )
            })}
            {bar.mark !== null && (
              <>
                {/* A ring of the ground, so the line reads over the bar. */}
                <rect
                  x={x - over - 2}
                  y={y(bar.mark) - 3}
                  width={w + 2 * over + 4}
                  height={6}
                  rx={3}
                  fill="var(--card)"
                />
                <rect
                  x={x - over}
                  y={y(bar.mark) - 1}
                  width={w + 2 * over}
                  height={2}
                  rx={1}
                  fill="var(--foreground)"
                />
              </>
            )}
          </g>
        )
      })}
    </svg>
  )
}

/** The axis' labels, in HTML so the desktop can keep them in view. */
export function ChartAxis({
  chart,
  height,
  minorUnits,
  className,
}: {
  chart: Chart
  height: number
  minorUnits: number
  className?: string
}) {
  const { low, high, ticks } = chartScale(chart, minorUnits)
  return ticks.map((t) => (
    <span
      key={t}
      className={cn(
        'amount pointer-events-none absolute -translate-y-1/2 text-xs text-muted-foreground',
        className,
      )}
      style={{
        top:
          high === low
            ? height - EDGE
            : EDGE + ((high - t) / (high - low)) * (height - 2 * EDGE),
      }}
    >
      {shortAmount(t, minorUnits)}
    </span>
  ))
}

/** The mark a series has in the chart: a block for a bar, a line for the line. */
export function ToneKey({ tone }: { tone: ChartTone | 'mark' }) {
  return tone === 'mark' ? (
    <span
      aria-hidden
      className="h-0.5 w-3 shrink-0 rounded-full bg-foreground"
    />
  ) : (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-[3px]"
      style={{ background: tones[tone] }}
    />
  )
}

/**
 * One period of the chart, a line per series with its colour: the chart's
 * legend and its tooltip in one, always in the same place, so the keys read
 * it as the mouse does.
 */
export function ChartReadout({
  chart,
  index,
  period,
  step,
  minorUnits,
}: {
  chart: Chart
  /** The period read; null for all of them together. */
  index: number | null
  period: ReportPeriod | null
  step: ReportStep
  minorUnits: number
}) {
  const past =
    index === null
      ? undefined
      : chart.bars[index].parts.find((p) => p.tone === 'over')
  const lines = [
    ...chart.series.map((s) => ({
      ...s,
      value:
        index === null ? s.values.reduce((a, b) => a + b, 0) : s.values[index],
    })),
    ...(past
      ? [{ label: '超過分配', tone: past.tone, value: past.value }]
      : []),
  ]
  return (
    <>
      <p className="mb-1 truncate text-muted-foreground">
        {period ? periodLabel(step, period) : '整段期間'}
      </p>
      <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-0.5">
        {lines.map((s) => (
          <div key={s.label} className="contents">
            <ToneKey tone={s.tone} />
            <dt className="truncate text-muted-foreground">{s.label}</dt>
            <dd
              className={cn(
                'amount text-right text-sm leading-5',
                s.tone === 'mark' && s.value < 0 && 'amount-negative',
              )}
            >
              {formatAmount(s.value, minorUnits)}
            </dd>
          </div>
        ))}
      </dl>
    </>
  )
}
