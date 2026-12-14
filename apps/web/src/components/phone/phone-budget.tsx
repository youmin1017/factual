import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  WandSparklesIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { InboxNotice } from '#/components/budget/inbox-notice'
import { NumberPad } from '#/components/phone/number-pad'
import { usePhoneToast } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import {
  budgetMonthQuery,
  categoriesQuery,
  goalsQuery,
  summaryQuery,
} from '#/lib/budget'
import {
  fillPlan,
  monthLabel,
  monthTotals,
  pageLines,
  shiftMonth,
  targetTotal,
} from '#/lib/budget-month'
import { amountInputValue, formatAmount } from '#/lib/money'
import { coverAllocation, phoneBudgetItems } from '#/lib/phone-budget'
import { activityQuery } from '#/lib/query'
import { padValue, pressPad, showExpression } from '#/lib/quick-entry'
import { cn } from '#/lib/utils'
import type { Budget } from '#/lib/budget'
import type { BudgetLine } from '#/lib/budget-month'
import type { PadKey } from '#/lib/quick-entry'

/**
 * The budget on the phone (ADR-156, ADR-181): the pool, then each envelope
 * with what is left and a bar of what was spent; a tap changes its
 * allocation on the number pad, 照目標分配 is `:fill`. Each change is saved
 * at once through the budget's batch endpoint (ADR-109).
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
  const [toast, say] = usePhoneToast()
  const categories = useQuery(categoriesQuery(budget.id))
  const data = useQuery(budgetMonthQuery(budget.id, month))
  const goals = useQuery(goalsQuery(budget.id))
  const [editing, setEditing] = useState<BudgetLine | null>(null)
  const [filling, setFilling] = useState(false)
  const [busy, setBusy] = useState(false)
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)

  const failed = [categories, data].find((q) => q.isError)
  if (failed)
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(failed.error)}
      </p>
    )
  if (!categories.data || !data.data)
    return <p className="text-sm text-muted-foreground">載入中…</p>

  const m = data.data
  const lines = pageLines(categories.data, m)
  const items = phoneBudgetItems(lines)
  const totals = monthTotals(lines.filter((l) => l.section === 'expense'))
  const target = targetTotal(lines)
  const goalOrder = new Map(
    (goals.data?.goals ?? []).map((g, order) => [g.id, order]),
  )
  const goalName = new Map((goals.data?.goals ?? []).map((g) => [g.id, g.name]))
  const plan = fillPlan(lines, { pool: m.pool, goalOrder })

  /** Saves allocations of this month; true when saved. */
  async function allocate(
    set: Array<{ categoryId: string; amount: number }>,
    done: string,
  ): Promise<boolean> {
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
      if (response.status === 422 && error && 'errors' in error) {
        const first = error.errors[0]
        const known = errorCodeMessage(first.code)
        say(
          `沒有儲存：${known === '發生未知錯誤' ? first.message : known}`,
          'error',
        )
        return false
      }
      if (error) {
        say(apiErrorMessage(error), 'error')
        return false
      }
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
      return true
    } catch {
      say('無法連線至伺服器，請稍後再試', 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="-mx-4 -my-5 flex h-[calc(100%+2.5rem)] flex-col">
      <div className="shrink-0 border-b border-rule px-2 pt-2 pb-3">
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon"
            aria-label="上個月"
            onClick={() => onMonth(shiftMonth(month, -1))}
          >
            <ChevronLeftIcon />
          </Button>
          <h1 className="text-lg font-semibold tabular-nums">
            {monthLabel(month)}
          </h1>
          <Button
            variant="ghost"
            size="icon"
            aria-label="下個月"
            onClick={() => onMonth(shiftMonth(month, 1))}
          >
            <ChevronRightIcon />
          </Button>
          {month !== thisMonth && (
            <Button variant="link" size="sm" onClick={() => onMonth(thisMonth)}>
              回到本月
            </Button>
          )}
        </div>
        <div className="flex items-end justify-between gap-3 px-2">
          <div>
            <div className="text-xs text-muted-foreground">
              資金池（還沒分配）
            </div>
            <Amount value={m.pool} minorUnits={mu} className="text-3xl" />
          </div>
          <Button
            size="sm"
            variant={plan.set.length > 0 ? 'default' : 'outline'}
            disabled={plan.set.length === 0 && plan.short.length === 0}
            onClick={() => setFilling(true)}
          >
            <WandSparklesIcon />
            照目標分配
          </Button>
        </div>
        <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 px-2 text-xs">
          <Fact label="收入" value={m.income} mu={mu} />
          <Fact label="分配" value={totals.allocated} mu={mu} />
          <Fact label="花費" value={totals.activity} mu={mu} />
          {target > 0 && <Fact label="目標" value={target} mu={mu} />}
        </dl>
        <InboxNotice budgetId={budget.id} className="mx-2 mt-2" />
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {items.map((item) =>
          item.kind === 'group' ? (
            <li
              key={item.line.id}
              className="sticky top-0 z-10 flex items-center justify-between border-b border-rule bg-muted px-4 py-1.5 text-xs text-muted-foreground"
            >
              <span className="truncate">{item.line.name}</span>
              <Amount value={item.left} minorUnits={mu} />
            </li>
          ) : (
            <li key={item.line.id} className="border-b border-rule">
              <button
                type="button"
                onClick={() => setEditing(item.line)}
                className="block w-full px-4 py-2.5 text-left active:bg-accent"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate">
                    {item.line.name}
                    {item.line.archived && (
                      <span className="ml-1 text-xs text-muted-foreground">
                        已封存
                      </span>
                    )}
                  </span>
                  <Amount
                    value={item.left}
                    minorUnits={mu}
                    className={cn(
                      'shrink-0 text-base',
                      item.left > 0 && 'amount-positive',
                    )}
                  />
                </div>
                <div
                  className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
                  aria-hidden
                >
                  <div
                    className={cn(
                      'h-full rounded-full',
                      item.overspent ? 'bg-destructive' : 'bg-kraft',
                    )}
                    style={{ width: `${Math.round(item.spent * 100)}%` }}
                  />
                </div>
                <div className="mt-1 flex justify-between text-xs text-muted-foreground">
                  <span>
                    {item.line.carried !== 0 &&
                      `結轉 ${money(item.line.carried)}・`}
                    分配 {money(item.line.allocated)}・花費{' '}
                    {money(-item.line.activity)}
                  </span>
                  {item.offTarget && item.line.target && (
                    <span className="text-kraft">
                      目標 {money(item.line.target.total)}
                    </span>
                  )}
                </div>
              </button>
            </li>
          ),
        )}
        {items.length === 0 && (
          <li className="px-4 py-10 text-center text-sm text-muted-foreground">
            還沒有預算類別。請在電腦上建立類別。
          </li>
        )}
      </ul>

      {toast}
      {editing && (
        <AllocationSheet
          key={editing.id}
          line={editing}
          month={month}
          budgetId={budget.id}
          minorUnits={mu}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (amount) => {
            const ok = await allocate(
              [{ categoryId: editing.id, amount }],
              `「${editing.path}」本月分配 ${money(amount)}`,
            )
            if (ok) setEditing(null)
          }}
        />
      )}
      <Sheet open={filling} onOpenChange={setFilling}>
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] gap-0 rounded-t-xl p-0 pb-[env(safe-area-inset-bottom)]"
        >
          <SheetHeader>
            <SheetTitle>照目標分配</SheetTitle>
            <SheetDescription>
              先補每個預算的基本額和排程，再依優先順序補儲蓄目標，資金池用完就停。
            </SheetDescription>
          </SheetHeader>
          <ul className="min-h-0 flex-1 overflow-y-auto border-t border-rule">
            {plan.set.map(({ line, amount }) => (
              <li
                key={line.id}
                className="flex items-center justify-between gap-3 border-b border-rule px-4 py-2.5 text-sm"
              >
                <span className="truncate">{line.path}</span>
                <span className="amount shrink-0">
                  <span className="text-muted-foreground">
                    {money(line.allocated)} →{' '}
                  </span>
                  {money(amount)}
                </span>
              </li>
            ))}
            {plan.short.length > 0 && (
              <li className="px-4 py-2.5 text-sm text-destructive">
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
          <div className="flex gap-2 p-4">
            <Button
              variant="outline"
              className="flex-1"
              onClick={() => setFilling(false)}
            >
              取消
            </Button>
            <Button
              className="flex-1"
              disabled={busy || plan.set.length === 0}
              onClick={async () => {
                const ok = await allocate(
                  plan.set.map(({ line, amount }) => ({
                    categoryId: line.id,
                    amount,
                  })),
                  `照目標分配了 ${plan.set.length} 個預算`,
                )
                if (ok) setFilling(false)
              }}
            >
              分配 {plan.set.length} 個預算
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

function Fact({
  label,
  value,
  mu,
}: {
  label: string
  value: number
  mu: number
}) {
  return (
    <div className="flex gap-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        <Amount value={value} minorUnits={mu} />
      </dd>
    </div>
  )
}

/** An envelope's allocation this month, typed on the number pad. */
function AllocationSheet({
  line,
  month,
  budgetId,
  minorUnits,
  busy,
  onClose,
  onSave,
}: {
  line: BudgetLine
  month: string
  budgetId: string
  minorUnits: number
  busy: boolean
  onClose: () => void
  onSave: (amount: number) => Promise<void>
}) {
  const [text, setText] = useState(
    line.allocated === 0 ? '' : amountInputValue(line.allocated, minorUnits),
  )
  const [problem, setProblem] = useState<string | null>(null)
  const navigate = useNavigate()
  const value = text === '' ? 0 : padValue(text, minorUnits)
  const money = (n: number) => formatAmount(n, minorUnits)
  const cover = coverAllocation(line)
  const quick = [
    line.target && line.target.total !== line.allocated
      ? {
          label: `照目標 ${money(line.target.total)}`,
          amount: line.target.total,
        }
      : null,
    cover !== null
      ? { label: `補足超支 ${money(cover)}`, amount: cover }
      : null,
    line.allocated !== 0 ? { label: '清為 0', amount: 0 } : null,
  ].filter((q) => q !== null)

  function press(key: PadKey) {
    setProblem(null)
    setText((t) => pressPad(t, key, minorUnits))
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
    >
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="gap-0 rounded-t-xl p-0 pb-[env(safe-area-inset-bottom)]"
      >
        <SheetHeader className="flex-row items-center justify-between gap-2">
          <div className="min-w-0">
            <SheetTitle className="truncate">{line.path}</SheetTitle>
            <SheetDescription>{monthLabel(month)}的分配</SheetDescription>
          </div>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              if (value === null) return setProblem('看不懂這個金額')
              if (value < 0) return setProblem('分配不能是負的')
              void onSave(value)
            }}
          >
            {busy ? '儲存中' : '儲存'}
          </Button>
        </SheetHeader>
        <dl className="grid grid-cols-3 gap-y-1 px-4 pb-2 text-xs">
          <Cell label="上月結轉" value={money(line.carried)} />
          <div>
            <dt className="text-muted-foreground">本月花費</dt>
            <dd className="amount">
              {line.activity !== 0 ? (
                // The transactions behind it, as on the desktop (ADR-194).
                <button
                  type="button"
                  className="underline decoration-muted-foreground underline-offset-4"
                  onClick={() =>
                    void navigate({
                      to: '/b/$budgetId/accounts/$accountId',
                      params: { budgetId, accountId: 'on-budget' },
                      search: { q: activityQuery('cat', line.path, month) },
                    })
                  }
                >
                  {money(-line.activity)}
                </button>
              ) : (
                money(-line.activity)
              )}
            </dd>
          </div>
          <Cell label="餘額" value={money(line.balance)} />
        </dl>
        <div className="px-5 pb-1 text-right">
          <div className="h-5 font-mono text-sm text-muted-foreground">
            {/\d[+\-*/]/.test(text) && showExpression(text)}
          </div>
          <div className="amount text-4xl">
            {value === null ? showExpression(text) : money(value)}
          </div>
          <div className="min-h-5 text-sm text-destructive" role="alert">
            {problem}
          </div>
        </div>
        {quick.length > 0 && (
          <div className="flex flex-wrap gap-2 px-4 pb-3">
            {quick.map((q) => (
              <Button
                key={q.label}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void onSave(q.amount)}
              >
                {q.label}
              </Button>
            ))}
          </div>
        )}
        <NumberPad
          minorUnits={minorUnits}
          className="border-t border-rule"
          onKey={press}
        />
      </SheetContent>
    </Sheet>
  )
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="amount">{value}</dd>
    </div>
  )
}
