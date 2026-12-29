import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon } from 'lucide-react'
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
import {
  LAST_FOUR_WRONG,
  NO_GROUP,
  cardBlank,
  cardValuesOf,
  isLastFour,
  limitGroups,
  limitsOf,
  takeGroup,
} from '#/lib/card-lines'
import type { Account, Budget, CardSettings } from '#/lib/budget'
import type { CardValues, LimitGroup } from '#/lib/card-lines'

/**
 * The settings typed, or why they are not settings; null when nothing is
 * typed (a card without statements).
 */
export function parseCardFields(
  v: CardValues,
  minorUnits: number,
): CardSettings | null | string {
  const lastFour = v.lastFour.trim()
  if (cardBlank(v)) return null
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
  const limits = limitsOf(v, minorUnits)
  if (typeof limits === 'string') return limits
  if (lastFour && !isLastFour(lastFour)) return LAST_FOUR_WRONG
  return {
    statementDay,
    dueDay,
    dueAfterStatement: v.dueAfter,
    ...limits,
    autopayAccountId: v.autopay || null,
    lastFour: lastFour || null,
  }
}

const NO_AUTOPAY = 'none'

/**
 * The groups a card's form can pick (ADR-248): the one it is in as the form
 * has it, and those the budget's open cards are in as saved.
 */
export function limitGroupsFor(
  card: CardValues,
  accounts: Array<Account>,
  minorUnits: number,
): Map<string, LimitGroup> {
  return limitGroups([
    card,
    ...accounts
      .filter((a) => !a.closed)
      .map((a) => cardValuesOf(a.card ?? null, minorUnits)),
  ])
}

/** The statement and due days, the limit and autopay, for a card's forms. */
export function CardFields({
  budgetId,
  minorUnits,
  values,
  onChange,
  onPickGroup,
}: {
  budgetId: string
  minorUnits: number
  values: CardValues
  onChange: (values: CardValues) => void
  /**
   * Opens the form's own picker of the group sharing the limit, which can
   * make and rename one; without it the groups there are can be picked.
   */
  onPickGroup?: () => void
}) {
  const accounts = useQuery(accountsQuery(budgetId))
  const groups = limitGroupsFor(values, accounts.data ?? [], minorUnits)
  // A card is paid from a cash or bank account on the budget.
  const payers = (accounts.data ?? []).filter(
    (a) =>
      a.onBudget &&
      (a.kind === 'bank' || a.kind === 'cash') &&
      (!a.closed || a.id === values.autopay),
  )
  const field = (
    key: 'statementDay' | 'dueDay' | 'limit' | 'cardLimit' | 'lastFour',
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
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {values.dueAfter
          ? '結帳日是每個月的幾號，截止日是結帳日後的第幾天（例如結帳日 + 18 天）。結帳日的隔天自動結帳，截止日遇假日順延。'
          : '每個月的幾號。結帳日的隔天自動結帳，截止日遇假日順延；繳款日不晚於結帳日時算下個月。'}
      </p>
      <div className="grid grid-cols-2 gap-3 pt-2">
        {field(
          'limit',
          values.groupId ? '信用額度（共用）' : '信用額度',
          values.groupId ? '整組的總額度' : '選填',
        )}
        <div className="space-y-2">
          <Label htmlFor="card-group">額度群組</Label>
          {onPickGroup ? (
            <Button
              id="card-group"
              type="button"
              variant="outline"
              className="w-full justify-between font-normal"
              onClick={onPickGroup}
            >
              <span className="truncate">{values.groupName || NO_GROUP}</span>
              <ChevronDownIcon className="text-muted-foreground" />
            </Button>
          ) : (
            <Select
              value={values.groupName || NO_GROUP}
              onValueChange={(name) => {
                const next = takeGroup(values, name, groups)
                if (typeof next !== 'string') onChange(next)
              }}
            >
              <SelectTrigger id="card-group" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_GROUP}>{NO_GROUP}</SelectItem>
                {[...groups].map(([id, g]) => (
                  <SelectItem key={id} value={g.name}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        {values.groupId && field('cardLimit', '卡片額度', '選填')}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {values.groupId
          ? `信用額度是「${values.groupName}」每張卡共用的總額度，改了整組一起變；銀行另外限制這張卡時再填卡片額度。`
          : onPickGroup
            ? '同一家銀行的卡共用一個額度時，放進同一個額度群組。'
            : '同一家銀行的卡共用一個額度時，放進同一個額度群組；新群組在帳戶頁的帳單設定裡新增。'}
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
          結帳後，截止日的繳款會以預定列出現在登記簿，到期自動記下還沒繳的金額；先繳了一部分，扣繳就只扣剩下的。同一個額度群組裡，從同一個帳戶、同一天扣的卡會合成一筆，跟銀行一樣。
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
    cardValuesOf(account.card ?? null, budget.minorUnits),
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{account.name} 的帳單設定</DialogTitle>
          <DialogDescription>
            設定後每期自動結帳，登記簿上方會顯示這期要繳多少、繳了多少。
          </DialogDescription>
        </DialogHeader>
        <form id="card-form" className="space-y-4" onSubmit={onSubmit}>
          <CardFields
            budgetId={budget.id}
            minorUnits={budget.minorUnits}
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
