import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRightIcon } from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { statementStates } from '#/components/cards/statement-summary'
import { useInvalidateLoan } from '#/components/loans/loan-dialog'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { FieldButton, FieldGroup } from '#/components/phone/fields'
import { ListHeading } from '#/components/phone/page'
import { OFFLINE, plainDay } from '#/components/phone/saving'
import { AmountSheet, DateSheet } from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { accountsQuery, loanQuery, statementsQuery } from '#/lib/budget'
import { creditLeft } from '#/lib/card-lines'
import { methodLabels, payment, periodStates, rateText } from '#/lib/loan'
import { amountInputValue, formatAmount } from '#/lib/money'
import { padValue } from '#/lib/quick-entry'
import { formatDate, isoDate } from '#/lib/register'
import { cn } from '#/lib/utils'
import type { Account, Budget, Statement } from '#/lib/budget'

/** The strip above a register that says what comes next, tapped for the rest. */
function Strip({
  onOpen,
  children,
}: {
  onOpen: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-13 w-full items-center gap-3 border-b border-rule bg-card px-4 py-2 text-left active:bg-accent"
    >
      <span className="min-w-0 flex-1">{children}</span>
      <ChevronRightIcon className="-mr-1 size-4 shrink-0 text-muted-foreground/60" />
    </button>
  )
}

/** What a statement still asks, in a line. */
function dueText(
  st: Statement,
  autopay: string | undefined,
  today: string,
): string {
  if (st.state === 'settled') return '已併入下期'
  if (st.remaining <= 0) return '這期不用再繳'
  const day = plainDay(st.dueDate, today)
  return autopay && st.state !== 'overdue'
    ? `${day}從「${autopay}」扣繳`
    : `${day}截止`
}

/**
 * A card's statement on the phone (ADR-088, ADR-234): what the latest one
 * still asks and by when; opened, its figures, aligning it with the bank's
 * bill, paying it and the statements before it.
 */
