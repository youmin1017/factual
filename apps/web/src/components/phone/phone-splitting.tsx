import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  PlusIcon,
  UserIcon,
  UsersIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import {
  EntrySheet,
  afterSave,
  dayLabel,
  expenseBatch,
} from '#/components/phone/quick-entry'
import { SwipeRow } from '#/components/phone/swipe-row'
import { usePhoneToast } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { formatAmount } from '#/lib/money'
import {
  balanceText,
  entryFromExpense,
  expenseLocked,
  newSharedEntry,
  settlementEntry,
} from '#/lib/quick-split'
import { isoDate } from '#/lib/register'
import {
  changedByText,
  memberBalances,
  myShareOf,
  nameOf,
  rowFromExpense,
  settleUp,
} from '#/lib/split'
import { choiceText, shownLines } from '#/lib/split-lines'
import { cn } from '#/lib/utils'
import type { EntryMode, ScopeInfo } from '#/components/phone/quick-entry'
import type { Budget } from '#/lib/budget'
import type { Friend, Group, SharedExpense, SplitRow } from '#/lib/split'

/**
 * 分帳 on the phone (ADR-156, ADR-181): the groups and friends with what
 * each owes, a tap opening their expenses. Adding friends and groups,
 * invites and requests stay on a desktop (they are the 分帳 grid's lines).
 */
