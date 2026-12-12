import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftRightIcon,
  CalendarIcon,
  ChevronRightIcon,
  HandCoinsIcon,
  LandmarkIcon,
  ReceiptTextIcon,
  StickyNoteIcon,
  StoreIcon,
  TagIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { zhTW } from 'react-day-picker/locale'
import { NumberPad } from '#/components/phone/number-pad'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { Button } from '#/components/ui/button'
import { Calendar } from '#/components/ui/calendar'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { meQueryOptions } from '#/lib/auth'
import {
  accountRefs,
  accountsQuery,
  categoriesQuery,
  friendsQuery,
  groupsQuery,
  ledgerChanged,
  payeesQuery,
} from '#/lib/budget'
import { formatAmount } from '#/lib/money'
import {
  categoryChoices,
  chooseAccount,
  choosePayee,
  chooseTransfer,
  defaultAccount,
  entryAccounts,
  entryDraft,
  entryFromRow,
  entryInput,
  entryProblem,
  isBlankEntry,
  isExpression,
  needsCategory,
  newEntry,
  padValue,
  payeeChoices,
  pressPad,
  readEntryDraft,
  showExpression,
} from '#/lib/quick-entry'
import {
  chooseWay,
  partToggles,
  setLine,
  shareWith,
  sharedChoice,
  sharedInput,
  sharedLines,
  sharedNeeds,
  sharedProblem,
  unshare,
} from '#/lib/quick-split'
import {
  categoryRefs,
  formatDate,
  isoDate,
  normalizeInvoice,
  problemMessages,
  rank,
} from '#/lib/register'
import { friendPeople, groupPeople, splitProblemMessages } from '#/lib/split'
import { cn } from '#/lib/utils'
import type { QueryClient } from '@tanstack/react-query'
import type { PickerOption } from '#/components/phone/picker-sheet'
import type { Account, Budget } from '#/lib/budget'
import type { EntryField, PadKey, QuickEntry } from '#/lib/quick-entry'
import type { ShareScope } from '#/lib/quick-split'
import type { Context, Row } from '#/lib/register'
import type { People, SharedExpenseInput, SplitRow } from '#/lib/split'
import type { SplitLineField } from '#/lib/split-lines'

const draftKey = (budgetId: string) => `factual:quick-entry:${budgetId}`
const lastAccountKey = (budgetId: string) =>
  `factual:quick-entry:${budgetId}:account`

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Only a convenience: the entry is still on the screen.
  }
}

/** A friend or group an expense can be shared with, with its people. */
export interface ScopeInfo {
  scope: ShareScope
  name: string
  people: People
}

/**
 * What the form is for: a new entry (the tab bar's ＋, with a draft and
 * 和朋友分), a saved transaction from a register, or a shared expense on a
 * friend's or group's page (new, saved, or a settlement prefilled).
 */
export type EntryMode =
  | { kind: 'new' }
  | { kind: 'transaction'; row: Row }
  | {
      kind: 'expense'
      scope: ScopeInfo
      row: SplitRow | null
      initial: QuickEntry
    }

/**
 * The phone's form for one transaction or shared expense (ADR-156, ADR-180,
 * ADR-181), in a full-screen sheet: the amount typed first on the number
 * pad, the rest picked from lists in sheets, saved through the register's
 * or the splitting pages' batch endpoint when 儲存 is tapped. A new entry
 * half filled is kept as a draft per budget.
 */
