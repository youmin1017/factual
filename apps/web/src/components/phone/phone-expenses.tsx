import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRightIcon, PlusIcon, SettingsIcon } from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { usePageAdd, usePhoneFrame } from '#/components/phone/context'
import {
  BarButton,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
} from '#/components/phone/page'
import { FriendSheet, GroupSheet } from '#/components/phone/party-sheets'
import { EntrySheet } from '#/components/phone/quick-entry'
import {
  OFFLINE,
  afterSave,
  dayLabel,
  expenseBatch,
} from '#/components/phone/saving'
import { useParties } from '#/components/phone/splitting-data'
import { SwipeRow } from '#/components/phone/swipe-row'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { friendExpensesQuery, groupExpensesQuery } from '#/lib/budget'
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
  effectOf,
  friendPeople,
  groupPeople,
  memberBalances,
  nameOf,
  rowFromExpense,
  settleUp,
} from '#/lib/split'
import { choiceText, shownLines } from '#/lib/split-lines'
import { cn } from '#/lib/utils'
import type { EntryMode, ScopeInfo } from '#/components/phone/quick-entry'
import type { Budget } from '#/lib/budget'
import type { People, SharedExpense, SplitRow, Transfer } from '#/lib/split'

const BACK = { to: '/friends' } as const

/** The shared expenses with one friend (ADR-181, ADR-234). */
export function PhoneFriend({ friendId }: { friendId: string }) {
  const { user, budgets } = usePhoneFrame()
  const expenses = useQuery(friendExpensesQuery(friendId))
  const parties = useParties()
  const navigate = useNavigate()
  const [setup, setSetup] = useState(false)
  const friend = expenses.data?.friend
  // Each friend says which budget it is recorded in (ADR-129).
  const budget = budgets.find((b) => b.id === friend?.budgetId)
  if (!expenses.data || !friend || !budget)
    return (
      <Waiting
        error={expenses.error}
        lost={expenses.data !== undefined && !budget}
      />
    )
  return (
    <PhoneExpenses
      budget={budget}
      scope={{
        scope: { kind: 'friend', id: friendId },
        name: friend.displayName,
        people: friendPeople(user.id, friend),
      }}
      expenses={expenses.data.expenses}
      note={friend.placeholder ? '還沒有帳號，只有你看得到這些分帳' : undefined}
      onSetup={() => setSetup(true)}
    >
      <FriendSheet
        parties={parties}
        id={friendId}
        open={setup}
        onOpenChange={setSetup}
        onDeleted={() => void navigate({ ...BACK, replace: true })}
      />
    </PhoneExpenses>
  )
}

/** A group's shared expenses (ADR-181, ADR-234). */
export function PhoneGroup({ groupId }: { groupId: string }) {
  const { user, budgets } = usePhoneFrame()
  const expenses = useQuery(groupExpensesQuery(groupId))
  const parties = useParties()
  const navigate = useNavigate()
  const [setup, setSetup] = useState(false)
  const group = expenses.data?.group
  const budget = budgets.find((b) => b.id === group?.budgetId)
  if (!expenses.data || !group || !budget)
    return (
      <Waiting
        error={expenses.error}
        lost={expenses.data !== undefined && !budget}
      />
    )
  // Invited and not answered yet: the expenses only to read (ADR-220).
  const invited = group.members.some((m) => m.userId === user.id && m.pending)
  return (
    <PhoneExpenses
      budget={budget}
      scope={{
        scope: { kind: 'group', id: groupId },
        name: group.name,
        people: groupPeople(user.id, group),
      }}
      expenses={expenses.data.expenses}
      note={
        invited
          ? '你還沒加入這個群組，在分帳頁接受邀請後才能修改'
          : group.archived
            ? '已封存，只能看'
            : undefined
      }
      readOnly={invited || group.archived}
      onSetup={invited ? undefined : () => setSetup(true)}
    >
      <GroupSheet
        parties={parties}
        id={groupId}
        minorUnits={budget.minorUnits}
        open={setup}
        onOpenChange={setSetup}
        onDeleted={() => void navigate({ ...BACK, replace: true })}
      />
    </PhoneExpenses>
  )
}

function Waiting({ error, lost }: { error: unknown; lost: boolean }) {
  return (
    <PhonePage title="分帳" back={BACK}>
      {error ? (
        <PageError error={error} />
      ) : lost ? (
        <Empty>記這些分帳的帳本已經不在了。</Empty>
      ) : (
        <LoadingRows />
      )}
    </PhonePage>
  )
}

/**
 * Who owes what and who pays whom, then the expenses newest first: a tap
 * opens one, swiping left deletes it, the tab bar's ＋ adds one here.
 * Each change is saved at once through the friend's or group's batch.
 */
