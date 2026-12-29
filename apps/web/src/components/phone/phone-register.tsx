import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowLeftRightIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  LockIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Amount } from '#/components/amount'
import { AccountSheet } from '#/components/phone/account-form'
import { PhoneCard, PhoneLoan } from '#/components/phone/account-summary'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { usePageAdd } from '#/components/phone/context'
import {
  BarButton,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
  RowText,
  Tick,
  rowClass,
} from '#/components/phone/page'
import {
  CategorySheet,
  PickerSheet,
  SearchField,
} from '#/components/phone/picker-sheet'
import { EntrySheet } from '#/components/phone/quick-entry'
import { ReviewSheet } from '#/components/phone/review-sheet'
import {
  OFFLINE,
  dayLabel,
  restoreInputs,
  transactionBatch,
} from '#/components/phone/saving'
import { AmountSheet } from '#/components/phone/sheets'
import { SwipeRow } from '#/components/phone/swipe-row'
import { hush, say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountRefs,
  accountsQuery,
  categoriesQuery,
  ledgerChanged,
  schedulesQuery,
  splittingKind,
  upcomingQuery,
} from '#/lib/budget'
import { cardsPaid, paidFrom } from '#/lib/card'
import { labelsOf } from '#/lib/labels'
import { amountInputValue, formatAmount } from '#/lib/money'
import {
  dropWord,
  filterParts,
  hasWord,
  toggleWord,
  typedAmount,
  withText,
} from '#/lib/phone-filter'
import { matchedTotal, matcher, parseQuery } from '#/lib/query'
import {
  cardDays,
  cardRows,
  categoryCells,
  categoryChoices,
  phoneLocked,
  toggleCleared,
} from '#/lib/quick-entry'
import {
  beforeOpening,
  categoryMode,
  categoryRefs,
  isoDate,
  openedOn,
  rowsFromTransactions,
  splittingProblem,
  toInput,
} from '#/lib/register'
import {
  isRegisterGroup,
  registerGroups,
  registerQuery,
} from '#/lib/register-view'
import { waitingFor } from '#/lib/review'
import { cn } from '#/lib/utils'
import type { EntryMode } from '#/components/phone/quick-entry'
import type { Account, Budget, Category } from '#/lib/budget'
import type { Context, Row, Transaction } from '#/lib/register'

/** Lines drawn at first, and added each time the end is reached. */
const PAGE = 120
const NO_CATEGORIES: Array<Category> = []

/**
 * A register on the phone (ADR-156, ADR-181, ADR-234): the transactions
 * under their days, newest first. The title switches the account; searching
 * takes the bar's place, typed or picked by chips over the desktop's own
 * query (ADR-194). A tap opens a transaction, swiping right clears it,
 * swiping left deletes it, holding one ticks several. Every change is saved
 * at once through the register's batch endpoint.
 */
