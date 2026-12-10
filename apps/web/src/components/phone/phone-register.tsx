import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowLeftRightIcon,
  CheckIcon,
  ChevronDownIcon,
  LockIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { EntrySheet, dayLabel } from '#/components/phone/quick-entry'
import { SwipeRow } from '#/components/phone/swipe-row'
import { usePhoneToast } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { ledgerChanged } from '#/lib/budget'
import { formatAmount } from '#/lib/money'
import {
  cardDays,
  cardRows,
  phoneLocked,
  toggleCleared,
} from '#/lib/quick-entry'
import {
  beforeOpening,
  isoDate,
  openedOn,
  problemMessages,
  rowsFromTransactions,
  splittingProblem,
  toInput,
} from '#/lib/register'
import { cn } from '#/lib/utils'
import type { Account, Budget } from '#/lib/budget'
import type { Context, Row, Transaction } from '#/lib/register'

/** Cards drawn at first, and added each time 顯示更多 is tapped. */
const PAGE = 120

/**
 * A register on the phone (ADR-156, ADR-181): the transactions as cards
 * grouped by day, newest first. A tap opens one in the entry form, swiping
 * right clears it, swiping left offers to delete it, holding one ticks it
 * for clearing or deleting several. Every change is saved at once through
 * the register's batch endpoint.
 */