export function PhoneSplittingList({
  friends,
  groups,
  minorUnits,
  waiting,
}: {
  friends: Array<Friend>
  groups: Array<Group>
  minorUnits: number
  /** Friend requests and group invites waiting for an answer. */
  waiting: number
}) {
  const open = groups.filter((g) => !g.archived)
  const all = [...open, ...friends]
  const owed = all.reduce((s, x) => s + Math.max(0, x.balance), 0)
  const owing = all.reduce((s, x) => s + Math.min(0, x.balance), 0)
  const money = (n: number) => formatAmount(n, minorUnits)
  return (
    <div className="-mx-4 -my-5 flex h-[calc(100%+2.5rem)] flex-col">
      <div className="shrink-0 border-b border-rule px-4 py-3">
        <h1 className="text-lg font-semibold">分帳</h1>
        <div className="mt-1 flex gap-6 text-sm text-muted-foreground">
          <span>
            別人欠我{' '}
            <Amount
              value={owed}
              minorUnits={minorUnits}
              className="amount-positive"
            />
          </span>
          <span>
            我欠別人 <Amount value={-owing} minorUnits={minorUnits} />
          </span>
        </div>
        {waiting > 0 && (
          <p className="mt-2 text-xs text-kraft">
            有 {waiting} 個好友邀請或群組邀請，請在電腦上的分帳頁回覆
          </p>
        )}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {open.length > 0 && <Heading>群組</Heading>}
        {open.map((g) => (
          <li key={g.id} className="border-b border-rule">
            <Link
              to="/groups/$groupId"
              params={{ groupId: g.id }}
              className="flex items-center gap-3 px-4 py-3 active:bg-accent"
            >
              <UsersIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{g.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {g.members.length} 人・{g.expenseCount} 筆
                </span>
              </span>
              <Owes balance={g.balance} money={money} />
              <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
        {friends.length > 0 && <Heading>朋友</Heading>}
        {friends.map((f) => (
          <li key={f.id} className="border-b border-rule">
            <Link
              to="/friends/$friendId"
              params={{ friendId: f.id }}
              className="flex items-center gap-3 px-4 py-3 active:bg-accent"
            >
              <UserIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{f.displayName}</span>
                <span className="block text-xs text-muted-foreground">
                  {f.expenseCount} 筆{f.placeholder && '・還沒有帳號'}
                </span>
              </span>
              <Owes balance={f.balance} money={money} />
              <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
        {all.length === 0 && (
          <li className="px-4 py-10 text-center text-sm text-muted-foreground">
            還沒有朋友或群組。請在電腦上的分帳頁新增。
          </li>
        )}
      </ul>
    </div>
  )
}

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <li className="sticky top-0 z-10 border-b border-rule bg-muted px-4 py-1.5 text-xs text-muted-foreground">
      {children}
    </li>
  )
}

/** What one friend or group owes the user (positive) or is owed. */
function Owes({
  balance,
  money,
}: {
  balance: number
  money: (n: number) => string
}) {
  if (balance === 0)
    return <span className="text-xs text-muted-foreground">已結清</span>
  return (
    <span className="flex shrink-0 flex-col items-end">
      <span className="text-[0.65rem] text-muted-foreground">
        {balance > 0 ? '欠我' : '我欠'}
      </span>
      <span
        className={cn(
          'amount text-sm',
          balance > 0 ? 'amount-positive' : 'amount-negative',
        )}
      >
        {money(Math.abs(balance))}
      </span>
    </span>
  )
}

/**
 * A friend's or a group's expenses on the phone (ADR-156, ADR-181): who
 * owes what and who pays whom to settle (記還款 prefilled), the expenses
 * as cards newest first; a tap opens one in the entry form, swiping left
 * offers to delete it, ＋ adds one. Each change is saved at once through
 * the friend's or group's expenses batch.
 */
export function PhoneExpenses({
  budget,
  scope,
  expenses,
  note,
  readOnly = false,
}: {
  budget: Budget
  scope: ScopeInfo
  expenses: Array<SharedExpense>
  /** Said under the name: a placeholder has no account yet. */
  note?: string
  /** Only read (an archived group, or one the user is invited to, ADR-220). */
  readOnly?: boolean
}) {
  const queryClient = useQueryClient()
  const [toast, say] = usePhoneToast()
  const [mode, setMode] = useState<EntryMode | null>(null)
  const { people } = scope
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const today = isoDate(new Date())

  const rows = expenses.map((x) => rowFromExpense(x, people))
  const balances = memberBalances(rows, people)
  const mine = balances.get(people.me) ?? 0
  const transfers = settleUp(balances, people)
  const cards = shownLines(rows).toSorted((a, b) =>
    b.date.localeCompare(a.date),
  )
  const days: Array<{ date: string; rows: Array<SplitRow> }> = []
  for (const r of cards) {
    const last = days.at(-1)
    if (last && last.date === r.date) last.rows.push(r)
    else days.push({ date: r.date, rows: [r] })
  }

  function open(row: SplitRow) {
    const locked = expenseLocked(row, people)
    if (locked) return say(locked, 'error')
    setMode({
      kind: 'expense',
      scope,
      row,
      initial: entryFromExpense(row, scope.scope, mu),
    })
  }

  async function remove(row: SplitRow) {
    const locked = expenseLocked(row, people)
    if (locked) return say(locked, 'error')
    try {
      const error = await expenseBatch(scope.scope, {
        upserts: [],
        deletes: [row.id],
      })
      if (error) return say(error, 'error')
      await afterSave(queryClient, budget.id, true)
      say('已刪除')
    } catch {
      say('無法連線至伺服器，請稍後再試', 'error')
    }
  }

  return (
    <div className="-mx-4 -my-5 flex h-[calc(100%+2.5rem)] flex-col">
      <div className="shrink-0 border-b border-rule px-4 pt-2 pb-3">
        <Link
          to="/friends"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          分帳
        </Link>
        <h1 className="truncate text-lg font-semibold">{scope.name}</h1>
        <p
          className={cn(
            'text-sm',
            mine > 0 && 'text-positive',
            mine < 0 && 'text-destructive',
          )}
        >
          {balanceText(mine, people, money)}
        </p>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
        {transfers.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {transfers.map((t) => (
              <li
                key={`${t.from}:${t.to}`}
                className="flex items-center justify-between gap-2 text-sm"
              >
                <span className="min-w-0 truncate">
                  {nameOf(people, t.from)} → {nameOf(people, t.to)}{' '}
                  <span className="amount">{money(t.amount)}</span>
                </span>
                {!readOnly && (t.from === people.me || t.to === people.me) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setMode({
                        kind: 'expense',
                        scope,
                        row: null,
                        initial: settlementEntry(
                          crypto.randomUUID(),
                          today,
                          scope.scope,
                          people,
                          t.from,
                          t.to,
                          t.amount,
                          mu,
                          null,
                        ),
                      })
                    }
                  >
                    記還款
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-20">
        {days.length === 0 && (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            {readOnly
              ? '還沒有分帳。'
              : '還沒有分帳。按右下角的「新增分帳」記一筆。'}
          </p>
        )}
        {days.map((day) => (
          <section key={day.date}>
            <h2 className="sticky top-0 z-10 border-b border-rule bg-muted px-4 py-1.5 text-xs text-muted-foreground">
              {dayLabel(day.date, today)}
            </h2>
            {day.rows.map((row) => (
              <SwipeRow
                key={row.id}
                onTap={() => {
                  if (!readOnly) open(row)
                }}
                end={
                  readOnly
                    ? undefined
                    : {
                        label: '刪除',
                        className: 'bg-destructive text-white',
                        onAction: () => void remove(row),
                      }
                }
                className="border-b border-rule"
              >
                <ExpenseCard row={row} scope={scope} minorUnits={mu} />
              </SwipeRow>
            ))}
          </section>
        ))}
      </div>

      {!readOnly && (
        <Button
          className="fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 rounded-full shadow-lg"
          onClick={() =>
            setMode({
              kind: 'expense',
              scope,
              row: null,
              initial: newSharedEntry(
                crypto.randomUUID(),
                today,
                scope.scope,
                people,
              ),
            })
          }
        >
          <PlusIcon />
          新增分帳
        </Button>
      )}

      {toast}
      {mode && (
        <EntrySheet
          budget={budget}
          mode={mode}
          open
          onOpenChange={(o) => {
            if (!o) setMode(null)
          }}
          onSaved={(message) => say(message)}
        />
      )}
    </div>
  )
}

/** One expense or settlement: what it was and how it was split, the total, my share. */
function ExpenseCard({
  row,
  scope,
  minorUnits,
}: {
  row: SplitRow
  scope: ScopeInfo
  minorUnits: number
}) {
  const { people } = scope
  const share = row.settlement ? null : myShareOf(row, people)
  const title = row.settlement
    ? choiceText(row, people)
    : row.payee || row.description || '（沒有說明）'
  const detail = [
    row.settlement ? null : choiceText(row, people),
    row.payee && row.description ? row.description : null,
    changedByText(row, people) || null,
  ]
    .filter(Boolean)
    .join('・')
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="truncate">{title}</div>
        {detail && (
          <div className="truncate text-xs text-muted-foreground">{detail}</div>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end">
        <Amount value={row.total ?? 0} minorUnits={minorUnits} />
        {share !== null && (
          <span className="text-xs text-muted-foreground">
            我的份 {formatAmount(share, minorUnits)}
          </span>
        )}
      </div>
    </div>
  )
}
