import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  CardFields,
  limitGroupsFor,
  parseCardFields,
} from '#/components/cards/card-settings'
import { AlignStep, useInvalidateLoan } from '#/components/loans/loan-dialog'
import { LoanFields } from '#/components/loans/loan-fields'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  FieldButton,
  FieldGroup,
  FieldInput,
  FieldSwitch,
  SaveBar,
} from '#/components/phone/fields'
import { Chips } from '#/components/phone/page'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { OFFLINE, plainDay, problemText } from '#/components/phone/saving'
import { AmountSheet, ConfirmSheet, DateSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import {
  balanceLabel,
  balancePatch,
  isDebt,
  kindOptions,
  kindPatch,
  newAccountRow,
  onBudgetOf,
  openingCellPatch,
  rowFromAccount,
  termsBegun,
  toAccountInput,
  validateAccount,
} from '#/lib/accounts'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountsQuery,
  loanQuery,
  onBudgetChoice,
  summaryQuery,
} from '#/lib/budget'
import {
  NO_GROUP,
  cardValuesOf,
  newGroupLabel,
  newNameOptions,
  takeGroup,
} from '#/lib/card-lines'
import { checkGap, loanFieldValues } from '#/lib/loan'
import { amountInputValue, formatAmount, groupAmountText } from '#/lib/money'
import { isoDate, rank } from '#/lib/register'
import type { QueryClient } from '@tanstack/react-query'
import type { PickerOption } from '#/components/phone/picker-sheet'
import type { AccountInput, AccountRow } from '#/lib/accounts'
import type { Account, Budget } from '#/lib/budget'
import type { CardValues, LimitGroup } from '#/lib/card-lines'
import type { LoanDetails } from '#/lib/loan'

