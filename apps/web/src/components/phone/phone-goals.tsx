import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpDownIcon, ExternalLinkIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  FieldButton,
  FieldGroup,
  FieldInput,
  FieldSwitch,
  SaveBar,
} from '#/components/phone/fields'
import {
  BarButton,
  Empty,
  ListHeading,
  LoadingRows,
  PageError,
  PhonePage,
} from '#/components/phone/page'
import { CategorySheet } from '#/components/phone/picker-sheet'
import { ReorderSheet } from '#/components/phone/reorder-sheet'
import { OFFLINE, plainDay, problemText } from '#/components/phone/saving'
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
  goalsQuery,
} from '#/lib/budget'
import {
  envelopeMap,
  etaText,
  goalCategories,
  goalCellText,
  goalFigures,
  goalPatch,
  kindLabels,
  newGoalRow,
  rowFromGoal,
  statusLabels,
  toGoalInput,
  usesColumn,
  validateGoal,
} from '#/lib/goals'
import { formatAmount } from '#/lib/money'
import { categoryCells } from '#/lib/quick-entry'
import { categoryRefs, isoDate, problemMessages, rank } from '#/lib/register'
import { cn } from '#/lib/utils'
import type { Budget } from '#/lib/budget'
import type {
  GoalColumn,
  GoalFigures,
  GoalInput,
  GoalKind,
  GoalList,
  GoalRow,
} from '#/lib/goals'
import type { Context } from '#/lib/register'

/**
 * Savings goals on the phone (ADR-092, ADR-234): each with how far it is
 * and when it is reached, in the order money goes to them; added, changed,
 * finished and put in order here, over the goals page's rows and batch.
 */
