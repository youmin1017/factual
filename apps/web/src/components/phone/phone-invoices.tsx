import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CreditCardIcon,
  RefreshCwIcon,
  TrophyIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SourceLine } from '#/components/invoices/source-line'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import {
  FieldButton,
  FieldGroup,
  FormError,
  Segmented,
} from '#/components/phone/fields'
import {
  BarButton,
  Chips,
  Empty,
  LoadingRows,
  PageError,
  PhonePage,
  RowButton,
} from '#/components/phone/page'
import { CategorySheet, PickerSheet } from '#/components/phone/picker-sheet'
import { OFFLINE } from '#/components/phone/saving'
import { ConfirmSheet } from '#/components/phone/sheets'
import { SwipeRow } from '#/components/phone/swipe-row'
import { say } from '#/components/phone/toast'
import { Button } from '#/components/ui/button'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import {
  accountRefs,
  accountsQuery,
  categoriesQuery,
  friendsQuery,
  groupsQuery,
  invoicesQuery,
  ledgerChanged,
  payeesQuery,
  splittingChanged,
} from '#/lib/budget'
import {
  NEW,
  accept,
  brandChoices,
  brandParts,
  canCreate,
  carrierLabel,
  choiceText,
  confirmsPayment,
  describeTransaction,
  inShow,
  invoiceBatch,
  invoiceLines,
  invoiceProblem,
  invoiceProblemMessages,
  isShown,
  itemAmountText,
  itemsNoteOf,
  itemsText,
  patchBrand,
  patchSplit,
  periodText,
  registerLink,
  shiftPeriod,
  shortDate,
  splitParties,
  statusText,
  statusTone,
  takeBack,
  takesItemsNote,
  togetherIds,
  toggleDismiss,
  usableAccounts,
} from '#/lib/invoices'
import { formatAmount } from '#/lib/money'
import { categoryCells, categoryChoices } from '#/lib/quick-entry'
import { categoryRefs, rank } from '#/lib/register'
import { cn } from '#/lib/utils'
import type { Budget } from '#/lib/budget'
import type {
  InvoiceContext,
  InvoiceLine,
  InvoicePage,
  InvoiceShow,
  SplitParty,
} from '#/lib/invoices'

const tone = {
  done: 'text-positive',
  todo: 'text-kraft-ink',
  muted: 'text-muted-foreground',
  change: 'text-kraft-ink',
}

/** Saves choices through the page's batch; what went wrong, or null. */
type Save = (
  lines: Array<InvoiceLine>,
  carriers?: Array<{ carrierId: string; accountId: string | null }>,
) => Promise<string | null>

/**
 * 發票 on the phone (ADR-212, ADR-156, ADR-234): a period's invoices, the
 * ones matching a transaction taken all at once or one by one with a swipe;
 * a tap opens one, to put it on a transaction, record it as a new one or
 * leave it out. Each choice is saved at once through the page's batch.
 */
