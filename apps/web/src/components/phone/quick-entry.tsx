import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowDownIcon,
  CalendarIcon,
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
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { Segmented } from '#/components/phone/fields'
import { NumberPad } from '#/components/phone/number-pad'
import { BarButton } from '#/components/phone/page'
import { CategorySheet, PickerSheet } from '#/components/phone/picker-sheet'
import {
  OFFLINE,
  afterSave,
  dayName,
  expenseBatch,
  plainDay,
  transactionBatch,
} from '#/components/phone/saving'
import {
  AmountSheet,
  DateSheet,
  PadAmount,
  TextSheet,
} from '#/components/phone/sheets'
import { Button } from '#/components/ui/button'
import { apiErrorMessage } from '#/lib/apiError'
import { meQueryOptions } from '#/lib/auth'
import {
  accountRefs,
  accountsQuery,
  budgetMonthQuery,
  categoriesQuery,
  friendsQuery,
  groupsQuery,
  payeesQuery,
} from '#/lib/budget'
import { budgetLines } from '#/lib/budget-month'
import { formatAmount } from '#/lib/money'
import { leftByCategory } from '#/lib/phone-budget'
import {
  categoryCells,
  categoryChoices,
  chooseAccount,
  choosePayee,
  chooseSide,
  defaultAccount,
  entryAccounts,
  entryDraft,
  entryFromRow,
  entryInput,
  entryProblem,
  frequentCategories,
  isBlankEntry,
  needsCategory,
  newEntry,
  padValue,
  payeeChoices,
  payeeSuggestions,
  pressPad,
  readEntryDraft,
  transferSides,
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
import { categoryRefs, isoDate, normalizeInvoice, rank } from '#/lib/register'
import { friendPeople, groupPeople } from '#/lib/split'
import { cn } from '#/lib/utils'
import type { PickerOption } from '#/components/phone/picker-sheet'
import type { Account, Budget } from '#/lib/budget'
import type { EntryField, PayeeChoice, QuickEntry } from '#/lib/quick-entry'
import type { ShareScope } from '#/lib/quick-split'
import type { Context, Row } from '#/lib/register'
import type { People, SplitRow } from '#/lib/split'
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
  | {
      kind: 'new'
      /** What it starts with, from the page that opened it: no draft then. */
      start?: Partial<QuickEntry>
      /** The account it starts in, from that account's page. */
      accountId?: string
    }
  | { kind: 'transaction'; row: Row }
  | {
      kind: 'expense'
      scope: ScopeInfo
      row: SplitRow | null
      initial: QuickEntry
    }

/**
 * The phone's form for one transaction or shared expense (ADR-156, ADR-180,
 * ADR-181, ADR-234), in a full-screen sheet: the amount typed first on the
 * number pad, the payees used most a tap away above it, the rest picked
 * from lists in sheets, and 儲存 under the thumb. Saved through the
 * register's or the splitting pages' batch endpoint. A new entry half
 * filled is kept as a draft per budget.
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
  // What each category's budget has left, beside it when it is picked: a
  // help the form does not wait for.
  const month = useQuery({
    ...budgetMonthQuery(budget.id, isoDate(new Date()).slice(0, 7)),
    enabled: open,
  })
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
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      titleHidden
      size="full"
      bodyClassName="flex flex-col overflow-hidden pb-0"
    >
      {failed ? (
        <Waiting onClose={() => onOpenChange(false)}>
          <p className="px-6 text-sm text-destructive" role="alert">
            {apiErrorMessage(failed.error)}
          </p>
        </Waiting>
      ) : ready ? (
        <EntryForm
          budget={budget}
          mode={mode}
          title={title}
          accounts={accounts.data}
          ctx={{
            accounts: accountRefs(accounts.data),
            categories: categoryRefs(categories.data),
            minorUnits: budget.minorUnits,
          }}
          payees={payees.data}
          left={
            month.data
              ? leftByCategory(
                  budgetLines(categories.data, month.data.envelopes, {
                    all: true,
                    targets: month.data.targets,
                    spokenFor: month.data.spokenFor,
                  }),
                )
              : new Map()
          }
          scopes={scopes}
          onClose={() => onOpenChange(false)}
          onSaved={(message) => {
            onOpenChange(false)
            onSaved(message)
          }}
        />
      ) : (
        <Waiting onClose={() => onOpenChange(false)}>
          <p className="text-sm text-muted-foreground">載入中…</p>
        </Waiting>
      )}
    </BottomSheet>
  )
}

/** The tab bar's ＋: a new entry in the budget. */
export function QuickEntrySheet({
  accountId,
  ...props
}: {
  budget: Budget
  accountId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (message: string) => void
}) {
  return <EntrySheet {...props} mode={{ kind: 'new', accountId }} />
}

function Waiting({
  onClose,
  children,
}: {
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <>
      <div className="flex h-12 shrink-0 items-center px-1">
        <BarButton label="關閉" onClick={onClose}>
          <XIcon />
        </BarButton>
      </div>
      <div className="flex flex-1 items-center justify-center">{children}</div>
    </>
  )
}

type LinePick = { member: string; field: SplitLineField }

type Picker =
  | 'payee'
  | 'category'
  | 'account'
  | 'from'
  | 'to'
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

/** What the form's tabs choose between. */
type Tab = 'out' | 'in' | 'transfer'

function EntryForm({
  budget,
  mode,
  title,
  accounts,
  ctx,
  payees,
  left,
  scopes,
  onClose,
  onSaved,
}: {
  budget: Budget
  mode: EntryMode
  title: string
  accounts: Array<Account>
  ctx: Context
  payees: Array<PayeeChoice>
  /** What each category's budget has free this month. */
  left: Map<string, number>
  scopes: Array<ScopeInfo>
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const queryClient = useQueryClient()
  const today = isoDate(new Date())
  /** A new entry of the tab bar's, whose half-filled state is kept. */
  const drafted = mode.kind === 'new' && !mode.start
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
    const draft = drafted
      ? readEntryDraft(readStored(draftKey(budget.id)))
      : null
    if (draft && !isBlankEntry(draft)) {
      // A draft shared with someone no longer offered is kept as the user's own.
      const known = scopes.some(
        (s) =>
          s.scope.kind === draft.shared?.scope.kind &&
          s.scope.id === draft.shared.scope.id,
      )
      return draft.shared && !known ? unshare(draft) : draft
    }
    const here = mode.accountId ? ctx.accounts.get(mode.accountId) : undefined
    const start = newEntry(
      crypto.randomUUID(),
      today,
      here && !here.closed
        ? here.id
        : defaultAccount(ctx, readStored(lastAccountKey(budget.id))),
    )
    return { ...start, ...mode.start }
  })
  /** 轉帳 chosen before its other account is. */
  const [moving, setMoving] = useState(entry.transferTo !== null)
  const [picker, setPicker] = useState<Picker>(null)
  /** Shown once 儲存 was tapped with something missing, or the server said no. */
  const [shown, setShown] = useState<{
    field: EntryField | null
    message: string
  } | null>(null)
  const [saving, setSaving] = useState(false)

  // The draft of a new entry follows every change (ADR-043).
  useEffect(() => {
    if (!drafted) return
    writeStored(
      draftKey(budget.id),
      isBlankEntry(entry) ? null : entryDraft(entry),
    )
  }, [budget.id, entry, drafted])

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
  const tab: Tab = moving && !shared ? 'transfer' : entry.direction
  const sides = transferSides(entry)

  function chooseTab(next: Tab) {
    setMoving(next === 'transfer')
    if (next === 'transfer') {
      // From the account it is in, unless it already moved money in.
      return change({
        ...entry,
        direction: entry.transferTo ? entry.direction : 'out',
        payee: '',
        categoryId: null,
      })
    }
    const kind = next === 'out' ? 'expense' : 'income'
    change({
      ...entry,
      direction: next,
      transferTo: null,
      // A category of the other kind was meant for the other tab.
      categoryId: category?.kind === kind ? entry.categoryId : null,
    })
  }

  function problem() {
    if (shared) return sharedProblem(entry, shared, ctx, expenseBase)
    const amount = entryProblem(entry, ctx, base)
    if (tab === 'transfer' && amount?.field !== 'amount') {
      if (!sides.from)
        return {
          field: 'account' as const,
          side: 'from' as const,
          message: '請選從哪個帳戶轉出',
        }
      if (!sides.to)
        return {
          field: 'account' as const,
          side: 'to' as const,
          message: '請選轉到哪個帳戶',
        }
    }
    return amount
  }

  async function save() {
    const found = problem()
    if (found) {
      setShown(found)
      // What is missing is picked next.
      if ('side' in found) setPicker(found.side)
      else if (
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
        if (drafted) writeStored(draftKey(budget.id), null)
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
        message: drafted ? '無法連線至伺服器；這筆仍保留在草稿裡' : OFFLINE,
      })
    } finally {
      setSaving(false)
    }
  }

  /** Saves through the register's batch; an error message, or null. */
  async function saveTransaction(): Promise<string | null> {
    const input = entryInput(entry, ctx, base)
    return input
      ? transactionBatch(budget.id, { upserts: [input], deletes: [] })
      : '無法儲存'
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
          : await transactionBatch(budget.id, {
              upserts: [],
              deletes: [entry.id],
            })
      if (error) {
        setShown({ field: null, message: error })
        return
      }
      await afterSave(queryClient, budget.id, mode.kind === 'expense')
      onSaved('已刪除')
    } catch {
      setShown({ field: null, message: OFFLINE })
    } finally {
      setSaving(false)
    }
  }

  // ---------- the pickers' options

  function payeeOptions(query: string): Array<PickerOption> {
    return payeeChoices(payees, query).list.map((p) => ({
      id: p.name,
      label: p.name,
      hint: p.lastCategoryId
        ? ctx.categories.get(p.lastCategoryId)?.path
        : undefined,
    }))
  }

  // 餘額調整 makes it a balance adjustment (ADR-204), not a shared expense.
  const cells = (query: string) =>
    categoryCells(
      categoryChoices(ctx, entry.direction, query, shared ? null : entry),
    ).map((c) => {
      const free = left.get(c.id)
      return {
        ...c,
        left:
          free === undefined || entry.direction === 'in'
            ? undefined
            : { text: money(free), short: free < 0 },
      }
    })

  /** The accounts to pick; `side` those a transfer moves money between. */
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
  const suggested =
    shared || tab === 'transfer' ? [] : payeeSuggestions(entry, payees, ctx, 8)
  const near = dayName(entry.date, today)

  return (
    <>
      {/* Close, what it is, delete. */}
      <div className="flex h-12 shrink-0 items-center px-1">
        <BarButton label="關閉" onClick={onClose}>
          <XIcon />
        </BarButton>
        {shared ? (
          <span className="min-w-0 flex-1 truncate text-center font-medium">
            {settlement ? '還款' : `和${scope?.name ?? ''}分帳`}
          </span>
        ) : (
          <Segmented<Tab>
            label={title}
            value={tab}
            options={[
              { value: 'out', label: '支出' },
              { value: 'in', label: '收入' },
              { value: 'transfer', label: '轉帳' },
            ]}
            onChange={chooseTab}
            className="mx-auto w-56"
          />
        )}
        {canDelete ? (
          <BarButton
            label={mode.kind === 'expense' ? '刪除這筆分帳' : '刪除這筆交易'}
            disabled={saving}
            onClick={() => void remove()}
            className="text-destructive"
          >
            <Trash2Icon />
          </BarButton>
        ) : drafted && !isBlankEntry(entry) ? (
          <button
            type="button"
            className="h-11 w-11 text-sm text-muted-foreground"
            onClick={() => {
              setMoving(false)
              change(newEntry(crypto.randomUUID(), today, entry.accountId))
            }}
          >
            重填
          </button>
        ) : (
          <span className="w-11" />
        )}
      </div>

      <PadAmount
        text={entry.amount}
        shown={
          value === null
            ? null
            : `${tab === 'in' && !shared ? '+' : ''}${money(value)}`
        }
        problem={shown?.message}
        className="shrink-0 px-4"
        amountClassName={cn(
          'text-5xl [@media(max-height:700px)]:text-4xl',
          !shared && tab === 'in' && value !== null && 'text-positive',
          flagged('amount') && 'text-destructive',
        )}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        {tab === 'transfer' ? (
          <div className="border-t border-rule">
            <Line
              icon={<LandmarkIcon />}
              label="從"
              value={sides.from ? ctx.accounts.get(sides.from)?.name : ''}
              flagged={flagged('account') && !sides.from}
              onClick={() => setPicker('from')}
            />
            <Line
              icon={<ArrowDownIcon />}
              label="到"
              value={sides.to ? ctx.accounts.get(sides.to)?.name : ''}
              flagged={flagged('account') && !sides.to}
              onClick={() => setPicker('to')}
            />
          </div>
        ) : (
          !settlement && (
            <div className="border-t border-rule">
              <Line
                icon={<StoreIcon />}
                label="收付款對象"
                value={entry.payee}
                placeholder={
                  !shared
                    ? '選擇或輸入'
                    : entry.note.trim()
                      ? '可留空'
                      : '選擇，或填說明'
                }
                flagged={flagged('payee')}
                onClick={() => setPicker('payee')}
              />
              {suggested.length > 0 && (
                <div
                  role="group"
                  aria-label="常用的收付款對象"
                  className="no-scrollbar flex gap-2 overflow-x-auto border-b border-rule px-4 py-2"
                >
                  {suggested.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() =>
                        change(choosePayee(entry, p.name, payees, ctx))
                      }
                      className="h-9 max-w-40 shrink-0 truncate rounded-full border border-rule bg-background px-3.5 text-sm active:bg-accent"
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        )}
        {need.category && (tab !== 'transfer' || other) && (
          <Line
            icon={<TagIcon />}
            label={shared ? '我的份類別' : '類別'}
            value={category?.path}
            flagged={flagged('category')}
            onClick={() => setPicker('category')}
          />
        )}
        <div className="flex border-b border-rule">
          {need.account && tab !== 'transfer' && (
            <Line
              icon={<LandmarkIcon />}
              name="帳戶"
              value={account?.name}
              placeholder="選擇帳戶"
              flagged={flagged('account')}
              onClick={() => setPicker('account')}
              className="w-1/2 border-r border-b-0"
            />
          )}
          <Line
            icon={<CalendarIcon />}
            name="日期"
            value={
              near
                ? `${near} ${plainDay(entry.date, today).slice(0, 5)}`
                : plainDay(entry.date, today)
            }
            flagged={flagged('date')}
            onClick={() => setPicker('date')}
            className="w-auto min-w-0 flex-1 border-b-0"
          />
        </div>
        {shared && choice && (
          <Line
            icon={<UsersIcon />}
            label="誰付、怎麼分"
            value={choice.text}
            flagged={flagged('split')}
            onClick={() => setPicker('split')}
          />
        )}
        {shared &&
          lines.map((l) => (
            <div
              key={l.member}
              className="flex h-12 shrink-0 items-center gap-2 border-b border-rule pr-4 pl-12 text-sm"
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
            </div>
          ))}
        {entry.note && (
          <Line
            icon={<StickyNoteIcon />}
            label={shared ? '說明' : '備註'}
            value={entry.note}
            onClick={() => setPicker('note')}
          />
        )}
        {!shared && entry.invoice && (
          <Line
            icon={<ReceiptTextIcon />}
            label="發票"
            value={<span className="font-mono text-sm">{entry.invoice}</span>}
            flagged={flagged('invoice')}
            onClick={() => setPicker('invoice')}
          />
        )}
        {/* What most entries leave empty: small, until it is wanted. */}
        <div className="flex flex-wrap gap-2 px-4 py-2.5">
          {!entry.note && (
            <Extra icon={<StickyNoteIcon />} onClick={() => setPicker('note')}>
              {shared ? '說明' : '備註'}
            </Extra>
          )}
          {!shared && !entry.invoice && (
            <Extra
              icon={<ReceiptTextIcon />}
              onClick={() => setPicker('invoice')}
            >
              發票
            </Extra>
          )}
          {mode.kind === 'new' && scopes.length > 0 && tab !== 'transfer' && (
            <Extra
              icon={<UsersIcon />}
              on={Boolean(shared)}
              onClick={() => setPicker('scope')}
            >
              {scope ? `和${scope.name}分` : '和朋友分'}
            </Extra>
          )}
        </div>
      </div>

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
      <div className="shrink-0 px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        <Button
          onClick={() => void save()}
          disabled={saving}
          className="h-12 w-full text-base"
        >
          {saving ? '儲存中…' : '儲存'}
        </Button>
      </div>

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
        <AmountSheet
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
          unit={lineWeights ? lineView?.partHint : undefined}
          onDone={(text) => {
            if (!linePick) return
            const next = setLine(
              entry,
              shared,
              ctx,
              linePick.member,
              linePick.field,
              text,
            )
            if (typeof next === 'string') return next
            change(next)
          }}
        />
      )}
      <PickerSheet
        open={picker === 'payee'}
        onOpenChange={(o) => setPicker(o ? 'payee' : null)}
        title="收付款對象"
        selected={entry.payee || null}
        options={payeeOptions}
        autoFocus
        searchPlaceholder="輸入名稱"
        onPick={(name) => change(choosePayee(entry, name, payees, ctx))}
        fresh={(q) => payeeChoices(payees, q).fresh}
        onFresh={(name) => change(choosePayee(entry, name, payees, ctx))}
      />
      <CategorySheet
        open={picker === 'category'}
        onOpenChange={(o) => setPicker(o ? 'category' : null)}
        title={shared ? '我的份類別' : '類別'}
        selected={entry.categoryId}
        frequent={frequentCategories(payees, ctx, entry.direction, 6)}
        options={cells('')}
        search={cells}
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
      {(['from', 'to'] as const).map((side) => (
        <PickerSheet
          key={side}
          open={picker === side}
          onOpenChange={(o) => setPicker(o ? side : null)}
          title={side === 'from' ? '從哪個帳戶' : '到哪個帳戶'}
          selected={sides[side]}
          options={accountOptions}
          onPick={(id) => change(chooseSide(entry, side, id, ctx))}
        />
      ))}
      <DateSheet
        open={picker === 'date'}
        onOpenChange={(o) => setPicker(o ? 'date' : null)}
        value={entry.date}
        today={today}
        onPick={(date) => change({ ...entry, date })}
      />
      <TextSheet
        open={picker === 'note'}
        title={shared ? '說明' : '備註'}
        placeholder={shared ? '例如：晚餐' : '例如：和同事午餐'}
        onOpenChange={(o) => setPicker(o ? 'note' : null)}
        initial={entry.note}
        onDone={(note) => change({ ...entry, note })}
      />
      <TextSheet
        open={picker === 'invoice'}
        title="發票號碼"
        placeholder="例如：XY12345678"
        onOpenChange={(o) => setPicker(o ? 'invoice' : null)}
        initial={entry.invoice ?? ''}
        onDone={(text) =>
          change({ ...entry, invoice: normalizeInvoice(text) ?? text })
        }
      />
    </>
  )
}