export function PhoneRegister({
  budget,
  viewKey,
  title,
  accounts,
  shown,
  ctx,
  transactions,
  withPlan,
  filter,
}: {
  budget: Budget
  viewKey: string
  title: string
  accounts: Array<Account>
  /** The accounts the register shows. */
  shown: Array<string>
  ctx: Context
  transactions: Array<Transaction>
  /** Purchases with an instalment plan (ADR-171). */
  withPlan: ReadonlySet<string>
  /** The filter bar, when the page has one (ADR-194); `transactions` are those it keeps. */
  filter?: { bar: React.ReactNode; on: boolean }
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [toast, say] = usePhoneToast()
  const [limit, setLimit] = useState(PAGE)
  const [editing, setEditing] = useState<Row | null>(null)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [switching, setSwitching] = useState(false)
  const [busy, setBusy] = useState(false)
  const today = isoDate(new Date())

  const multi = shown.length !== 1
  const rows = cardRows(rowsFromTransactions(transactions, shown))
  // Each account's opening day: cards before it are history (ADR-199).
  const openings = openedOn(rows)
  const days = cardDays(rows.slice(0, limit))
  const members = accounts.filter((a) => shown.includes(a.id))
  const balance = members.reduce((s, a) => s + a.balance, 0)
  const cleared = members.reduce((s, a) => s + a.clearedBalance, 0)
  const selecting = ticked.size > 0

  async function send(
    upserts: Array<Row>,
    deletes: Array<Row>,
    done: string,
  ): Promise<void> {
    for (const r of [
      ...upserts,
      ...deletes.map((d) => ({ ...d, deleted: true })),
    ]) {
      const kept = splittingProblem(r, ctx)
      if (kept) return say(kept, 'error')
    }
    if (deletes.some((r) => withPlan.has(r.id)))
      return say('分期的交易請在電腦上刪除', 'error')
    setBusy(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/transactions/batch',
        {
          params: { path: { budgetId: budget.id } },
          body: {
            upserts: upserts.map((r) => toInput(r, ctx)),
            deletes: deletes.map((r) => r.id),
          },
        },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const p = error.errors.at(0)
        return say(
          p ? (problemMessages[p.code] ?? p.message) : '無法儲存',
          'error',
        )
      }
      if (!data) return say(apiErrorMessage(error), 'error')
      setTicked(new Set())
      await ledgerChanged(queryClient, budget.id)
      say(done)
    } catch {
      say('無法連線至伺服器，請稍後再試', 'error')
    } finally {
      setBusy(false)
    }
  }

  function clear(row: Row) {
    const next = toggleCleared(row)
    if (typeof next === 'string') return say(next, 'error')
    void send([next], [], next.cleared === 'cleared' ? '已核對' : '已取消核對')
  }

  function open(row: Row) {
    if (selecting) return tick(row)
    const locked = phoneLocked(row, ctx, withPlan)
    if (locked) return say(locked, 'error')
    setEditing(row)
  }

  function tick(row: Row) {
    setTicked((was) => {
      const next = new Set(was)
      if (next.has(row.key)) next.delete(row.key)
      else next.add(row.key)
      return next
    })
  }

  const tickedRows = rows.filter((r) => ticked.has(r.key))
  const allCleared = tickedRows.every((r) => r.cleared !== 'uncleared')

  function clearTicked() {
    const changed: Array<Row> = []
    for (const r of tickedRows) {
      if (r.cleared === 'reconciled') continue
      changed.push({ ...r, cleared: allCleared ? 'uncleared' : 'cleared' })
    }
    void send(
      changed,
      [],
      `${allCleared ? '已取消核對' : '已核對'} ${changed.length} 筆`,
    )
  }

  const switchOptions = [
    { id: 'all', label: '所有帳戶', group: undefined as string | undefined },
    { id: 'on-budget', label: '預算內帳戶' },
    { id: 'off-budget', label: '預算外帳戶' },
    ...accounts
      .filter((a) => !a.closed)
      .map((a) => ({
        id: a.id,
        label: a.name,
        hint: formatAmount(a.balance, budget.minorUnits),
        group: a.onBudget ? '預算內' : '預算外',
      })),
  ]

  return (
    <div className="-mx-4 -my-5 flex h-[calc(100%+2.5rem)] flex-col">
      <div className="shrink-0 border-b border-rule px-4 pt-3 pb-3">
        <button
          type="button"
          onClick={() => setSwitching(true)}
          className="flex max-w-full items-center gap-1 text-lg font-semibold"
        >
          <span className="truncate">{title}</span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
        <div className="mt-1 flex gap-6 text-sm">
          <span className="text-muted-foreground">
            餘額{' '}
            <Amount
              value={balance}
              minorUnits={budget.minorUnits}
              className="text-base text-foreground"
            />
          </span>
          <span className="text-muted-foreground">
            已核對 <Amount value={cleared} minorUnits={budget.minorUnits} />
          </span>
        </div>
        {filter && <div className="mt-3">{filter.bar}</div>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {days.length === 0 && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            {filter?.on
              ? '沒有符合篩選的交易。'
              : '還沒有交易。按下方的 ＋ 記一筆。'}
          </p>
        )}
        {days.map((day) => (
          <section key={day.date}>
            <h2 className="sticky top-0 z-10 flex items-center justify-between border-b border-rule bg-muted px-4 py-1.5 text-xs text-muted-foreground">
              <span>{dayLabel(day.date, today)}</span>
              <Amount value={day.total} minorUnits={budget.minorUnits} />
            </h2>
            {day.rows.map((row) => (
              <SwipeRow
                key={row.key}
                onTap={() => open(row)}
                onLongPress={() => tick(row)}
                selecting={selecting}
                selected={ticked.has(row.key)}
                start={{
                  label: row.cleared === 'cleared' ? '取消核對' : '核對',
                  className: 'bg-positive text-background',
                  onAction: () => clear(row),
                }}
                end={{
                  label: '刪除',
                  className: 'bg-destructive text-white',
                  onAction: () => void send([], [row], '已刪除'),
                }}
                className="border-b border-rule"
              >
                <Card
                  row={row}
                  ctx={ctx}
                  multi={multi}
                  budget={budget}
                  history={beforeOpening(row, openings)}
                />
              </SwipeRow>
            ))}
          </section>
        ))}
        {rows.length > limit && (
          <div className="p-4">
            <Button
              variant="outline"
              className="w-full"
              onClick={() => setLimit((n) => n + PAGE)}
            >
              顯示更多（還有 {rows.length - limit} 筆）
            </Button>
          </div>
        )}
      </div>

      {selecting && (
        <div className="flex shrink-0 items-center gap-2 border-t border-rule bg-background px-3 py-2">
          <span className="flex-1 text-sm">已選 {ticked.size} 筆</span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={clearTicked}
          >
            {allCleared ? '取消核對' : '核對'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-destructive"
            disabled={busy}
            onClick={() =>
              void send([], tickedRows, `已刪除 ${tickedRows.length} 筆`)
            }
          >
            刪除
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setTicked(new Set())}
          >
            取消
          </Button>
        </div>
      )}

      {toast}
      {editing && (
        <EntrySheet
          // A new form for each transaction opened.
          key={editing.key}
          budget={budget}
          mode={{ kind: 'transaction', row: editing }}
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null)
          }}
          onSaved={(message) => say(message)}
        />
      )}
      <PickerSheet
        open={switching}
        onOpenChange={setSwitching}
        title="帳戶"
        selected={viewKey}
        options={(q) =>
          q
            ? switchOptions.filter((o) => o.label.includes(q.trim()))
            : switchOptions
        }
        onPick={(id) =>
          void navigate({
            to: '/b/$budgetId/accounts/$accountId',
            params: { budgetId: budget.id, accountId: id },
          })
        }
      />
    </div>
  )
}