export function PhoneRegister({
  budget,
  viewKey,
  q,
  onFilter,
}: {
  budget: Budget
  viewKey: string
  /** The filter's query, kept in the address; '' for none. */
  q: string
  onFilter: (q: string) => void
}) {
  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const register = useQuery(registerQuery(budget.id, viewKey))
  const [switching, setSwitching] = useState(false)
  const [setup, setSetup] = useState(false)
  const [searching, setSearching] = useState(false)
  const [entry, setEntry] = useState<EntryMode | null>(null)

  const group = isRegisterGroup(viewKey) ? registerGroups[viewKey] : null
  const account = accounts.data?.find((a) => a.id === viewKey)
  const members = (accounts.data ?? []).filter((a) =>
    group ? group.has(a) : a.id === viewKey,
  )
  const mu = budget.minorUnits
  const balance = members.reduce((s, a) => s + a.balance, 0)
  const cleared = members.reduce((s, a) => s + a.clearedBalance, 0)
  const mine = (accounts.data ?? []).filter((a) => !splittingKind(a.kind))
  const editable =
    account && !splittingKind(account.kind) && budget.role === 'owner'
  const finding = searching || q !== ''
  usePageAdd(
    account && !account.closed && !splittingKind(account.kind)
      ? () => setEntry({ kind: 'new', accountId: account.id })
      : null,
  )
  const failed = [accounts, categories, register].find((r) => r.isError)

  const title = (
    <button
      type="button"
      onClick={() => setSwitching(true)}
      className="-ml-2 flex h-11 min-w-0 items-center gap-1.5 rounded-md px-2 active:bg-accent"
    >
      <span className="truncate">{group ? group.title : account?.name}</span>
      <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )

  return (
    <PhonePage
      title={title}
      back={
        group
          ? undefined
          : { to: '/b/$budgetId/accounts', params: { budgetId: budget.id } }
      }
      actions={
        <>
          <BarButton
            label={finding ? '結束搜尋' : '搜尋'}
            onClick={() => {
              if (finding) {
                setSearching(false)
                if (q) onFilter('')
              } else setSearching(true)
            }}
          >
            {finding ? <XIcon /> : <SearchIcon />}
          </BarButton>
          {editable && (
            <BarButton label="帳戶設定" onClick={() => setSetup(true)}>
              <SettingsIcon />
            </BarButton>
          )}
        </>
      }
      header={
        finding && accounts.data && categories.data ? (
          <Search
            key={viewKey}
            q={q}
            onFilter={onFilter}
            // Typed at once when just opened, not when a link brought it.
            autoFocus={searching && q === ''}
            categories={categories.data}
            budget={budget}
            ctx={{
              accounts: accountRefs(accounts.data),
              categories: categoryRefs(categories.data),
              minorUnits: mu,
            }}
          />
        ) : (
          members.length > 0 && (
            <div className="flex items-baseline justify-between gap-3 px-4 pb-3">
              <Amount
                value={balance}
                minorUnits={mu}
                className="text-3xl leading-tight"
              />
              <span className="text-xs text-muted-foreground">
                已核對{' '}
                <span className="amount">{formatAmount(cleared, mu)}</span>
              </span>
            </div>
          )
        )
      }
    >
      {failed ? (
        <PageError error={failed.error} />
      ) : !accounts.data || !categories.data || !register.data ? (
        <LoadingRows />
      ) : !group && !account ? (
        <Empty>找不到這個帳戶。</Empty>
      ) : (
        <>
          {!finding && account?.kind === 'credit_card' && (
            <PhoneCard
              budget={budget}
              account={account}
              onPay={(amount, from) =>
                setEntry({
                  kind: 'new',
                  start: {
                    amount: amountInputValue(amount, mu),
                    transferTo: account.id,
                    accountId: from,
                    categoryId: null,
                  },
                })
              }
              onSetup={editable ? () => setSetup(true) : undefined}
            />
          )}
          {!finding && account?.kind === 'loan' && (
            <PhoneLoan
              budget={budget}
              account={account}
              onSetup={editable ? () => setSetup(true) : undefined}
            />
          )}
          <Lines
            // Ticks and swipes belong to what is shown.
            key={viewKey}
            budget={budget}
            accounts={accounts.data}
            categories={categories.data}
            transactions={register.data}
            shown={members.map((a) => a.id)}
            q={q}
            finding={finding}
            onOpen={setEntry}
          />
        </>
      )}

      {entry && (
        <EntrySheet
          // A new form for each transaction opened.
          key={entry.kind === 'transaction' ? entry.row.key : entry.kind}
          budget={budget}
          mode={entry}
          open
          onOpenChange={(o) => {
            if (!o) setEntry(null)
          }}
          onSaved={(message) => say(message)}
        />
      )}
      <AccountSwitcher
        budget={budget}
        accounts={accounts.data ?? []}
        current={viewKey}
        open={switching}
        onOpenChange={setSwitching}
      />
      {account && (
        <AccountSheet
          budget={budget}
          account={account}
          accounts={mine}
          open={setup}
          onOpenChange={setSetup}
        />
      )}
    </PhonePage>
  )
}

