import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PencilLineIcon,
  PlusIcon,
  WandSparklesIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { InboxNotice } from '#/components/budget/inbox-notice'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  BarButton,
  Chips,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
} from '#/components/phone/page'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { EntrySheet } from '#/components/phone/quick-entry'
import { OFFLINE, plainDay, problemText } from '#/components/phone/saving'
import { AmountSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountRefs,
  accountsQuery,
  budgetMonthQuery,
  categoriesQuery,
  goalsQuery,
  summaryQuery,
} from '#/lib/budget'
import {
  available,
  envelopeState,
  envelopeStateCounts,
  fillPlan,
  monthTotals,
  pageLines,
  shiftMonth,
} from '#/lib/budget-month'
import { amountInputValue, formatAmount } from '#/lib/money'
import {
  coverAllocation,
  itemsShown,
  moveAllocations,
  phoneBudgetItems,
} from '#/lib/phone-budget'
import { activityQuery, matcher, parseQuery } from '#/lib/query'
import { padValue } from '#/lib/quick-entry'
import { categoryRefs, isoDate, rank } from '#/lib/register'
import { registerQuery } from '#/lib/register-view'
import { cn } from '#/lib/utils'
import type { Budget, Category } from '#/lib/budget'
import type { BudgetLine } from '#/lib/budget-month'
import type { BudgetShown, PhoneBudgetItem } from '#/lib/phone-budget'

/** Several allocations of the month, as the batch takes them. */
type Allocations = Array<{ categoryId: string; amount: number }>

/**
 * The budget on the phone (ADR-156, ADR-181, ADR-234): the pool, then each
 * budget with what it has left, the rule under it filled as far as it was
 * spent. A tap opens the budget: what it spent on, and changing its
 * allocation, moving money or recording in it. Each change is saved at once
 * through the budget's batch endpoint (ADR-109).
 */