export function EntrySheet({
  budget,
  mode,
  open,
  onOpenChange,
  onSaved,
}: {
  budget: Budget
  mode: EntryMode
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Said once saved or deleted, in the user's words. */
  onSaved: (message: string) => void
}) {
  const accounts = useQuery({ ...accountsQuery(budget.id), enabled: open })
  const categories = useQuery({ ...categoriesQuery(budget.id), enabled: open })
  const payees = useQuery({ ...payeesQuery(budget.id), enabled: open })
  const offersSharing = mode.kind === 'new'
  const me = useQuery(meQueryOptions).data
  const friends = useQuery({ ...friendsQuery, enabled: open && offersSharing })
  const groups = useQuery({ ...groupsQuery, enabled: open && offersSharing })
  const failed = [accounts, categories, payees].find((q) => q.isError)
  const ready =
    accounts.data &&
    categories.data &&
    payees.data &&
    me &&
    (!offersSharing || (friends.data && groups.data))

  // Only friends and groups recorded in this budget (ADR-129): the
  // categories and accounts picked are this budget's.
  const scopes: Array<ScopeInfo> = offersSharing
    ? [
        ...(groups.data ?? [])
          .filter((g) => !g.archived && g.budgetId === budget.id)
          .map((g) => ({
            scope: { kind: 'group' as const, id: g.id },
            name: g.name,
            people: groupPeople(me?.id ?? '', g),
          })),
        ...(friends.data ?? [])
          .filter((f) => f.budgetId === budget.id)
          .map((f) => ({
            scope: { kind: 'friend' as const, id: f.id },
            name: f.displayName,
            people: friendPeople(me?.id ?? '', f),
          })),
      ]
    : mode.kind === 'expense'
      ? [mode.scope]
      : []

  const title =
    mode.kind === 'new'
      ? '記一筆'
      : mode.kind === 'transaction'
        ? '修改交易'
        : mode.row
          ? '修改分帳'
          : '新增分帳'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="h-dvh gap-0 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            先輸入金額，再選收付款對象、類別、帳戶和日期
          </SheetDescription>
        </SheetHeader>
        {failed ? (
          <Centered onClose={() => onOpenChange(false)}>
            <p className="text-sm text-destructive" role="alert">
              {apiErrorMessage(failed.error)}
            </p>
          </Centered>
        ) : ready ? (
          <EntryForm
            budget={budget}
            mode={mode}
            accounts={accounts.data}
            ctx={{
              accounts: accountRefs(accounts.data),
              categories: categoryRefs(categories.data),
              minorUnits: budget.minorUnits,
            }}
            payees={payees.data}
            scopes={scopes}
            onClose={() => onOpenChange(false)}
            onSaved={(message) => {
              onOpenChange(false)
              onSaved(message)
            }}
          />
        ) : (
          <Centered onClose={() => onOpenChange(false)}>
            <p className="text-sm text-muted-foreground">載入中…</p>
          </Centered>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** The tab bar's ＋: a new entry in the budget. */
export function QuickEntrySheet(props: {
  budget: Budget
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (message: string) => void
}) {
  return <EntrySheet {...props} mode={{ kind: 'new' }} />
}

function Centered({
  onClose,
  children,
}: {
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex h-14 items-center px-2">
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="關閉">
          <XIcon />
        </Button>
      </div>
      <div className="flex flex-1 items-center justify-center">{children}</div>
    </div>
  )
}

type LinePick = { member: string; field: SplitLineField }

type Picker =
  | 'payee'
  | 'category'
  | 'account'
  | 'date'
  | 'note'
  | 'invoice'
  | 'scope'
  | 'split'
  | LinePick
  | null

function isLinePick(p: Picker): p is LinePick {
  return typeof p === 'object' && p !== null
}

function EntryForm({
  budget,
  mode,
  accounts,
  ctx,
  payees,
  scopes,
  onClose,
  onSaved,
}: {
  budget: Budget
  mode: EntryMode
  accounts: Array<Account>
  ctx: Context
  payees: Array<{
    name: string
    lastCategoryId: string | null
    transactionCount: number
  }>
  scopes: Array<ScopeInfo>
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const queryClient = useQueryClient()
  const today = isoDate(new Date())
  const [entry, setEntry] = useState<QuickEntry>(() => {
    if (mode.kind === 'transaction')
      return entryFromRow(mode.row, ctx.minorUnits)
    if (mode.kind === 'expense') {
      // A new one is paid from the account used last, if on the budget.
      if (mode.row || mode.initial.accountId) return mode.initial
      const last = defaultAccount(ctx, readStored(lastAccountKey(budget.id)))
      const onBudget = last ? ctx.accounts.get(last)?.onBudget : false
      return { ...mode.initial, accountId: onBudget ? last : null }
    }
    const draft = readEntryDraft(readStored(draftKey(budget.id)))
    if (draft && !isBlankEntry(draft)) {
      // A draft shared with someone no longer offered is kept as the user's own.
      const known = scopes.some(
        (s) =>
          s.scope.kind === draft.shared?.scope.kind &&
          s.scope.id === draft.shared.scope.id,
      )
      return draft.shared && !known ? unshare(draft) : draft
    }
    return newEntry(
      crypto.randomUUID(),
      today,
      defaultAccount(ctx, readStored(lastAccountKey(budget.id))),
    )
  })
  const [picker, setPicker] = useState<Picker>(null)
  /** Shown once 儲存 was tapped with something missing, or the server said no. */
  const [shown, setShown] = useState<{
    field: EntryField | null
    message: string
  } | null>(null)
  const [saving, setSaving] = useState(false)

  // The draft of a new entry follows every change (ADR-043).
  useEffect(() => {
    if (mode.kind !== 'new') return
    writeStored(
      draftKey(budget.id),
      isBlankEntry(entry) ? null : entryDraft(entry),
    )
  }, [budget.id, entry, mode.kind])

  function change(next: QuickEntry | string) {
    if (typeof next === 'string') {
      setShown({ field: null, message: next })
      return
    }
    setEntry(next)
    setShown(null)
  }

  const scope = entry.shared
    ? scopes.find(
        (s) =>
          s.scope.kind === entry.shared?.scope.kind &&
          s.scope.id === entry.shared.scope.id,
      )
    : undefined
  const shared = entry.shared && scope ? scope.people : null
  const settlement = entry.shared?.way.settlement ?? false
  const base = mode.kind === 'transaction' ? mode.row : null
  const expenseBase = mode.kind === 'expense' ? mode.row : null

  const value = padValue(entry.amount, ctx.minorUnits)
  const account = entry.accountId ? ctx.accounts.get(entry.accountId) : null
  const other = entry.transferTo ? ctx.accounts.get(entry.transferTo) : null
  const category = entry.categoryId
    ? ctx.categories.get(entry.categoryId)
    : null
  const need = shared
    ? sharedNeeds(entry, shared, ctx)
    : { account: true, category: needsCategory(entry, ctx) }
  const choice = shared ? sharedChoice(entry, shared, ctx) : null
  const lines = shared ? sharedLines(entry, shared, ctx) : []
  const money = (v: number) => formatAmount(v, ctx.minorUnits)

  async function save() {
    const found = shared
      ? sharedProblem(entry, shared, ctx, expenseBase)
      : entryProblem(entry, ctx, base)
    if (found) {
      setShown(found)
      // What is missing is picked next.
      if (
        found.field === 'payee' ||
        found.field === 'category' ||
        found.field === 'account' ||
        found.field === 'date' ||
        found.field === 'split'
      )
        setPicker(found.field)
      return
    }
    setSaving(true)
    try {
      const error = shared ? await saveExpense(shared) : await saveTransaction()
      if (error) {
        setShown({ field: null, message: error })
        return
      }
      if (mode.kind === 'new') {
        writeStored(draftKey(budget.id), null)
        if (entry.accountId)
          writeStored(lastAccountKey(budget.id), entry.accountId)
      }
      await afterSave(queryClient, budget.id, Boolean(shared))
      const what = other
        ? `${entry.direction === 'out' ? '轉帳到' : '從'}${other.name}${entry.direction === 'out' ? '' : '轉入'}`
        : entry.payee.trim() ||
          entry.note.trim() ||
          category?.name ||
          '一筆交易'
      const sign = shared ? '' : entry.direction === 'out' ? '−' : '+'
      onSaved(
        `${base || expenseBase ? '已修改' : '已記下'}：${what} ${sign}${money(value ?? 0)}`,
      )
    } catch {
      setShown({
        field: null,
        message:
          mode.kind === 'new'
            ? '無法連線至伺服器；這筆仍保留在草稿裡'
            : '無法連線至伺服器，請稍後再試',
      })
    } finally {
      setSaving(false)
    }
  }

  /** Saves through the register's batch; an error message, or null. */
  async function saveTransaction(): Promise<string | null> {
    const input = entryInput(entry, ctx, base)
    if (!input) return '無法儲存'
    const { data, error, response } = await api.POST(
      '/budgets/{budgetId}/transactions/batch',
      {
        params: { path: { budgetId: budget.id } },
        body: { upserts: [input], deletes: [] },
      },
    )
    if (response.status === 422 && error && 'errors' in error) {
      const p = error.errors.at(0)
      return p ? (problemMessages[p.code] ?? p.message) : '無法儲存'
    }
    return data ? null : apiErrorMessage(error)
  }

  /** Saves through the friend's or group's expenses batch. */
  async function saveExpense(people: People): Promise<string | null> {
    if (!entry.shared) return '無法儲存'
    const input = sharedInput(entry, people, ctx, expenseBase)
    if (!input) return '無法儲存'
    return expenseBatch(entry.shared.scope, { upserts: [input], deletes: [] })
  }

  async function remove() {
    setSaving(true)
    try {
      const error =
        mode.kind === 'expense' && mode.row
          ? await expenseBatch(mode.scope.scope, {
              upserts: [],
              deletes: [mode.row.id],
            })
          : await deleteTransaction(budget.id, entry.id)
      if (error) {
        setShown({ field: null, message: error })
        return
      }
      await afterSave(queryClient, budget.id, mode.kind === 'expense')
      onSaved('已刪除')
    } catch {
      setShown({ field: null, message: '無法連線至伺服器，請稍後再試' })
    } finally {
      setSaving(false)
    }
  }

  // ---------- the pickers' options

  function payeeOptions(query: string): Array<PickerOption> {
    const named = payeeChoices(payees, query).list.map((p) => ({
      id: `p:${p.name}`,
      label: p.name,
      hint: p.lastCategoryId
        ? ctx.categories.get(p.lastCategoryId)?.path
        : undefined,
      group: query || shared ? undefined : '收付款對象',
    }))
    if (shared) return named
    const transfers = rank(
      entryAccounts(ctx).filter((a) => a.id !== entry.accountId),
      query,
      (a) => a.name,
    ).map((a) => ({
      id: `a:${a.id}`,
      label: a.name,
      hint: '轉帳',
      group: query ? undefined : '轉帳',
    }))
    return [...named, ...transfers]
  }

  function categoryOptions(query: string): Array<PickerOption> {
    // 餘額調整 makes it a balance adjustment (ADR-204), not a shared expense.
    return categoryChoices(
      ctx,
      entry.direction,
      query,
      shared ? null : entry,
    ).map((c) => {
      const adjustment = c.systemKey === 'balance_adjustment'
      return {
        id: c.id,
        label: c.path,
        hint: adjustment ? '固定這天結束時的餘額' : undefined,
        group: query
          ? undefined
          : adjustment
            ? '調整餘額'
            : c.kind === 'income'
              ? '收入'
              : '支出',
      }
    })
  }

  function accountOptions(query: string): Array<PickerOption> {
    const balances = new Map(accounts.map((a) => [a.id, a.balance]))
    // A shared expense is paid from the budget's own money.
    const usable = entryAccounts(ctx).filter((a) => !shared || a.onBudget)
    return rank(usable, query, (a) => a.name).map((a) => ({
      id: a.id,
      label: a.name,
      hint: money(balances.get(a.id) ?? 0),
      group: query || shared ? undefined : a.onBudget ? '預算內' : '預算外',
    }))
  }

  function scopeOptions(query: string): Array<PickerOption> {
    const all: Array<PickerOption> = [
      ...(mode.kind === 'new'
        ? [{ id: 'none', label: '不分帳，只記我自己的' }]
        : []),
      ...scopes.map((s) => ({
        id: `${s.scope.kind}:${s.scope.id}`,
        label: s.name,
        hint:
          s.scope.kind === 'group'
            ? `${s.people.members.length} 人`
            : undefined,
        group: query ? undefined : s.scope.kind === 'group' ? '群組' : '朋友',
      })),
    ]
    return query ? rank(all, query, (o) => o.label) : all
  }

  function pickScope(id: string) {
    if (id === 'none') return change(unshare(entry))
    const s = scopes.find((x) => `${x.scope.kind}:${x.scope.id}` === id)
    if (s) change(shareWith(entry, s.scope, s.people, ctx))
  }

  const flagged = (field: EntryField) => shown?.field === field
  const linePick = isLinePick(picker) ? picker : null
  const lineView = linePick
    ? lines.find((l) => l.member === linePick.member)
    : undefined
  // Percentages and share counts are numbers, not money.
  const lineWeights =
    linePick?.field === 'part' && entry.shared?.way.method !== 'exact'
  const canDelete =
    (mode.kind === 'transaction' && mode.row.base !== null) ||
    (mode.kind === 'expense' && mode.row !== null)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Close, the direction (or 分帳), save. */}
      <div className="flex h-14 shrink-0 items-center gap-2 px-2">
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="關閉">
          <XIcon />
        </Button>
        {shared ? (
          <span className="mx-auto text-sm font-medium">
            {settlement ? '還款' : `和${scope?.name ?? ''}分帳`}
          </span>
        ) : (
          <div
            role="radiogroup"
            aria-label="收支"
            className="mx-auto flex rounded-lg bg-muted p-0.5 text-sm"
          >
            {(['out', 'in'] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={entry.direction === d}
                onClick={() => change({ ...entry, direction: d })}
                className={cn(
                  'rounded-md px-5 py-1.5 text-muted-foreground',
                  entry.direction === d &&
                    'bg-background font-medium text-foreground shadow-sm',
                )}
              >
                {directionLabel(d, Boolean(other))}
              </button>
            ))}
          </div>
        )}
        <Button onClick={save} disabled={saving} className="min-w-16">
          {saving ? '儲存中' : '儲存'}
        </Button>
      </div>

      {/* The amount, large; a sum shows what was typed above it. */}
      <div className="flex h-28 shrink-0 flex-col items-end justify-center px-5">
        <div className="h-5 font-mono text-sm text-muted-foreground">
          {isExpression(entry.amount) && showExpression(entry.amount)}
        </div>
        <div
          aria-live="polite"
          className={cn(
            'amount max-w-full truncate text-5xl leading-tight',
            value === null && 'text-muted-foreground/50',
            !shared &&
              entry.direction === 'in' &&
              value !== null &&
              'text-positive',
            flagged('amount') && 'text-destructive',
          )}
        >
          {value === null
            ? '0'
            : `${!shared && entry.direction === 'in' ? '+' : ''}${money(value)}`}
        </div>
        <div className="mt-1 min-h-5 text-right text-sm">
          {shown ? (
            <span className="text-destructive" role="alert">
              {shown.message}
            </span>
          ) : (
            mode.kind === 'new' &&
            !isBlankEntry(entry) && (
              <button
                type="button"
                className="text-muted-foreground underline-offset-4 active:underline"
                onClick={() =>
                  change(newEntry(crypto.randomUUID(), today, entry.accountId))
                }
              >
                重填
              </button>
            )
          )}
        </div>
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-rule">
        {scopes.length > 0 && (
          <FieldRow
            icon={<UsersIcon />}
            label="和朋友分"
            disabled={mode.kind !== 'new'}
            onClick={() => setPicker('scope')}
          >
            {scope ? scope.name : <Placeholder>不分帳</Placeholder>}
          </FieldRow>
        )}
        {shared && choice && (
          <FieldRow
            icon={<HandCoinsIcon />}
            label="誰付・怎麼分"
            flagged={flagged('split')}
            onClick={() => setPicker('split')}
          >
            {choice.text}
          </FieldRow>
        )}
        {shared &&
          lines.map((l) => (
            <li
              key={l.member}
              className="flex h-11 items-center gap-2 border-b border-rule pr-4 pl-11 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{l.name}</span>
              {l.showPaid && (
                <LineCell
                  label="付了"
                  value={l.paid}
                  hint={l.paidHint}
                  onClick={() => setPicker({ member: l.member, field: 'paid' })}
                />
              )}
              <LineCell
                label={partToggles(entry) ? '' : l.partHint}
                value={l.part}
                hint={l.partHint}
                strong={partToggles(entry) && l.part === '分'}
                onClick={() =>
                  partToggles(entry)
                    ? change(setLine(entry, shared, ctx, l.member, 'part', ''))
                    : setPicker({ member: l.member, field: 'part' })
                }
              />
              {l.showShare && l.share && (
                <span className="amount w-16 text-right text-muted-foreground">
                  {l.share}
                </span>
              )}
            </li>
          ))}
        {!settlement && (
          <FieldRow
            icon={other ? <ArrowLeftRightIcon /> : <StoreIcon />}
            label={other ? '轉帳' : '收付款對象'}
            flagged={flagged('payee')}
            onClick={() => setPicker('payee')}
          >
            {other ? (
              `${entry.direction === 'out' ? '到' : '從'} ${other.name}`
            ) : entry.payee ? (
              entry.payee
            ) : (
              <Placeholder>
                {shared ? '選擇或輸入（可留空）' : '選擇或輸入'}
              </Placeholder>
            )}
          </FieldRow>
        )}
        {(need.category || !shared) && (
          <FieldRow
            icon={<TagIcon />}
            label={shared ? '我的份類別' : '類別'}
            flagged={flagged('category')}
            disabled={!need.category}
            onClick={() => setPicker('category')}
          >
            {!need.category ? (
              <Placeholder>不需要</Placeholder>
            ) : category ? (
              category.path
            ) : (
              <Placeholder>選擇</Placeholder>
            )}
          </FieldRow>
        )}
        {need.account && (
          <FieldRow
            icon={<LandmarkIcon />}
            label="帳戶"
            flagged={flagged('account')}
            onClick={() => setPicker('account')}
          >
            {account ? account.name : <Placeholder>選擇</Placeholder>}
          </FieldRow>
        )}
        <FieldRow
          icon={<CalendarIcon />}
          label="日期"
          flagged={flagged('date')}
          onClick={() => setPicker('date')}
        >
          {dayLabel(entry.date, today)}
        </FieldRow>
        <FieldRow
          icon={<StickyNoteIcon />}
          label={shared ? '說明' : '備註'}
          onClick={() => setPicker('note')}
        >
          {entry.note || (
            <Placeholder>{shared ? '例如：晚餐' : '可留空'}</Placeholder>
          )}
        </FieldRow>
        {!shared && (
          <FieldRow
            icon={<ReceiptTextIcon />}
            label="發票"
            flagged={flagged('invoice')}
            onClick={() => setPicker('invoice')}
          >
            {entry.invoice ? (
              <span className="font-mono text-sm">{entry.invoice}</span>
            ) : (
              <Placeholder>可留空</Placeholder>
            )}
          </FieldRow>
        )}
        {canDelete && (
          <li className="p-4">
            <Button
              variant="ghost"
              className="w-full text-destructive"
              disabled={saving}
              onClick={remove}
            >
              <Trash2Icon />
              {mode.kind === 'expense' ? '刪除這筆分帳' : '刪除這筆交易'}
            </Button>
          </li>
        )}
      </ul>

      <NumberPad
        minorUnits={ctx.minorUnits}
        className="shrink-0 border-t border-rule"
        onKey={(key) =>
          change({
            ...entry,
            amount: pressPad(entry.amount, key, ctx.minorUnits),
          })
        }
      />

      <PickerSheet
        open={picker === 'scope'}
        onOpenChange={(o) => setPicker(o ? 'scope' : null)}
        title="和誰分"
        selected={
          entry.shared
            ? `${entry.shared.scope.kind}:${entry.shared.scope.id}`
            : 'none'
        }
        options={scopeOptions}
        onPick={pickScope}
      />
      {shared && choice && (
        <PickerSheet
          open={picker === 'split'}
          onOpenChange={(o) => setPicker(o ? 'split' : null)}
          title="誰付・怎麼分"
          selected={choice.text}
          options={(q) =>
            rank(choice.options, q, (t) => t).map((t) => ({ id: t, label: t }))
          }
          onPick={(text) => change(chooseWay(entry, shared, ctx, text))}
        />
      )}
      {shared && (
        <PadSheet
          // Opened afresh for each member and value.
          key={linePick ? `pad:${linePick.member}:${linePick.field}` : 'pad'}
          open={linePick !== null}
          onOpenChange={(o) => {
            if (!o) setPicker(null)
          }}
          title={
            linePick && lineView
              ? linePick.field === 'paid'
                ? `${lineView.name}付了`
                : `${lineView.name}的份（${lineView.partHint}）`
              : ''
          }
          initial={
            linePick && lineView
              ? (linePick.field === 'paid' ? lineView.paid : lineView.part)
                  .replaceAll(',', '')
                  .replace(/%$/, '')
              : ''
          }
          minorUnits={lineWeights ? 2 : ctx.minorUnits}
          operators={!lineWeights}
          onDone={(text) => {
            if (linePick)
              change(
                setLine(
                  entry,
                  shared,
                  ctx,
                  linePick.member,
                  linePick.field,
                  text,
                ),
              )
          }}
        />
      )}
      <PickerSheet
        open={picker === 'payee'}
        onOpenChange={(o) => setPicker(o ? 'payee' : null)}
        title="收付款對象"
        selected={
          entry.transferTo
            ? `a:${entry.transferTo}`
            : entry.payee
              ? `p:${entry.payee}`
              : null
        }
        options={payeeOptions}
        autoFocus
        searchPlaceholder={shared ? '輸入名稱' : '輸入名稱或轉帳的帳戶'}
        onPick={(id) =>
          change(
            id.startsWith('a:')
              ? chooseTransfer(entry, id.slice(2), ctx)
              : choosePayee(entry, id.slice(2), payees, ctx),
          )
        }
        fresh={(q) => payeeChoices(payees, q).fresh}
        onFresh={(name) => change(choosePayee(entry, name, payees, ctx))}
      />
      <PickerSheet
        open={picker === 'category'}
        onOpenChange={(o) => setPicker(o ? 'category' : null)}
        title="類別"
        selected={entry.categoryId}
        options={categoryOptions}
        onPick={(id) => change({ ...entry, categoryId: id })}
      />
      <PickerSheet
        open={picker === 'account'}
        onOpenChange={(o) => setPicker(o ? 'account' : null)}
        title="帳戶"
        selected={entry.accountId}
        options={accountOptions}
        onPick={(id) => change(chooseAccount(entry, id, ctx))}
      />
      <DateSheet
        open={picker === 'date'}
        onOpenChange={(o) => setPicker(o ? 'date' : null)}
        value={entry.date}
        today={today}
        onPick={(date) => change({ ...entry, date })}
      />
      <NoteSheet
        // Opened afresh each time, from the note as it is.
        key={picker === 'note' ? 'note:open' : 'note'}
        open={picker === 'note'}
        title={shared ? '說明' : '備註'}
        onOpenChange={(o) => setPicker(o ? 'note' : null)}
        value={entry.note}
        onDone={(note) => change({ ...entry, note })}
      />
      <NoteSheet
        key={picker === 'invoice' ? 'invoice:open' : 'invoice'}
        open={picker === 'invoice'}
        title="發票號碼"
        placeholder="例如：XY12345678"
        onOpenChange={(o) => setPicker(o ? 'invoice' : null)}
        value={entry.invoice ?? ''}
        onDone={(text) =>
          change({ ...entry, invoice: normalizeInvoice(text) ?? text })
        }
      />
    </div>
  )
}

/** Sends one change to a friend's or group's expenses batch; an error message, or null. */
export async function expenseBatch(
  scope: ShareScope,
  body: { upserts: Array<SharedExpenseInput>; deletes: Array<string> },
): Promise<string | null> {
  const { data, error, response } =
    scope.kind === 'friend'
      ? await api.POST('/friends/{friendId}/expenses/batch', {
          params: { path: { friendId: scope.id } },
          body,
        })
      : await api.POST('/groups/{groupId}/expenses/batch', {
          params: { path: { groupId: scope.id } },
          body,
        })
  if (response.status === 422 && error && 'errors' in error) {
    const p = error.errors.at(0)
    if (!p) return '無法儲存'
    return splitProblemMessages[p.code] ?? knownOr(p.code, p.message)
  }
  return data ? null : apiErrorMessage(error)
}

function knownOr(code: string, fallback: string): string {
  const known = errorCodeMessage(code)
  return known === '發生未知錯誤' ? fallback : known
}

/** Deletes one transaction through the register's batch; an error message, or null. */
export async function deleteTransaction(
  budgetId: string,
  id: string,
): Promise<string | null> {
  const { data, error, response } = await api.POST(
    '/budgets/{budgetId}/transactions/batch',
    {
      params: { path: { budgetId } },
      body: { upserts: [], deletes: [id] },
    },
  )
  if (response.status === 422 && error && 'errors' in error) {
    const p = error.errors.at(0)
    return p ? (problemMessages[p.code] ?? p.message) : '無法刪除'
  }
  return data ? null : apiErrorMessage(error)
}

/**
 * What a save changes is reloaded: the budget's ledger, and with a shared
 * expense the friends', groups' and their expenses' pages.
 */
export async function afterSave(
  queryClient: QueryClient,
  budgetId: string,
  shared: boolean,
): Promise<void> {
  await Promise.all([
    ledgerChanged(queryClient, budgetId),
    ...(shared
      ? [
          queryClient.invalidateQueries({ queryKey: friendsQuery.queryKey }),
          queryClient.invalidateQueries({ queryKey: groupsQuery.queryKey }),
          queryClient.invalidateQueries({
            queryKey: ['get', '/friends/{friendId}/expenses'],
          }),
          queryClient.invalidateQueries({
            queryKey: ['get', '/groups/{groupId}/expenses'],
          }),
        ]
      : []),
  ])
}

function directionLabel(d: 'out' | 'in', transfer: boolean): string {
  if (transfer) return d === 'out' ? '轉出' : '轉入'
  return d === 'out' ? '支出' : '收入'
}

/** `今天`, `昨天`, `前天`, else the date as every date reads, with its weekday. */
export function dayLabel(date: string, today: string): string {
  const day = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return new Date(y, m - 1, d)
  }
  const diff = Math.round(
    (day(today).getTime() - day(date).getTime()) / 86_400_000,
  )
  const weekday = '日一二三四五六'[day(date).getDay()]
  const named = ['今天', '昨天', '前天'][diff]
  const shown =
    date.slice(0, 4) === today.slice(0, 4)
      ? formatDate(date)
      : date.replaceAll('-', '/')
  return named ? `${named}　${shown}（${weekday}）` : `${shown}（${weekday}）`
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>
}