export function PhoneCard({
  budget,
  account,
  onPay,
  onSetup,
}: {
  budget: Budget
  account: Account
  /** Records a payment of what is left, from the account that usually pays. */
  onPay: (amount: number, from: string | null) => void
  /** Opens the card's settings; missing where the user may not change them. */
  onSetup?: () => void
}) {
  const queryClient = useQueryClient()
  const query = useQuery(statementsQuery(budget.id, account.id))
  const accounts = useQuery(accountsQuery(budget.id))
  const [open, setOpen] = useState(false)
  const [aligning, setAligning] = useState(false)
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const today = isoDate(new Date())
  if (!query.data) return null
  const { card, open: gathering, statements } = query.data
  if (!card)
    return onSetup ? (
      <Strip onOpen={onSetup}>
        <span className="text-sm">設定結帳日和繳款截止日</span>
        <span className="block text-xs text-muted-foreground">
          就能看到每期要繳多少、什麼時候繳
        </span>
      </Strip>
    ) : null
  const latest = statements.at(0)
  const left = creditLeft(account)
  const autopay = accounts.data?.find(
    (a) => a.id === card.autopayAccountId,
  )?.name

  async function align(amount: number | null): Promise<string | undefined> {
    if (!latest) return
    try {
      const { error } = await api.PUT(
        '/budgets/{budgetId}/statements/{statementId}/due',
        {
          params: { path: { budgetId: budget.id, statementId: latest.id } },
          body: { amount },
        },
      )
      if (error) return apiErrorMessage(error)
      await queryClient.invalidateQueries({
        queryKey: [
          'get',
          '/budgets/{budgetId}/accounts/{accountId}/statements',
        ],
      })
      say(amount === null ? '已改回計算的金額' : '已對齊銀行帳單')
    } catch {
      return OFFLINE
    }
  }

  return (
    <>
      <Strip onOpen={() => setOpen(true)}>
        {latest ? (
          <>
            <span className="flex items-baseline justify-between gap-3">
              <span className="text-sm">
                {latest.remaining > 0 ? '這期還要繳' : '這期帳單'}
              </span>
              {latest.remaining > 0 ? (
                <Amount
                  value={latest.remaining}
                  minorUnits={mu}
                  className="text-lg leading-tight"
                />
              ) : (
                <span
                  className={cn('text-sm', statementStates[latest.state].tone)}
                >
                  {statementStates[latest.state].label}
                </span>
              )}
            </span>
            <span
              className={cn(
                'block text-xs text-muted-foreground',
                latest.state === 'overdue' && 'text-destructive',
              )}
            >
              {latest.state === 'overdue' && '逾期，'}
              {dueText(latest, autopay, today)}
            </span>
          </>
        ) : (
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-sm">本期消費</span>
            <Amount value={gathering?.charges ?? 0} minorUnits={mu} />
          </span>
        )}
        {left && (
          <span
            className={cn(
              'block text-xs text-muted-foreground',
              left.over && 'text-destructive',
            )}
          >
            {left.label} <span className="amount">{money(left.amount)}</span>
            {left.shared && (
              <span className="text-muted-foreground">
                ・{left.shared.name}共用{' '}
                <span className="amount">{money(left.shared.limit)}</span>
              </span>
            )}
          </span>
        )}
      </Strip>

      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title={`${account.name}的帳單`}
        size={statements.length > 1 ? 'tall' : 'auto'}
      >
        {latest && (
          <>
            <FieldGroup
              title={`${formatDate(latest.periodEnd)} 結帳，${dueText(latest, autopay, today)}`}
            >
              <FieldButton
                label={latest.adjusted ? '應繳（已對齊銀行）' : '應繳'}
                value={
                  <span className="amount">{money(latest.amountDue)}</span>
                }
                onClick={() => setAligning(true)}
              />
              <Figure label="已繳" value={money(latest.paid)} />
              {latest.remaining > 0 && (
                <Figure label="還差" value={money(latest.remaining)} strong />
              )}
            </FieldGroup>
            {latest.remaining > 0 && (
              <div className="px-4 pt-1 pb-3">
                <Button
                  className="h-12 w-full text-base"
                  onClick={() => {
                    setOpen(false)
                    onPay(latest.remaining, card.autopayAccountId ?? null)
                  }}
                >
                  記一筆繳卡費
                </Button>
              </div>
            )}
          </>
        )}
        {left && (
          <FieldGroup title="信用額度">
            <Figure
              label={left.label}
              value={money(left.amount)}
              detail={
                left.shared && (
                  <>
                    {left.shared.name}共用{' '}
                    <span className="amount">{money(left.shared.limit)}</span>
                  </>
                )
              }
              alarm={left.over}
            />
          </FieldGroup>
        )}
        {gathering && (
          <FieldGroup
            title={`本期 ${formatDate(gathering.periodStart)} 到 ${formatDate(gathering.periodEnd)}`}
          >
            <Figure label="新增消費" value={money(gathering.charges)} />
            {gathering.payments > 0 && (
              <Figure label="已繳" value={money(gathering.payments)} />
            )}
          </FieldGroup>
        )}
        {statements.length > 1 && (
          <>
            <ListHeading className="static">以前的帳單</ListHeading>
            <ul className="border-t border-rule">
              {statements.slice(1).map((st) => (
                <li
                  key={st.id}
                  className="flex min-h-13 items-center justify-between gap-3 border-b border-rule px-4 py-1.5"
                >
                  <span className="min-w-0">
                    <span className="block text-sm">
                      {formatDate(st.periodEnd)} 結帳
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      消費 {money(st.charges)}，繳款 {money(st.payments)}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <Amount
                      value={st.amountDue}
                      minorUnits={mu}
                      className="block"
                    />
                    <span
                      className={cn('text-xs', statementStates[st.state].tone)}
                    >
                      {statementStates[st.state].label}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </BottomSheet>
      {latest && (
        <AmountSheet
          open={aligning}
          onOpenChange={setAligning}
          title="銀行帳單上的應繳金額"
          description={`照交易計算是 ${money(latest.computedDue)}`}
          initial={amountInputValue(latest.amountDue, mu)}
          minorUnits={mu}
          doneLabel="儲存"
          quick={
            latest.adjusted
              ? [{ label: '改回計算的金額', text: 'computed' }]
              : []
          }
          onDone={(text) => {
            if (text === 'computed') return align(null)
            const amount = padValue(text, mu)
            if (amount === null || amount < 0) return '請輸入帳單上的金額'
            return align(amount)
          }}
        />
      )}
    </>
  )
}

function Figure({
  label,
  value,
  detail,
  strong = false,
  alarm = false,
}: {
  label: string
  value: string
  /** Under the label, smaller. */
  detail?: React.ReactNode
  strong?: boolean
  alarm?: boolean
}) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 border-b border-rule px-4">
      <span className="min-w-0 text-sm text-muted-foreground">
        {label}
        {detail && <span className="block truncate text-xs">{detail}</span>}
      </span>
      <span
        className={cn(
          'amount shrink-0',
          strong && 'text-lg',
          alarm && 'text-destructive',
        )}
      >
        {value}
      </span>
    </div>
  )
}

/**
 * A loan on the phone (ADR-098, ADR-234): what it still owes and the next
 * payment; opened, what was repaid, its table and aligning with the bank.
 */
export function PhoneLoan({
  budget,
  account,
  onSetup,
}: {
  budget: Budget
  account: Account
  onSetup?: () => void
}) {
  const invalidate = useInvalidateLoan(budget.id)
  const query = useQuery(loanQuery(budget.id, account.id))
  const today = isoDate(new Date())
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(today)
  const [asking, setAsking] = useState<'date' | 'principal' | null>(null)
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  if (!query.isSuccess) return null
  const loan = query.data
  if (!loan)
    return onSetup ? (
      <Strip onOpen={onSetup}>
        <span className="text-sm">填入撥款金額、期數和利率</span>
        <span className="block text-xs text-muted-foreground">
          就能算出每期的本金和利息，並自動記下還款
        </span>
      </Strip>
    ) : null
  const next = loan.nextPayment
  const rate = loan.terms.rates.at(-1)?.annualRate ?? 0

  async function align(principalLeft: number): Promise<string | undefined> {
    try {
      const { data, error } = await api.POST(
        '/budgets/{budgetId}/accounts/{accountId}/loan/align',
        {
          params: { path: { budgetId: budget.id, accountId: account.id } },
          body: { date, principalLeft },
        },
      )
      if (error) return apiErrorMessage(error)
      if (data.adjustment === 0) {
        say('和銀行一致，不用調整')
        return
      }
      await invalidate()
      say(`已對齊，記了一筆貸款調整 ${money(data.adjustment)}`)
    } catch {
      return OFFLINE
    }
  }

  return (
    <>
      <Strip onOpen={() => setOpen(true)}>
        {next ? (
          <>
            <span className="flex items-baseline justify-between gap-3">
              <span className="text-sm">
                {plainDay(next.date, today)}繳第 {next.n} 期
              </span>
              <Amount
                value={payment(next)}
                minorUnits={mu}
                className="text-lg leading-tight"
              />
            </span>
            <span className="block text-xs text-muted-foreground">
              本金 {money(next.principal)}、利息 {money(next.interest)}，還有{' '}
              {loan.periodsLeft} 期
            </span>
          </>
        ) : (
          <span className="text-sm">
            {loan.principalLeft <= 0 ? '已還清' : '看貸款條件和攤還表'}
          </span>
        )}
      </Strip>
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title={account.name}
        description={`${methodLabels[loan.terms.method]}，年利率 ${rateText(rate)}%`}
        size="tall"
      >
        <FieldGroup note="銀行 App 顯示的剩餘本金和這裡不同時，差額會記成一筆「貸款調整」，不影響預算。">
          <Figure label="剩餘本金" value={money(loan.principalLeft)} strong />
          <Figure label="已還本金" value={money(loan.principalRepaid)} />
          <Figure label="已付利息" value={money(loan.interestPaid)} />
          {loan.payoffDate && (
            <Figure label="還清日" value={plainDay(loan.payoffDate, today)} />
          )}
          <FieldButton
            label="銀行顯示的剩餘本金"
            placeholder="對齊"
            onClick={() => setAsking('date')}
          />
        </FieldGroup>
        <ListHeading>攤還表，共 {loan.periods.length} 期</ListHeading>
        <ul className="border-t border-rule">
          {loan.periods.map((p) => {
            const state = periodStates[p.state]
            return (
              <li
                key={p.n}
                className={cn(
                  'flex min-h-13 items-center gap-3 border-b border-rule px-4 py-1.5',
                  p.n === next?.n && 'bg-kraft/10',
                  (p.state === 'before' || p.state === 'skipped') &&
                    'text-muted-foreground',
                )}
              >
                <span className="w-8 shrink-0 text-xs text-muted-foreground tabular-nums">
                  {p.n}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">
                    {formatDate(p.date)}
                    <span className={cn('ml-2 text-xs', state.tone)}>
                      {state.label}
                    </span>
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    本金 {money(p.principal)}、利息 {money(p.interest)}
                  </span>
                </span>
                <Amount value={payment(p)} minorUnits={mu} />
              </li>
            )
          })}
        </ul>
      </BottomSheet>
      <DateSheet
        open={asking === 'date'}
        onOpenChange={(o) =>
          setAsking((a) => (o ? 'date' : a === 'date' ? null : a))
        }
        title="銀行是哪一天的數字"
        value={date}
        today={today}
        onPick={(d) => {
          setDate(d)
          setAsking('principal')
        }}
      />
      <AmountSheet
        open={asking === 'principal'}
        onOpenChange={(o) => setAsking(o ? 'principal' : null)}
        title="銀行顯示的剩餘本金"
        description={`${plainDay(date, today)}，這裡記的是 ${money(loan.principalLeft)}`}
        initial=""
        minorUnits={mu}
        doneLabel="對齊"
        onDone={(text) => {
          const left = padValue(text, mu)
          if (left === null || left < 0) return '請輸入銀行顯示的剩餘本金'
          return align(left)
        }}
      />
    </>
  )
}