export function PhoneBudget({
  budget,
  month,
  thisMonth,
  onMonth,
}: {
  budget: Budget
  month: string
  thisMonth: string
  onMonth: (month: string) => void
}) {
  const queryClient = useQueryClient()
  const categories = useQuery(categoriesQuery(budget.id))
  const data = useQuery(budgetMonthQuery(budget.id, month))
  const goals = useQuery(goalsQuery(budget.id))
  const [chosen, setChosen] = useState<string | null>(null)
  const [shown, setShown] = useState<BudgetShown>('all')
  const [filling, setFilling] = useState(false)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const failed = [categories, data].find((q) => q.isError)

  /** Saves allocations of this month; an error message, or null. */
  async function allocate(
    set: Allocations,
    done: string,
  ): Promise<string | null> {
    setBusy(true)
    try {
      const { error, response } = await api.POST(
        '/budgets/{budgetId}/budget/batch',
        {
          params: { path: { budgetId: budget.id } },
          body: {
            categories: [],
            deleteCategories: [],
            allocations: set.map((a) => ({ ...a, month })),
            bases: [],
          },
        },
      )
      if (response.status === 422 && error && 'errors' in error)
        return problemText(error.errors.at(0))
      if (error) return apiErrorMessage(error)
      // Later months carry this one's balances.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['budget-month', budget.id],
        }),
        queryClient.invalidateQueries({
          queryKey: summaryQuery(budget.id).queryKey,
        }),
        queryClient.invalidateQueries({
          queryKey: ['get', '/budgets/{budgetId}/goals'],
        }),
      ])
      say(done)
      return null
    } catch {
      return OFFLINE
    } finally {
      setBusy(false)
    }
  }

  const [year, m] = month.split('-')
  const title = (
    <button
      type="button"
      onClick={() => setPicking(true)}
      className="-ml-2 flex h-11 items-center gap-1.5 rounded-md px-2 tabular-nums active:bg-accent"
    >
      {year !== thisMonth.slice(0, 4) && `${year} 年 `}
      {Number(m)} 月
      <ChevronDownIcon className="size-4 text-muted-foreground" />
    </button>
  )
  const actions = (
    <>
      {month !== thisMonth && (
        <button
          type="button"
          onClick={() => onMonth(thisMonth)}
          className="h-11 px-2 text-sm text-kraft-ink"
        >
          本月
        </button>
      )}
      <BarButton label="上個月" onClick={() => onMonth(shiftMonth(month, -1))}>
        <ChevronLeftIcon />
      </BarButton>
      <BarButton label="下個月" onClick={() => onMonth(shiftMonth(month, 1))}>
        <ChevronRightIcon />
      </BarButton>
    </>
  )

  if (failed || !categories.data || !data.data)
    return (
      <PhonePage title={title} actions={actions}>
        {failed ? <PageError error={failed.error} /> : <LoadingRows />}
      </PhonePage>
    )

  const month_ = data.data
  const lines = pageLines(categories.data, month_)
  const items = phoneBudgetItems(lines)
  const totals = monthTotals(lines.filter((l) => l.section === 'expense'))
  const counts = envelopeStateCounts(lines)
  const goalOrder = new Map(
    (goals.data?.goals ?? []).map((g, order) => [g.id, order]),
  )
  const goalName = new Map((goals.data?.goals ?? []).map((g) => [g.id, g.name]))
  const plan = fillPlan(lines, { pool: month_.pool, goalOrder })
  const asked = plan.set.reduce((s, x) => s + x.amount - x.line.allocated, 0)
  // A filter with nothing left to show falls back to everything.
  const filter = shown !== 'all' && counts[shown] === 0 ? 'all' : shown
  const line = lines.find((l) => l.id === chosen && l.kind === 'envelope')

  return (
    <PhonePage
      title={title}
      actions={actions}
      hint="每個預算右邊是還能花的錢，下面的線畫到花掉的比例。點一個預算可以看花在哪、調整分配、從別的預算移錢過來。類別在電腦上的預算頁新增和修改。"
      header={
        <div className="flex items-end justify-between gap-3 px-4 pb-3">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">
              資金池（還沒分配）
            </div>
            <Amount
              value={month_.pool}
              minorUnits={mu}
              className="text-3xl leading-tight"
            />
          </div>
          <dl className="shrink-0 text-right text-xs leading-relaxed">
            <Fact label="收入" value={money(month_.income)} />
            <Fact label="分配" value={money(totals.allocated)} />
            <Fact label="花費" value={money(-totals.activity)} />
          </dl>
        </div>
      }
    >
      <div className="space-y-3 px-4 pt-3 empty:hidden">
        {plan.set.length + plan.short.length > 0 && (
          <button
            type="button"
            onClick={() => setFilling(true)}
            className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-kraft/50 bg-kraft/10 px-3 text-left active:bg-kraft/20"
          >
            <WandSparklesIcon className="size-5 shrink-0 text-kraft-ink" />
            <span className="min-w-0 flex-1 text-sm">
              {plan.set.length > 0
                ? `${plan.set.length} 個預算還沒照目標分配`
                : '資金池不夠補目標'}
            </span>
            {plan.set.length > 0 && (
              <span className="amount text-sm">{money(asked)}</span>
            )}
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
        )}
        <InboxNotice budgetId={budget.id} className="min-h-11 rounded-lg" />
        {counts.overspent + counts.short > 0 && (
          <Chips
            label="顯示哪些預算"
            value={filter}
            onChange={setShown}
            className="pb-1.5"
            options={[
              { value: 'all', label: '全部' },
              ...(counts.overspent > 0
                ? [
                    {
                      value: 'overspent' as const,
                      label: `超支 ${counts.overspent}`,
                    },
                  ]
                : []),
              ...(counts.short > 0
                ? [{ value: 'short' as const, label: `不足 ${counts.short}` }]
                : []),
            ]}
          />
        )}
      </div>

      <ul>
        {itemsShown(items, filter).map((item) => (
          <li key={item.line.id}>
            {item.kind === 'group' ? (
              <ListHeading
                end={
                  <Amount
                    value={item.left}
                    minorUnits={mu}
                    className="font-normal"
                  />
                }
              >
                {item.line.name}
              </ListHeading>
            ) : (
              <EnvelopeRow
                item={item}
                minorUnits={mu}
                onOpen={() => setChosen(item.line.id)}
              />
            )}
          </li>
        ))}
      </ul>
      {items.length === 0 && (
        <Empty>還沒有預算類別。先在電腦上的預算頁建立類別。</Empty>
      )}

      <MonthSheet
        open={picking}
        onOpenChange={setPicking}
        month={month}
        thisMonth={thisMonth}
        onPick={onMonth}
      />
      <EnvelopeSheet
        budget={budget}
        month={month}
        line={line ?? null}
        lines={lines}
        categories={categories.data}
        pool={month_.pool}
        busy={busy}
        onClose={() => setChosen(null)}
        allocate={allocate}
      />
      <BottomSheet
        open={filling}
        onOpenChange={setFilling}
        title="照目標分配"
        description="先補每個預算的基本額和排程，再依優先順序補儲蓄目標，資金池用完就停。"
        footer={
          <Button
            className="h-12 w-full text-base"
            disabled={busy || plan.set.length === 0}
            onClick={async () => {
              const problem = await allocate(
                plan.set.map((x) => ({
                  categoryId: x.line.id,
                  amount: x.amount,
                })),
                `照目標分配了 ${plan.set.length} 個預算`,
              )
              if (problem) say(problem, 'error')
              else setFilling(false)
            }}
          >
            {busy ? '儲存中…' : `分配 ${money(asked)}`}
          </Button>
        }
      >
        <ul className="border-t border-rule">
          {plan.set.map((x) => (
            <li
              key={x.line.id}
              className="flex min-h-12 items-center justify-between gap-3 border-b border-rule px-4 text-sm"
            >
              <span className="min-w-0 truncate">{x.line.path}</span>
              <span className="amount shrink-0">
                <span className="text-muted-foreground">
                  {money(x.line.allocated)} →{' '}
                </span>
                {money(x.amount)}
              </span>
            </li>
          ))}
          {plan.short.length > 0 && (
            <li className="px-4 py-3 text-sm leading-relaxed text-destructive">
              資金池不夠，還差：
              {plan.short
                .map(
                  (x) =>
                    `${x.goalId ? (goalName.get(x.goalId) ?? '儲蓄目標') : x.line.path} ${money(x.missing)}`,
                )
                .join('、')}
            </li>
          )}
        </ul>
      </BottomSheet>
    </PhonePage>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-end gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="amount min-w-14">{value}</dd>
    </div>
  )
}

