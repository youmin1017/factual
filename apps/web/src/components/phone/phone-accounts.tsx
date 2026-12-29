import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowUpDownIcon,
  LayersIcon,
  PlusIcon,
  SettingsIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { AccountSheet, accountBatch } from '#/components/phone/account-form'
import {
  BarButton,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
} from '#/components/phone/page'
import { ReorderSheet } from '#/components/phone/reorder-sheet'
import { OFFLINE } from '#/components/phone/saving'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { isCardGroup, keepTogether, withCardGroups } from '#/lib/account-groups'
import { cardText, rowFromAccount, toAccountInput } from '#/lib/accounts'
import {
  accountKindLabel,
  accountsQuery,
  splittingKind,
  summaryQuery,
} from '#/lib/budget'
import { cn } from '#/lib/utils'
import type { Account, Budget } from '#/lib/budget'

/**
 * The accounts on the phone (ADR-234): what each holds, a tap opening its
 * register; added and changed in a form, put in order by dragging. Cards
 * sharing a limit are under their group's name (ADR-252).
 */
export function PhoneAccounts({ budget }: { budget: Budget }) {
  const queryClient = useQueryClient()
  const accounts = useQuery(accountsQuery(budget.id))
  const summary = useQuery(summaryQuery(budget.id))
  /** The account in the form; 'new' for a new one. */
  const [editing, setEditing] = useState<string | null>(null)
  const [ordering, setOrdering] = useState(false)
  const [busy, setBusy] = useState(false)
  const owner = budget.role === 'owner'
  const mu = budget.minorUnits

  // In the order the server lists them, cards of a group together.
  const mine = (accounts.data ?? []).filter((a) => !splittingKind(a.kind))
  const open = mine.filter((a) => !a.closed)
  const shared = (accounts.data ?? []).filter((a) => splittingKind(a.kind))
  const groups = [
    {
      title: '預算內',
      list: open.filter((a) => a.onBudget),
      total: summary.data?.onBudgetBalance,
    },
    {
      title: '預算外',
      list: open.filter((a) => !a.onBudget),
      total: summary.data?.offBudgetBalance,
    },
    { title: '分帳往來', list: shared, total: undefined },
    {
      title: '已關閉',
      list: mine.filter((a) => a.closed),
      total: undefined,
    },
  ].filter((g) => g.list.length > 0)

  /** Cards sharing a limit keep together: a group goes where its card is put. */
  function arrange(ids: Array<string>, id: string, dir: 1 | -1) {
    const group = new Map(open.map((a) => [a.id, a.card?.limitGroupId ?? null]))
    return keepTogether(
      ids.map((i) => ({ id: i })),
      (l) => group.get(l.id) ?? null,
      new Set([id]),
      dir,
    ).map((l) => l.id)
  }

  const line = (a: Account, grouped = false) => (
    <Line
      key={a.id}
      account={a}
      budget={budget}
      grouped={grouped}
      onEdit={
        owner && !splittingKind(a.kind) ? () => setEditing(a.id) : undefined
      }
    />
  )

  async function reorder(ids: Array<string>) {
    const place = new Map(ids.map((id, i) => [id, i]))
    // The closed ones keep their places after the ones in use.
    const order = [
      ...open.toSorted(
        (a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0),
      ),
      ...mine.filter((a) => a.closed),
    ]
    const moved = order.flatMap((a, i) =>
      a.sortOrder === i ? [] : [toAccountInput(rowFromAccount(a), i, mu)],
    )
    setBusy(true)
    try {
      const error = await accountBatch(queryClient, budget.id, {
        upserts: moved,
        deletes: [],
      })
      if (error) return say(error, 'error')
      setOrdering(false)
      say('順序已儲存')
    } catch {
      say(OFFLINE, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <PhonePage
      title="帳戶"
      back={{ to: '/more' }}
      actions={
        owner && (
          <>
            {open.length > 1 && (
              <BarButton label="調整順序" onClick={() => setOrdering(true)}>
                <ArrowUpDownIcon />
              </BarButton>
            )}
            <BarButton label="新增帳戶" onClick={() => setEditing('new')}>
              <PlusIcon />
            </BarButton>
          </>
        )
      }
      hint={
        <>
          點帳戶看它的明細，點右邊的齒輪改名稱、帳單或貸款設定。預算內的錢可以分配到預算；預算外只記餘額，例如投資和貸款。
          {!owner && '只有帳本的擁有者能修改帳戶。'}
        </>
      }
    >
      {accounts.isError ? (
        <PageError error={accounts.error} />
      ) : !accounts.data ? (
        <LoadingRows />
      ) : mine.length === 0 ? (
        <Empty
          action={
            owner && (
              <Button className="h-11" onClick={() => setEditing('new')}>
                <PlusIcon />
                新增帳戶
              </Button>
            )
          }
        >
          還沒有帳戶。加一個銀行戶頭或現金，就能開始記帳。
        </Empty>
      ) : (
        groups.map((g) => (
          <section key={g.title}>
            <ListHeading
              end={
                g.total !== undefined && (
                  <Amount value={g.total} minorUnits={mu} />
                )
              }
            >
              {g.title}
            </ListHeading>
            <ul>
              {withCardGroups(g.list).map((a) =>
                isCardGroup(a) ? (
                  <li key={a.id}>
                    <p className="flex items-center gap-2 border-b border-rule py-2 pr-4 pl-4 text-xs text-muted-foreground">
                      <LayersIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        {a.name}，{a.accounts.length} 張共用額度
                      </span>
                      <Amount
                        value={a.accounts.reduce((n, c) => n + c.balance, 0)}
                        minorUnits={mu}
                      />
                    </p>
                    <ul>{a.accounts.map((c) => line(c, true))}</ul>
                  </li>
                ) : (
                  line(a)
                ),
              )}
            </ul>
          </section>
        ))
      )}
      <AccountSheet
        budget={budget}
        account={mine.find((a) => a.id === editing) ?? null}
        accounts={mine}
        open={editing !== null}
        onOpenChange={(o) => {
          if (!o) setEditing(null)
        }}
      />
      <ReorderSheet
        open={ordering}
        onOpenChange={setOrdering}
        title="帳戶的順序"
        description="按住右邊的把手上下拖。選帳戶時也照這個順序；共用額度的卡會排在一起。"
        items={open.map((a) => ({
          id: a.id,
          label: a.name,
          note: a.card?.limitGroupName ?? undefined,
        }))}
        arrange={arrange}
        busy={busy}
        onSave={(ids) => void reorder(ids)}
      />
    </PhonePage>
  )
}

function Line({
  account: a,
  budget,
  grouped,
  onEdit,
}: {
  account: Account
  budget: Budget
  /** Whether it is under its group's name, set in below it. */
  grouped: boolean
  onEdit?: () => void
}) {
  const detail = [
    splittingKind(a.kind) ? null : accountKindLabel(a.kind),
    a.card ? cardText(a.card) : null,
    a.reviewCount > 0 ? `${a.reviewCount} 筆待確認` : null,
  ].filter(Boolean)
  return (
    <li className="flex items-stretch border-b border-rule">
      <Link
        to="/b/$budgetId/accounts/$accountId"
        params={{ budgetId: budget.id, accountId: a.id }}
        className={cn(
          'flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 pl-4 active:bg-accent',
          grouped && 'pl-9.5',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate">{a.name}</span>
          {detail.length > 0 && (
            <span className="block truncate text-xs text-muted-foreground">
              {detail.join('，')}
            </span>
          )}
        </span>
        <Amount
          value={a.balance}
          minorUnits={budget.minorUnits}
          className={onEdit ? undefined : 'pr-4'}
        />
      </Link>
      {onEdit && (
        <button
          type="button"
          aria-label={`${a.name}的設定`}
          onClick={onEdit}
          className="flex w-13 shrink-0 items-center justify-center text-muted-foreground active:bg-accent"
        >
          <SettingsIcon className="size-4.5" />
        </button>
      )}
    </li>
  )
}