// ---------- the account shown

function AccountSwitcher({
  budget,
  accounts,
  current,
  open,
  onOpenChange,
}: {
  budget: Budget
  accounts: Array<Account>
  current: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const using = accounts.filter((a) => !a.closed)
  const total = (list: Array<Account>) =>
    list.reduce((s, a) => s + a.balance, 0)
  const line = (id: string, label: string, value: number) => (
    <li key={id}>
      <button
        type="button"
        aria-current={id === current || undefined}
        onClick={() => {
          onOpenChange(false)
          void navigate({
            to: '/b/$budgetId/accounts/$accountId',
            params: { budgetId: budget.id, accountId: id },
            // The tab's own page stays one step back.
            replace: true,
          })
        }}
        className={rowClass}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <Amount value={value} minorUnits={budget.minorUnits} />
        <Tick on={id === current} />
      </button>
    </li>
  )
  const parts = [
    {
      title: '預算內',
      key: 'on-budget',
      list: using.filter((a) => a.onBudget && !splittingKind(a.kind)),
    },
    {
      title: '預算外',
      key: 'off-budget',
      list: using.filter((a) => !a.onBudget),
    },
    {
      title: '分帳往來',
      key: null,
      list: using.filter((a) => a.onBudget && splittingKind(a.kind)),
    },
  ].filter((p) => p.list.length > 0)
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="看哪個帳戶"
      size="tall"
      action={
        <Link
          to="/b/$budgetId/accounts"
          params={{ budgetId: budget.id }}
          onClick={() => onOpenChange(false)}
          className="flex h-11 items-center px-3 text-sm text-kraft-ink"
        >
          管理帳戶
        </Link>
      }
    >
      <ul className="border-t border-rule">
        {line('all', '所有帳戶', total(accounts))}
      </ul>
      {parts.map((p) => (
        <section key={p.title}>
          <ListHeading className="static bg-transparent">{p.title}</ListHeading>
          <ul>
            {p.key &&
              p.list.length > 1 &&
              line(
                p.key,
                `全部${p.title}`,
                total(
                  accounts.filter(
                    (a) => a.onBudget === (p.key === 'on-budget'),
                  ),
                ),
              )}
            {p.list.map((a) => line(a.id, a.name, a.balance))}
          </ul>
        </section>
      ))}
    </BottomSheet>
  )
}

// ---------- searching

/** The inbox category generated shares go to when nothing says which (ADR-039). */
const INBOX = '待分類'