/**
 * One budget: its name and what it has left; the rule under it, as in a
 * ledger, filled as far as it was spent.
 */
function EnvelopeRow({
  item,
  minorUnits,
  onOpen,
}: {
  item: PhoneBudgetItem
  minorUnits: number
  onOpen: () => void
}) {
  const { line } = item
  const money = (n: number) => formatAmount(n, minorUnits)
  const state = envelopeState(line)
  const had = line.carried + line.allocated
  return (
    <button
      type="button"
      onClick={onOpen}
      className="relative block min-h-14 w-full px-4 py-2 text-left active:bg-accent"
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate">
          {line.name}
          {line.archived && (
            <span className="ml-1.5 text-xs text-muted-foreground">已封存</span>
          )}
        </span>
        <Amount
          value={item.left}
          minorUnits={minorUnits}
          className={cn(
            'shrink-0 text-lg leading-tight',
            state === 'empty' && 'text-muted-foreground/60',
          )}
        />
      </span>
      <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {line.activity !== 0 || had !== 0
            ? `花了 ${money(-line.activity)}，共 ${money(had)}`
            : '還沒分配'}
        </span>
        {state === 'overspent' ? (
          <span className="shrink-0 text-destructive">超支</span>
        ) : (
          state === 'short' &&
          line.target &&
          line.target.total > line.allocated && (
            <span className="shrink-0 text-kraft-ink">
              目標還差 {money(line.target.total - line.allocated)}
            </span>
          )
        )}
      </span>
      <span
        aria-hidden
        className="absolute inset-x-4 bottom-0 h-0.5 overflow-hidden rounded-full bg-rule"
      >
        <span
          className={cn(
            'block h-full',
            item.overspent ? 'bg-destructive' : 'bg-kraft',
          )}
          style={{ width: `${Math.round(item.spent * 100)}%` }}
        />
      </span>
    </button>
  )
}

