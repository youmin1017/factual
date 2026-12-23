import { useNavigate } from '@tanstack/react-router'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ListIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  Chips,
  Empty,
  LoadingRows,
  PageError,
  PhonePage,
} from '#/components/phone/page'
import { CategorySheet, PickerSheet } from '#/components/phone/picker-sheet'
import { say } from '#/components/phone/toast'
import {
  ChartAxis,
  ChartReadout,
  ReportChart,
} from '#/components/reports/report-chart'
import { useReport } from '#/components/reports/use-report'
import { accountRefs, splittingKind } from '#/lib/budget'
import { formatAmount } from '#/lib/money'
import {
  dateText,
  dropWord,
  filterParts,
  toggleWord,
  withText,
} from '#/lib/phone-filter'
import { categoryCells, categoryChoices } from '#/lib/quick-entry'
import { categoryRefs } from '#/lib/register'
import {
  cellQuery,
  chartOf,
  isOpen,
  percent,
  periodHead,
  periodLabel,
  rangeOf,
  reportBys,
  reportFields,
  reportKinds,
  reportRanges,
  reportSteps,
  summaryValue,
  visibleLines,
  withRange,
} from '#/lib/report'
import { cn } from '#/lib/utils'
import type { Budget } from '#/lib/budget'
import type { Context } from '#/lib/register'
import type { Chart, ReportLine, ReportPeriod, ReportView } from '#/lib/report'

const CHART_HEIGHT = 136
/** The axis' labels, before the bars. */
const AXIS = 44

type Picking = 'range' | 'step' | 'by' | 'category' | 'account' | null

/**
 * 報表 on the phone (ADR-238): the desktop's reports, one number a line. The
 * chart draws the line tapped and stays in view; a bar tapped (or slid to)
 * makes every line say that period, tapped again the whole range.
 */
