import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftRightIcon,
  CalendarIcon,
  ChevronRightIcon,
  LandmarkIcon,
  StickyNoteIcon,
  StoreIcon,
  TagIcon,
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
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountRefs,
  accountsQuery,
  categoriesQuery,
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
  categoryRefs,
  formatDate,
  isoDate,
  problemMessages,
  rank,
} from '#/lib/register'
import { cn } from '#/lib/utils'
import type { PickerOption } from '#/components/phone/picker-sheet'
import type { Account, Budget } from '#/lib/budget'
import type { EntryField, QuickEntry } from '#/lib/quick-entry'
import type { Context } from '#/lib/register'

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

/**
 * Quick entry, the phone's ＋ (ADR-156, ADR-180): a transaction typed amount
 * first, its payee, category, account and date picked from lists in sheets,
 * saved through the register's batch endpoint as soon as 儲存 is tapped. A
 * half-filled one is kept as a draft per budget and comes back when ＋ is
 * tapped again.
 */
export function QuickEntrySheet({
  budget,
  open,
  onOpenChange,
  onSaved,
}: {
  budget: Budget
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Said once the transaction is saved, in the user's words. */
  onSaved: (message: string) => void
}) {
  const accounts = useQuery({ ...accountsQuery(budget.id), enabled: open })
  const categories = useQuery({ ...categoriesQuery(budget.id), enabled: open })
  const payees = useQuery({ ...payeesQuery(budget.id), enabled: open })
  const failed = [accounts, categories, payees].find((q) => q.isError)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="h-dvh gap-0 p-0 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>記一筆</SheetTitle>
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
        ) : accounts.data && categories.data && payees.data ? (
          <EntryForm
            budget={budget}
            accounts={accounts.data}
            ctx={{
              accounts: accountRefs(accounts.data),
              categories: categoryRefs(categories.data),
              minorUnits: budget.minorUnits,
            }}
            payees={payees.data}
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

type Picker = 'payee' | 'category' | 'account' | 'date' | 'note' | null

function EntryForm({
  budget,
  accounts,
  ctx,
  payees,
  onClose,
  onSaved,
}: {
  budget: Budget
  accounts: Array<Account>
  ctx: Context
  payees: Array<{
    name: string
    lastCategoryId: string | null
    transactionCount: number
  }>
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const queryClient = useQueryClient()
  const today = isoDate(new Date())
  const [entry, setEntry] = useState<QuickEntry>(() => {
    const draft = readEntryDraft(readStored(draftKey(budget.id)))
    if (draft && !isBlankEntry(draft)) return draft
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

  // The draft follows every change (ADR-043); an untouched entry keeps none.
  useEffect(() => {
    writeStored(
      draftKey(budget.id),
      isBlankEntry(entry) ? null : entryDraft(entry),
    )
  }, [budget.id, entry])

  function change(next: QuickEntry) {
    setEntry(next)
    setShown(null)
  }

  const value = padValue(entry.amount, ctx.minorUnits)
  const account = entry.accountId ? ctx.accounts.get(entry.accountId) : null
  const other = entry.transferTo ? ctx.accounts.get(entry.transferTo) : null
  const category = entry.categoryId
    ? ctx.categories.get(entry.categoryId)
    : null
  const wantsCategory = needsCategory(entry, ctx)
  const money = (v: number) => formatAmount(v, ctx.minorUnits)

  async function save() {
    const problem = entryProblem(entry, ctx)
    if (problem) {
      setShown(problem)
      // What is missing is picked next.
      if (
        problem.field === 'payee' ||
        problem.field === 'category' ||
        problem.field === 'account' ||
        problem.field === 'date'
      )
        setPicker(problem.field)
      return
    }
    const input = entryInput(entry, ctx)
    if (!input) return
    setSaving(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/transactions/batch',
        {
          params: { path: { budgetId: budget.id } },
          body: { upserts: [input], deletes: [] },
        },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const p = error.errors.at(0)
        setShown({
          field: null,
          message: p ? (problemMessages[p.code] ?? p.message) : '無法儲存',
        })
        return
      }
      if (!data) {
        setShown({ field: null, message: apiErrorMessage(error) })
        return
      }
      writeStored(draftKey(budget.id), null)
      if (entry.accountId)
        writeStored(lastAccountKey(budget.id), entry.accountId)
      void ledgerChanged(queryClient, budget.id)
      const what = other
        ? `${entry.direction === 'out' ? '轉帳到' : '從'}${other.name}${entry.direction === 'out' ? '' : '轉入'}`
        : entry.payee.trim() || category?.name || '一筆交易'
      onSaved(
        `已記下：${what} ${entry.direction === 'out' ? '−' : '+'}${money(value ?? 0)}`,
      )
    } catch {
      setShown({
        field: null,
        message: '無法連線至伺服器；這筆仍保留在草稿裡',
      })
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
      group: query ? undefined : '收付款對象',
    }))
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
    return categoryChoices(ctx, entry.direction, query).map((c) => ({
      id: c.id,
      label: c.path,
      group: query ? undefined : c.kind === 'income' ? '收入' : '支出',
    }))
  }

  function accountOptions(query: string): Array<PickerOption> {
    const balances = new Map(accounts.map((a) => [a.id, a.balance]))
    return rank(entryAccounts(ctx), query, (a) => a.name).map((a) => ({
      id: a.id,
      label: a.name,
      hint: money(balances.get(a.id) ?? 0),
      group: query ? undefined : a.onBudget ? '預算內' : '預算外',
    }))
  }

  const flagged = (field: EntryField) => shown?.field === field

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Close (the draft stays), the direction, save. */}
      <div className="flex h-14 shrink-0 items-center gap-2 px-2">
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="關閉">
          <XIcon />
        </Button>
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
        <Button onClick={save} disabled={saving} className="min-w-16">
          {saving ? '儲存中' : '儲存'}
        </Button>
      </div>

      {/* The amount, large; a sum shows what was typed above it. */}
      <div className="flex min-h-24 flex-1 flex-col items-end justify-center px-5">
        <div className="h-5 font-mono text-sm text-muted-foreground">
          {isExpression(entry.amount) && showExpression(entry.amount)}
        </div>
        <div
          aria-live="polite"
          className={cn(
            'amount truncate text-5xl leading-tight',
            value === null && 'text-muted-foreground/50',
            entry.direction === 'in' && value !== null && 'text-positive',
            flagged('amount') && 'text-destructive',
          )}
        >
          {value === null
            ? '0'
            : `${entry.direction === 'in' ? '+' : ''}${money(value)}`}
        </div>
        <div className="mt-1 min-h-5 text-sm">
          {shown ? (
            <span className="text-destructive" role="alert">
              {shown.message}
            </span>
          ) : (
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

      <ul className="shrink-0 border-t border-rule">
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
            <Placeholder>選擇或輸入</Placeholder>
          )}
        </FieldRow>
        <FieldRow
          icon={<TagIcon />}
          label="類別"
          flagged={flagged('category')}
          disabled={!wantsCategory}
          onClick={() => setPicker('category')}
        >
          {!wantsCategory ? (
            <Placeholder>不需要</Placeholder>
          ) : category ? (
            category.path
          ) : (
            <Placeholder>選擇</Placeholder>
          )}
        </FieldRow>
        <FieldRow
          icon={<LandmarkIcon />}
          label="帳戶"
          flagged={flagged('account')}
          onClick={() => setPicker('account')}
        >
          {account ? account.name : <Placeholder>選擇</Placeholder>}
        </FieldRow>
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
          label="備註"
          onClick={() => setPicker('note')}
        >
          {entry.note || <Placeholder>可留空</Placeholder>}
        </FieldRow>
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
        searchPlaceholder="輸入名稱或轉帳的帳戶"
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
        key={picker === 'note' ? 'open' : 'closed'}
        open={picker === 'note'}
        onOpenChange={(o) => setPicker(o ? 'note' : null)}
        value={entry.note}
        onDone={(note) => change({ ...entry, note })}
      />
    </div>
  )
}

function directionLabel(d: 'out' | 'in', transfer: boolean): string {
  if (transfer) return d === 'out' ? '轉出' : '轉入'
  return d === 'out' ? '支出' : '收入'
}

/** `今天`, `昨天`, `前天`, else the date as every date reads, with its weekday. */
function dayLabel(date: string, today: string): string {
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
        <span className="w-20 shrink-0 text-sm text-muted-foreground">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate text-right">{children}</span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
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
          <SheetDescription className="sr-only">
            選擇交易的日期
          </SheetDescription>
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
  value,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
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
          <SheetTitle>備註</SheetTitle>
          <SheetDescription className="sr-only">交易的備註</SheetDescription>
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
            placeholder="例如：和同事午餐"
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring"
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}