export function PhoneInvoices({
  budget,
  period,
  onPeriod,
}: {
  budget: Budget
  /** The period in the address; undefined for the current one. */
  period: string | undefined
  onPeriod: (period: string) => void
}) {
  const queryClient = useQueryClient()
  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))
  const page = useQuery(invoicesQuery(budget.id, period))
  // Whom an invoice may be shared with (ADR-222).
  const friends = useQuery(friendsQuery)
  const groups = useQuery(groupsQuery)
  const [show, setShow] = useState<InvoiceShow>('all')
  const [open, setOpen] = useState<string | null>(null)
  const [paying, setPaying] = useState(false)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const fetched = useRef('')
  const queries = [accounts, categories, payees, page, friends, groups]
  const failed = queries.find((x) => x.isError)
  const readOnly = budget.role === 'viewer'

  async function sync(of: InvoicePage) {
    setBusy(true)
    try {
      const { error } = await api.POST('/invoice-source/sync', {
        params: { query: { period: of.period } },
      })
      if (error) return say(apiErrorMessage(error), 'error')
      const fresh = await page.refetch()
      say(`這一期 ${fresh.data?.invoices.length ?? 0} 張發票`)
    } catch {
      say(OFFLINE, 'error')
    } finally {
      setBusy(false)
    }
  }

  // A period not fetched lately is fetched once when it is opened (ADR-214).
  useEffect(() => {
    const now = page.data
    if (!now?.fetchDue || now.source.status !== 'ok') return
    if (fetched.current === now.period) return
    fetched.current = now.period
    void sync(now)
  })

  const save: Save = async (lines, carriers) => {
    if (readOnly) return '你只能檢視這個帳本'
    setBusy(true)
    try {
      const { error, response } = await api.POST(
        '/budgets/{budgetId}/invoices/batch',
        {
          params: { path: { budgetId: budget.id } },
          body: carriers ? { actions: [], carriers } : invoiceBatch(lines),
        },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const code = error.errors[0]?.code ?? ''
        return invoiceProblemMessages[code] ?? errorCodeMessage(code)
      }
      if (error) return apiErrorMessage(error)
      await Promise.all([
        page.refetch(),
        ledgerChanged(queryClient, budget.id),
        splittingChanged(queryClient),
      ])
      return null
    } catch {
      return OFFLINE
    } finally {
      setBusy(false)
    }
  }

  const now = page.data
  const ctx: InvoiceContext | null =
    accounts.data && categories.data && now
      ? {
          accounts: accountRefs(accounts.data),
          categories: categoryRefs(categories.data),
          minorUnits: budget.minorUnits,
          carriers: new Map(now.carriers.map((c) => [c.id, c])),
        }
      : null
  const lines = now ? invoiceLines(now.invoices) : []
  const shown = lines.filter((l) => isShown(l, show))
  const line = lines.find((l) => l.id === open) ?? null
  const usable = !readOnly && now?.matchable === true
  /** Those a transaction already matches, nothing left to say. */
  const matching = usable
    ? lines.flatMap((l) => {
        const next = accept(l)
        return typeof next !== 'string' &&
          next.on !== NEW &&
          !confirmsPayment(next) &&
          ctx &&
          invoiceProblem(next, ctx) === null
          ? [next]
          : []
      })
    : []

  async function take(next: Array<InvoiceLine>, done: string) {
    const error = await save(next)
    say(error ?? done, error ? 'error' : 'info')
    return error === null
  }

  return (
    <PhonePage
      title="發票"
      back={{ to: '/more' }}
      hint="從發票存摺取得你載具上的電子發票，和這個帳本的交易比對。有相符交易的往右滑就記上去；沒有的點開來新增交易。往左滑是不記錄。"
      actions={
        <>
          {usable && now.carriers.length > 0 && (
            <BarButton label="載具的付款帳戶" onClick={() => setPaying(true)}>
              <CreditCardIcon />
            </BarButton>
          )}
          {now?.source.status === 'ok' && (
            <BarButton
              label="立刻取得發票"
              disabled={busy}
              onClick={() => void sync(now)}
            >
              <RefreshCwIcon className={cn(busy && 'animate-spin')} />
            </BarButton>
          )}
        </>
      }
      header={
        now && (
          <div className="space-y-2 pb-3">
            <div className="flex items-center justify-between px-1">
              <BarButton
                label="上一期"
                onClick={() => onPeriod(shiftPeriod(now.period, -1))}
              >
                <ChevronLeftIcon />
              </BarButton>
              <span className="font-medium">{periodText(now.period)}</span>
              <BarButton
                label="下一期"
                disabled={now.period >= now.currentPeriod}
                onClick={() => onPeriod(shiftPeriod(now.period, 1))}
              >
                <ChevronRightIcon />
              </BarButton>
            </div>
            <SourceLine source={now.source} className="px-4 text-xs" />
            {!now.matchable && (
              <p className="px-4 text-xs text-destructive">
                這個帳本不是新台幣，發票只能看、不能比對
              </p>
            )}
            {lines.length > 0 && (
              <Chips
                className="px-4"
                label="看哪些發票"
                value={show}
                onChange={setShow}
                options={(['all', 'todo'] as const).map((k) => ({
                  value: k,
                  label: `${k === 'todo' ? '待處理' : '全部'} ${
                    lines.filter((l) => inShow(l.base, k)).length
                  }`,
                }))}
              />
            )}
          </div>
        )
      }
    >
      {failed ? (
        <PageError error={failed.error} />
      ) : !now || !ctx || !payees.data || !friends.data || !groups.data ? (
        <LoadingRows />
      ) : (
        <>
          {matching.length > 1 && (
            <div className="px-4 pt-3">
              <Button
                variant="outline"
                className="h-12 w-full text-base"
                disabled={busy}
                onClick={() => setAll(true)}
              >
                {matching.length} 張和交易相符，一次記上
              </Button>
            </div>
          )}
          {shown.map((l) => (
            <Line
              key={l.id}
              line={l}
              ctx={ctx}
              usable={usable}
              onOpen={() => setOpen(l.id)}
              onTake={(next, done) => void take(next, done)}
              all={lines}
            />
          ))}
          {shown.length === 0 && (
            <Empty
              action={
                now.source.status === 'none' && (
                  <Button asChild className="h-11">
                    <Link to="/settings/invoices">連結發票存摺</Link>
                  </Button>
                )
              }
            >
              {lines.length > 0
                ? '這一期的發票都處理好了。'
                : now.source.status === 'none'
                  ? '連結發票存摺後，載具上的發票會自動出現在這裡。'
                  : '這一期沒有發票。'}
            </Empty>
          )}
          <InvoiceSheet
            budget={budget}
            line={line}
            lines={lines}
            ctx={ctx}
            payees={payees.data.map((p) => p.name)}
            parties={splitParties(budget.id, friends.data, groups.data)}
            usable={usable}
            busy={busy}
            save={save}
            onClose={() => setOpen(null)}
          />
          <CarriersSheet
            page={now}
            ctx={ctx}
            busy={busy}
            save={save}
            open={paying}
            onOpenChange={setPaying}
          />
          <ConfirmSheet
            open={all}
            onOpenChange={setAll}
            title={`記上 ${matching.length} 張發票？`}
            confirmLabel="全部記上"
            destructive={false}
            busy={busy}
            onConfirm={() =>
              void take(matching, `已記上 ${matching.length} 張`).then((ok) => {
                if (ok) setAll(false)
              })
            }
          >
            發票號碼會寫到金額和日期相符的交易上，交易本身不變。記錯的可以點開發票拿掉。
          </ConfirmSheet>
        </>
      )}
    </PhonePage>
  )
}