function FieldRow({
  icon,
  label,
  flagged,
  disabled,
  onClick,
  children,
}: {
  icon: React.ReactNode
  label: string
  flagged?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-invalid={flagged || undefined}
        className={cn(
          'flex h-12 w-full items-center gap-3 border-b border-rule px-4 text-left active:bg-accent disabled:opacity-60',
          flagged && 'bg-destructive/10',
        )}
      >
        <span
          className={cn(
            'shrink-0 text-muted-foreground [&>svg]:size-4',
            flagged && 'text-destructive',
          )}
        >
          {icon}
        </span>
        <span className="w-24 shrink-0 text-sm text-muted-foreground">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-right">{children}</span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  )
}

/** One value of a member line: tapped to type it, or to switch it. */
function LineCell({
  label,
  value,
  hint,
  strong,
  onClick,
}: {
  label: string
  value: string
  hint: string
  strong?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 min-w-16 items-center justify-end gap-1 rounded-md border border-input px-2 active:bg-accent',
        strong && 'border-kraft bg-kraft/15',
      )}
    >
      {label && value && (
        <span className="text-xs text-muted-foreground">{label}</span>
      )}
      {value ? (
        <span className="amount">{value}</span>
      ) : (
        <span className="text-muted-foreground">{hint || '—'}</span>
      )}
    </button>
  )
}

