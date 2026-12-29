import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  CalendarCheckIcon,
  CalendarXIcon,
  ListIcon,
  PencilIcon,
  PlusIcon,
} from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  FieldButton,
  FieldGroup,
  FieldSwitch,
  SaveBar,
  Segmented,
} from '#/components/phone/fields'
import {
  BarButton,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
  rowClass,
} from '#/components/phone/page'
import { CategorySheet, PickerSheet } from '#/components/phone/picker-sheet'
import {
  OFFLINE,
  dayLabel,
  plainDay,
  problemText,
} from '#/components/phone/saving'
import {
  AmountSheet,
  ConfirmSheet,
  DateSheet,
  MenuSheet,
  TextSheet,
} from '#/components/phone/sheets'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountRefs,
  accountsQuery,
  categoriesQuery,
  holidaysQuery,
  ledgerChanged,
  payeesQuery,
  schedulesQuery,
  upcomingQuery,
} from '#/lib/budget'
import { cardsPaidBy } from '#/lib/card'
import { amountInputValue, formatAmount } from '#/lib/money'
import {
  asKind,
  comingOf,
  dueAtOnce,
  fromPayer,
  kindOf,
  ruleFormOf,
  startingRule,
  toggledWeekdays,
  withRule,
} from '#/lib/phone-schedule'
import {
  categoryCells,
  categoryChoices,
  defaultAccount,
  entryAccounts,
  payeeChoices,
} from '#/lib/quick-entry'
import {
  categoryRefs,
  isoDate,
  lineCategoryMode,
  problemMessages,
} from '#/lib/register'
import {
  fieldEditText,
  fieldLabels,
  fieldNumeric,
  fieldOptions,
  fieldPatch,
  fieldText,
  formFields,
  formText,
} from '#/lib/rule-form'
import { daysOff, ruleTemplates } from '#/lib/schedule-rule'
import {
  comingTotals,
  managedAmountText,
  managedLabels,
  managedOf,
  modeLabels,
  newScheduleRow,
  nextOf,
  rowFromSchedule,
  ruleText,
  schedulePatch,
  toScheduleInput,
  validateSchedule,
} from '#/lib/schedules'
import { cn } from '#/lib/utils'
import type { Schemas } from '#/lib/api'
import type { Budget } from '#/lib/budget'
import type { ScheduleKind } from '#/lib/phone-schedule'
import type { PayeeChoice } from '#/lib/quick-entry'
import type { Context } from '#/lib/register'
import type { FieldKey } from '#/lib/rule-form'
import type { BudgetMode, ScheduleColumn, ScheduleRow } from '#/lib/schedules'

type Upcoming = Schemas['Occurrence']

/** What an occurrence or a schedule is called: whom it pays, or where it moves money. */
function nameOf(
  x: {
    payee: string
    note: string
    amount: number
    transferTo: string | null
    categoryId: string | null
  },
  ctx: Context,
): string {
  const other = x.transferTo ? ctx.accounts.get(x.transferTo) : null
  if (other)
    return other.creditCard && x.amount < 0
      ? `繳卡費 ${other.name}`
      : `${x.amount > 0 ? '來自' : '轉到'} ${other.name}`
  return (
    x.payee ||
    x.note ||
    (x.categoryId ? ctx.categories.get(x.categoryId)?.path : '') ||
    '（沒有名稱）'
  )
}

/** An occurrence's name: with every card one autopay payment pays (ADR-251). */
function occurrenceName(o: Upcoming, ctx: Context): string {
  const cards = cardsPaidBy(o, ctx)
  return cards.length > 1
    ? `繳卡費 ${cards.join('、')}`
    : nameOf({ ...o, transferTo: o.transferAccountId }, ctx)
}

/**
 * Schedules on the phone (ADR-084, ADR-234): first what is due in the next
 * thirty days, to post now or leave out, then every schedule with its rule.
 * One is added or changed in a form that asks the rule a field at a time,
 * over the schedules page's own rows and batch.
 */