function PhoneExpenses({
  budget,
  scope,
  expenses,
  note,
  readOnly = false,
  onSetup,
  children,
}: {
  budget: Budget
  scope: ScopeInfo
  expenses: Array<SharedExpense>
  note?: string
  readOnly?: boolean
  onSetup?: () => void
  /** The sheets of its settings. */
  children: React.ReactNode
}) {
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<EntryMode | null>(null)
  const [balancesOpen, setBalancesOpen] = useState(false)
  const { people } = scope
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const today = isoDate(new Date())

  const rows = expenses.map((x) => rowFromExpense(x, people))
  const balances = memberBalances(rows, people)
  const mine = balances.get(people.me) ?? 0
  const transfers = settleUp(balances, people)
  const isMine = (t: Transfer) => t.from === people.me || t.to === people.me
  const ours = transfers.filter(isMine)
  const others = transfers.length - ours.length
  const lines = shownLines(rows).toSorted((a, b) =>
    b.date.localeCompare(a.date),
  )
  const days: Array<{ date: string; rows: Array<SplitRow> }> = []
  for (const r of lines) {
    const last = days.at(-1)
    if (last && last.date === r.date) last.rows.push(r)
    else days.push({ date: r.date, rows: [r] })
  }

  function open(row: SplitRow) {
    if (readOnly) return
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
      say(OFFLINE, 'error')
    }
  }

  const add = () =>
    setMode({
      kind: 'expense',
      scope,
      row: null,
      initial: newSharedEntry(crypto.randomUUID(), today, scope.scope, people),
    })
  usePageAdd(readOnly ? null : add)

  const settle = (t: Transfer) =>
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

  return (
    <PhonePage
      title={scope.name}
      back={BACK}
      actions={
        onSetup && (
          <BarButton
            label={people.friend ? '朋友設定' : '群組設定'}
            onClick={onSetup}
          >
            <SettingsIcon />
          </BarButton>
        )
      }
    >
      <div className="border-b border-rule px-4 pt-3 pb-3">
        <p
          className={cn(
            'text-xl font-semibold',
            mine > 0 && 'text-positive',
            mine < 0 && 'text-destructive',
          )}
        >
          {balanceText(mine, people, money)}
        </p>
        {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
        {ours.map((t) => (
          <div
            key={`${t.from}:${t.to}`}
            className="mt-2 flex min-h-11 items-center justify-between gap-3"
          >
            <TransferText transfer={t} people={people} money={money} />
            {!readOnly && (
              <Button
                variant="outline"
                className="h-11"
                onClick={() => settle(t)}
              >
                記還款
              </Button>
            )}
          </div>
        ))}
        {!people.friend && transfers.length > 0 && (
          <button
            type="button"
            onClick={() => setBalancesOpen(true)}
            className="-mb-2 h-11 text-sm text-kraft-ink"
          >
            {others > 0
              ? `看每個人的餘額，另有 ${others} 筆`
              : '看每個人的餘額'}
          </button>
        )}
      </div>

      {days.length === 0 && (
        <Empty
          action={
            !readOnly && (
              <Button className="h-11" onClick={add}>
                <PlusIcon />
                記第一筆
              </Button>
            )
          }
        >
          還沒有分帳。
        </Empty>
      )}
      {days.map((day) => (
        <section key={day.date}>
          <ListHeading>{dayLabel(day.date, today)}</ListHeading>
          {day.rows.map((row) => (
            <SwipeRow
              key={row.id}
              onTap={() => open(row)}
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
              <Expense row={row} people={people} minorUnits={mu} />
            </SwipeRow>
          ))}
        </section>
      ))}

      <BottomSheet
        open={balancesOpen}
        onOpenChange={setBalancesOpen}
        title="每個人的餘額"
        description="正的是別人要給他，負的是他要給別人。"
      >
        <ul className="border-t border-rule">
          {people.members.map((m) => (
            <li
              key={m.id}
              className="flex h-12 items-center justify-between gap-3 border-b border-rule px-4"
            >
              <span className="truncate">{m.name}</span>
              <Amount
                value={balances.get(m.id) ?? 0}
                minorUnits={mu}
                className={cn(
                  (balances.get(m.id) ?? 0) > 0 && 'amount-positive',
                )}
              />
            </li>
          ))}
        </ul>
        <h3 className="px-4 pt-5 pb-1.5 text-xs font-medium text-muted-foreground">
          這樣付就結清了
        </h3>
        <ul className="px-4 pb-4">
          {transfers.map((t) => (
            <li
              key={`${t.from}:${t.to}`}
              className="flex min-h-11 items-center gap-3"
            >
              <TransferText transfer={t} people={people} money={money} />
            </li>
          ))}
        </ul>
      </BottomSheet>
      {children}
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
    </PhonePage>
  )
}

/** Who pays whom, and how much. */
function TransferText({
  transfer: t,
  people,
  money,
}: {
  transfer: Transfer
  people: People
  money: (n: number) => string
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm">
      <span className="truncate">{nameOf(people, t.from)}</span>
      <ArrowRightIcon
        className="size-4 shrink-0 text-muted-foreground"
        aria-label="付給"
      />
      <span className="truncate">{nameOf(people, t.to)}</span>
      <span className="amount shrink-0 text-base">{money(t.amount)}</span>
    </span>
  )
}

/** One expense or settlement: what it was, the total, what it left the user. */
function Expense({
  row,
  people,
  minorUnits,
}: {
  row: SplitRow
  people: People
  minorUnits: number
}) {
  const effect = row.settlement ? 0 : (effectOf(row, people) ?? 0)
  const title = row.settlement
    ? choiceText(row, people)
    : row.payee || row.description || '（沒有說明）'
  const detail = [
    row.settlement ? '還款' : choiceText(row, people),
    row.payee && row.description ? row.description : null,
    changedByText(row, people) || null,
  ]
    .filter(Boolean)
    .join('，')
  return (
    <div className="flex min-h-15 items-center gap-3 px-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate">{title}</div>
        <div className="truncate text-xs text-muted-foreground">{detail}</div>
      </div>
      <div className="flex shrink-0 flex-col items-end">
        <Amount value={row.total ?? 0} minorUnits={minorUnits} />
        {effect !== 0 && (
          <span
            className={cn(
              'text-xs',
              effect > 0 ? 'text-positive' : 'text-destructive',
            )}
          >
            {effect > 0 ? '欠我 ' : '我欠 '}
            <span className="amount">
              {formatAmount(Math.abs(effect), minorUnits)}
            </span>
          </span>
        )}
      </div>
    </div>
  )
}