/** Any month, a year at a time. */
function MonthSheet({
  open,
  onOpenChange,
  month,
  thisMonth,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  month: string
  thisMonth: string
  onPick: (month: string) => void
}) {
  const [year, setYear] = useState(Number(month.slice(0, 4)))
  const [was, setWas] = useState(open)
  if (was !== open) {
    setWas(open)
    if (open) setYear(Number(month.slice(0, 4)))
  }
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={`${year} 年`}
      action={
        <>
          <BarButton label="前一年" onClick={() => setYear((y) => y - 1)}>
            <ChevronLeftIcon />
          </BarButton>
          <BarButton label="後一年" onClick={() => setYear((y) => y + 1)}>
            <ChevronRightIcon />
          </BarButton>
        </>
      }
    >
      <div className="grid grid-cols-4 gap-2 px-4 pb-5">
        {Array.from({ length: 12 }, (_, i) => {
          const m = `${year}-${String(i + 1).padStart(2, '0')}`
          return (
            <button
              key={m}
              type="button"
              aria-current={m === month || undefined}
              onClick={() => {
                onOpenChange(false)
                onPick(m)
              }}
              className={cn(
                'h-13 rounded-lg border border-rule bg-background active:bg-accent',
                m === thisMonth && 'text-kraft-ink',
                m === month && 'border-kraft bg-kraft/15 font-medium',
              )}
            >
              {i + 1} 月
            </button>
          )
        })}
      </div>
    </BottomSheet>
  )
}

type Doing = 'allocate' | 'from' | 'to' | 'spend' | null

