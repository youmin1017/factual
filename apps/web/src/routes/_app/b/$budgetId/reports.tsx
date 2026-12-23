import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { PageLoading } from '#/components/loading'
import { Figure, PageHead } from '#/components/page-title'
import { PhoneReports } from '#/components/phone/phone-reports'
import { FilterBar } from '#/components/register/filter-bar'
import { ReportGrid } from '#/components/reports/report-grid'
import { useReport } from '#/components/reports/use-report'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import { formatAmount } from '#/lib/money'
import { dateText } from '#/lib/phone-filter'
import { useKeymap } from '#/lib/preferences'
import {
  cellQuery,
  queryFor,
  rangeOf,
  readQuery,
  readSearch,
  reportBys,
  reportFields,
  reportFigures,
  reportKinds,
  reportRanges,
  reportSteps,
  searchOf,
  viewOf,
  withRange,
} from '#/lib/report'
import { cn } from '#/lib/utils'
import type { ReportView } from '#/lib/report'

export const Route = createFileRoute('/_app/b/$budgetId/reports')({
  staticData: { crumb: '報表', wide: true, phone: true },
  validateSearch: readSearch,
  component: ReportsPage,
})

// The reports (ADR-238): 收支, 淨值 and 預算與實際 over the register's
// queries. What is shown is all in the address (`viewOf`), so a report is
// kept as a bookmark; the server sums it and `src/lib/report.ts` reads it.
function ReportsPage() {
  const { budget } = Route.useRouteContext()
  const view = viewOf(Route.useSearch())
  const navigate = useNavigate()

  function onView(change: Partial<ReportView>) {
    const next = { ...view, ...change }
    // What another report cannot be filtered by is left behind.
    if (next.report !== view.report && change.q === undefined)
      next.q = queryFor(next.report, view.q)
    void navigate({
      to: '/b/$budgetId/reports',
      params: { budgetId: budget.id },
      search: searchOf(next),
    })
  }

  if (useIsMobile())
    return <PhoneReports budget={budget} view={view} onView={onView} />
  return <DesktopReports view={view} onView={onView} />
}

function DesktopReports({
  view,
  onView,
}: {
  view: ReportView
  onView: (change: Partial<ReportView>) => void
}) {
  const { budget } = Route.useRouteContext()
  const navigate = useNavigate()
  const keymap = useKeymap()
  const filterInput = useRef<HTMLInputElement>(null)
  const r = useReport(budget, view)

  if (r.failed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(r.failed)}
      </p>
    )
  }
  if (r.loading) return <PageLoading />

  /** Applies a query; null takes every word off but the range. */
  function onFilter(q: string | null): string | null {
    const next = q ?? (rangeOf(view.q) ? `date:${rangeOf(view.q)}` : '')
    const query = readQuery({ report: view.report, q: next })
    if ('error' in query) return query.error
    onView({ q: next })
    return null
  }

  const focusGrid = () =>
    document
      .querySelector<HTMLElement>('[data-pane="reports"]')
      ?.focus({ preventScroll: true })
  const range = rangeOf(view.q)
  const custom = !reportRanges.some((x) => x.value === range)
  const filtered = view.q !== '' && view.q !== `date:${range}`

  return (
    <div className="flex h-full flex-col gap-3">
      <PageHead
        title="報表"
        hint="上面的圖畫游標所在的那一行，每一根長條對著下面的那一期。在數字上 gx（或連點兩下）看它的交易。篩選和帳戶明細一樣，date: 是報表的期間；報表都寫在網址裡，常看的可以加到書籤。"
        figures={reportFigures(r.lines, r.shown.report).map((f) => (
          <Figure key={f.label} label={f.label} title={f.title}>
            <span
              className={cn(
                'amount',
                // 赤字: what is left, not what was spent.
                f.value < 0 && 'amount-negative',
              )}
            >
              {formatAmount(f.value, budget.minorUnits)}
            </span>
          </Figure>
        ))}
      >
        <FilterBar
          key={`${view.report}\n${view.q}`}
          text={view.q}
          error={r.unread}
          summary={null}
          minorUnits={budget.minorUnits}
          label="篩選報表"
          placeholder="篩選：date:thisyear cat:飲食（/）"
          sources={{
            fields: reportFields(view.report),
            categories: r.names.categories
              .filter((c) => !c.archived)
              .map((c) => r.ctx.categories.get(c.id)?.path ?? c.name),
            labels: [...new Set(r.names.categories.flatMap((c) => c.labels))],
            accounts: r.names.accounts
              .filter((a) => !a.closed)
              .map((a) => a.name),
            payees: [...r.names.payees.values()],
          }}
          onApply={onFilter}
          onLeave={focusGrid}
          inputRef={filterInput}
        />
      </PageHead>

      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
        <Choices
          label="哪一種報表"
          value={view.report}
          options={reportKinds}
          onChange={(report) => onView({ report })}
          onDone={focusGrid}
        />
        {view.report === 'activity' && (
          <Choices
            label="一行是什麼"
            value={view.by}
            options={reportBys}
            onChange={(by) => onView({ by })}
            onDone={focusGrid}
          />
        )}
        <span className="ml-auto flex items-center gap-2">
          <Choices
            label="一欄多久"
            value={view.step}
            options={reportSteps}
            onChange={(step) => onView({ step })}
            onDone={focusGrid}
          />
          <Select
            value={range || 'all'}
            onValueChange={(v) =>
              onView({ q: withRange(view.q, v === 'all' ? '' : v) })
            }
          >
            <SelectTrigger size="sm" aria-label="期間" className="min-w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              align="end"
              onCloseAutoFocus={(e) => {
                e.preventDefault()
                focusGrid()
              }}
            >
              {reportRanges.map((x) => (
                <SelectItem key={x.value} value={x.value || 'all'}>
                  {x.label}
                </SelectItem>
              ))}
              {custom && (
                <SelectItem value={range}>{dateText(range)}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </span>
      </div>

      <ReportGrid
        key={budget.id}
        budgetId={budget.id}
        view={r.shown}
        asked={view.report}
        lines={r.lines}
        periods={r.periods}
        minorUnits={budget.minorUnits}
        keymap={keymap}
        waiting={r.waiting}
        empty={
          r.unread ??
          (filtered
            ? '沒有符合篩選的紀錄。'
            : range
              ? '這段期間沒有紀錄。'
              : '還沒有紀錄。在帳戶明細記幾筆交易，這裡就會有報表。')
        }
        filterInput={filterInput}
        onView={onView}
        onFilter={onFilter}
        onOpenTransactions={(line, period) => {
          const cell = cellQuery(
            line,
            period,
            r.shown,
            r.periods,
            r.ctx,
            r.names,
          )
          if (typeof cell === 'string') return cell
          void navigate({
            to: '/b/$budgetId/accounts/$accountId',
            params: { budgetId: budget.id, accountId: cell.accountId },
            search: { q: cell.q },
          })
          return null
        }}
        onQuit={() =>
          void navigate({ to: '/b/$budgetId', params: { budgetId: budget.id } })
        }
      />
    </div>
  )
}

/** A few choices side by side, one of them in force, as the budget page's. */
function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  onDone,
}: {
  label: string
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
  /** The keys go back to the grid. */
  onDone: () => void
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-center rounded-md border border-rule text-sm"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => {
            if (o.value !== value) onChange(o.value)
            onDone()
          }}
          className={cn(
            'h-7.5 px-3 text-muted-foreground outline-none first:rounded-l-md last:rounded-r-md hover:text-foreground focus-visible:bg-kraft/20',
            value === o.value && 'bg-accent text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