export function PhoneReports({
  budget,
  view,
  onView,
}: {
  budget: Budget
  view: ReportView
  onView: (change: Partial<ReportView>) => void
}) {
  const navigate = useNavigate()
  const r = useReport(budget, view)
  const [picking, setPicking] = useState<Picking>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  /** The period read, by its first day; null for the whole range. */
  const [from, setFrom] = useState<string | null>(null)
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())
  const set = (what: Picking) => (o: boolean) => setPicking(o ? what : null)

  const rows = visibleLines(r.lines, toggled)
  const line = rows.find((l) => l.id === chosen) ?? rows.at(0)
  const found = r.periods.findIndex((p) => p.from === from)
  const balance = r.shown.report === 'netWorth'
  // A balance is one day's: the last, until another is tapped.
  const at = found >= 0 ? found : balance ? r.periods.length - 1 : null
  const period = at === null ? null : (r.periods[at] ?? null)

  const range = rangeOf(view.q)
  const parts = filterParts(view.q)
  const fields = reportFields(view.report)
  const ctx: Context = {
    accounts: accountRefs(r.names.accounts),
    categories: categoryRefs(r.names.categories),
    minorUnits: budget.minorUnits,
  }
  const cells = (text: string) =>
    categoryCells(categoryChoices(ctx, 'out', text))
  const nameOf = <T extends string>(
    list: Array<{ value: T; label: string }>,
    value: T,
  ) => list.find((o) => o.value === value)?.label

  function fold(l: ReportLine) {
    const next = new Set(toggled)
    if (next.has(l.id)) next.delete(l.id)
    else next.add(l.id)
    setToggled(next)
  }

  function openTransactions() {
    if (!line) return
    const cell = cellQuery(
      line,
      found >= 0 ? period : balance ? period : null,
      r.shown,
      r.periods,
      r.ctx,
      r.names,
    )
    if (typeof cell === 'string') return say(cell)
    void navigate({
      to: '/b/$budgetId/accounts/$accountId',
      params: { budgetId: budget.id, accountId: cell.accountId },
      search: { q: cell.q },
    })
  }

  const control =
    'flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-sm active:bg-accent'

  return (
    <PhonePage
      title="報表"
      back={{ to: '/more' }}
      hint="點一行，圖就畫那一行；點圖上的長條，每一行都改看那一期，再點一次回到整段期間。「看交易」打開那個數字的明細。"
      header={
        <Chips
          className="px-4 pb-3"
          label="哪一種報表"
          value={view.report}
          onChange={(report) => onView({ report })}
          options={reportKinds}
        />
      }
    >
      <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 pt-3 pb-1">
        {[
          {
            what: 'range' as const,
            label:
              reportRanges.find((x) => x.value === range)?.label ??
              dateText(range),
          },
          {
            what: 'step' as const,
            label: `每${nameOf(reportSteps, view.step)}`,
          },
          ...(view.report === 'activity'
            ? [
                {
                  what: 'by' as const,
                  label: `依${nameOf(reportBys, view.by)}`,
                },
              ]
            : []),
        ].map((c) => (
          <button
            key={c.what}
            type="button"
            onClick={() => setPicking(c.what)}
            className={cn(control, 'border-rule')}
          >
            {c.label}
            <ChevronDownIcon className="-mr-1 size-4 text-muted-foreground" />
          </button>
        ))}
        {parts.text && !parts.error && (
          <FilterChip
            label={parts.text}
            onClick={() => onView({ q: withText(view.q, '') })}
          />
        )}
        {parts.chips
          .filter((c) => !c.word.startsWith('date:'))
          .map((c) => (
            <FilterChip
              key={c.word}
              label={c.label}
              onClick={() => onView({ q: dropWord(view.q, c.word) })}
            />
          ))}
        {fields.includes('cat') && (
          <button
            type="button"
            onClick={() => setPicking('category')}
            className={cn(control, 'border-rule text-muted-foreground')}
          >
            類別…
          </button>
        )}
        {fields.includes('acct') && (
          <button
            type="button"
            onClick={() => setPicking('account')}
            className={cn(control, 'border-rule text-muted-foreground')}
          >
            帳戶…
          </button>
        )}
      </div>

      {r.failed ? (
        <PageError error={r.failed} />
      ) : r.loading ? (
        <LoadingRows />
      ) : !line ? (
        <Empty>{r.unread ?? '這段期間沒有紀錄。'}</Empty>
      ) : (
        <div className={cn('transition-opacity', r.waiting && 'opacity-60')}>
          <div className="sticky top-0 z-10 border-b border-rule bg-background pt-2 pb-1">
            <div className="flex items-start gap-3 px-4 text-xs">
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-medium">{line.name}</p>
                <ChartReadout
                  chart={chartOf(line, r.lines)}
                  index={at}
                  period={period}
                  step={r.shown.step}
                  minorUnits={budget.minorUnits}
                />
              </div>
              {line.kind !== 'net' && (
                <button
                  type="button"
                  onClick={openTransactions}
                  className={cn(control, 'border-rule')}
                >
                  <ListIcon className="-ml-0.5 size-4 text-muted-foreground" />
                  看交易
                </button>
              )}
            </div>
            <TouchChart
              chart={chartOf(line, r.lines)}
              periods={r.periods}
              step={r.shown.step}
              minorUnits={budget.minorUnits}
              at={found >= 0 || balance ? at : null}
              onPick={(i, again) =>
                setFrom(
                  again && r.periods[i].from === from
                    ? null
                    : r.periods[i].from,
                )
              }
            />
          </div>
          <ul>
            {rows.map((l) => (
              <Line
                key={l.id}
                line={l}
                period={at}
                view={r.shown}
                open={l.hasChildren && isOpen(l, toggled)}
                chosen={l === line}
                minorUnits={budget.minorUnits}
                onChoose={() => setChosen(l.id)}
                onFold={() => fold(l)}
              />
            ))}
          </ul>
        </div>
      )}

      <PickerSheet
        open={picking === 'range'}
        onOpenChange={set('range')}
        title="哪段期間"
        selected={range || 'all'}
        options={() =>
          reportRanges.map((x) => ({ id: x.value || 'all', label: x.label }))
        }
        onPick={(id) =>
          onView({ q: withRange(view.q, id === 'all' ? '' : id) })
        }
      />
      <PickerSheet
        open={picking === 'step'}
        onOpenChange={set('step')}
        title="一根長條多久"
        selected={view.step}
        options={() =>
          reportSteps.map((s) => ({
            id: s.value,
            label: `一${stepName(s.label)}`,
          }))
        }
        onPick={(id) => {
          const step = reportSteps.find((s) => s.value === id)?.value
          if (step) onView({ step })
        }}
      />
      <PickerSheet
        open={picking === 'by'}
        onOpenChange={set('by')}
        title="一行是什麼"
        selected={view.by}
        options={() => reportBys.map((b) => ({ id: b.value, label: b.label }))}
        onPick={(id) => {
          const by = reportBys.find((b) => b.value === id)?.value
          if (by) onView({ by })
        }}
      />
      <CategorySheet
        open={picking === 'category'}
        onOpenChange={set('category')}
        title="只看哪個類別"
        options={cells('')}
        search={cells}
        onPick={(id) => {
          const c = ctx.categories.get(id)
          if (c) onView({ q: toggleWord(view.q, 'cat', c.path) })
        }}
      />
      <PickerSheet
        open={picking === 'account'}
        onOpenChange={set('account')}
        title="只看哪個帳戶"
        options={(query) =>
          r.names.accounts
            .filter((a) => !a.closed && !splittingKind(a.kind))
            .filter((a) => a.name.toLowerCase().includes(query.toLowerCase()))
            .map((a) => ({ id: a.name, label: a.name }))
        }
        onPick={(name) => onView({ q: toggleWord(view.q, 'acct', name) })}
      />
    </PhonePage>
  )
}