export function PhoneGoals({ budget }: { budget: Budget }) {
  const queryClient = useQueryClient()
  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const goals = useQuery(goalsQuery(budget.id))
  /** The goal in the form; 'new' for a new one. */
  const [editing, setEditing] = useState<string | null>(null)
  const [ordering, setOrdering] = useState(false)
  const [busy, setBusy] = useState(false)
  const failed = [accounts, categories, goals].find((q) => q.isError)
  const readOnly = budget.role === 'viewer'
  const today = isoDate(new Date())
  const mu = budget.minorUnits
  const money = (n: number) => formatAmount(n, mu)
  const ctx: Context | null =
    accounts.data && categories.data
      ? {
          accounts: accountRefs(accounts.data),
          categories: categoryRefs(categories.data),
          minorUnits: mu,
        }
      : null
  const envelopes = envelopeMap(categories.data ?? [])
  const rows = (goals.data?.goals ?? []).map(rowFromGoal)
  const worked = goals.data
    ? goalFigures(rows, goals.data, envelopes, today)
    : null
  const open = rows.filter((r) => !r.achieved && !r.archived)
  const past = rows.filter((r) => r.achieved || r.archived)

  /** Saves through the goals page's batch; what went wrong, or null. */
  async function send(body: {
    upserts: Array<GoalInput>
    deletes: Array<string>
  }): Promise<string | null> {
    setBusy(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/goals/batch',
        { params: { path: { budgetId: budget.id } }, body },
      )
      if (response.status === 422 && error && 'errors' in error)
        return problemText(error.errors.at(0), problemMessages)
      if (!data) return apiErrorMessage(error)
      await Promise.all([
        goals.refetch(),
        // Goals ask for money in the months' targets (ADR-093).
        queryClient.invalidateQueries({
          queryKey: ['budget-month', budget.id],
        }),
      ])
      return null
    } catch {
      return OFFLINE
    } finally {
      setBusy(false)
    }
  }

  async function reorder(ids: Array<string>) {
    const place = new Map(ids.map((id, i) => [id, i]))
    // The finished ones take no part: they keep their places at the end.
    const order = [
      ...open.toSorted(
        (a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0),
      ),
      ...past,
    ]
    const error = await send({
      upserts: order.map((r, i) => toGoalInput(r, i)),
      deletes: [],
    })
    if (error) return say(error, 'error')
    setOrdering(false)
    say('順序已儲存')
  }

  return (
    <PhonePage
      title="目標"
      back={{ to: '/more' }}
      hint="想買的東西、旅行、備用金。越上面越優先：預算裡的錢依序分給它的目標，每月要存的金額會算進預算的目標。"
      actions={
        !readOnly && (
          <>
            {open.length > 1 && (
              <BarButton label="調整順序" onClick={() => setOrdering(true)}>
                <ArrowUpDownIcon />
              </BarButton>
            )}
            <BarButton label="新增目標" onClick={() => setEditing('new')}>
              <PlusIcon />
            </BarButton>
          </>
        )
      }
    >
      {failed ? (
        <PageError error={failed.error} />
      ) : !ctx || !goals.data || !worked ? (
        <LoadingRows rows={4} />
      ) : rows.length === 0 ? (
        <Empty
          action={
            !readOnly && (
              <Button className="h-11" onClick={() => setEditing('new')}>
                <PlusIcon />
                新增目標
              </Button>
            )
          }
        >
          還沒有目標。設定想存多少，就會算出每個月要存的金額和哪個月存滿。
        </Empty>
      ) : (
        <>
          {worked.summary.asks > 0 && (
            <p className="border-b border-rule px-4 py-3 text-sm text-muted-foreground">
              這個月要存{' '}
              <span className="amount text-foreground">
                {money(worked.summary.asks)}
              </span>
              ，平常每月能存{' '}
              <span
                className={cn(
                  'amount',
                  worked.summary.free < worked.summary.asks
                    ? 'text-destructive'
                    : 'text-foreground',
                )}
              >
                {money(worked.summary.free)}
              </span>
            </p>
          )}
          <ul>
            {open.map((r) => (
              <GoalLine
                key={r.id}
                row={r}
                figures={worked.figures.get(r.id)}
                ctx={ctx}
                today={today}
                onOpen={() => setEditing(r.id)}
              />
            ))}
          </ul>
          {past.length > 0 && (
            <section>
              <ListHeading>已達成和封存</ListHeading>
              <ul className="opacity-70">
                {past.map((r) => (
                  <GoalLine
                    key={r.id}
                    row={r}
                    figures={worked.figures.get(r.id)}
                    ctx={ctx}
                    today={today}
                    onOpen={() => setEditing(r.id)}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {ctx && goals.data && (
        <BottomSheet
          open={editing !== null}
          onOpenChange={(o) => {
            if (!o) setEditing(null)
          }}
          title={editing === 'new' ? '新增目標' : '目標'}
          size="tall"
        >
          {editing !== null && (
            <GoalForm
              key={editing}
              saved={rows.find((r) => r.id === editing) ?? null}
              rows={rows}
              list={goals.data}
              envelopes={envelopes}
              ctx={ctx}
              today={today}
              readOnly={readOnly}
              busy={busy}
              send={send}
              onClose={() => setEditing(null)}
            />
          )}
        </BottomSheet>
      )}
      <ReorderSheet
        open={ordering}
        onOpenChange={setOrdering}
        title="目標的優先順序"
        description="同一個預算裡的錢先給上面的目標。"
        items={open.map((r) => ({ id: r.id, label: r.name }))}
        busy={busy}
        onSave={(ids) => void reorder(ids)}
      />
    </PhonePage>
  )
}

/** What a goal needs said: when it is reached, or why it is not saving. */
function when(row: GoalRow, f: GoalFigures, today: string): string {
  if (f.status === 'waiting' && row.waitUntil)
    return `存滿了，考慮到 ${plainDay(row.waitUntil, today)}`
  if (f.status !== 'saving') return statusLabels[f.status]
  if (f.eta === 'never') return '照現在的速度要十年以上'
  if (f.eta && f.eta !== 'now') return `預計 ${etaText(f.eta)} 存滿`
  return row.kind === 'monthly' ? '每個月固定存' : ''
}

function GoalLine({
  row,
  figures: f,
  ctx,
  today,
  onOpen,
}: {
  row: GoalRow
  figures: GoalFigures | undefined
  ctx: Context
  today: string
  onOpen: () => void
}) {
  const money = (n: number) => formatAmount(n, ctx.minorUnits)
  const full = f?.total ? Math.min(1, f.saved / f.total) : null
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="block w-full border-b border-rule px-4 py-3 text-left active:bg-accent"
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-medium">{row.name}</span>
          {f && (
            <span className="shrink-0">
              <span className="amount">{money(f.saved)}</span>
              {f.total !== null && (
                <span className="amount text-sm text-muted-foreground">
                  {' / '}
                  {money(f.total)}
                </span>
              )}
            </span>
          )}
        </span>
        {full !== null && (
          <span
            aria-hidden
            className="my-2 block h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <span
              className={cn(
                'block h-full rounded-full',
                full >= 1 ? 'bg-positive' : 'bg-kraft',
              )}
              style={{ width: `${full * 100}%` }}
            />
          </span>
        )}
        <span className="flex justify-between gap-3 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            {f ? when(row, f, today) : ''}
          </span>
          {f && f.ask > 0 && (
            <span className="shrink-0">
              本月 <span className="amount">{money(f.ask)}</span>
            </span>
          )}
        </span>
      </button>
    </li>
  )
}

/** What each kind of goal does (ADR-092), under its name. */
const kindDetails: Record<GoalKind, string> = {
  target: '存到一個金額，不趕時間',
  targetByDate: '在某一天前存到，算出每月要存多少',
  maintain: '備用金：維持幾個月的支出',
  monthly: '每個月固定存一筆，沒有終點',
}

type Asking =
  | 'kind'
  | 'category'
  | 'target'
  | 'date'
  | 'monthly'
  | 'wait'
  | 'note'
  | 'delete'
  | null

function GoalForm({
  saved,
  rows,
  list,
  envelopes,
  ctx,
  today,
  readOnly,
  busy,
  send,
  onClose,
}: {
  saved: GoalRow | null
  rows: Array<GoalRow>
  list: GoalList
  envelopes: Map<string, string>
  ctx: Context
  today: string
  readOnly: boolean
  busy: boolean
  send: (body: {
    upserts: Array<GoalInput>
    deletes: Array<string>
  }) => Promise<string | null>
  onClose: () => void
}) {
  const [row, setRow] = useState(
    () => saved ?? newGoalRow(crypto.randomUUID(), null),
  )
  const [asking, setAsking] = useState<Asking>(null)
  const [problem, setProblem] = useState('')
  const ask = (what: Asking) => (open: boolean) => setAsking(open ? what : null)
  const money = (n: number) => formatAmount(n, ctx.minorUnits)
  const at = rows.findIndex((r) => r.id === row.id)
  // What it would come to among the others, as it is filled in.
  const figures = goalFigures(
    at < 0 ? [...rows, row] : rows.with(at, row),
    list,
    envelopes,
    today,
  ).figures.get(row.id)
  const complete = validateGoal(row, envelopes) === null
  const uses = (column: GoalColumn) => usesColumn(row.kind, column)
  const cells = (q: string) => {
    const usable = goalCategories(ctx, envelopes)
    return categoryCells(q.trim() ? rank(usable, q, (c) => c.path) : usable)
  }

  function change(patch: Partial<GoalRow>) {
    setProblem('')
    setRow((r) => ({ ...r, ...patch }))
  }

  /** As typing in the grid's cell: a text is why it cannot be. */
  function put(column: GoalColumn, text: string): string | undefined {
    const patch = goalPatch(row, column, text, ctx, envelopes, today)
    if (typeof patch === 'string') return patch
    change(patch)
  }

  async function save() {
    const url = goalPatch(row, 'url', row.url, ctx, envelopes, today)
    if (typeof url === 'string') return setProblem(url)
    const why = validateGoal(row, envelopes)
    if (why) return setProblem(why.message)
    const error = await send({
      upserts: [toGoalInput(row, at < 0 ? rows.length : at)],
      deletes: [],
    })
    if (error) return setProblem(error)
    onClose()
    say(row.achieved && !saved?.achieved ? `${row.name}達成了` : '目標已儲存')
  }

  async function remove() {
    const error = await send({ upserts: [], deletes: [row.id] })
    if (error) return say(error, 'error')
    onClose()
    say('已刪除目標')
  }

  return (
    <>
      <fieldset disabled={readOnly} className="min-w-0">
        {complete && figures && (
          <p className="px-4 pb-3 text-sm text-muted-foreground">
            已經有 {money(figures.saved)}
            {figures.ask > 0 && `，這個月要存 ${money(figures.ask)}`}
            {when(row, figures, today) && `，${when(row, figures, today)}`}。
          </p>
        )}
        <FieldGroup>
          <FieldInput
            label="名稱"
            placeholder="例如 日本旅行"
            value={row.name}
            maxLength={100}
            enterKeyHint="done"
            onChange={(e) => change({ name: e.target.value })}
          />
          <FieldButton
            label="存在哪個預算"
            value={
              row.categoryId ? ctx.categories.get(row.categoryId)?.path : ''
            }
            onClick={() => setAsking('category')}
          />
          <FieldButton
            label="怎麼存"
            value={kindLabels[row.kind]}
            onClick={() => setAsking('kind')}
          />
          {uses('target') && (
            <FieldButton
              label={row.kind === 'maintain' ? '幾個月的支出' : '存到多少'}
              value={
                row.kind === 'maintain'
                  ? row.maintainMonths && `${row.maintainMonths} 個月`
                  : row.targetAmount && (
                      <span className="amount">{money(row.targetAmount)}</span>
                    )
              }
              placeholder="輸入"
              onClick={() => setAsking('target')}
            />
          )}
          {uses('date') && (
            <FieldButton
              label="期限"
              value={row.targetDate && plainDay(row.targetDate, today)}
              onClick={() => setAsking('date')}
            />
          )}
          {uses('monthly') && (
            <FieldButton
              label="每月存"
              value={
                row.monthlyAmount && (
                  <span className="amount">{money(row.monthlyAmount)}</span>
                )
              }
              placeholder={row.kind === 'monthly' ? '輸入' : '不固定'}
              onClick={() => setAsking('monthly')}
            />
          )}
        </FieldGroup>
        <FieldGroup title="想清楚再買">
          <FieldButton
            label="考慮到"
            value={row.waitUntil && plainDay(row.waitUntil, today)}
            placeholder="不用等"
            onClick={() => setAsking('wait')}
          />
          <FieldInput
            label="連結"
            type="url"
            inputMode="url"
            placeholder="https://"
            value={row.url}
            autoCapitalize="none"
            onChange={(e) => change({ url: e.target.value })}
          />
          {/^https?:\/\//i.test(row.url) && (
            <a
              href={row.url}
              target="_blank"
              rel="noreferrer"
              className="flex h-12 items-center justify-end gap-1.5 border-b border-rule px-4 text-sm text-kraft-ink"
            >
              打開連結
              <ExternalLinkIcon className="size-4" />
            </a>
          )}
          <FieldButton
            label="備註"
            value={row.note}
            placeholder="沒有備註"
            onClick={() => setAsking('note')}
          />
        </FieldGroup>
        {saved && (
          <FieldGroup>
            <FieldSwitch
              label="已達成"
              detail="買了、出發了：不再佔用預算裡的錢。"
              checked={row.achieved}
              onChange={(achieved) => change({ achieved })}
            />
            <FieldSwitch
              label="封存"
              detail="先放著，不存也不列在上面。"
              checked={row.archived}
              onChange={(archived) => change({ archived })}
            />
            {!readOnly && (
              <button
                type="button"
                onClick={() => setAsking('delete')}
                className="flex h-13 w-full items-center border-b border-rule px-4 text-destructive active:bg-accent"
              >
                刪除目標
              </button>
            )}
          </FieldGroup>
        )}
      </fieldset>
      {!readOnly && (
        <SaveBar problem={problem} busy={busy} onSave={() => void save()} />
      )}

      <MenuSheet
        open={asking === 'kind'}
        onOpenChange={ask('kind')}
        title="怎麼存"
        items={(Object.keys(kindLabels) as Array<GoalKind>).map((k) => ({
          key: k,
          label: kindLabels[k],
          detail: kindDetails[k],
          onSelect: () => change({ kind: k }),
        }))}
      />
      <CategorySheet
        open={asking === 'category'}
        onOpenChange={ask('category')}
        title="存在哪個預算"
        selected={row.categoryId}
        options={cells('')}
        search={cells}
        onPick={(categoryId) => change({ categoryId })}
      />
      <AmountSheet
        open={asking === 'target'}
        onOpenChange={ask('target')}
        title={row.kind === 'maintain' ? '維持幾個月的支出' : '存到多少'}
        initial={goalCellText(row, 'target', ctx)}
        minorUnits={row.kind === 'maintain' ? 0 : ctx.minorUnits}
        operators={row.kind !== 'maintain'}
        unit={row.kind === 'maintain' ? '個月' : undefined}
        onDone={(text) => put('target', text)}
      />
      <AmountSheet
        open={asking === 'monthly'}
        onOpenChange={ask('monthly')}
        title="每月存多少"
        initial={goalCellText(row, 'monthly', ctx)}
        minorUnits={ctx.minorUnits}
        onDone={(text) => put('monthly', text)}
      />
      <DateSheet
        open={asking === 'date'}
        onOpenChange={ask('date')}
        title="什麼時候前存到"
        value={row.targetDate ?? ''}
        today={today}
        quick={[]}
        onPick={(date) => change({ targetDate: date })}
      />
      <DateSheet
        open={asking === 'wait'}
        onOpenChange={ask('wait')}
        title="考慮到哪一天"
        value={row.waitUntil ?? ''}
        today={today}
        quick={[]}
        clearLabel="不用等"
        onPick={(date) => change({ waitUntil: date || null })}
      />
      <TextSheet
        open={asking === 'note'}
        onOpenChange={ask('note')}
        title="備註"
        initial={row.note}
        maxLength={500}
        onDone={(note) => change({ note })}
      />
      <ConfirmSheet
        open={asking === 'delete'}
        onOpenChange={ask('delete')}
        title={`刪除「${row.name}」？`}
        confirmLabel="刪除"
        busy={busy}
        onConfirm={() => void remove()}
      >
        存下的錢還在原本的預算裡，只是不再記著要存給它。
      </ConfirmSheet>
    </>
  )
}
