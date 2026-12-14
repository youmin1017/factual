import { useNavigate } from '@tanstack/react-router'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  TrophyIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SourceLine } from '#/components/invoices/source-line'
import { PickerSheet } from '#/components/phone/picker-sheet'
import { usePhoneToast } from '#/components/phone/toast'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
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
  itemsNoteOf,
  itemsText,
  patchBrand,
  patchSplit,
  periodText,
  registerLink,
  shiftPeriod,
  shortDate,
  statusText,
  statusTone,
  takeBack,
  takesItemsNote,
  togetherIds,
  toggleDismiss,
  usableAccounts,
  usableCategories,
} from '#/lib/invoices'
import { formatAmount } from '#/lib/money'
import { rank } from '#/lib/register'
import { cn } from '#/lib/utils'
import type {
  InvoiceContext,
  InvoiceLine,
  InvoicePage,
  InvoiceShow,
  SplitParty,
} from '#/lib/invoices'
import type { Context } from '#/lib/register'

// The 發票 page on the phone (ADR-212, ADR-156): the period's invoices as
// cards; a tap opens what can be done to one (採用建議, a candidate, 不記錄,
// its brand, 品項→備註, its carrier's account, 開啟交易; a new transaction,
// or one shared with a friend or a group, ADR-222; the account that paid a
// shared expense still to confirm, ADR-223), each saved at once through the
// page's batch. A period not fetched lately is fetched when
// it is opened (ADR-214).

/** 品項→備註 on the phone: as the line would have it, or said otherwise (ADR-218). */
type ItemsNote = 'auto' | 'yes' | 'no'
const itemsNoteLabels: Record<ItemsNote, string> = {
  auto: '自動',
  yes: '寫入',
  no: '不改',
}

const tone = {
  done: 'text-positive',
  todo: 'text-foreground',
  muted: 'text-muted-foreground',
  change: 'text-kraft',
}

