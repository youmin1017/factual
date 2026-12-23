import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { FieldButton, FieldGroup, FormError } from '#/components/phone/fields'
import { CategorySheet, PickerSheet } from '#/components/phone/picker-sheet'
import { OFFLINE, dayLabel, transactionBatch } from '#/components/phone/saving'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { ledgerChanged } from '#/lib/budget'
import { formatAmount } from '#/lib/money'
import {
  categoryCells,
  categoryChoices,
  entryAccounts,
} from '#/lib/quick-entry'
import { isoDate } from '#/lib/register'
import { reviewInput, reviewParts } from '#/lib/review'
import type { Account, Budget } from '#/lib/budget'
import type { Context, Row, Transaction } from '#/lib/register'

/**
 * A transaction splitting recorded (ADR-221, ADR-234): what it is, the
 * category of the user's share and the account that paid, which are theirs
 * to say, and 確認 for one others recorded.
 */
export function ReviewSheet({
  budget,
  accounts,
  ctx,
  row,
  onClose,
}: {
  budget: Budget
  accounts: Array<Account>
  ctx: Context
  row: Row | null
  onClose: () => void
}) {
  // The last one stays while the sheet slides out.
  const [kept, setKept] = useState(row)
  if (row && kept !== row) setKept(row)
  const tx = (row ?? kept)?.base ?? null
  return (
    <BottomSheet
      open={row !== null}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={tx?.payeeName || tx?.note || '分帳'}
      description={
        !tx
          ? undefined
          : reviewParts(tx, ctx).payment
            ? '別人記的分帳，是你付的錢：選了付款帳戶就確認。'
            : tx.needsReview
              ? '別人記的分帳，看過沒問題就確認。'
              : undefined
      }
    >
      {tx && (
        <Review
          key={tx.id}
          budget={budget}
          accounts={accounts}
          ctx={ctx}
          tx={tx}
          onClose={onClose}
        />
      )}
    </BottomSheet>
  )
}

function Review({
  budget,
  accounts,
  ctx,
  tx,
  onClose,
}: {
  budget: Budget
  accounts: Array<Account>
  ctx: Context
  tx: Transaction
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { categories, payment } = reviewParts(tx, ctx)
  const [chosen, setChosen] = useState<Record<string, string | undefined>>({})
  const [paidFrom, setPaidFrom] = useState<string | null>(null)
  /** The entry whose category is picked, or the account that paid. */
  const [picking, setPicking] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const money = (n: number) => formatAmount(n, budget.minorUnits)
  const changed = paidFrom !== null || Object.keys(chosen).length > 0
  // It waits until the account that paid is named (ADR-239).
  const unnamed = payment !== null && paidFrom === null
  const today = isoDate(new Date())
  // Whom it is with: the friend's or the group's own account.
  const party = tx.entries
    .map((e) => accounts.find((a) => a.id === e.accountId))
    .find((a) => a?.friendId || a?.groupId)
  const cells = (q: string) => categoryCells(categoryChoices(ctx, 'out', q))

  async function save() {
    setBusy(true)
    try {
      const error = await transactionBatch(budget.id, {
        upserts: [
          reviewInput(tx, { categories: chosen, accountId: paidFrom }, ctx),
        ],
        deletes: [],
      })
      if (error) return setProblem(error)
      await ledgerChanged(queryClient, budget.id)
      onClose()
      say(
        unnamed
          ? '已儲存，還要選付款帳戶才算確認'
          : tx.needsReview
            ? '已確認'
            : '已儲存',
      )
    } catch {
      setProblem(OFFLINE)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="flex items-baseline justify-between gap-3 px-4 pb-3 text-sm text-muted-foreground">
        <span>
          {dayLabel(tx.date, today)}
          {tx.note && tx.note !== tx.payeeName && `，${tx.note}`}
        </span>
      </div>
      <FieldGroup>
        {categories.map((c) => (
          <FieldButton
            key={c.id}
            label={`我的份 ${money(-c.amount)}`}
            value={ctx.categories.get(chosen[c.id] ?? c.categoryId)?.path}
            onClick={() => setPicking(c.id)}
          />
        ))}
        {payment && (
          <FieldButton
            label={
              payment.amount < 0
                ? `我付了 ${money(-payment.amount)}`
                : `我收到 ${money(payment.amount)}`
            }
            value={paidFrom ? ctx.accounts.get(paidFrom)?.name : ''}
            placeholder="哪個帳戶"
            onClick={() => setPicking('account')}
          />
        )}
        {party && (
          <div className="flex h-13 items-center justify-between gap-3 border-b border-rule px-4">
            <span className="truncate text-sm text-muted-foreground">
              和{party.name}的往來
            </span>
            <Amount
              value={tx.entries
                .filter((e) => e.accountId === party.id)
                .reduce((s, e) => s + e.amount, 0)}
              minorUnits={budget.minorUnits}
            />
          </div>
        )}
      </FieldGroup>
      <div className="space-y-1 px-4 pt-2 pb-3">
        <FormError>{problem}</FormError>
        <Button
          className="h-12 w-full text-base"
          disabled={busy || (!changed && !unnamed && !tx.needsReview)}
          onClick={() =>
            unnamed && !changed ? setPicking('account') : void save()
          }
        >
          {busy
            ? '儲存中…'
            : unnamed
              ? changed
                ? '儲存'
                : '選付款帳戶'
              : tx.needsReview
                ? '確認'
                : '儲存'}
        </Button>
        {party && (
          <Link
            to={party.friendId ? '/friends/$friendId' : '/groups/$groupId'}
            params={{
              friendId: party.friendId ?? '',
              groupId: party.groupId ?? '',
            }}
            className="flex h-12 items-center justify-center text-sm text-kraft-ink"
          >
            日期和金額在分帳頁修改
          </Link>
        )}
      </div>
      <CategorySheet
        open={picking !== null && picking !== 'account'}
        onOpenChange={(o) => {
          if (!o) setPicking(null)
        }}
        title="我的份類別"
        selected={
          picking
            ? (chosen[picking] ??
              categories.find((c) => c.id === picking)?.categoryId)
            : null
        }
        options={cells('')}
        search={cells}
        onPick={(id) => {
          if (picking) setChosen((was) => ({ ...was, [picking]: id }))
        }}
      />
      <PickerSheet
        open={picking === 'account'}
        onOpenChange={(o) => setPicking(o ? 'account' : null)}
        title="哪個帳戶"
        selected={paidFrom}
        options={() =>
          entryAccounts(ctx)
            .filter((a) => a.onBudget)
            .map((a) => ({
              id: a.id,
              label: a.name,
              hint: money(accounts.find((x) => x.id === a.id)?.balance ?? 0),
            }))
        }
        onPick={setPaidFrom}
      />
    </>
  )
}