/** The brand, and the company after it, dim, when it says something else. */
function Brand({ line }: { line: InvoiceLine }) {
  const { brand, company } = brandParts(line)
  return (
    <>
      {brand}
      {company && (
        <span className="ml-1.5 text-xs font-normal text-muted-foreground">
          {company}
        </span>
      )}
    </>
  )
}

function Line({
  line: l,
  ctx,
  usable,
  all,
  onOpen,
  onTake,
}: {
  line: InvoiceLine
  ctx: InvoiceContext
  usable: boolean
  /** Every invoice of the period: those taken together with it. */
  all: Array<InvoiceLine>
  onOpen: () => void
  onTake: (lines: Array<InvoiceLine>, done: string) => void
}) {
  const next = usable ? accept(l) : ''
  const dismissed = usable ? toggleDismiss(l) : ''
  return (
    <SwipeRow
      onTap={onOpen}
      start={
        typeof next !== 'string' && next.on !== NEW
          ? {
              label: '記上',
              className: 'bg-positive text-background',
              onAction: () =>
                onTake(
                  [
                    next,
                    ...all
                      .filter((x) => togetherIds(all, l).includes(x.id))
                      .map(accept)
                      .filter((x): x is InvoiceLine => typeof x !== 'string'),
                  ],
                  '已記上',
                ),
            }
          : undefined
      }
      end={
        typeof dismissed !== 'string'
          ? {
              label: dismissed.dismissed ? '不記錄' : '恢復',
              className: 'bg-muted text-foreground',
              onAction: () =>
                onTake(
                  [dismissed],
                  dismissed.dismissed ? '不記錄這張' : '已恢復待處理',
                ),
            }
          : undefined
      }
      className="border-b border-rule"
    >
      <div className="flex items-start gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="truncate">
            <Brand line={l} />
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {shortDate(l.base.date)}
            {itemsText(l.base) && `，${itemsText(l.base)}`}
          </div>
          <div className={cn('truncate text-xs', tone[statusTone(l)])}>
            {statusText(l)}
            {l.base.status === 'suggested' &&
              `：${choiceText({ ...l, on: l.base.suggestion }, ctx)}`}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {l.base.prize > 0 && (
            <TrophyIcon className="size-4 text-kraft-ink" aria-label="中獎" />
          )}
          <span className="amount">
            {formatAmount(l.base.amount, ctx.minorUnits)}
          </span>
        </div>
      </div>
    </SwipeRow>
  )
}