/** One transaction's card: who and what on the left, the amount on the right. */
function Card({
  row,
  ctx,
  multi,
  budget,
  history,
}: {
  row: Row
  ctx: Context
  multi: boolean
  budget: Budget
  /** Dated before its account's opening balance, which holds it (ADR-199). */
  history: boolean
}) {
  const other = row.transferTo ? ctx.accounts.get(row.transferTo) : null
  const category = row.categoryId ? ctx.categories.get(row.categoryId) : null
  const account = ctx.accounts.get(row.accountId)
  // A transfer into a card is its payment, 繳卡費 (ADR-170).
  const name = other
    ? other.creditCard && row.amount < 0
      ? `繳卡費・${other.name}`
      : `${row.amount < 0 ? '轉到' : '來自'} ${other.name}${
          row.payee && row.payee !== other.name ? `・${row.payee}` : ''
        }`
    : row.payee ||
      (row.base?.isOpening
        ? '期初餘額'
        : row.anchor
          ? '餘額調整'
          : '（沒有收付款對象）')
  const what = row.splits
    ? `拆分成 ${row.splits.length} 筆`
    : (category?.path ?? '')
  const detail = [
    multi ? account?.name : null,
    what,
    row.note === what ? null : row.note,
  ]
    .filter(Boolean)
    .join('・')
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {other && (
            <ArrowLeftRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{name}</span>
          {row.base?.needsReview && (
            <span className="shrink-0 rounded-full bg-kraft/20 px-1.5 text-[0.65rem] leading-4 text-kraft">
              待確認
            </span>
          )}
          {history && (
            <span
              className="shrink-0 rounded-full bg-muted px-1.5 text-[0.65rem] leading-4 text-muted-foreground"
              title="在期初餘額之前，已含在期初餘額裡，不從預算扣"
            >
              期初前
            </span>
          )}
        </div>
        {detail && (
          <div className="truncate text-xs text-muted-foreground">{detail}</div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Amount
          value={row.amount}
          minorUnits={budget.minorUnits}
          className={cn(row.amount > 0 && 'amount-positive')}
        />
        <span className="w-4" aria-label={clearedLabel(row)}>
          {row.cleared === 'cleared' && (
            <CheckIcon className="size-4 text-positive" />
          )}
          {row.cleared === 'reconciled' && (
            <LockIcon className="size-3.5 text-muted-foreground" />
          )}
        </span>
      </div>
    </div>
  )
}

function clearedLabel(row: Row): string {
  return row.cleared === 'cleared'
    ? '已核對'
    : row.cleared === 'reconciled'
      ? '已對帳'
      : '未核對'
}