/** One budget in the month: what it has, what it spent on, what can be done. */
function EnvelopeSheet({
  budget,
  month,
  line: current,
  lines,
  categories,
  pool,
  busy,
  onClose,
  allocate,
}: {
  budget: Budget
  month: string
  line: BudgetLine | null
  lines: Array<BudgetLine>
  categories: Array<Category>
  pool: number
  busy: boolean
  onClose: () => void
  allocate: (set: Allocations, done: string) => Promise<string | null>
}) {
  // The last one stays while the sheet slides out.
  const [kept, setKept] = useState(current)
  if (current && kept !== current) setKept(current)
  const line = current ?? kept
  const [doing, setDoing] = useState<Doing>(null)
  /** The other budget money is moved with. */
  const [other, setOther] = useState<BudgetLine | null>(null)
  if (!line) return null

  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const cover = coverAllocation(line)
  const target =
    line.target && line.target.total !== line.allocated ? line.target : null
  const held = (line.spoken?.schedules ?? 0) + (line.spoken?.goals ?? 0)
  const close = (o: boolean) => {
    if (!o) setDoing(null)
  }
  const others = lines.filter(
    (l) => l.kind === 'envelope' && !l.archived && l.id !== line.id,
  )
  const from = doing === 'from' ? other : line
  const to = doing === 'from' ? line : other
  const amountOpen = (doing === 'from' || doing === 'to') && other !== null

  /** One allocation of a tap, without the pad. */
  async function set(amount: number, done: string) {
    if (!line) return
    const problem = await allocate([{ categoryId: line.id, amount }], done)
    if (problem) say(problem, 'error')
  }

  return (
    <>
      <BottomSheet
        open={current !== null}
        onOpenChange={(o) => {
          if (!o) onClose()
        }}
        title={line.path}
      >
        <div className="px-4 pb-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm text-muted-foreground">可動用</span>
            <Amount
              value={available(line)}
              minorUnits={mu}
              className="text-4xl"
            />
          </div>
          <dl className="mt-3 grid grid-cols-3 gap-y-3 text-sm">
            <Cell label="上月結轉" value={money(line.carried)} />
            <Cell label="分配" value={money(line.allocated)} />
            <Cell label="花費" value={money(-line.activity)} />
            {line.target && (
              <Cell label="目標" value={money(line.target.total)} />
            )}
            {held !== 0 && (
              <>
                <Cell label="保留給排程和目標" value={money(held)} />
                <Cell label="餘額" value={money(line.balance)} />
              </>
            )}
          </dl>
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Action
              icon={<PencilLineIcon />}
              onClick={() => setDoing('allocate')}
            >
              調整分配
            </Action>
            <Action icon={<PlusIcon />} onClick={() => setDoing('spend')}>
              記一筆
            </Action>
            <Action
              icon={<ArrowLeftRightIcon />}
              disabled={others.length === 0}
              onClick={() => {
                setOther(null)
                setDoing('from')
              }}
            >
              從別的預算移來
            </Action>
            <Action
              icon={<ArrowLeftRightIcon />}
              disabled={others.length === 0}
              onClick={() => {
                setOther(null)
                setDoing('to')
              }}
            >
              移到別的預算
            </Action>
            {cover !== null && (
              <Action
                strong
                disabled={busy}
                onClick={() =>
                  void set(
                    cover,
                    `從資金池補了「${line.name}」超支的 ${money(-line.balance)}`,
                  )
                }
              >
                從資金池補 {money(-line.balance)}
              </Action>
            )}
            {target && (
              <Action
                strong
                disabled={busy}
                onClick={() =>
                  void set(
                    target.total,
                    `「${line.name}」照目標分配 ${money(target.total)}`,
                  )
                }
              >
                照目標 {money(target.total)}
              </Action>
            )}
          </div>
        </div>
        <Spent
          budget={budget}
          month={month}
          line={line}
          categories={categories}
        />
      </BottomSheet>

      <AmountSheet
        open={doing === 'allocate'}
        onOpenChange={close}
        title={`「${line.name}」的分配`}
        description={`資金池還有 ${money(pool)}`}
        initial={line.allocated > 0 ? amountInputValue(line.allocated, mu) : ''}
        minorUnits={mu}
        doneLabel="儲存"
        busy={busy}
        quick={[
          ...(target
            ? [
                {
                  label: `照目標 ${money(target.total)}`,
                  text: amountInputValue(target.total, mu),
                },
              ]
            : []),
          ...(cover !== null && cover >= 0
            ? [
                {
                  label: `補足超支 ${money(cover)}`,
                  text: amountInputValue(cover, mu),
                },
              ]
            : []),
          ...(line.allocated !== 0 ? [{ label: '清為 0', text: '0' }] : []),
        ]}
        onDone={async (text) => {
          const amount = text === '' ? 0 : padValue(text, mu)
          if (amount === null) return '看不懂這個金額'
          if (amount < 0) return '分配不能是負的'
          return (
            (await allocate(
              [{ categoryId: line.id, amount }],
              `「${line.name}」分配 ${money(amount)}`,
            )) ?? undefined
          )
        }}
      />

      <PickerSheet
        open={(doing === 'from' || doing === 'to') && other === null}
        onOpenChange={close}
        title={
          doing === 'from'
            ? `從哪個預算移到「${line.name}」`
            : `「${line.name}」移到哪個預算`
        }
        options={(q) =>
          // The ones with most to give first; the page's order to give to.
          (q
            ? rank(others, q, (l) => l.path)
            : doing === 'from'
              ? others.toSorted((a, b) => available(b) - available(a))
              : others
          ).map((l) => ({
            id: l.id,
            label: l.path,
            hint: money(available(l)),
          }))
        }
        onPick={(id) => setOther(others.find((l) => l.id === id) ?? null)}
        keepOpen
      />
      <AmountSheet
        open={amountOpen}
        onOpenChange={close}
        title={`${from?.name ?? ''} → ${to?.name ?? ''}`}
        description={
          from ? `「${from.name}」可動用 ${money(available(from))}` : ''
        }
        initial={to && to.balance < 0 ? amountInputValue(-to.balance, mu) : ''}
        minorUnits={mu}
        doneLabel="移過去"
        busy={busy}
        quick={[
          ...(to && to.balance < 0
            ? [
                {
                  label: `補足超支 ${money(-to.balance)}`,
                  text: amountInputValue(-to.balance, mu),
                },
              ]
            : []),
          ...(from && available(from) > 0
            ? [
                {
                  label: `全部 ${money(available(from))}`,
                  text: amountInputValue(available(from), mu),
                },
              ]
            : []),
        ]}
        onDone={async (text) => {
          const amount = padValue(text, mu)
          if (amount === null) return '請輸入要移多少'
          if (amount <= 0) return '金額要大於 0'
          if (!from || !to) return '請選預算'
          return (
            (await allocate(
              moveAllocations(from, to, amount),
              `從「${from.name}」移 ${money(amount)} 到「${to.name}」`,
            )) ?? undefined
          )
        }}
      />
      {doing === 'spend' && (
        <EntrySheet
          budget={budget}
          mode={{ kind: 'new', start: { categoryId: line.id } }}
          open
          onOpenChange={close}
          onSaved={(message) => say(message)}
        />
      )}
    </>
  )
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="amount truncate">{value}</dd>
    </div>
  )
}