// ---------- one invoice

interface SheetProps {
  budget: Budget
  lines: Array<InvoiceLine>
  ctx: InvoiceContext
  payees: Array<string>
  /** The friends and groups recorded in the budget, to share a new one with. */
  parties: Array<SplitParty>
  usable: boolean
  busy: boolean
  save: Save
  onClose: () => void
}

function InvoiceSheet({
  line,
  ...props
}: SheetProps & { line: InvoiceLine | null }) {
  const { ctx, onClose } = props
  // The last one stays while the sheet slides out.
  const [kept, setKept] = useState(line)
  if (line && kept !== line) setKept(line)
  const now = line ?? kept
  const carrier = now?.base.carrierId
    ? carrierLabel(ctx.carriers.get(now.base.carrierId))
    : null
  return (
    <BottomSheet
      open={line !== null}
      onOpenChange={(o) => {
        if (!o) onClose()
      }}
      title={now && <Brand line={now} />}
      description={
        now &&
        [
          now.base.number,
          now.base.date.replaceAll('-', '/'),
          carrier,
          now.base.prize > 0
            ? `中獎 ${formatAmount(now.base.prize, ctx.minorUnits)} 元`
            : null,
        ]
          .filter(Boolean)
          .join('，')
      }
      size="tall"
    >
      {now && <OneInvoice key={now.id} line={now} {...props} />}
    </BottomSheet>
  )
}

/** 品項→備註 on the phone: as the line would have it, or said otherwise (ADR-218). */
type ItemsNote = 'auto' | 'yes' | 'no'

type Picking =
  | 'account'
  | 'category'
  | 'split'
  | 'brand'
  | 'payer'
  | 'transaction'
  | null

