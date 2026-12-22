import {
  keepPreviousData,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Amount } from '#/components/amount'
import {
  BudgetSide,
  BudgetTop,
  PoolShort,
} from '#/components/budget/budget-facts'
import { BudgetGrid } from '#/components/budget/budget-grid'
import { useBudgetEdits } from '#/components/budget/category-api'
import { PageLoading } from '#/components/loading'
import { Figure, PageHead } from '#/components/page-title'
import { PhoneBudget } from '#/components/phone/phone-budget'
import { Button } from '#/components/ui/button'
import { Label } from '#/components/ui/label'
import { Switch } from '#/components/ui/switch'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountsQuery,
  budgetMonthQuery,
  categoriesQuery,
  goalsQuery,
  schedulesQuery,
  summaryQuery,
  upcomingQuery,
} from '#/lib/budget'
import { overlay } from '#/lib/budget-buffer'
import {
  budgetLines,
  envelopeStateCounts,
  isMonth,
  monthLabel,
  monthOf,
  monthTotals,
  pageMonths,
  shiftMonth,
  targetTotal,
} from '#/lib/budget-month'
import { useKeymap } from '#/lib/preferences'
import { describeRRule } from '#/lib/schedule-rule'
import { comingTotals } from '#/lib/schedules'
import { cn } from '#/lib/utils'
import type { Facts } from '#/components/budget/budget-facts'
import type { Category } from '#/lib/budget'

interface BudgetSearch {
  month?: string
}

// The budget page (M6): what each envelope got in a month, what was spent,
// and what is left, with the pool everything comes from (ADR-025, ADR-026);
// the categories are edited here too (ADR-079), and one to three months
// can be shown side by side (ADR-081).
export const Route = createFileRoute('/_app/b/$budgetId/')({
  staticData: { crumb: '預算', wide: true, phone: true },
  validateSearch: (search: Record<string, unknown>): BudgetSearch => ({
    month: isMonth(search.month) ? search.month : undefined,
  }),
  component: BudgetPage,
})

const COUNT_KEY = 'factual:budget-months'
const NO_CATEGORIES: Array<Category> = []

/** How many months this viewer chose to see (kept in this browser only). */
function storedCount(): number {
  try {
    const n = Number(localStorage.getItem(COUNT_KEY))
    return n >= 1 && n <= 3 ? n : 1
  } catch {
    return 1
  }
}

/** The page's width in rem, which says how many months and what else fit. */
function useRoom(ref: React.RefObject<HTMLElement | null>): number {
  const [room, setRoom] = useState(70)
  useEffect(() => {
    const parent = ref.current
    if (!parent) return
    const rem =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const observer = new ResizeObserver(([entry]) =>
      setRoom(entry.contentRect.width / rem),
    )
    observer.observe(parent)
    return () => observer.disconnect()
  }, [ref])
  return room
}

/** Below 768px the budget is a page of its own (ADR-156, ADR-234). */
function BudgetPage() {
  const { budget } = Route.useRouteContext()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const thisMonth = monthOf(new Date())
  if (!useIsMobile()) return <DesktopBudget />
  return (
    <PhoneBudget
      budget={budget}
      month={search.month ?? thisMonth}
      thisMonth={thisMonth}
      onMonth={(next) =>
        void navigate({
          search: next === thisMonth ? {} : { month: next },
          replace: true,
        })
      }
    />
  )
}