/** Saves accounts through the accounts page's batch; an error message, or null. */
export async function accountBatch(
  queryClient: QueryClient,
  budgetId: string,
  body: { upserts: Array<AccountInput>; deletes: Array<string> },
): Promise<string | null> {
  const { data, error, response } = await api.POST(
    '/budgets/{budgetId}/accounts/batch',
    { params: { path: { budgetId } }, body },
  )
  if (response.status === 422 && error && 'errors' in error)
    return problemText(error.errors.at(0))
  if (!data) return apiErrorMessage(error)
  await Promise.all(
    [
      accountsQuery(budgetId).queryKey,
      summaryQuery(budgetId).queryKey,
      ['budget-month', budgetId],
      ['register', budgetId],
      ['upcoming', budgetId],
      ['get', '/budgets/{budgetId}/accounts/{accountId}/statements'],
      ['loan', budgetId],
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  )
  return null
}

/**
 * What the picker of a card's group offers: none, the groups there are,
 * and the name typed as the new one of the group it is in (a new group of
 * that name is the sheet's own first line).
 */
function groupChoices(
  card: CardValues,
  query: string,
  groups: Map<string, LimitGroup>,
): Array<PickerOption> {
  const money = (limit: string) =>
    limit ? `共用 ${groupAmountText(limit)}` : ''
  const choices = [
    { id: NO_GROUP, label: NO_GROUP },
    ...[...groups.values()].map((g) => ({
      id: g.name,
      label: g.name,
      hint: money(g.limit),
    })),
  ]
  return [
    ...newNameOptions(card, query, groups)
      .slice(1)
      .map((o) => ({ id: o.value, label: o.label })),
    ...rank(choices, query.trim(), (o) => o.label),
  ]
}

/** The grid's words without the keys it names. */
const plain = (message: string) =>
  message
    .replace(/：改用 :close.*$/, '，可以改成關閉')
    .replace(/（[^）]*:[^）]*）/g, '')

/**
 * An account added or changed on the phone (ADR-234): its name and kind,
 * where it starts, a card's statement days and a loan's terms, in one form
 * over the accounts page's own rows and rules (`accounts.ts`).
 */
export function AccountSheet({
  budget,
  account,
  accounts,
  open,
  onOpenChange,
  onDeleted,
}: {
  budget: Budget
  /** The account changed; null for a new one. */
  account: Account | null
  /** Every account kept by hand, for their names and order. */
  accounts: Array<Account>
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted?: () => void
}) {
  /** A loan whose saved terms disagree with what its account owes. */
  const [align, setAlign] = useState<{
    account: Account
    loan: LoanDetails
  } | null>(null)
  const invalidateLoan = useInvalidateLoan(budget.id)
  return (
    <>
      <BottomSheet
        open={open}
        onOpenChange={onOpenChange}
        title={account ? '帳戶設定' : '新增帳戶'}
        size="tall"
      >
        {open && (
          <AccountForm
            budget={budget}
            account={account}
            accounts={accounts}
            onClose={() => onOpenChange(false)}
            onDeleted={onDeleted}
            onAlign={(a, loan) => setAlign({ account: a, loan })}
          />
        )}
      </BottomSheet>
      {align && (
        <AlignStep
          budget={budget}
          account={align.account}
          loan={align.loan}
          onDone={() => {
            setAlign(null)
            void invalidateLoan()
          }}
        />
      )}
    </>
  )
}

type Asking =
  | 'balance'
  | 'billed'
  | 'unbilled'
  | 'date'
  | 'group'
  | 'delete'
  | null

function AccountForm({
  budget,
  account,
  accounts,
  onClose,
  onDeleted,
  onAlign,
}: {
  budget: Budget
  account: Account | null
  accounts: Array<Account>
  onClose: () => void
  onDeleted?: () => void
  onAlign: (account: Account, loan: LoanDetails) => void
}) {
  const queryClient = useQueryClient()
  const today = isoDate(new Date())
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const [row, setRow] = useState<AccountRow>(() =>
    account
      ? rowFromAccount(account)
      : newAccountRow(crypto.randomUUID(), today),
  )
  const [card, setCard] = useState(() =>
    cardValuesOf(account?.card ?? null, mu),
  )
  const groups = limitGroupsFor(card, accounts, mu)
  /** A loan's terms are shown once asked for: most forms do without. */
  const [terms, setTerms] = useState(false)
  const [asking, setAsking] = useState<Asking>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const change = (patch: Partial<AccountRow> | string) => {
    if (typeof patch === 'string') return setProblem(patch)
    setProblem('')
    setRow((r) => ({ ...r, ...patch }))
  }
  /** The card in the group picked, by its name or an option's label (ADR-248). */
  const pickGroup = (value: string) => {
    const next = takeGroup(card, value, groups)
    if (typeof next === 'string') return setProblem(next)
    setProblem('')
    setCard(next)
  }
  const owed = (n: number) => money(isDebt(row.kind) ? -n : n)
  const ask = (what: Asking) => (o: boolean) => setAsking(o ? what : null)

  async function openTerms() {
    if (account) {
      const loan = await queryClient.fetchQuery(
        loanQuery(budget.id, account.id),
      )
      change({ loan: loanFieldValues(loan?.terms ?? null, mu, today) })
    } else change({ loan: loanFieldValues(null, mu, today) })
    setTerms(true)
  }

  async function save() {
    let next = row
    if (row.kind === 'credit_card') {
      const settings = parseCardFields(card, mu)
      if (typeof settings === 'string') return setProblem(settings)
      if (settings === null && account?.card)
        return setProblem('結帳日和繳款截止日都要填')
      next = { ...row, card: settings }
    }
    if (next.loan && !account && !termsBegun(next.loan))
      next = { ...next, loan: null }
    const mine = accounts.map(rowFromAccount)
    const found = validateAccount(next, [...mine, next], mu)
    if (found) return setProblem(plain(found.message))
    const order =
      account?.sortOrder ??
      accounts.reduce((m, a) => Math.max(m, a.sortOrder + 1), 0)
    setBusy(true)
    try {
      const error = await accountBatch(queryClient, budget.id, {
        upserts: [toAccountInput(next, order, mu)],
        deletes: [],
      })
      if (error) return setProblem(error)
      onClose()
      say(account ? '帳戶已儲存' : `已新增「${next.name.trim()}」`)
      if (next.loan) {
        const [loan, list] = await Promise.all([
          queryClient.fetchQuery({
            ...loanQuery(budget.id, next.id),
            staleTime: 0,
          }),
          queryClient.fetchQuery(accountsQuery(budget.id)),
        ])
        const saved = list.find((a) => a.id === next.id)
        if (loan && saved && checkGap(loan.check) !== 0) onAlign(saved, loan)
      }
    } catch {
      setProblem(OFFLINE)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      const error = await accountBatch(queryClient, budget.id, {
        upserts: [],
        deletes: [row.id],
      })
      if (error) {
        setAsking(null)
        return setProblem(error)
      }
      onClose()
      onDeleted?.()
      say(`已刪除「${row.name}」`)
    } catch {
      setProblem(OFFLINE)
    } finally {
      setBusy(false)
    }
  }

  const choose = onBudgetChoice(row.kind) === 'choose'
  return (
    <>
      <FieldGroup>
        <FieldInput
          label="名稱"
          value={row.name}
          maxLength={64}
          placeholder="例如：玉山銀行"
          onChange={(e) => change({ name: e.target.value })}
        />
        {!account && (
          <div className="border-b border-rule px-4 py-3">
            <Chips
              label="類型"
              value={row.kind}
              options={kindOptions.map((k) => ({
                value: k.value,
                label: k.label,
              }))}
              onChange={(kind) => change(kindPatch(row, kind))}
              className="flex-wrap"
            />
          </div>
        )}
        {!account && choose && (
          <FieldSwitch
            label="計入預算"
            detail="裡面的錢可以分配到預算。只想記餘額、不想動用的戶頭就關掉。"
            checked={onBudgetOf(row.kind, row.onBudget)}
            onChange={(onBudget) => change({ onBudget })}
          />
        )}
      </FieldGroup>

      {!account && (
        <FieldGroup
          title="從哪裡開始"
          note={
            isDebt(row.kind)
              ? '欠多少就填多少，不用負號。'
              : '這天結束時戶頭裡有多少錢，之後從這裡開始記。'
          }
        >
          {row.kind === 'credit_card' ? (
            <>
              <FieldButton
                label="本期帳單"
                value={row.openingBilled ? owed(row.openingBilled) : ''}
                placeholder="0"
                onClick={() => setAsking('billed')}
              />
              <FieldButton
                label="未出帳金額"
                value={
                  row.openingBalance - row.openingBilled
                    ? owed(row.openingBalance - row.openingBilled)
                    : ''
                }
                placeholder="0"
                onClick={() => setAsking('unbilled')}
              />
            </>
          ) : (
            <FieldButton
              label={balanceLabel(row.kind)}
              value={row.openingBalance ? owed(row.openingBalance) : ''}
              placeholder="0"
              onClick={() => setAsking('balance')}
            />
          )}
          <FieldButton
            label="哪一天的餘額"
            value={plainDay(row.openingDate, today)}
            onClick={() => setAsking('date')}
          />
        </FieldGroup>
      )}

      {row.kind === 'credit_card' && (
        <FieldGroup title="帳單">
          <div className="p-4">
            <CardFields
              budgetId={budget.id}
              minorUnits={mu}
              values={card}
              onPickGroup={() => setAsking('group')}
              onChange={(v) => {
                setCard(v)
                setProblem('')
              }}
            />
          </div>
        </FieldGroup>
      )}

      {row.kind === 'loan' && (
        <FieldGroup
          title="貸款條件"
          note={
            terms
              ? undefined
              : '照銀行的契約填，每期還款就會自動拆成本金和利息。'
          }
        >
          {terms && row.loan ? (
            <div className="p-4">
              <LoanFields
                budgetId={budget.id}
                minorUnits={mu}
                values={row.loan}
                onChange={(loan) => change({ loan })}
                problem={null}
              />
            </div>
          ) : (
            <FieldButton
              label="撥款金額、期數和利率"
              placeholder={account ? '查看和修改' : '填寫'}
              onClick={() => void openTerms()}
            />
          )}
        </FieldGroup>
      )}

      {account && (
        <FieldGroup>
          <FieldSwitch
            label="關閉帳戶"
            detail={
              !account.closed && account.balance !== 0
                ? '餘額是 0 才能關閉'
                : '不再用的帳戶：記帳時不會出現，過去的交易都留著。'
            }
            checked={row.closed}
            disabled={!account.closed && account.balance !== 0}
            onChange={(closed) => change({ closed })}
          />
          {!account.hasActivity && (
            <button
              type="button"
              onClick={() => setAsking('delete')}
              className="flex h-13 w-full items-center border-b border-rule px-4 text-destructive active:bg-accent"
            >
              刪除帳戶
            </button>
          )}
        </FieldGroup>
      )}

      <SaveBar problem={problem} busy={busy} onSave={() => void save()} />

      <AmountSheet
        open={asking === 'balance'}
        onOpenChange={ask('balance')}
        title={balanceLabel(row.kind)}
        initial={
          row.openingBalance
            ? amountInputValue(Math.abs(row.openingBalance), mu)
            : ''
        }
        minorUnits={mu}
        onDone={(text) => {
          const patch = balancePatch(row, text || '0', mu)
          if (typeof patch === 'string') return patch
          change(patch)
        }}
      />
      {(['billed', 'unbilled'] as const).map((which) => {
        const key = which === 'billed' ? 'openingBilled' : 'openingUnbilled'
        const now =
          which === 'billed'
            ? row.openingBilled
            : row.openingBalance - row.openingBilled
        return (
          <AmountSheet
            key={which}
            open={asking === which}
            onOpenChange={ask(which)}
            title={which === 'billed' ? '本期帳單' : '未出帳金額'}
            description={
              which === 'billed'
                ? '最近一期帳單上還沒繳的金額'
                : '結帳日之後刷的，還沒出現在帳單上'
            }
            initial={now ? amountInputValue(Math.abs(now), mu) : ''}
            minorUnits={mu}
            onDone={(text) => {
              const patch = openingCellPatch(
                row,
                { key, label: '', opening: true },
                text || '0',
                mu,
                new Date(),
              )
              if (typeof patch === 'string') return patch
              change(patch)
            }}
          />
        )
      })}
      <DateSheet
        open={asking === 'date'}
        onOpenChange={ask('date')}
        title="哪一天的餘額"
        value={row.openingDate}
        today={today}
        onPick={(openingDate) => change({ openingDate })}
      />
      <PickerSheet
        open={asking === 'group'}
        onOpenChange={ask('group')}
        title="額度群組"
        description="同一家銀行的卡共用一個信用額度"
        selected={card.groupName || NO_GROUP}
        options={(query) => groupChoices(card, query, groups)}
        onPick={pickGroup}
        fresh={(query) =>
          newNameOptions(card, query, groups).length > 0 ? query.trim() : null
        }
        onFresh={(name) => pickGroup(newGroupLabel(name))}
        searchPlaceholder={
          card.groupId ? '搜尋，或輸入新的名字' : '搜尋，或輸入新群組的名字'
        }
      />
      <ConfirmSheet
        open={asking === 'delete'}
        onOpenChange={ask('delete')}
        title={`刪除「${row.name}」？`}
        confirmLabel="刪除"
        busy={busy}
        onConfirm={() => void remove()}
      >
        這個帳戶還沒有交易，刪除後不會影響預算。
      </ConfirmSheet>
    </>
  )
}