function OneInvoice({
  budget,
  line,
  lines,
  ctx,
  payees,
  parties,
  usable,
  busy,
  save,
  onClose,
}: SheetProps & { line: InvoiceLine }) {
  const inv = line.base
  const accepted = accept(line)
  const suggested =
    typeof accepted !== 'string' && accepted.on !== NEW ? accepted : null
  const open = inv.status !== 'recorded' && inv.status !== 'dismissed'
  /** The new transaction it would be recorded as; at once when nothing matches. */
  const [draft, setDraft] = useState<InvoiceLine | null>(() =>
    open && !suggested && canCreate(line)
      ? typeof accepted === 'string'
        ? { ...line, on: NEW, dismissed: false }
        : accepted
      : null,
  )
  const [picking, setPicking] = useState<Picking>(null)
  /** The account that paid a payment still to confirm (ADR-223). */
  const [payer, setPayer] = useState(line.accountId ?? inv.guess.accountId)
  const [itemsNote, setItemsNote] = useState<ItemsNote>('auto')
  const [problem, setProblem] = useState('')
  const money = (n: number) => formatAmount(n, ctx.minorUnits)
  const together = lines.filter((l) => togetherIds(lines, line).includes(l.id))
  const link = registerLink(line)
  const others = inv.candidates.filter((c) => c.id !== inv.suggestion)
  // A candidate (or the transaction it is on) paying from 待確認付款.
  const confirming =
    inv.candidates.some((c) => c.unconfirmed) ||
    inv.transaction?.unconfirmed === true
  const withPayer = (next: InvoiceLine): InvoiceLine =>
    confirmsPayment(next) ? { ...next, accountId: payer } : next
  const withItems = (next: InvoiceLine): InvoiceLine =>
    itemsNote === 'auto' ? next : { ...next, itemsNote: itemsNote === 'yes' }

  /** Saves a choice; a brand leaves the sheet open for the rest. */
  async function apply(
    next: InvoiceLine | string,
    done: string,
    also: Array<InvoiceLine> = [],
  ) {
    if (typeof next === 'string') return setProblem(next)
    const why = invoiceProblem(next, ctx)
    if (why) {
      setProblem(why)
      // What is missing is asked for at once, as the entry form does.
      if (next.on === NEW && !next.split && !next.accountId)
        setPicking('account')
      return
    }
    const error = await save([next, ...also])
    if (error) return setProblem(error)
    say(done)
    onClose()
  }

  async function setBrand(brand: string) {
    if (brand === line.brand) return
    const next = patchBrand(line, brand)
    if (typeof next === 'string') return setProblem(next)
    const error = await save([next])
    if (error) return setProblem(error)
    // What is being filled in keeps the brand too.
    setDraft((d) => (d ? { ...d, brand } : d))
    say(`品牌是「${brand}」，這家公司以後都用它`)
  }

  const cells = (q: string) => categoryCells(categoryChoices(ctx, 'out', q))
  const change = (patch: Partial<InvoiceLine>) => {
    setProblem('')
    setDraft((d) => (d ? { ...d, ...patch } : d))
  }

  return (
    <>
      <div className="px-4 pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className={cn('text-sm', tone[statusTone(line)])}>
            {statusText(line)}
          </span>
          <span className="amount text-2xl">{money(inv.amount)}</span>
        </div>
        {inv.items.length > 0 && (
          <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-sm text-muted-foreground">
            {inv.items.map((item, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">
                  {item.name}
                  {item.quantity !== 1 && ` ×${item.quantity}`}
                </span>
                <span className="amount shrink-0">
                  {itemAmountText(item.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {usable && (
        <>
          <FieldGroup>
            {inv.status !== 'elsewhere' && (
              <FieldButton
                label="品牌"
                value={draft?.brand || line.brand}
                disabled={busy}
                onClick={() => setPicking('brand')}
              />
            )}
            {draft && (
              <>
                <FieldButton
                  label="帳戶"
                  value={ctx.accounts.get(draft.accountId ?? '')?.name}
                  onClick={() => setPicking('account')}
                />
                <FieldButton
                  label="類別"
                  value={ctx.categories.get(draft.categoryId ?? '')?.path}
                  onClick={() => setPicking('category')}
                />
                {parties.length > 0 && (
                  <FieldButton
                    label="和誰分"
                    value={draft.split?.name}
                    placeholder="不分帳"
                    onClick={() => setPicking('split')}
                  />
                )}
              </>
            )}
            {confirming && !draft && (
              <FieldButton
                label="實際付款帳戶"
                value={payer ? ctx.accounts.get(payer)?.name : ''}
                placeholder="還不確定"
                onClick={() => setPicking('payer')}
              />
            )}
            {inv.items.length > 0 && inv.status !== 'recorded' && (
              <div className="flex min-h-13 items-center justify-between gap-3 border-b border-rule px-4">
                <span className="shrink-0 text-sm text-muted-foreground">
                  品項寫進備註
                </span>
                <Segmented
                  label="品項寫進備註"
                  className="w-48"
                  value={itemsNote}
                  options={[
                    { value: 'auto', label: '自動' },
                    { value: 'yes', label: '要' },
                    { value: 'no', label: '不要' },
                  ]}
                  onChange={setItemsNote}
                />
              </div>
            )}
          </FieldGroup>

          <FormError>{problem}</FormError>
          <div className="space-y-2 px-4 pt-1 pb-3">
            {draft ? (
              <Button
                className="h-12 w-full text-base"
                disabled={busy}
                onClick={() =>
                  void apply(
                    withItems(draft),
                    draft.split ? '已新增分帳' : '已新增交易',
                  )
                }
              >
                {busy ? '儲存中…' : draft.split ? '新增分帳' : '新增交易'}
              </Button>
            ) : (
              suggested && (
                <Button
                  className="h-auto min-h-12 w-full py-2 text-base whitespace-normal"
                  disabled={busy}
                  onClick={() =>
                    void apply(
                      withItems(withPayer(suggested)),
                      '已記上',
                      together
                        .map(accept)
                        .filter((l): l is InvoiceLine => typeof l !== 'string')
                        .map(withItems),
                    )
                  }
                >
                  {choiceText(withPayer(suggested), ctx)}
                  {together.length > 0 &&
                    `（和另外 ${together.length} 張合計相符）`}
                </Button>
              )
            )}
            {inv.status === 'recorded' &&
              inv.transaction?.unconfirmed &&
              payer && (
                <Button
                  className="h-12 w-full text-base"
                  disabled={busy}
                  onClick={() => void apply(withPayer(line), '已確認付款')}
                >
                  確認從「{ctx.accounts.get(payer)?.name}」付款
                </Button>
              )}
          </div>

          <div className="border-t border-rule">
            {others.length > 0 && (
              <RowButton
                label={suggested ? '記到別筆交易' : '記到已有的交易'}
                detail={`${others.length} 筆金額相近`}
                chevron
                disabled={busy}
                onClick={() => setPicking('transaction')}
              />
            )}
            {!draft && suggested && canCreate(line) && (
              <RowButton
                label="都不是，新增一筆"
                chevron
                disabled={busy}
                onClick={() => setDraft({ ...line, on: NEW, dismissed: false })}
              />
            )}
            {inv.status === 'recorded' &&
              takesItemsNote(line) &&
              !itemsNoteOf(line) && (
                <RowButton
                  label="把品項寫進交易的備註"
                  disabled={busy}
                  onClick={() =>
                    void apply({ ...line, itemsNote: true }, '已寫進備註')
                  }
                />
              )}
            {inv.status === 'recorded' ? (
              <RowButton
                label="從交易拿掉號碼"
                disabled={busy}
                onClick={() => void apply(takeBack(line), '已拿掉號碼')}
              />
            ) : (
              inv.status !== 'elsewhere' && (
                <RowButton
                  label={line.dismissed ? '恢復待處理' : '不記錄這張'}
                  disabled={busy}
                  onClick={() =>
                    void apply(
                      toggleDismiss(line),
                      line.dismissed ? '已恢復待處理' : '不記錄這張',
                    )
                  }
                />
              )
            )}
          </div>
        </>
      )}
      {link && (
        <Link
          to="/b/$budgetId/accounts/$accountId"
          params={{ budgetId: budget.id, accountId: link.accountId }}
          search={{ q: link.q }}
          className="flex h-13 items-center justify-center text-sm text-kraft-ink"
        >
          看這筆交易
        </Link>
      )}

      <PickerSheet
        open={picking === 'brand'}
        onOpenChange={(o) => setPicking(o ? 'brand' : null)}
        title="品牌"
        description="這家公司以後的發票都用它當收付款對象。"
        selected={line.brand}
        autoFocus
        options={(q) =>
          rank(brandChoices(line, payees), q, (o) => o.label).map((o) => ({
            id: o.value,
            label: o.label,
            hint: o.hint,
          }))
        }
        fresh={(q) => {
          const t = q.trim()
          return t && !payees.includes(t) && t !== line.brand ? t : null
        }}
        onFresh={(v) => void setBrand(v)}
        onPick={(v) => void setBrand(v)}
      />
      <PickerSheet
        open={picking === 'transaction'}
        onOpenChange={(o) => setPicking(o ? 'transaction' : null)}
        title="記到哪筆交易"
        options={(q) =>
          rank(
            others.map((c) => ({
              id: c.id,
              label: describeTransaction(c, ctx),
              hint: c.numbers.length > 0 ? '已有發票' : undefined,
            })),
            q,
            (o) => o.label,
          )
        }
        onPick={(on) =>
          void apply(
            withItems(withPayer({ ...line, on, dismissed: false })),
            '已記上',
          )
        }
      />
      <AccountPicker
        ctx={ctx}
        open={picking === 'account'}
        onOpenChange={(o) => setPicking(o ? 'account' : null)}
        title="帳戶"
        selected={draft?.accountId ?? null}
        onPick={(accountId) => change({ accountId })}
      />
      <AccountPicker
        ctx={ctx}
        open={picking === 'payer'}
        onOpenChange={(o) => setPicking(o ? 'payer' : null)}
        title="實際從哪個帳戶付款"
        none="還不確定（待確認付款）"
        onBudget
        selected={payer}
        onPick={(id) => {
          setProblem('')
          setPayer(id)
        }}
      />
      <CategorySheet
        open={picking === 'category'}
        onOpenChange={(o) => setPicking(o ? 'category' : null)}
        selected={draft?.categoryId}
        options={cells('')}
        search={cells}
        onPick={(categoryId) => change({ categoryId })}
      />
      <PickerSheet
        open={picking === 'split'}
        onOpenChange={(o) => setPicking(o ? 'split' : null)}
        title="和誰分"
        description="記成你付、平分；要改分法，之後在分帳頁改。"
        selected={
          draft?.split ? `${draft.split.kind}:${draft.split.id}` : 'none'
        }
        options={(q) => [
          ...(q ? [] : [{ id: 'none', label: '不分帳' }]),
          ...rank(parties, q, (p) => p.name).map((p) => ({
            id: `${p.kind}:${p.id}`,
            label: p.name,
            hint: p.kind === 'group' ? '群組' : '朋友',
          })),
        ]}
        onPick={(id) => {
          if (!draft) return
          const next = patchSplit(draft, id === 'none' ? '' : id, parties)
          if (typeof next === 'string') return setProblem(next)
          setProblem('')
          setDraft(next)
        }}
      />
    </>
  )
}

function AccountPicker({
  ctx,
  none,
  onBudget = false,
  selected,
  onPick,
  ...sheet
}: {
  ctx: InvoiceContext
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  /** Offers no account at all, in these words. */
  none?: string
  onBudget?: boolean
  selected: string | null
  onPick: (id: string | null) => void
}) {
  return (
    <PickerSheet
      {...sheet}
      selected={selected ?? (none ? 'none' : null)}
      options={(q) => [
        ...(none && !q ? [{ id: 'none', label: none }] : []),
        ...rank(
          usableAccounts(ctx).filter((a) => !onBudget || a.onBudget),
          q,
          (a) => a.name,
        ).map((a) => ({ id: a.id, label: a.name })),
      ]}
      onPick={(id) => onPick(id === 'none' ? null : id)}
    />
  )
}

// ---------- the carriers (ADR-216)

/** Each carrier and the account it pays from, so its invoices guess it. */
function CarriersSheet({
  page,
  ctx,
  busy,
  save,
  open,
  onOpenChange,
}: {
  page: InvoicePage
  ctx: InvoiceContext
  busy: boolean
  save: Save
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [picking, setPicking] = useState<string | null>(null)
  const carrier = page.carriers.find((c) => c.id === picking)
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="載具的付款帳戶"
      description="悠遊卡、會員卡這類會付款的載具，選它從哪個帳戶付款，以後它的發票就猜這個帳戶。手機條碼不是付款方式。"
    >
      <FieldGroup>
        {page.carriers.map((c) => (
          <FieldButton
            key={c.id}
            label={carrierLabel(c)}
            value={c.accountId ? ctx.accounts.get(c.accountId)?.name : ''}
            placeholder="不是付款方式"
            disabled={busy}
            onClick={() => setPicking(c.id)}
          />
        ))}
      </FieldGroup>
      <AccountPicker
        ctx={ctx}
        open={picking !== null}
        onOpenChange={(o) => {
          if (!o) setPicking(null)
        }}
        title={carrier ? `${carrierLabel(carrier)}從哪裡付款` : ''}
        none="不是付款方式"
        selected={carrier?.accountId ?? null}
        onPick={(accountId) => {
          if (!carrier) return
          void save([], [{ carrierId: carrier.id, accountId }]).then((error) =>
            say(error ?? '付款帳戶已儲存', error ? 'error' : 'info'),
          )
        }}
      />
    </BottomSheet>
  )
}