function Action({
  icon,
  strong = false,
  children,
  ...props
}: {
  icon?: React.ReactNode
  strong?: boolean
  children: React.ReactNode
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="outline"
      className={cn(
        'h-11 min-w-0 px-2 font-normal',
        strong &&
          'border-kraft/60 bg-kraft/15 dark:border-kraft/60 dark:bg-kraft/15',
      )}
      {...props}
    >
      {icon}
      <span className="truncate">{children}</span>
    </Button>
  )
}

/** The transactions a budget's month was spent on, the latest first. */
const LATEST = 5

function Spent({
  budget,
  month,
  line,
  categories,
}: {
  budget: Budget
  month: string
  line: BudgetLine
  categories: Array<Category>
}) {
  const query = activityQuery('cat', line.path, month)
  const accounts = useQuery(accountsQuery(budget.id))
  const register = useQuery({
    ...registerQuery(budget.id, 'on-budget'),
    enabled: line.activity !== 0,
  })
  if (line.activity === 0)
    return (
      <p className="border-t border-rule px-4 py-5 text-center text-sm text-muted-foreground">
        這個月還沒有花費
      </p>
    )
  const refs = accounts.data ? accountRefs(accounts.data) : null
  const parsed = parseQuery(query)
  const match =
    refs && !('error' in parsed)
      ? matcher(parsed, {
          categories: categoryRefs(categories),
          accounts: refs,
          minorUnits: budget.minorUnits,
        })
      : null
  const found =
    match && register.data
      ? register.data
          .filter((tx) => match.transaction(tx))
          .toSorted((a, b) => b.date.localeCompare(a.date))
      : null
  const today = isoDate(new Date())
  return (
    <div className="border-t border-rule">
      {found === null ? (
        <LoadingRows rows={2} />
      ) : (
        <ul>
          {found.slice(0, LATEST).map((tx) => (
            <li
              key={tx.id}
              className="flex min-h-11 items-center gap-3 border-b border-rule px-4 text-sm"
            >
              <span className="w-20 shrink-0 text-muted-foreground tabular-nums">
                {plainDay(tx.date, today)}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {tx.payeeName || tx.note || '（沒有收付款對象）'}
              </span>
              <Amount
                value={tx.entries.reduce(
                  (s, e) => (match?.entry(e) ? s + e.amount : s),
                  0,
                )}
                minorUnits={budget.minorUnits}
                className="shrink-0 text-foreground"
              />
            </li>
          ))}
        </ul>
      )}
      <Link
        to="/b/$budgetId/accounts/$accountId"
        params={{ budgetId: budget.id, accountId: 'on-budget' }}
        search={{ q: query }}
        className="flex h-12 items-center justify-center text-sm text-kraft-ink active:bg-accent"
      >
        {found && found.length > LATEST
          ? `看這個月的 ${found.length} 筆明細`
          : '在明細裡看'}
      </Link>
    </div>
  )
}