/** A member's part or payment, typed on a number pad of its own. */
function PadSheet({
  open,
  onOpenChange,
  title,
  initial,
  minorUnits,
  operators,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  initial: string
  minorUnits: number
  operators: boolean
  onDone: (text: string) => void
}) {
  const [text, setText] = useState(initial)
  function press(key: PadKey) {
    if (!operators && ['+', '-', '*', '/'].includes(key)) return
    setText((t) => pressPad(t, key, minorUnits))
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="gap-0 rounded-t-xl p-0 pb-[env(safe-area-inset-bottom)]"
      >
        <SheetHeader className="flex-row items-center justify-between">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">
            用數字鍵盤輸入
          </SheetDescription>
          <Button
            size="sm"
            onClick={() => {
              onDone(text)
              onOpenChange(false)
            }}
          >
            完成
          </Button>
        </SheetHeader>
        <div className="amount px-5 pb-3 text-right text-4xl">
          {text ? (
            showExpression(text)
          ) : (
            <span className="text-muted-foreground/50">0</span>
          )}
        </div>
        <NumberPad
          minorUnits={minorUnits}
          className="border-t border-rule"
          onKey={press}
        />
      </SheetContent>
    </Sheet>
  )
}

/** The date, from a calendar (ADR-100), with today and the two days before a tap away. */
function DateSheet({
  open,
  onOpenChange,
  value,
  today,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  value: string
  today: string
  onPick: (date: string) => void
}) {
  const [y, m, d] = value.split('-').map(Number)
  const selected = new Date(y, m - 1, d)
  const [ty, tm, td] = today.split('-').map(Number)
  const recent = [0, 1, 2].map((n) => ({
    label: ['今天', '昨天', '前天'][n],
    date: isoDate(new Date(ty, tm - 1, td - n)),
  }))
  function pick(date: string) {
    onPick(date)
    onOpenChange(false)
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="items-center gap-3 rounded-t-xl pb-[calc(1rem+env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="w-full pb-0">
          <SheetTitle>日期</SheetTitle>
          <SheetDescription className="sr-only">選擇日期</SheetDescription>
        </SheetHeader>
        <div className="flex gap-2">
          {recent.map((r) => (
            <Button
              key={r.label}
              variant={r.date === value ? 'default' : 'outline'}
              onClick={() => pick(r.date)}
            >
              {r.label}
            </Button>
          ))}
        </div>
        <Calendar
          mode="single"
          locale={zhTW}
          weekStartsOn={0}
          selected={selected}
          defaultMonth={selected}
          onSelect={(date) => {
            if (date) pick(isoDate(date))
          }}
          className="[--cell-size:--spacing(11)]"
        />
      </SheetContent>
    </Sheet>
  )
}

function NoteSheet({
  open,
  onOpenChange,
  title,
  placeholder,
  value,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  placeholder?: string
  value: string
  onDone: (note: string) => void
}) {
  const [text, setText] = useState(value)
  function done() {
    onDone(text.trim())
    onOpenChange(false)
  }
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="gap-3 rounded-t-xl pb-[calc(1rem+env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="flex-row items-center justify-between pb-0">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">{title}</SheetDescription>
          <Button size="sm" onClick={done}>
            完成
          </Button>
        </SheetHeader>
        <div className="px-4">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                done()
              }
            }}
            autoFocus
            enterKeyHint="done"
            placeholder={
              placeholder ??
              (title === '說明' ? '例如：晚餐' : '例如：和同事午餐')
            }
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring"
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}