export function PhoneInvoices({
  budgetId,
  page,
  ctx: base,
  payees,
  parties,
  readOnly,
  reload,
  onSaved,
  onPeriod,
}: {
  budgetId: string
  page: InvoicePage
  ctx: Context
  /** The budget's payees' names, offered as brands. */
  payees: Array<string>
  /** The friends and groups recorded in the budget, to share a new one with. */
  parties: Array<SplitParty>
  readOnly: boolean
  reload: () => Promise<InvoicePage>
  onSaved: () => Promise<void>
  onPeriod: (period: string) => void
}) {
  const navigate = useNavigate()
  const [toast, say] = usePhoneToast()
  const [show, setShow] = useState<InvoiceShow>('todo')
  const [open, setOpen] = useState<string | null>(null)
  /** The new transaction being chosen in the sheet (its account, category). */
  const [draft, setDraft] = useState<InvoiceLine | null>(null)
  const [picking, setPicking] = useState<
    'account' | 'category' | 'split' | 'brand' | 'carrier' | 'payer' | null
  >(null)
  /** The account that paid a payment still to confirm, when picked (ADR-223). */
  const [payer, setPayer] = useState<string | null | undefined>(undefined)
  const [itemsNote, setItemsNote] = useState<ItemsNote>('auto')
  const [busy, setBusy] = useState(false)
  const fetched = useRef('')

  const ctx: InvoiceContext = {
    ...base,
    carriers: new Map(page.carriers.map((c) => [c.id, c])),
  }
  const lines = invoiceLines(page.invoices)
  const shown = lines.filter((l) => isShown(l, show))
  const line = lines.find((l) => l.id === open) ?? null
  const money = (n: number) => formatAmount(n, base.minorUnits)

  // A period not fetched lately is fetched once when it is opened.
  useEffect(() => {
    if (!page.fetchDue || page.source.status !== 'ok') return
    if (fetched.current === page.period) return
    fetched.current = page.period
    void sync()
  })

  function close() {
    setOpen(null)
    setDraft(null)
    setItemsNote('auto')
    setPayer(undefined)
  }

  /** The line with 品項→備註 as chosen in the sheet. */
  function withItemsNote(next: InvoiceLine): InvoiceLine {
    return itemsNote === 'auto'
      ? next
      : { ...next, itemsNote: itemsNote === 'yes' }
  }

  /**
   * Saves one line's choice at once (with the invoices suggested together
   * with it, `also`); the sheet stays open for a brand or a carrier.
   */
  async function apply(
    next: InvoiceLine | string,
    {
      also = [],
      keepOpen = false,
    }: { also?: Array<InvoiceLine>; keepOpen?: boolean } = {},
  ) {
    if (typeof next === 'string') return say(next, 'error')
    if (readOnly) return say('你只能檢視這個帳本', 'error')
    const problem = invoiceProblem(next, ctx)
    if (problem) {
      setDraft(next)
      return say(problem, 'error')
    }
    setBusy(true)
    try {
      const { error, response } = await api.POST(
        '/budgets/{budgetId}/invoices/batch',
        {
          params: { path: { budgetId } },
          body: invoiceBatch([next, ...also]),
        },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const code = error.errors[0]?.code ?? ''
        return say(
          invoiceProblemMessages[code] ?? errorCodeMessage(code),
          'error',
        )
      }
      if (error) return say(apiErrorMessage(error), 'error')
      await Promise.all([reload(), onSaved()])
      if (keepOpen) {
        setDraft(null)
        say(`已儲存：品牌「${next.brand}」`)
        return
      }
      say(
        `已儲存：${choiceText(next, ctx)}${also.length > 0 ? `（和另外 ${also.length} 張）` : ''}`,
      )
      close()
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setBusy(false)
    }
  }

  /** The carrier pays from this account here, saved at once (ADR-216). */
  async function saveCarrier(carrierId: string, accountId: string | null) {
    if (readOnly) return say('你只能檢視這個帳本', 'error')
    setBusy(true)
    try {
      const { error } = await api.POST('/budgets/{budgetId}/invoices/batch', {
        params: { path: { budgetId } },
        body: { actions: [], carriers: [{ carrierId, accountId }] },
      })
      if (error) return say(apiErrorMessage(error), 'error')
      await reload()
      const name = accountId ? ctx.accounts.get(accountId)?.name : null
      const carrier = carrierLabel(ctx.carriers.get(carrierId))
      say(name ? `${carrier}從「${name}」付款` : `${carrier}不是付款方式`)
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setBusy(false)
    }
  }

  async function sync() {
    setBusy(true)
    try {
      const { error } = await api.POST('/invoice-source/sync', {
        params: { query: { period: page.period } },
      })
      if (error) return say(apiErrorMessage(error), 'error')
      const fresh = await reload()
      say(`已取得：這一期 ${fresh.invoices.length} 張發票`)
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setBusy(false)
    }
  }

  const sheetLine = draft ?? line
  const accepted = line ? accept(line) : null
  const together = line
    ? lines.filter((l) => togetherIds(lines, line).includes(l.id))
    : []
  const link = line ? registerLink(line) : null
  // A candidate (or the transaction it is on) paying from 待確認付款.
  const confirming =
    line !== null &&
    (line.base.candidates.some((c) => c.unconfirmed) ||
      line.base.transaction?.unconfirmed === true)
  const payerShown =
    payer !== undefined
      ? payer
      : (line?.accountId ?? line?.base.guess.accountId ?? null)
  const withPayer = (next: InvoiceLine): InvoiceLine =>
    confirmsPayment(next) ? { ...next, accountId: payerShown } : next
  const brandOf = (l: InvoiceLine) => {
    const { brand, company } = brandParts(l)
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

  return (
    <div className="-mx-4 -my-5 flex h-[calc(100%+2.5rem)] flex-col">
      {toast}
      <div className="shrink-0 space-y-2 border-b border-rule px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">發票</h1>
          <div className="flex items-center gap-1 text-sm">
            <button
              type="button"
              aria-label="上一期"
              className="rounded p-1.5 active:bg-accent"
              onClick={() => onPeriod(shiftPeriod(page.period, -1))}
            >
              <ChevronLeftIcon className="size-4" />
            </button>
            <span>{periodText(page.period)}</span>
            <button
              type="button"
              aria-label="下一期"
              className="rounded p-1.5 active:bg-accent disabled:opacity-40"
              disabled={page.period >= page.currentPeriod}
              onClick={() => onPeriod(shiftPeriod(page.period, 1))}
            >
              <ChevronRightIcon className="size-4" />
            </button>
            {page.source.status === 'ok' && (
              <button
                type="button"
                aria-label="立刻取得發票"
                className="rounded p-1.5 active:bg-accent disabled:opacity-40"
                disabled={busy}
                onClick={() => void sync()}
              >
                <RefreshCwIcon
                  className={cn('size-4', busy && 'animate-spin')}
                />
              </button>
            )}
          </div>
        </div>
        <SourceLine source={page.source} className="text-xs" />
        <div className="flex gap-1 text-sm">
          {(['todo', 'all'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={show === k}
              className={cn(
                'rounded-full border border-rule px-3 py-1',
                show === k ? 'bg-accent' : 'text-muted-foreground',
              )}
              onClick={() => setShow(k)}
            >
              {k === 'todo' ? '待處理' : '全部'}{' '}
              <span className="amount text-xs">
                {lines.filter((l) => inShow(l.base, k)).length}
              </span>
            </button>
          ))}
        </div>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {shown.map((l) => (
          <li key={l.id} className="border-b border-rule">
            <button
              type="button"
              className="flex w-full items-start gap-3 px-4 py-3 text-left active:bg-accent"
              onClick={() => {
                setDraft(null)
                setOpen(l.id)
              }}
            >
              <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">
                {shortDate(l.base.date)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{brandOf(l)}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {itemsText(l.base)}
                </span>
                <span className={cn('block text-xs', tone[statusTone(l)])}>
                  {statusText(l)}
                  {l.base.status === 'suggested' &&
                    `：${choiceText({ ...l, on: l.base.suggestion }, ctx)}`}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {l.base.prize > 0 && (
                  <TrophyIcon
                    className="size-3.5 text-kraft"
                    aria-label="中獎"
                  />
                )}
                <span className="amount text-sm">{money(l.base.amount)}</span>
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && (
          <li className="px-4 py-10 text-center text-sm text-muted-foreground">
            {lines.length === 0
              ? page.source.status === 'none'
                ? '還沒有連結發票存摺：到設定的「發票」填入金鑰。'
                : '這一期沒有發票。'
              : '這一期的發票都處理好了。'}
          </li>
        )}
      </ul>

      <Sheet open={line !== null} onOpenChange={(o) => !o && close()}>
        <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto">
          {line && sheetLine && (
            <>
              <SheetHeader>
                <SheetTitle>
                  {brandOf(line)}{' '}
                  <span className="amount">{money(line.base.amount)}</span>
                </SheetTitle>
                <SheetDescription>
                  {line.base.number} · {line.base.date}
                  {line.base.carrierId &&
                    ` · ${carrierLabel(ctx.carriers.get(line.base.carrierId))}`}
                  {line.base.prize > 0 &&
                    ` · 中獎 ${money(line.base.prize)} 元`}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-3 px-4 pb-6 text-sm">
                {itemsText(line.base) && (
                  <p className="text-muted-foreground">
                    {itemsText(line.base)}
                  </p>
                )}
                <p className={tone[statusTone(line)]}>{statusText(line)}</p>
                {!readOnly && page.matchable && (
                  <div className="space-y-2">
                    <SheetRow
                      label="品牌"
                      value={line.brand || '選擇'}
                      disabled={busy || line.base.status === 'elsewhere'}
                      onClick={() => setPicking('brand')}
                    />
                    {line.base.items.length > 0 &&
                      line.base.status !== 'recorded' && (
                        <div className="flex items-center justify-between rounded-md border border-rule px-3 py-1.5">
                          <span className="text-muted-foreground">
                            品項→備註
                          </span>
                          <span className="flex gap-1" role="radiogroup">
                            {(
                              Object.keys(itemsNoteLabels) as Array<ItemsNote>
                            ).map((k) => (
                              <button
                                key={k}
                                type="button"
                                role="radio"
                                aria-checked={itemsNote === k}
                                className={cn(
                                  'rounded-full px-2.5 py-1 text-xs',
                                  itemsNote === k
                                    ? 'bg-accent text-foreground'
                                    : 'text-muted-foreground',
                                )}
                                onClick={() => setItemsNote(k)}
                              >
                                {itemsNoteLabels[k]}
                              </button>
                            ))}
                          </span>
                        </div>
                      )}
                    {confirming && draft?.on !== NEW && (
                      <SheetRow
                        label="實際付款帳戶"
                        value={
                          ctx.accounts.get(payerShown ?? '')?.name ?? '待確認'
                        }
                        disabled={busy}
                        onClick={() => setPicking('payer')}
                      />
                    )}
                    {line.base.status === 'recorded' &&
                      line.base.transaction?.unconfirmed &&
                      payerShown && (
                        <Action
                          disabled={busy}
                          onClick={() => void apply(withPayer(line))}
                        >
                          確認從「{ctx.accounts.get(payerShown)?.name}」付款
                        </Action>
                      )}
                    {draft?.on === NEW ? (
                      <NewTransaction
                        line={draft}
                        ctx={ctx}
                        shares={parties.length > 0}
                        onPick={setPicking}
                      />
                    ) : (
                      typeof accepted !== 'string' &&
                      accepted && (
                        <Action
                          disabled={busy}
                          onClick={() =>
                            accepted.on === NEW
                              ? setDraft(accepted)
                              : void apply(withItemsNote(withPayer(accepted)), {
                                  also: together
                                    .map(accept)
                                    .filter(
                                      (l): l is InvoiceLine =>
                                        typeof l !== 'string',
                                    )
                                    .map(withItemsNote),
                                })
                          }
                        >
                          採用建議：{choiceText(withPayer(accepted), ctx)}
                          {together.length > 0 &&
                            `（和另外 ${together.length} 張合計相符）`}
                        </Action>
                      )
                    )}
                    {draft?.on === NEW && (
                      <Action
                        disabled={busy}
                        onClick={() => void apply(withItemsNote(draft))}
                      >
                        {draft.split ? '儲存新增分帳' : '儲存新增交易'}
                      </Action>
                    )}
                    {line.base.candidates
                      .filter((c) => c.id !== line.base.suggestion)
                      .map((c) => (
                        <Action
                          key={c.id}
                          disabled={busy}
                          quiet
                          onClick={() =>
                            void apply(
                              withItemsNote(
                                withPayer({
                                  ...line,
                                  on: c.id,
                                  dismissed: false,
                                }),
                              ),
                            )
                          }
                        >
                          {c.numbers.length > 0 ? '加到' : '記到'}{' '}
                          {describeTransaction(c, ctx)}
                        </Action>
                      ))}
                    {canCreate(line) && draft?.on !== NEW && (
                      <Action
                        disabled={busy}
                        quiet
                        onClick={() =>
                          setDraft({ ...line, on: NEW, dismissed: false })
                        }
                      >
                        新增一筆交易…
                      </Action>
                    )}
                    {line.base.status === 'recorded' &&
                      takesItemsNote(line) &&
                      !itemsNoteOf(line) && (
                        <Action
                          disabled={busy}
                          quiet
                          onClick={() =>
                            void apply({ ...line, itemsNote: true })
                          }
                        >
                          把品項寫進交易的備註
                        </Action>
                      )}
                    {line.base.carrierId && (
                      <Action
                        disabled={busy}
                        quiet
                        onClick={() => setPicking('carrier')}
                      >
                        {carrierLabel(ctx.carriers.get(line.base.carrierId))}
                        的付款帳戶：
                        {ctx.accounts.get(
                          ctx.carriers.get(line.base.carrierId)?.accountId ??
                            '',
                        )?.name ?? '不是付款方式'}
                      </Action>
                    )}
                    {line.base.status === 'recorded' ? (
                      <Action
                        disabled={busy}
                        quiet
                        onClick={() => void apply(takeBack(line))}
                      >
                        從交易拿掉號碼
                      </Action>
                    ) : (
                      <Action
                        disabled={busy}
                        quiet
                        onClick={() => void apply(toggleDismiss(line))}
                      >
                        {line.dismissed ? '恢復待處理' : '不記錄'}
                      </Action>
                    )}
                  </div>
                )}
                {link && (
                  <Action
                    quiet
                    onClick={() =>
                      void navigate({
                        to: '/b/$budgetId/accounts/$accountId',
                        params: { budgetId, accountId: link.accountId },
                        search: { q: link.q },
                      })
                    }
                  >
                    開啟交易
                  </Action>
                )}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <PickerSheet
        open={picking === 'brand'}
        onOpenChange={(o) => !o && setPicking(null)}
        title="品牌"
        selected={line?.brand}
        autoFocus
        options={(q) =>
          line
            ? rank(brandChoices(line, payees), q, (o) => o.label).map((o) => ({
                id: o.value,
                label: o.label,
                hint: o.hint,
              }))
            : []
        }
        fresh={(q) => {
          const t = q.trim()
          return t && !payees.includes(t) && t !== line?.brand ? t : null
        }}
        onFresh={(value) => {
          setPicking(null)
          if (line) void apply(patchBrand(line, value), { keepOpen: true })
        }}
        onPick={(value) => {
          setPicking(null)
          if (line && value !== line.brand)
            void apply(patchBrand(line, value), { keepOpen: true })
        }}
      />
      <PickerSheet
        open={picking === 'carrier'}
        onOpenChange={(o) => !o && setPicking(null)}
        title="這個載具從哪個帳戶付款"
        selected={
          line?.base.carrierId
            ? (ctx.carriers.get(line.base.carrierId)?.accountId ?? 'none')
            : null
        }
        options={(q) => [
          { id: 'none', label: '不是付款方式' },
          ...rank(usableAccounts(ctx), q, (a) => a.name).map((a) => ({
            id: a.id,
            label: a.name,
          })),
        ]}
        onPick={(id) => {
          setPicking(null)
          const carrier = line?.base.carrierId
          if (carrier) void saveCarrier(carrier, id === 'none' ? null : id)
        }}
      />
      <PickerSheet
        open={picking === 'account'}
        onOpenChange={(o) => !o && setPicking(null)}
        title="帳戶"
        selected={draft?.accountId}
        options={(q) =>
          rank(usableAccounts(ctx), q, (a) => a.name).map((a) => ({
            id: a.id,
            label: a.name,
          }))
        }
        onPick={(id) => {
          if (draft) setDraft({ ...draft, accountId: id })
          setPicking(null)
        }}
      />
      <PickerSheet
        open={picking === 'category'}
        onOpenChange={(o) => !o && setPicking(null)}
        title="類別"
        selected={draft?.categoryId}
        options={(q) =>
          rank(usableCategories(ctx), q, (c) => c.path).map((c) => ({
            id: c.id,
            label: c.path,
          }))
        }
        onPick={(id) => {
          if (draft) setDraft({ ...draft, categoryId: id })
          setPicking(null)
        }}
      />
      <PickerSheet
        open={picking === 'payer'}
        onOpenChange={(o) => !o && setPicking(null)}
        title="實際從哪個帳戶付款"
        selected={payerShown ?? 'none'}
        options={(q) => [
          { id: 'none', label: '還不確定（待確認付款）' },
          ...rank(
            usableAccounts(ctx).filter((a) => a.onBudget),
            q,
            (a) => a.name,
          ).map((a) => ({ id: a.id, label: a.name })),
        ]}
        onPick={(id) => {
          setPicking(null)
          setPayer(id === 'none' ? null : id)
        }}
      />
      <PickerSheet
        open={picking === 'split'}
        onOpenChange={(o) => !o && setPicking(null)}
        title="和誰分（你付、平分）"
        selected={
          draft?.split ? `${draft.split.kind}:${draft.split.id}` : 'none'
        }
        options={(q) => [
          { id: 'none', label: '不分帳' },
          ...rank(parties, q, (p) => p.name).map((p) => ({
            id: `${p.kind}:${p.id}`,
            label: p.name,
            hint: p.kind === 'group' ? '群組' : '朋友',
          })),
        ]}
        onPick={(id) => {
          setPicking(null)
          if (!draft) return
          const next = patchSplit(draft, id === 'none' ? '' : id, parties)
          if (typeof next === 'string') return say(next, 'error')
          setDraft(next)
        }}
      />
    </div>
  )
}

/** The new transaction's account and category, and whom it is shared with, picked from lists. */
function NewTransaction({
  line,
  ctx,
  shares,
  onPick,
}: {
  line: InvoiceLine
  ctx: InvoiceContext
  /** Whether there are friends or groups to share it with. */
  shares: boolean
  onPick: (what: 'account' | 'category' | 'split') => void
}) {
  const row =
    'flex w-full items-center justify-between rounded-md border border-rule px-3 py-2.5 active:bg-accent'
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">
        {line.split ? '新增分帳' : '新增交易'}：{line.brand || '（沒有品牌）'}
      </p>
      <button type="button" className={row} onClick={() => onPick('account')}>
        <span className="text-muted-foreground">帳戶</span>
        <span>{ctx.accounts.get(line.accountId ?? '')?.name ?? '選擇'}</span>
      </button>
      <button type="button" className={row} onClick={() => onPick('category')}>
        <span className="text-muted-foreground">類別</span>
        <span>{ctx.categories.get(line.categoryId ?? '')?.path ?? '選擇'}</span>
      </button>
      {shares && (
        <button type="button" className={row} onClick={() => onPick('split')}>
          <span className="text-muted-foreground">分帳</span>
          <span>{line.split?.name ?? '不分帳'}</span>
        </button>
      )}
    </div>
  )
}

function SheetRow({
  label,
  value,
  onClick,
  disabled,
}: {
  label: string
  value: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center justify-between rounded-md border border-rule px-3 py-2.5 active:bg-accent disabled:opacity-50"
    >
      <span className="text-muted-foreground">{label}</span>
      <span>{value}</span>
    </button>
  )
}

function Action({
  children,
  onClick,
  disabled,
  quiet,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
  quiet?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'block w-full rounded-md px-3 py-2.5 text-left disabled:opacity-50',
        quiet
          ? 'border border-rule active:bg-accent'
          : 'bg-kraft text-primary-foreground active:opacity-90',
      )}
    >
      {children}
    </button>
  )
}
