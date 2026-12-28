import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '#/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import { accountsQuery } from '#/lib/budget'
import { LAST_FOUR_WRONG, isLastFour } from '#/lib/card-lines'
import { amountInputValue, parseAmount } from '#/lib/money'
import type { Account, Budget, CardSettings } from '#/lib/budget'

/** A card's statement settings as typed (ADR-088). */
export interface CardFieldValues {
  statementDay: string
  /** Whether dueDay counts days after the statement day (ADR-148). */
  dueAfter: boolean
  dueDay: string
  limit: string
  /** The autopay account's id; '' for none (ADR-090). */
  autopay: string
  /** The card number's last four digits; '' for not given (ADR-245). */
  lastFour: string
}

export function cardFieldValues(
  card: CardSettings | null | undefined,
  minorUnits: number,
): CardFieldValues {
  return {
    statementDay: card ? String(card.statementDay) : '',
    dueAfter: card?.dueAfterStatement ?? false,
    dueDay: card ? String(card.dueDay) : '',
    limit:
      card?.creditLimit != null
        ? amountInputValue(card.creditLimit, minorUnits)
        : '',
    autopay: card?.autopayAccountId ?? '',
    lastFour: card?.lastFour ?? '',
  }
}

/**
 * The settings typed, or why they are not settings; null when nothing is
 * typed (a card without statements).
 */
export function parseCardFields(
  v: CardFieldValues,
  minorUnits: number,
): CardSettings | null | string {
  const lastFour = v.lastFour.trim()
  if (
    !v.statementDay.trim() &&
    !v.dueDay.trim() &&
    !v.limit.trim() &&
    !lastFour
  )
    return null
  const day = (text: string, max: number) => {
    const n = Number(text.trim())
    return text.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= max
      ? n
      : null
  }
  const statementDay = day(v.statementDay, 31)
  if (statementDay === null) return '結帳日請輸入 1 到 31'
  const dueDay = day(v.dueDay, v.dueAfter ? 60 : 31)
  if (dueDay === null)
    return v.dueAfter
      ? '繳款截止日請輸入結帳日後 1 到 60 天'
      : '繳款截止日請輸入 1 到 31'
  let creditLimit: number | null = null
  if (v.limit.trim()) {
    creditLimit = parseAmount(v.limit, minorUnits)
    if (creditLimit === null || creditLimit < 0) return '信用額度的金額不對'
  }
  if (lastFour && !isLastFour(lastFour)) return LAST_FOUR_WRONG
  return {
    statementDay,
    dueDay,
    dueAfterStatement: v.dueAfter,
    creditLimit,
    autopayAccountId: v.autopay || null,
    lastFour: lastFour || null,
  }
}

const NO_AUTOPAY = 'none'

/** The statement and due days, the limit and autopay, for a card's forms. */
export function CardFields({
  budgetId,
  values,
  onChange,
}: {
  budgetId: string
  values: CardFieldValues
  onChange: (values: CardFieldValues) => void
}) {
  const accounts = useQuery(accountsQuery(budgetId))
  // A card is paid from a cash or bank account on the budget.
  const payers = (accounts.data ?? []).filter(
    (a) =>
      a.onBudget &&
      (a.kind === 'bank' || a.kind === 'cash') &&
      (!a.closed || a.id === values.autopay),
  )
  const field = (
    key: 'statementDay' | 'dueDay' | 'limit' | 'lastFour',
    label: string,
    placeholder: string,
  ) => (
    <div className="space-y-2">
      <Label htmlFor={`card-${key}`}>{label}</Label>
      <Input
        id={`card-${key}`}
        inputMode="numeric"
        className="font-mono"
        placeholder={placeholder}
        value={values[key]}
        onChange={(e) => onChange({ ...values, [key]: e.target.value })}
      />
    </div>
  )
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        {field('statementDay', '結帳日', '5')}
        <div className="space-y-2">
          <Label htmlFor="card-dueBasis">截止日算法</Label>
          <Select
            value={values.dueAfter ? 'after' : 'day'}
            onValueChange={(b) =>
              onChange({ ...values, dueAfter: b === 'after' })
            }
          >
            <SelectTrigger id="card-dueBasis" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="day">每月固定日</SelectItem>
              <SelectItem value="after">結帳日後天數</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {field(
          'dueDay',
          values.dueAfter ? '繳款截止日（結帳後天數）' : '繳款截止日（日）',
          values.dueAfter ? '18' : '25',
        )}
        {field('limit', '信用額度', '選填')}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {values.dueAfter
          ? '結帳日是每個月的幾號，截止日是結帳日後的第幾天（例如結帳日 + 18 天）。結帳日的隔天自動結帳，截止日遇假日順延。'
          : '每個月的幾號。結帳日的隔天自動結帳，截止日遇假日順延；繳款日不晚於結帳日時算下個月。'}
      </p>
      <div className="space-y-2 pt-2">
        <Label htmlFor="card-autopay">自動扣繳</Label>
        <Select
          value={values.autopay || NO_AUTOPAY}
          onValueChange={(v) =>
            onChange({ ...values, autopay: v === NO_AUTOPAY ? '' : v })
          }
        >
          <SelectTrigger id="card-autopay" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_AUTOPAY}>不自動扣繳（自己記繳款）</SelectItem>
            {payers.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                從「{a.name}」扣繳
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs leading-relaxed text-muted-foreground">
          結帳後，截止日的繳款會以預定列出現在登記簿，到期自動記下還沒繳的金額；先繳了一部分，扣繳就只扣剩下的。
        </p>
      </div>
      <div className="space-y-2 pt-2">
        {field('lastFour', '卡號末四碼', '選填')}
        <p className="text-xs leading-relaxed text-muted-foreground">
          刷卡通知寫的是末四碼，填了 Claude 才知道是哪一張卡。
        </p>
      </div>
    </div>
  )
}

/** A card's statement settings, from its menu (ADR-088). */
export function CardDialog({
  budget,
  account,
  onClose,
}: {
  budget: Budget
  account: Account
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [values, setValues] = useState(() =>
    cardFieldValues(account.card, budget.minorUnits),
  )
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const card = parseCardFields(values, budget.minorUnits)
    if (typeof card === 'string') return setError(card)
    if (card === null) return setError('請輸入結帳日和繳款截止日')
    setSaving(true)
    const { error: failed } = await api.PUT(
      '/budgets/{budgetId}/accounts/{accountId}',
      {
        params: { path: { budgetId: budget.id, accountId: account.id } },
        body: { name: account.name, closed: account.closed, card },
      },
    )
    setSaving(false)
    if (failed) return setError(apiErrorMessage(failed))
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: accountsQuery(budget.id).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: [
          'get',
          '/budgets/{budgetId}/accounts/{accountId}/statements',
        ],
      }),
    ])
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{account.name} 的帳單設定</DialogTitle>
          <DialogDescription>
            設定後每期自動結帳，登記簿上方會顯示這期要繳多少、繳了多少。
          </DialogDescription>
        </DialogHeader>
        <form id="card-form" className="space-y-4" onSubmit={onSubmit}>
          <CardFields
            budgetId={budget.id}
            values={values}
            onChange={setValues}
          />
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" form="card-form" disabled={saving}>
            {saving ? '儲存中…' : '儲存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