/**
 * One value of the form, the whole line to tap. A line that shares its
 * width with another says what it is only to screen readers (`name`).
 */
function Line({
  icon,
  label,
  name,
  value,
  placeholder = '選擇',
  flagged,
  onClick,
  className,
}: {
  icon: React.ReactNode
  label?: string
  name?: string
  value: React.ReactNode
  placeholder?: string
  flagged?: boolean
  onClick: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-invalid={flagged || undefined}
      className={cn(
        'flex h-13 w-full shrink-0 items-center gap-3 border-b border-rule px-4 text-left active:bg-accent [@media(max-height:700px)]:h-11',
        flagged && 'bg-destructive/10',
        className,
      )}
    >
      <span
        className={cn(
          'shrink-0 text-muted-foreground [&>svg]:size-4.5',
          flagged && 'text-destructive',
        )}
      >
        {icon}
      </span>
      {label && (
        <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      )}
      {name && <span className="sr-only">{name}</span>}
      <span
        className={cn(
          'min-w-0 flex-1 truncate',
          label && 'text-right',
          !value && 'text-muted-foreground/70',
        )}
      >
        {value || placeholder}
      </span>
    </button>
  )
}

/** Something most entries do without, added with a tap. */
function Extra({
  icon,
  on = false,
  onClick,
  children,
}: {
  icon: React.ReactNode
  on?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-9 max-w-full items-center gap-1.5 rounded-full border border-dashed border-input px-3.5 text-sm text-muted-foreground active:bg-accent [&>svg]:size-4 [&>svg]:shrink-0',
        on && 'border-solid border-kraft/60 bg-kraft/15 text-foreground',
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </button>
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
        'flex h-9 min-w-16 items-center justify-end gap-1 rounded-md border border-input px-2 active:bg-accent',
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