function DesktopBudget() {
  const { budget } = Route.useRouteContext()
  const search = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  const queryClient = useQueryClient()
  const thisMonth = monthOf(new Date())
  const first = search.month ?? thisMonth
  const rootRef = useRef<HTMLDivElement>(null)
  const [chosen, setChosen] = useState(storedCount)
  const room = useRoom(rootRef)
  // Each month needs about 13.5rem for its three columns, beside the names.
  const fit = Math.max(1, Math.min(3, Math.floor((room - 15) / 13.5)))
  const count = Math.min(chosen, fit)
  // What the budget comes to goes beside the lines when they stay readable.
  const beside = room >= 37 + 21 * count
  const shownMonths = Array.from({ length: count }, (_, i) =>
    shiftMonth(first, i),
  )

  const categories = useQuery(categoriesQuery(budget.id))
  const accounts = useQuery(accountsQuery(budget.id))
  const summary = useQuery(summaryQuery(budget.id))
  // Names for the schedules in a target's parts, and what is coming up.
  const schedules = useQuery(schedulesQuery(budget.id))
  // Names and priority of goals, for :fill and the targets' parts (ADR-093).
  const goals = useQuery(goalsQuery(budget.id))
  const upcoming = useQuery(upcomingQuery(budget.id))
  const monthData = useQueries({
    queries: shownMonths.map((m) => ({
      ...budgetMonthQuery(budget.id, m),
      // The months on screen stay while the next ones load.
      placeholderData: keepPreviousData,
    })),
  })
  const keymap = useKeymap()
  // Every change waits in the page's buffer until :w (ADR-109).
  const edits = useBudgetEdits(budget.id, categories.data ?? NO_CATEGORIES)
  const [showArchived, setShowArchived] = useState(false)

  function choose(n: number) {
    setChosen(n)
    try {
      localStorage.setItem(COUNT_KEY, String(n))
    } catch {
      // Not kept; the page still shows what was chosen.
    }
  }

  const failed = [categories, accounts, summary, ...monthData].find(
    (q) => q.isError,
  )
  if (failed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(failed.error)}
      </p>
    )
  }
  const loaded = monthData.flatMap((q) => (q.data ? [q.data] : []))
  if (
    !categories.data ||
    !accounts.data ||
    !summary.data ||
    loaded.length < count
  ) {
    return (
      <div ref={rootRef} className="h-full">
        <PageLoading />
      </div>
    )
  }

  const savedCategories = categories.data
  const shownData = loaded.map((m) => overlay(m, edits.buffer, savedCategories))
  const months = pageMonths(edits.categories, shownData, { showArchived })
  edits.holdsMoney.current = (id) =>
    shownData.some(
      (m) =>
        m.envelopes.some(
          (e) =>
            e.categoryId === id &&
            (e.allocated !== 0 || e.activity !== 0 || e.carried !== 0),
        ) || m.incomes.some((x) => x.categoryId === id && x.received !== 0),
    )
  const shown = loaded[0].month
  const last = loaded[loaded.length - 1].month
  const totals = monthTotals(months[0].lines)
  const anyArchived = edits.categories.some((c) => c.archived)
  const s = summary.data
  // Card spending already left its envelope; the money waits in the bank
  // for the payment (ADR-028).
  const cards = accounts.data.filter(
    (a) => a.kind === 'credit_card' && !a.closed && a.balance < 0,
  )
  const mu = budget.minorUnits
  const pool = shownData[0].pool
  const accountName = new Map(accounts.data.map((a) => [a.id, a.name]))
  const scheduleNames = new Map(
    (schedules.data ?? []).map((sc) => {
      const who =
        sc.payee ||
        (sc.transferAccountId
          ? `轉到${accountName.get(sc.transferAccountId) ?? ''}`
          : sc.note || '排程')
      const rule = describeRRule(sc.rule, sc.holidayShift) ?? sc.source
      return [sc.id, `${who}（${rule}）`]
    }),
  )
  // A loan's payments are not on the schedules page; they are named after
  // the loan (ADR-097).
  for (const t of loaded.flatMap((m) => m.targets)) {
    for (const sc of t.schedules) {
      if (sc.loanAccountId)
        scheduleNames.set(
          sc.scheduleId,
          `${accountName.get(sc.loanAccountId) ?? '貸款'}還款`,
        )
    }
  }
  const goalInfo = new Map(
    (goals.data?.goals ?? []).map((g, order) => [
      g.id,
      { name: g.name, order },
    ]),
  )
  const facts: Facts = {
    budgetId: budget.id,
    minorUnits: mu,
    month: shown === thisMonth ? '本月' : monthLabel(shown),
    pool,
    totals:
      count > 1
        ? null
        : {
            income: loaded[0].income,
            allocated: totals.allocated,
            activity: totals.activity,
            target: targetTotal(months[0].lines),
          },
    counts: envelopeStateCounts(months[0].lines),
    summary: s,
    cards,
    coming: comingTotals(upcoming.data ?? []),
  }

  function goTo(next: string) {
    void navigate({ search: { month: next === thisMonth ? undefined : next } })
  }

  async function lastMonth(m: string) {
    const before = await queryClient.fetchQuery(
      budgetMonthQuery(budget.id, shiftMonth(m, -1)),
    )
    const shownBefore = overlay(
      before,
      edits.buffer,
      categories.data ?? NO_CATEGORIES,
    )
    return budgetLines(edits.categories, shownBefore.envelopes)
  }

  return (
    <div ref={rootRef} className="flex h-full w-full flex-col gap-4">
      <PageHead
        title={
          <span
            // As wide for every month, so the arrows stay under the pointer.
            className="inline-block min-w-40 tabular-nums"
          >
            {monthLabel(shown)}
            {count > 1 && (
              <span className="text-muted-foreground">
                {' – '}
                {monthLabel(last)}
              </span>
            )}
          </span>
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="上個月"
              title="上個月（gT）"
              onClick={() => goTo(shiftMonth(shown, -1))}
            >
              <ChevronLeft />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="下個月"
              title="下個月（gt）"
              onClick={() => goTo(shiftMonth(shown, 1))}
            >
              <ChevronRight />
            </Button>
            {shown !== thisMonth && (
              <Button variant="link" size="sm" onClick={() => goTo(thisMonth)}>
                回到本月
              </Button>
            )}
            <div
              role="group"
              aria-label="一次顯示幾個月"
              className="ml-2 flex items-center rounded-md border border-rule text-xs"
            >
              {[1, 2, 3].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={count === n}
                  disabled={n > fit}
                  title={n > fit ? '視窗太窄，放不下' : `一次顯示 ${n} 個月`}
                  onClick={() => choose(n)}
                  className={cn(
                    'h-7 px-2.5 text-muted-foreground outline-none first:rounded-l-md last:rounded-r-md hover:text-foreground focus-visible:bg-kraft/20 disabled:opacity-40',
                    count === n && 'bg-accent text-foreground',
                  )}
                >
                  {n} 個月
                </button>
              ))}
            </div>
            {anyArchived && (
              <div className="ml-4 flex items-center gap-2">
                <Switch
                  id="show-archived"
                  checked={showArchived}
                  onCheckedChange={setShowArchived}
                />
                <Label
                  htmlFor="show-archived"
                  className="font-normal text-muted-foreground"
                >
                  顯示已封存
                </Label>
              </div>
            )}
          </>
        }
        figures={
          !beside && (
            <Figure label="資金池（還沒分配）">
              <Amount value={pool} minorUnits={mu} />
            </Figure>
          )
        }
      />
      {!beside && pool < 0 && <PoolShort />}
      {!beside && <BudgetTop facts={facts} />}

      <div className="flex min-h-0 flex-1 gap-8">
        <div
          // As wide as the months need, so a name and its amounts stay close.
          style={{ maxWidth: `${20 + 28 * count}rem` }}
          className="flex min-w-0 flex-1 flex-col"
        >
          <BudgetGrid
            months={months}
            categories={edits.categories}
            minorUnits={mu}
            keymap={keymap}
            canManage={budget.role === 'owner'}
            onToggleArchived={() => setShowArchived((on) => !on)}
            onMonth={(delta) => goTo(shiftMonth(shown, delta))}
            onMonthCount={(n) => {
              choose(n)
              return n > fit ? `視窗太窄，現在只放得下 ${fit} 個月` : null
            }}
            allocate={edits.allocate}
            lastMonth={lastMonth}
            categoryApi={edits.categoryApi}
            scheduleNames={scheduleNames}
            goals={goalInfo}
            pool={pool}
            setBase={edits.setBase}
            dirty={edits.dirty}
            statuses={edits.statuses}
            restored={edits.restored}
            onSave={edits.save}
            onDiscard={edits.discard}
            edited={edits.buffer}
            onOpenActivity={(q) =>
              void navigate({
                to: '/b/$budgetId/accounts/$accountId',
                params: { budgetId: budget.id, accountId: 'on-budget' },
                search: { q },
              })
            }
          />
        </div>
        {beside && <BudgetSide facts={facts} />}
      </div>
    </div>
  )
}