/** 個月, 季, 年: what one of a step is counted as. */
const stepName = (label: string) => (label === '月' ? '個月' : label)

function FilterChip({
  label,
  onClick,
}: {
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={`拿掉${label}`}
      onClick={onClick}
      className="flex h-9 max-w-56 shrink-0 items-center gap-1 rounded-full border border-kraft/60 bg-kraft/15 px-3 text-sm active:bg-accent"
    >
      <span className="truncate">{label}</span>
      <XIcon className="-mr-1 size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}

/** The chart as wide as the screen; tapped or slid along to read a period. */
function TouchChart({
  chart,
  periods,
  step,
  minorUnits,
  at,
  onPick,
}: {
  chart: Chart
  periods: Array<ReportPeriod>
  step: ReportView['step']
  minorUnits: number
  at: number | null
  /** `again`: a tap, which on the period read goes back to the whole range. */
  onPick: (period: number, again: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const slid = useRef(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const each = Math.max(0, width - AXIS) / periods.length
  const slots = periods.map((_, i) => ({ left: AXIS + i * each, width: each }))
  const periodAt = (e: React.PointerEvent<HTMLElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left - AXIS
    return Math.max(0, Math.min(periods.length - 1, Math.floor(x / each)))
  }
  // The first and the last period, and the one read, named under the bars.
  const last = periods.length - 1

  return (
    <div className="px-4 pt-1">
      <div
        ref={ref}
        role="img"
        aria-label={`${periods.length} 期的長條圖，數字在下面每一行`}
        className="relative touch-pan-y select-none"
        onPointerDown={(e) => {
          slid.current = false
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const i = periodAt(e)
          if (i === at) return
          slid.current = true
          onPick(i, false)
        }}
        onPointerUp={(e) => {
          if (!slid.current) onPick(periodAt(e), true)
        }}
      >
        {at !== null && width > 0 && (
          <div
            aria-hidden
            className="absolute inset-y-0 rounded-sm bg-accent"
            style={slots[at]}
          />
        )}
        <ChartAxis
          chart={chart}
          height={CHART_HEIGHT}
          minorUnits={minorUnits}
          className="left-0"
        />
        <div className="relative" style={{ height: CHART_HEIGHT }}>
          {width > 0 && (
            <ReportChart
              chart={chart}
              slots={slots}
              width={width}
              height={CHART_HEIGHT}
              minorUnits={minorUnits}
              axis={AXIS}
            />
          )}
        </div>
      </div>
      <div
        className="amount flex justify-between text-xs text-muted-foreground"
        style={{ paddingLeft: AXIS }}
      >
        <span>{periodHead(step, periods[0])}</span>
        {last > 0 && <span>{periodHead(step, periods[last])}</span>}
      </div>
      {at !== null && (
        <span className="sr-only" role="status">
          {periodLabel(step, periods[at])}
        </span>
      )}
    </div>
  )
}

/** A line: its name and one number, of the period read or the whole range. */
function Line({
  line: l,
  period,
  view,
  open,
  chosen,
  minorUnits,
  onChoose,
  onFold,
}: {
  line: ReportLine
  period: number | null
  view: ReportView
  open: boolean
  chosen: boolean
  minorUnits: number
  onChoose: () => void
  onFold: () => void
}) {
  const money = (n: number) => formatAmount(n, minorUnits)
  const value = period === null ? l.total : l.amounts[period]
  const of = (list: Array<number>) =>
    period === null ? list.reduce((a, b) => a + b, 0) : list[period]
  const share = summaryValue(l, 'share')
  const detail =
    view.report === 'budget'
      ? l.budget
        ? `分配 ${money(of(l.budget.allocated))}，花費 ${money(of(l.budget.spent))}`
        : '和上一層共用預算'
      : view.report === 'netWorth'
        ? l.total === 0
          ? '整段期間沒變'
          : `整段期間${l.total < 0 ? '少' : '多'} ${money(Math.abs(l.total))}`
        : period === null && l.average !== null
          ? [
              `平均每期 ${money(l.average)}`,
              ...(share !== null && l.kind === 'line'
                ? [`占 ${percent(share)}`]
                : []),
            ].join('，')
          : null
  const signed = l.kind === 'net' || l.budget !== null
  const shown = l.shares ? -value || 0 : value

  return (
    <li
      className={cn(
        'flex border-b border-rule',
        l.kind === 'section' && 'bg-muted/40',
        chosen && 'bg-accent',
      )}
      style={{ paddingLeft: 4 + l.depth * 14 }}
    >
      {l.hasChildren ? (
        <button
          type="button"
          aria-label={open ? `收合${l.name}` : `展開${l.name}`}
          aria-expanded={open}
          onClick={onFold}
          className="flex w-10 shrink-0 items-center justify-center text-muted-foreground active:bg-accent"
        >
          {open ? (
            <ChevronDownIcon className="size-4" />
          ) : (
            <ChevronRightIcon className="size-4" />
          )}
        </button>
      ) : (
        <span className="w-10 shrink-0" />
      )}
      <button
        type="button"
        aria-pressed={chosen}
        onClick={onChoose}
        className="flex min-h-13 min-w-0 flex-1 items-center gap-3 py-2 pr-4 text-left"
      >
        <span className="min-w-0 flex-1">
          <span
            className={cn('block truncate', l.kind !== 'line' && 'font-medium')}
          >
            {l.name}
          </span>
          {detail && (
            <span className="block truncate text-xs text-muted-foreground">
              {detail}
            </span>
          )}
        </span>
        <span
          className={cn(
            'amount shrink-0',
            (shown === 0 || l.shares) && 'text-muted-foreground',
            signed && shown < 0 && 'amount-negative',
          )}
        >
          {money(shown)}
        </span>
      </button>
    </li>
  )
}