export function PhoneSchedules({ budget }: { budget: Budget }) {
  const queryClient = useQueryClient()
  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))
  const holidays = useQuery(holidaysQuery(new Date().getFullYear()))
  const schedules = useQuery(schedulesQuery(budget.id))
  const upcoming = useQuery(upcomingQuery(budget.id))
  /** The schedule in the form; 'new' for a new one. */
  const [editing, setEditing] = useState<string | null>(null)
  const [due, setDue] = useState<Upcoming | null>(null)
  const [busy, setBusy] = useState(false)
  const failed = [
    accounts,
    categories,
    payees,
    holidays,
    schedules,
    upcoming,
  ].find((q) => q.isError)
  const today = isoDate(new Date())
  const mu = budget.minorUnits
  const readOnly = budget.role === 'viewer'
  const ctx: Context | null =
    accounts.data && categories.data
      ? {
          accounts: accountRefs(accounts.data),
          categories: categoryRefs(categories.data),
          minorUnits: mu,
        }
      : null
  const off = holidays.data ? daysOff(holidays.data) : undefined
  const rows = (schedules.data ?? []).map(rowFromSchedule)
  const nextDate = (r: ScheduleRow) =>
    r.paused ? null : (nextOf(r, today, off)?.date ?? null)
  // The next one due first; the paused and ended after them.
  const sorted = rows.toSorted((a, b) =>
    (nextDate(a) ?? '9').localeCompare(nextDate(b) ?? '9'),
  )
  const active = sorted.filter((r) => nextDate(r) !== null)
  const idle = sorted.filter((r) => nextDate(r) === null)
  const spending = comingTotals(upcoming.data ?? []).out

  /** Posts an occurrence now, leaves it out, or takes that back. */
  async function act(o: Upcoming, what: 'post' | 'skip' | 'unskip') {
    const params = { path: { budgetId: budget.id, scheduleId: o.scheduleId } }
    const body = { occurrence: o.occurrence }
    // One payment for several cards is left out, or back, whole (ADR-251).
    const together = true
    setBusy(true)
    try {
      const { error } =
        what === 'post'
          ? await api.POST('/budgets/{budgetId}/schedules/{scheduleId}/post', {
              params,
              body,
            })
          : what === 'skip'
            ? await api.POST(
                '/budgets/{budgetId}/schedules/{scheduleId}/skips',
                { params, body: { ...body, together } },
              )
            : await api.DELETE(
                '/budgets/{budgetId}/schedules/{scheduleId}/skips/{occurrence}',
                {
                  params: {
                    path: { ...params.path, ...body },
                    query: { together },
                  },
                },
              )
      if (error) return say(problemText(error, problemMessages), 'error')
      await ledgerChanged(queryClient, budget.id)
      if (what === 'skip')
        return say(`跳過 ${plainDay(o.date, today)} 這一次`, 'info', {
          label: '復原',
          run: () => void act(o, 'unskip'),
        })
      say(what === 'post' ? '已入帳' : '已恢復')
    } catch {
      say(OFFLINE, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <PhonePage
      title="排程"
      back={{ to: '/more' }}
      hint="房租、訂閱、薪水這類固定的收支：到期當天自動記進明細。點即將到來的一筆，可以提早入帳或跳過這一次。"
      actions={
        !readOnly && (
          <BarButton label="新增排程" onClick={() => setEditing('new')}>
            <PlusIcon />
          </BarButton>
        )
      }
    >
      {failed ? (
        <PageError error={failed.error} />
      ) : !ctx || !payees.data || !schedules.data || !upcoming.data ? (
        <LoadingRows />
      ) : rows.length === 0 ? (
        <Empty
          action={
            !readOnly && (
              <Button className="h-11" onClick={() => setEditing('new')}>
                <PlusIcon />
                新增排程
              </Button>
            )
          }
        >
          還沒有排程。加上房租、訂閱或薪水，到期那天就會自動入帳。
        </Empty>
      ) : (
        <>
          {upcoming.data.length > 0 && (
            <section>
              <ListHeading
                end={
                  spending > 0 && (
                    <span className="font-normal">
                      支出{' '}
                      <span className="amount">
                        {formatAmount(spending, mu)}
                      </span>
                    </span>
                  )
                }
              >
                30 天內
              </ListHeading>
              <ul>
                {upcoming.data.map((o) => (
                  <li key={`${o.scheduleId}:${o.occurrence}`}>
                    <button
                      type="button"
                      disabled={readOnly || busy}
                      onClick={() => setDue(o)}
                      className={cn(rowClass, 'min-h-15')}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">
                          {occurrenceName(o, ctx)}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {dayLabel(o.date, today)}，
                          {ctx.accounts.get(o.accountId)?.name}
                        </span>
                      </span>
                      <Money
                        amount={o.amount}
                        estimate={o.estimate}
                        minorUnits={mu}
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {[
            { title: '所有排程', list: active },
            { title: '暫停或已結束', list: idle },
          ]
            .filter((g) => g.list.length > 0)
            .map((g) => (
              <section key={g.title}>
                <ListHeading>{g.title}</ListHeading>
                <ul>
                  {g.list.map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setEditing(r.id)}
                        className={cn(
                          rowClass,
                          'min-h-15',
                          g.list === idle && 'text-muted-foreground',
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {nameOf(r, ctx)}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {ruleText(r)}
                          </span>
                        </span>
                        <RowAmount row={r} minorUnits={mu} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
        </>
      )}

      {ctx && (
        <>
          <MenuSheet
            open={due !== null}
            onOpenChange={(o) => {
              if (!o) setDue(null)
            }}
            title={due ? occurrenceName(due, ctx) : ''}
            description={due ? dayLabel(due.date, today) : undefined}
            items={
              due
                ? [
                    {
                      key: 'post',
                      label: '現在入帳',
                      icon: <CalendarCheckIcon />,
                      detail: `記進明細，日期是 ${plainDay(due.date, today)}`,
                      onSelect: () => void act(due, 'post'),
                    },
                    {
                      key: 'skip',
                      label: '跳過這一次',
                      icon: <CalendarXIcon />,
                      detail: '之後的照常',
                      onSelect: () => void act(due, 'skip'),
                    },
                    {
                      key: 'edit',
                      label: '看這個排程',
                      icon: <PencilIcon />,
                      onSelect: () => setEditing(due.scheduleId),
                    },
                  ]
                : []
            }
          />
          <ScheduleSheet
            budget={budget}
            row={
              editing === 'new'
                ? 'new'
                : (rows.find((r) => r.id === editing) ?? null)
            }
            ctx={ctx}
            payees={payees.data ?? []}
            off={off}
            readOnly={readOnly}
            onClose={() => setEditing(null)}
          />
        </>
      )}
    </PhonePage>
  )
}

function Money({
  amount,
  estimate,
  minorUnits,
}: {
  amount: number
  estimate: boolean
  minorUnits: number
}) {
  return (
    <span className="shrink-0">
      {estimate && (
        <span className="mr-1 text-xs text-muted-foreground">約</span>
      )}
      <Amount
        value={amount}
        minorUnits={minorUnits}
        className={amount > 0 ? 'amount-positive' : 'text-foreground'}
      />
    </span>
  )
}

function RowAmount({
  row,
  minorUnits,
}: {
  row: ScheduleRow
  minorUnits: number
}) {
  const managed = managedOf(row)
  const text = managed ? managedAmountText[managed.kind] : ''
  // What a card's payment or a loan's takes is known when it posts.
  if (text) return <span className="text-sm text-muted-foreground">{text}</span>
  return (
    <Money
      amount={row.amount}
      estimate={row.estimate}
      minorUnits={minorUnits}
    />
  )
}

// ---------- one schedule

function ScheduleSheet({
  row,
  onClose,
  ...props
}: {
  budget: Budget
  row: ScheduleRow | 'new' | null
  ctx: Context
  payees: Array<PayeeChoice>
  off?: (iso: string) => boolean
  readOnly: boolean
  onClose: () => void
}) {
  const managed = row !== null && row !== 'new' ? managedOf(row) : null
  return (
    <BottomSheet
      open={row !== null}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={
        row === 'new'
          ? '新增排程'
          : managed
            ? managedLabels[managed.kind]
            : '排程'
      }
      size={managed ? 'auto' : 'tall'}
    >
      {row !== null &&
        (managed && row !== 'new' ? (
          <Managed budget={props.budget} row={row} ctx={props.ctx} />
        ) : (
          <ScheduleForm
            key={row === 'new' ? 'new' : row.id}
            row={row === 'new' ? null : row}
            onClose={onClose}
            {...props}
          />
        ))}
    </BottomSheet>
  )
}

/** One an account's settings keep (ADR-152): what it does, and where it is changed. */
function Managed({
  budget,
  row,
  ctx,
}: {
  budget: Budget
  row: ScheduleRow
  ctx: Context
}) {
  const managed = managedOf(row)
  if (!managed) return null
  const account = ctx.accounts.get(managed.accountId)
  return (
    <div className="space-y-4 px-4 pb-4 text-sm leading-relaxed">
      <p className="text-muted-foreground">
        {nameOf(row, ctx)}，{ruleText(row)}。
        {managed.kind === 'autopay'
          ? '每期照帳單的金額扣款，在卡片的帳戶設定裡修改。'
          : managed.kind === 'loan'
            ? '每期照還款表扣款，在貸款的帳戶設定裡修改。'
            : '分期跟著那筆刷卡交易走，要改期數請在電腦的明細修改。'}
      </p>
      <Button asChild variant="outline" className="h-12 w-full text-base">
        <Link
          to="/b/$budgetId/accounts/$accountId"
          params={{ budgetId: budget.id, accountId: managed.accountId }}
        >
          <ListIcon />
          打開{account?.name}
        </Link>
      </Button>
    </div>
  )
}

/** What each budget mode does with the money (ADR-086), under its name. */
const modeDetails: Record<BudgetMode, string> = {
  notBudgeted: '不算進預算的目標',
  full: '到期那個月要準備全部',
  spread: '每個月先存一部分',
}

type Asking =
  | 'amount'
  | 'payee'
  | 'account'
  | 'to'
  | 'category'
  | 'start'
  | 'mode'
  | 'note'
  | 'delete'
  | FieldKey
  | null

function ScheduleForm({
  budget,
  row: saved,
  ctx,
  payees,
  off,
  readOnly,
  onClose,
}: {
  budget: Budget
  row: ScheduleRow | null
  ctx: Context
  payees: Array<PayeeChoice>
  off?: (iso: string) => boolean
  readOnly: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const today = isoDate(new Date())
  const mu = budget.minorUnits
  const [row, setRow] = useState<ScheduleRow>(() => {
    if (saved) return fromPayer(saved)
    const fresh = newScheduleRow(
      crypto.randomUUID(),
      defaultAccount(ctx, null) ?? '',
    )
    const ruled = withRule(fresh, startingRule(today), ctx, today)
    return typeof ruled === 'string' ? fresh : ruled
  })
  // A transfer has no account to go to yet when it is chosen.
  const [kind, setKind] = useState<ScheduleKind>(() => kindOf(row))
  const [asking, setAsking] = useState<Asking>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const ask = (what: Asking) => (open: boolean) => setAsking(open ? what : null)

  const form = ruleFormOf(row, today)
  const coming = comingOf(row, today, 3, off)
  const atOnce = dueAtOnce(row, today, off)
  const needs = lineCategoryMode(row.accountId, row.transferTo, ctx)
  const cells = (q: string) =>
    categoryCells(categoryChoices(ctx, kind === 'in' ? 'in' : 'out', q))
  const accountOptions = (except: string | null) => () =>
    entryAccounts(ctx)
      .filter((a) => a.id !== except)
      .map((a) => ({ id: a.id, label: a.name }))

  function change(next: Partial<ScheduleRow>) {
    setProblem('')
    setRow((r) => ({ ...r, ...next }))
  }

  /** As typing in the grid's cell: a text is why it cannot be. */
  function put(column: ScheduleColumn, text: string): string | undefined {
    const patch = schedulePatch(row, column, text, ctx, today)
    if (typeof patch === 'string') return patch
    change(patch)
  }

  function putRule(text: string): string | undefined {
    const next = withRule(row, text, ctx, today)
    if (typeof next === 'string') return next
    setProblem('')
    setRow(next)
  }

  function putField(field: FieldKey, text: string): string | undefined {
    const next = fieldPatch(form, field, text, today)
    return typeof next === 'string' ? next : putRule(formText(next))
  }

  async function send(upserts: Array<ScheduleRow>, deletes: Array<string>) {
    setBusy(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/schedules/batch',
        {
          params: { path: { budgetId: budget.id } },
          body: { upserts: upserts.map(toScheduleInput), deletes },
        },
      )
      if (response.status === 422 && error && 'errors' in error)
        return setProblem(problemText(error.errors.at(0), problemMessages))
      if (!data) return setProblem(apiErrorMessage(error))
      await ledgerChanged(queryClient, budget.id)
      onClose()
      say(
        deletes.length > 0
          ? '已刪除排程'
          : data.posted > 0
            ? `排程已儲存，補記了 ${data.posted} 筆`
            : '排程已儲存',
      )
    } catch {
      setProblem(OFFLINE)
    } finally {
      setBusy(false)
    }
  }

  function save() {
    if (kind === 'transfer' && !row.transferTo)
      return setProblem('請選擇轉到哪個帳戶')
    const why = validateSchedule(row, ctx)
    if (why) return setProblem(why.message)
    void send([row], [])
  }

  const numeric = (field: FieldKey) => fieldNumeric(field) === 'number'
  const fields = formFields(form)

  return (
    <>
      <fieldset disabled={readOnly} className="min-w-0">
        <Segmented
          label="種類"
          className="mx-4 mb-3"
          value={kind}
          options={[
            { value: 'out', label: '支出' },
            { value: 'in', label: '收入' },
            { value: 'transfer', label: '轉帳' },
          ]}
          onChange={(k) => {
            setKind(k)
            setProblem('')
            setRow(asKind(row, k, ctx))
          }}
        />
        <FieldGroup>
          <FieldButton
            label="金額"
            value={
              row.amount !== 0 && (
                <span className="amount text-lg">
                  {formatAmount(Math.abs(row.amount), mu)}
                </span>
              )
            }
            placeholder="輸入金額"
            onClick={() => setAsking('amount')}
          />
          <FieldSwitch
            label="金額是大概的"
            detail="水電費這種每次不一樣的：入帳後再改成實際金額。"
            checked={row.estimate}
            onChange={(estimate) => change({ estimate })}
          />
          {kind !== 'transfer' && (
            <FieldButton
              label={kind === 'in' ? '付款人' : '付給'}
              value={row.payee}
              onClick={() => setAsking('payee')}
            />
          )}
          <FieldButton
            label={kind === 'transfer' ? '從' : '帳戶'}
            value={ctx.accounts.get(row.accountId)?.name}
            onClick={() => setAsking('account')}
          />
          {kind === 'transfer' && (
            <FieldButton
              label="到"
              value={
                row.transferTo ? ctx.accounts.get(row.transferTo)?.name : ''
              }
              onClick={() => setAsking('to')}
            />
          )}
          {needs === 'required' && (
            <FieldButton
              label="類別"
              value={
                row.categoryId ? ctx.categories.get(row.categoryId)?.path : ''
              }
              onClick={() => setAsking('category')}
            />
          )}
        </FieldGroup>

        <FieldGroup
          title="多久一次"
          note={
            coming.length > 0
              ? `${ruleText(row)}。接下來是 ${coming
                  .map((o) => plainDay(o.date, today))
                  .join('、')}。`
              : '這個週期已經結束，不會再入帳。'
          }
        >
          {!saved && (
            <div className="no-scrollbar flex gap-2 overflow-x-auto border-b border-rule px-4 py-2.5">
              {ruleTemplates(today).map((t) => (
                <button
                  key={t.command}
                  type="button"
                  aria-pressed={ruleText(row) === t.text}
                  onClick={() => {
                    const why = putRule(t.text)
                    if (why) setProblem(why)
                  }}
                  className={cn(
                    'h-9 shrink-0 rounded-full border border-rule px-3 text-sm text-muted-foreground active:bg-accent',
                    ruleText(row) === t.text &&
                      'border-kraft/60 bg-kraft/15 font-medium text-foreground',
                  )}
                >
                  {t.command}
                </button>
              ))}
            </div>
          )}
          {fields.map((field) =>
            field === 'weekdays' ? (
              <div
                key={field}
                role="group"
                aria-label="星期"
                className="grid grid-cols-7 gap-1.5 border-b border-rule px-4 py-2.5"
              >
                {[...'一二三四五六日'].map((name, day) => {
                  const on = form.weekdays.includes(day)
                  return (
                    <button
                      key={name}
                      type="button"
                      aria-label={`週${name}`}
                      aria-pressed={on}
                      onClick={() =>
                        putField('weekdays', toggledWeekdays(form, day))
                      }
                      className={cn(
                        'h-10 rounded-lg border border-rule text-sm text-muted-foreground active:bg-accent',
                        on &&
                          'border-kraft bg-kraft/15 font-medium text-foreground',
                      )}
                    >
                      {name}
                    </button>
                  )
                })}
              </div>
            ) : (
              <FieldButton
                key={field}
                label={fieldLabels[field]}
                value={fieldText(form, field)}
                onClick={() => setAsking(field)}
              />
            ),
          )}
          <FieldButton
            label={saved ? '下次' : '第一次'}
            value={
              // The day it falls on by the rule, which a day off may move.
              plainDay(
                (saved ? nextOf(row, today, off)?.nominal : null) ?? row.start,
                today,
              )
            }
            onClick={() => setAsking('start')}
          />
        </FieldGroup>
        {atOnce > 0 && (
          <p className="px-4 pt-1 pb-2 text-xs text-kraft-ink">
            儲存後會馬上補記到今天為止的 {atOnce} 筆。
          </p>
        )}

        <FieldGroup title="其他">
          {kind !== 'in' && needs === 'required' && (
            <FieldButton
              label="算進預算"
              value={modeLabels[row.budgetMode]}
              onClick={() => setAsking('mode')}
            />
          )}
          <FieldButton
            label="備註"
            value={row.note}
            placeholder="沒有備註"
            onClick={() => setAsking('note')}
          />
          {saved && (
            <FieldSwitch
              label="暫停"
              detail="暫停時不會入帳，也不算進預算的目標。"
              checked={row.paused}
              onChange={(paused) => change({ paused })}
            />
          )}
          {saved && !readOnly && (
            <button
              type="button"
              onClick={() => setAsking('delete')}
              className="flex h-13 w-full items-center border-b border-rule px-4 text-destructive active:bg-accent"
            >
              刪除排程
            </button>
          )}
        </FieldGroup>
      </fieldset>
      {!readOnly && <SaveBar problem={problem} busy={busy} onSave={save} />}

      <AmountSheet
        open={asking === 'amount'}
        onOpenChange={ask('amount')}
        title="每次的金額"
        initial={row.amount ? amountInputValue(Math.abs(row.amount), mu) : ''}
        minorUnits={mu}
        onDone={(text) =>
          text ? put(kind === 'in' ? 'inflow' : 'outflow', text) : '請輸入金額'
        }
      />
      <PickerSheet
        open={asking === 'payee'}
        onOpenChange={ask('payee')}
        title={kind === 'in' ? '付款人' : '付給'}
        selected={row.payee}
        searchPlaceholder="名稱"
        options={(q) =>
          payeeChoices(payees, q).list.map((p) => ({
            id: p.name,
            label: p.name,
            hint: p.lastCategoryId
              ? ctx.categories.get(p.lastCategoryId)?.path
              : undefined,
          }))
        }
        fresh={(q) => payeeChoices(payees, q).fresh}
        onFresh={(payee) => change({ payee })}
        onPick={(payee) => {
          // As the register: a known payee brings its last category.
          const last = payees.find((p) => p.name === payee)?.lastCategoryId
          const c = last ? ctx.categories.get(last) : undefined
          const fits =
            c?.kind === (kind === 'in' ? 'income' : 'expense') && !c.isSystem
          change({
            payee,
            categoryId:
              row.categoryId ??
              (needs === 'required' && c && fits ? c.id : null),
          })
        }}
      />
      <PickerSheet
        open={asking === 'account'}
        onOpenChange={ask('account')}
        title={kind === 'transfer' ? '從哪個帳戶' : '帳戶'}
        selected={row.accountId}
        options={accountOptions(row.transferTo)}
        onPick={(accountId) => setRow(asKind({ ...row, accountId }, kind, ctx))}
      />
      <PickerSheet
        open={asking === 'to'}
        onOpenChange={ask('to')}
        title="到哪個帳戶"
        selected={row.transferTo}
        options={accountOptions(row.accountId)}
        onPick={(transferTo) => {
          setProblem('')
          setRow(asKind({ ...row, transferTo }, kind, ctx))
        }}
      />
      <CategorySheet
        open={asking === 'category'}
        onOpenChange={ask('category')}
        selected={row.categoryId}
        options={cells('')}
        search={cells}
        onPick={(categoryId) => change({ categoryId })}
      />
      <DateSheet
        open={asking === 'start'}
        onOpenChange={ask('start')}
        title={saved ? '下次是哪一天' : '第一次是哪一天'}
        value={row.start}
        today={today}
        quick={[]}
        onPick={(date) => {
          const why = put('next', date)
          if (why) setProblem(why)
        }}
      />
      {fields.map((field) => {
        const options = fieldOptions(field)
        if (field === 'weekdays') return null
        if (options)
          return (
            <PickerSheet
              key={field}
              open={asking === field}
              onOpenChange={ask(field)}
              title={fieldLabels[field]}
              selected={fieldText(form, field)}
              options={() =>
                options.map((o) => ({ id: o.value, label: o.label }))
              }
              onPick={(v) => {
                const why = putField(field, v)
                if (why) setProblem(why)
              }}
            />
          )
        if (numeric(field))
          return (
            <AmountSheet
              key={field}
              open={asking === field}
              onOpenChange={ask(field)}
              title={fieldLabels[field]}
              initial={fieldEditText(form, field)}
              minorUnits={0}
              operators={false}
              unit={fieldText(form, field).replace(/^每? ?\d+ ?/, '')}
              onDone={(text) => putField(field, text)}
            />
          )
        return (
          <DateSheet
            key={field}
            open={asking === field}
            onOpenChange={ask(field)}
            title="到哪一天為止"
            value={form.until}
            today={today}
            quick={[]}
            onPick={(date) => {
              const why = putField(field, date)
              if (why) setProblem(why)
            }}
          />
        )
      })}
      <MenuSheet
        open={asking === 'mode'}
        onOpenChange={ask('mode')}
        title="怎麼算進預算的目標"
        items={(Object.keys(modeLabels) as Array<BudgetMode>).map((m) => ({
          key: m,
          label: modeLabels[m],
          detail: modeDetails[m],
          onSelect: () => change({ budgetMode: m }),
        }))}
      />
      <TextSheet
        open={asking === 'note'}
        onOpenChange={ask('note')}
        title="備註"
        initial={row.note}
        maxLength={200}
        onDone={(note) => change({ note })}
      />
      <ConfirmSheet
        open={asking === 'delete'}
        onOpenChange={ask('delete')}
        title={`刪除「${nameOf(row, ctx)}」？`}
        confirmLabel="刪除"
        busy={busy}
        onConfirm={() => void send([], [row.id])}
      >
        之後不會再入帳；已經記進明細的交易都留著。只是想停一陣子，可以改用「暫停」。
      </ConfirmSheet>
    </>
  )
}