function Search({
  q,
  onFilter,
  autoFocus,
  categories,
  budget,
  ctx,
}: {
  q: string
  onFilter: (q: string) => void
  autoFocus: boolean
  categories: Array<Category>
  budget: Budget
  ctx: Context
}) {
  const parts = filterParts(q)
  const [typed, setTyped] = useState(parts.text)
  const [picking, setPicking] = useState<'category' | 'amount' | 'date' | null>(
    null,
  )
  const [error, setError] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  /** Applies what is typed; a `field:value` in it only once done typing. */
  function apply(text: string, done: boolean) {
    if (timer.current) clearTimeout(timer.current)
    const next = withText(q, text)
    const parsed = parseQuery(next)
    if ('error' in parsed) return done ? setError(parsed.error) : undefined
    setError('')
    if (!done && /[:"：]/.test(text)) return
    onFilter(next)
    if (done) setTyped(filterParts(next).text)
  }

  function type(text: string) {
    setTyped(text)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => apply(text, false), 250)
  }

  const toggle = (field: Parameters<typeof toggleWord>[1], value: string) =>
    onFilter(toggleWord(withText(q, typed), field, value))
  const number = typedAmount(typed)
  const inbox = categories.some((c) => c.name === INBOX && !c.archived)
  const quick = [
    { field: 'date', value: 'thismonth', label: '本月' },
    { field: 'date', value: 'lastmonth', label: '上個月' },
    { field: 'kind', value: 'expense', label: '支出' },
    { field: 'kind', value: 'income', label: '收入' },
    { field: 'is', value: 'review', label: '待確認' },
    ...(inbox ? [{ field: 'cat', value: INBOX, label: INBOX } as const] : []),
  ] as const
  const cells = (text: string) =>
    categoryCells(categoryChoices(ctx, 'out', text))
  const chip =
    'flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-sm active:bg-accent'

  return (
    <div className="pb-2">
      <div className="px-4">
        <SearchField
          value={typed}
          onChange={type}
          onEnter={() => {
            apply(typed, true)
            if (document.activeElement instanceof HTMLElement)
              document.activeElement.blur()
          }}
          placeholder="收付款對象、備註"
          autoFocus={autoFocus}
        />
      </div>
      <div className="no-scrollbar mt-2 flex gap-2 overflow-x-auto px-4">
        {parts.chips.map((c) => (
          <button
            key={c.word}
            type="button"
            aria-label={`拿掉${c.label}`}
            onClick={() => onFilter(dropWord(q, c.word))}
            className={cn(chip, 'max-w-56 border-kraft/60 bg-kraft/15')}
          >
            <span className="truncate">{c.label}</span>
            <XIcon className="-mr-1 size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
        {number && !hasWord(q, 'amt', number) && (
          <button
            type="button"
            onClick={() => {
              setTyped('')
              onFilter(toggleWord(withText(q, ''), 'amt', number))
            }}
            className={cn(chip, 'border-kraft/60')}
          >
            金額 {number}
          </button>
        )}
        {quick
          .filter((x) => !hasWord(q, x.field, x.value))
          .map((x) => (
            <button
              key={x.label}
              type="button"
              onClick={() => toggle(x.field, x.value)}
              className={cn(chip, 'border-rule text-muted-foreground')}
            >
              {x.label}
            </button>
          ))}
        {(
          [
            ['category', '類別…'],
            ['date', '月份…'],
            ['amount', '金額…'],
          ] as const
        ).map(([what, label]) => (
          <button
            key={what}
            type="button"
            onClick={() => setPicking(what)}
            className={cn(chip, 'border-rule text-muted-foreground')}
          >
            {label}
          </button>
        ))}
      </div>
      {(error || parts.error) && (
        <p role="alert" className="px-4 pt-2 text-sm text-destructive">
          {error || parts.error}
        </p>
      )}
      <CategorySheet
        open={picking === 'category'}
        onOpenChange={(o) => setPicking(o ? 'category' : null)}
        title="哪個類別"
        options={cells('')}
        search={cells}
        onPick={(id) => {
          const c = ctx.categories.get(id)
          if (c) toggle('cat', c.path)
        }}
      />
      <PickerSheet
        open={picking === 'date'}
        onOpenChange={(o) => setPicking(o ? 'date' : null)}
        title="哪個月份"
        options={() => monthOptions(new Date())}
        onPick={(value) => toggle('date', value)}
      />
      <AmountSheet
        open={picking === 'amount'}
        onOpenChange={(o) => setPicking(o ? 'amount' : null)}
        title="金額至少多少"
        initial=""
        minorUnits={budget.minorUnits}
        operators={false}
        doneLabel="篩選"
        onDone={(text) => {
          if (!text) return '請輸入金額'
          toggle('amt', `>=${text}`)
        }}
      />
    </div>
  )
}

/** This year and the last two, and their months so far. */
function monthOptions(now: Date) {
  const y = now.getFullYear()
  return [
    { id: 'thisyear', label: '今年' },
    { id: 'lastyear', label: '去年' },
    ...Array.from({ length: 24 }, (_, i) => {
      const d = new Date(y, now.getMonth() - i, 1)
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      return {
        id: month,
        label: `${d.getMonth() + 1} 月`,
        group: `${d.getFullYear()} 年`,
      }
    }),
  ]
}

// ---------- the transactions

function Lines({
  budget,
  accounts,
  categories,
  transactions,
  shown,
  q,
  finding,
  onOpen,
}: {
  budget: Budget
  accounts: Array<Account>
  categories: Array<Category>
  transactions: Array<Transaction>
  /** The accounts the register shows. */
  shown: Array<string>
  q: string
  finding: boolean
  onOpen: (mode: EntryMode) => void
}) {
  const queryClient = useQueryClient()
  const schedules = useQuery(schedulesQuery(budget.id))
  const upcoming = useQuery(upcomingQuery(budget.id))
  const [limit, setLimit] = useState(PAGE)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [reviewing, setReviewing] = useState<Row | null>(null)
  const [recategorizing, setRecategorizing] = useState(false)
  const [busy, setBusy] = useState(false)
  const today = isoDate(new Date())
  const mu = budget.minorUnits
  const ctx: Context = {
    accounts: accountRefs(accounts),
    categories: categoryRefs(categories),
    minorUnits: mu,
  }
  /** Purchases with an instalment plan (ADR-171). */
  const withPlan = new Set(
    (schedules.data ?? []).flatMap((s) =>
      s.installmentOf ? [s.installmentOf] : [],
    ),
  )
  const parsed = q ? parseQuery(q) : null
  const match =
    parsed && !('error' in parsed)
      ? matcher(parsed, {
          categories: ctx.categories,
          labels: new Map(
            (categories.length > 0 ? categories : NO_CATEGORIES).map((c) => [
              c.id,
              labelsOf(categories, c.id),
            ]),
          ),
          accounts: ctx.accounts,
          minorUnits: mu,
        })
      : null
  const kept = match
    ? transactions.filter((t) => match.transaction(t))
    : transactions
  const sums =
    match && !match.empty
      ? matchedTotal(match, transactions, new Set(shown))
      : null
  const rows = cardRows(rowsFromTransactions(kept, shown))
  // Each account's opening day: lines before it are history (ADR-199).
  const openings = openedOn(rows)
  const days = cardDays(rows.slice(0, limit))
  const selecting = ticked.size > 0
  const planned = (upcoming.data ?? []).filter(
    (o) =>
      shown.includes(o.accountId) ||
      (o.transferAccountId !== null && shown.includes(o.transferAccountId)) ||
      o.entries?.some((e) => shown.includes(e.accountId)),
  )

  /**
   * Saves changes and deletions together, and says so; what was deleted,
   * and lines changed several at a time (`before`), can be taken back.
   */
  async function send(
    upserts: Array<Row>,
    deletes: Array<Row>,
    done: string,
    before: Array<Row> = [],
  ): Promise<void> {
    for (const r of [
      ...upserts,
      ...deletes.map((d) => ({ ...d, deleted: true })),
    ]) {
      const why = splittingProblem(r, ctx)
      if (why) return say(why, 'error')
    }
    if (deletes.some((r) => withPlan.has(r.id)))
      return say('分期的交易請在電腦上刪除', 'error')
    setBusy(true)
    try {
      const error = await transactionBatch(budget.id, {
        upserts: upserts.map((r) => toInput(r, ctx)),
        deletes: deletes.map((r) => r.id),
      })
      if (error) return say(error, 'error')
      setTicked(new Set())
      await ledgerChanged(queryClient, budget.id)
      // What was deleted comes back as it was, with its id.
      const back = [...deletes, ...before]
      say(
        done,
        'info',
        back.length > 0
          ? { label: '復原', run: () => void restore(back) }
          : undefined,
      )
    } catch {
      say(OFFLINE, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function restore(back: Array<Row>) {
    try {
      const error = await transactionBatch(budget.id, {
        upserts: restoreInputs(back, ctx),
        deletes: [],
      })
      if (error) return say(`沒有復原：${error}`, 'error')
      await ledgerChanged(queryClient, budget.id)
      say(`已復原 ${back.length} 筆`)
    } catch {
      say(OFFLINE, 'error')
    }
  }

  /** Confirms what others or a schedule recorded, as it is (ADR-221). */
  async function confirm(targets: Array<Row>) {
    setBusy(true)
    try {
      const { data, error } = await api.POST(
        '/budgets/{budgetId}/transactions/reviewed',
        {
          params: { path: { budgetId: budget.id } },
          body: { ids: targets.map((r) => r.id) },
        },
      )
      if (!data) return say(apiErrorMessage(error), 'error')
      setTicked(new Set())
      await ledgerChanged(queryClient, budget.id)
      // One the user paid waits until its account is named (ADR-239).
      const unnamed = targets.filter(
        (r) => waitingFor(r, ctx) === 'account',
      ).length
      say(
        `已確認 ${data.reviewed} 筆${unnamed > 0 ? `，${unnamed} 筆要先點開選付款帳戶` : ''}`,
      )
    } catch {
      say(OFFLINE, 'error')
    } finally {
      setBusy(false)
    }
  }

  function clear(row: Row) {
    const next = toggleCleared(row)
    if (typeof next === 'string') return say(next, 'error')
    void send([next], [], next.cleared === 'cleared' ? '已核對' : '已取消核對')
  }

  function open(row: Row) {
    if (selecting) return tick(row)
    if (row.base?.sharedExpenseId) return setReviewing(row)
    const locked = phoneLocked(row, ctx, withPlan)
    if (locked) return say(locked, 'error')
    onOpen({ kind: 'transaction', row })
  }

  function tick(row: Row) {
    // What was said last is where the bar of the ticked lines comes.
    if (!selecting) hush()
    setTicked((was) => {
      const next = new Set(was)
      if (next.has(row.key)) next.delete(row.key)
      else next.add(row.key)
      return next
    })
  }

  const tickedRows = rows.filter((r) => ticked.has(r.key))
  const allCleared = tickedRows.every((r) => r.cleared !== 'uncleared')
  const waiting = tickedRows.filter((r) => waitingFor(r, ctx))
  const categorized = tickedRows.filter(
    (r) => categoryMode(r, ctx) === 'required',
  )

  function clearTicked() {
    const before = tickedRows.filter((r) => r.cleared !== 'reconciled')
    void send(
      before.map((r) => ({
        ...r,
        cleared: allCleared ? 'uncleared' : 'cleared',
      })),
      [],
      `${allCleared ? '已取消核對' : '已核對'} ${before.length} 筆`,
      before,
    )
  }

  const cells = (text: string) =>
    categoryCells(categoryChoices(ctx, 'out', text))

  return (
    <>
      {!finding && planned.length > 0 && (
        <Link
          to="/b/$budgetId/schedules"
          params={{ budgetId: budget.id }}
          className={rowClass}
        >
          <RowText
            icon={<CalendarClockIcon />}
            label={
              <span className="text-sm">30 天內有 {planned.length} 筆預定</span>
            }
            chevron
          />
        </Link>
      )}
      {sums && (
        <p className="flex items-baseline justify-between gap-3 px-4 pt-3 text-sm text-muted-foreground">
          <span>{sums.count} 筆</span>
          <span>
            共{' '}
            <Amount
              value={sums.total}
              minorUnits={mu}
              className="text-foreground"
            />
          </span>
        </p>
      )}
      {days.length === 0 && (
        <Empty>
          {finding && q
            ? '沒有符合的交易。拿掉一個條件試試。'
            : '還沒有交易。按下方的 ＋ 記一筆。'}
        </Empty>
      )}
      {days.map((day) => (
        <section key={day.date}>
          <ListHeading
            end={
              <Amount
                value={day.total}
                minorUnits={mu}
                className="font-normal text-muted-foreground"
              />
            }
          >
            {dayLabel(day.date, today)}
          </ListHeading>
          {day.rows.map((row) => (
            <SwipeRow
              key={row.key}
              onTap={() => open(row)}
              onLongPress={() => tick(row)}
              selecting={selecting}
              selected={ticked.has(row.key)}
              start={
                waitingFor(row, ctx) === 'account'
                  ? {
                      label: '選帳戶',
                      className: 'bg-kraft text-primary-foreground',
                      onAction: () => open(row),
                    }
                  : waitingFor(row, ctx)
                    ? {
                        label: '確認',
                        className: 'bg-kraft text-primary-foreground',
                        onAction: () => void confirm([row]),
                      }
                    : {
                        label: row.cleared === 'cleared' ? '取消核對' : '核對',
                        className: 'bg-positive text-background',
                        onAction: () => clear(row),
                      }
              }
              end={
                row.base?.sharedExpenseId
                  ? undefined
                  : {
                      label: '刪除',
                      className: 'bg-destructive text-white',
                      onAction: () => void send([], [row], '已刪除'),
                    }
              }
              className="border-b border-rule"
            >
              <Line
                row={row}
                ctx={ctx}
                multi={shown.length !== 1}
                budget={budget}
                history={beforeOpening(row, openings)}
              />
            </SwipeRow>
          ))}
        </section>
      ))}
      {rows.length > limit && (
        <More onReached={() => setLimit((n) => n + PAGE)}>
          還有 {rows.length - limit} 筆
        </More>
      )}

      {selecting && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-rule bg-popover pb-[env(safe-area-inset-bottom)] shadow-lg">
          <div className="flex items-center justify-between px-4 pt-2 text-sm">
            <span>
              已選 {tickedRows.length} 筆，共{' '}
              <Amount
                value={tickedRows.reduce((s, r) => s + r.amount, 0)}
                minorUnits={mu}
                className="text-foreground"
              />
            </span>
            <button
              type="button"
              onClick={() => setTicked(new Set())}
              className="-mr-2 h-10 px-3 text-kraft-ink"
            >
              取消
            </button>
          </div>
          <div className="flex gap-2 px-4 pb-3">
            {waiting.length > 0 && (
              <Button
                className="h-11 flex-1"
                disabled={busy}
                onClick={() => void confirm(waiting)}
              >
                確認 {waiting.length} 筆
              </Button>
            )}
            <Button
              variant="outline"
              className="h-11 flex-1"
              disabled={busy}
              onClick={clearTicked}
            >
              {allCleared ? '取消核對' : '核對'}
            </Button>
            <Button
              variant="outline"
              className="h-11 flex-1"
              disabled={busy || categorized.length === 0}
              onClick={() => setRecategorizing(true)}
            >
              換類別
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-11 text-destructive"
              aria-label="刪除"
              disabled={busy}
              onClick={() =>
                void send([], tickedRows, `已刪除 ${tickedRows.length} 筆`)
              }
            >
              <Trash2Icon />
            </Button>
          </div>
        </div>
      )}
      <CategorySheet
        open={recategorizing}
        onOpenChange={setRecategorizing}
        title={`${categorized.length} 筆換成哪個類別`}
        options={cells('')}
        search={cells}
        onPick={(categoryId) =>
          void send(
            categorized.map((r) => ({ ...r, categoryId })),
            [],
            `${categorized.length} 筆換成「${ctx.categories.get(categoryId)?.path ?? ''}」`,
            categorized,
          )
        }
      />
      <ReviewSheet
        budget={budget}
        accounts={accounts}
        ctx={ctx}
        row={reviewing}
        onClose={() => setReviewing(null)}
      />
    </>
  )
}

/** The end of what is drawn: reaching it draws more. */
function More({
  onReached,
  children,
}: {
  onReached: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const reached = useRef(onReached)
  useEffect(() => {
    reached.current = onReached
  })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const watch = new IntersectionObserver(
      (found) => {
        if (found.some((x) => x.isIntersecting)) reached.current()
      },
      { rootMargin: '600px' },
    )
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return (
    <button
      ref={ref}
      type="button"
      onClick={onReached}
      className="h-14 w-full text-sm text-muted-foreground"
    >
      {children}
    </button>
  )
}

/** One transaction: who and what on the left, the amount on the right. */
function Line({
  row,
  ctx,
  multi,
  budget,
  history,
}: {
  row: Row
  ctx: Context
  multi: boolean
  budget: Budget
  /** Dated before its account's opening balance, which holds it (ADR-199). */
  history: boolean
}) {
  // One payment for several cards (ADR-249), on the account or on a card.
  const cards = cardsPaid(row, ctx)
  const from = row.transferTo ?? paidFrom(row, ctx)
  const other = from ? ctx.accounts.get(from) : null
  const category = row.categoryId ? ctx.categories.get(row.categoryId) : null
  const account = ctx.accounts.get(row.accountId)
  // A transfer into a card is its payment, 繳卡費 (ADR-170).
  const name = other
    ? other.creditCard && row.amount < 0
      ? `繳卡費 ${other.name}`
      : `${row.amount < 0 ? '轉到' : '來自'} ${other.name}`
    : row.payee ||
      (cards ? `繳卡費 ${cards}` : '') ||
      (row.base?.isOpening
        ? '期初餘額'
        : row.anchor
          ? '餘額調整'
          : row.note || category?.name || '（沒有收付款對象）')
  const waits = waitingFor(row, ctx)
  // Of a shared expense the category is on the caller's share, not here.
  const share = row.base?.sharedExpenseId
    ? row.base.entries.find((e) => e.categoryId)?.categoryId
    : null
  const what = row.splits
    ? `拆分成 ${row.splits.length} 筆`
    : (category?.path ??
      (share ? `${ctx.categories.get(share)?.path ?? ''}，分帳` : ''))
  const detail = [
    what === name ? null : what,
    multi ? account?.name : null,
    other && row.payee !== other.name ? row.payee : null,
    row.note === what || row.note === name ? null : row.note,
  ].filter(Boolean)
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {other && (
            <ArrowLeftRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{name}</span>
          {waits && (
            <Tag strong>{waits === 'account' ? '選付款帳戶' : '待確認'}</Tag>
          )}
          {history && <Tag>期初前</Tag>}
        </div>
        {detail.length > 0 && (
          <div className="truncate text-xs text-muted-foreground">
            {detail.join('，')}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <span role="img" aria-label={clearedLabel(row)}>
          {row.cleared === 'cleared' && (
            <CheckIcon className="size-3.5 text-positive" />
          )}
          {row.cleared === 'reconciled' && (
            <LockIcon className="size-3 text-muted-foreground" />
          )}
        </span>
        <Amount
          value={row.amount}
          minorUnits={budget.minorUnits}
          className={cn(
            // Spending is what most lines are: the ink of the text.
            row.amount < 0 && 'text-foreground',
            row.amount > 0 && !other && 'amount-positive',
            other && 'text-muted-foreground',
          )}
        />
      </div>
    </div>
  )
}

function Tag({
  strong = false,
  children,
}: {
  strong?: boolean
  children: React.ReactNode
}) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-full bg-muted px-1.5 text-[0.65rem] leading-4 text-muted-foreground',
        strong && 'bg-kraft/20 text-kraft-ink',
      )}
    >
      {children}
    </span>
  )
}

function clearedLabel(row: Row): string {
  return row.cleared === 'cleared'
    ? '已核對'
    : row.cleared === 'reconciled'
      ? '已對帳'
      : '未核對'
}
