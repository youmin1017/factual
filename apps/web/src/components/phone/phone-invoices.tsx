import { useNavigate } from '@tanstack/react-router'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  TrophyIcon,
} from 'lucide-react'
import { useState } from 'react'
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
  canCreate,
  carrierLabel,
  choiceText,
  describeTransaction,
  inShow,
  invoiceBatch,
  invoiceLines,
  invoiceProblem,
  invoiceProblemMessages,
  isShown,
  itemsText,
  periodText,
  registerLink,
  sellerText,
  shiftPeriod,
  shortDate,
  statusText,
  statusTone,
  takeBack,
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
} from '#/lib/invoices'
import type { Context } from '#/lib/register'

// The 發票 page on the phone (ADR-212, ADR-156): the period's invoices as
// cards; a tap opens what can be done to one (採用建議, a candidate, 不記錄,
// 開啟交易), each saved at once through the page's batch.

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
  readOnly,
  reload,
  onSaved,
  onPeriod,
}: {
  budgetId: string
  page: InvoicePage
  ctx: Context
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
  const [picking, setPicking] = useState<'account' | 'category' | null>(null)
  const [busy, setBusy] = useState(false)

  const ctx: InvoiceContext = {
    ...base,
    carriers: new Map(page.carriers.map((c) => [c.id, c])),
  }
  const lines = invoiceLines(page.invoices)
  const shown = lines.filter((l) => isShown(l, show))
  const line = lines.find((l) => l.id === open) ?? null
  const money = (n: number) => formatAmount(n, base.minorUnits)

  function close() {
    setOpen(null)
    setDraft(null)
  }

  /** Saves one line's choice at once. */
  async function apply(next: InvoiceLine | string) {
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
        { params: { path: { budgetId } }, body: invoiceBatch([next]) },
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
      say(`已儲存：${choiceText(next, ctx)}`)
      close()
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setBusy(false)
    }
  }

  async function sync() {
    setBusy(true)
    try {
      const { error } = await api.POST('/invoice-source/sync')
      if (error) return say(apiErrorMessage(error), 'error')
      const fresh = await reload()
      say(`已更新：這一期 ${fresh.invoices.length} 張發票`)
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setBusy(false)
    }
  }

  const sheetLine = draft ?? line
  const accepted = line ? accept(line) : null
  const link = line ? registerLink(line) : null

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
                <span className="block truncate">{sellerText(l.base)}</span>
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
                  {sellerText(line.base)}{' '}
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
                    {draft?.on === NEW ? (
                      <NewTransaction
                        line={draft}
                        ctx={ctx}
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
                              : void apply(accepted)
                          }
                        >
                          採用建議：{choiceText(accepted, ctx)}
                        </Action>
                      )
                    )}
                    {draft?.on === NEW && (
                      <Action disabled={busy} onClick={() => void apply(draft)}>
                        儲存新增交易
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
                            void apply({ ...line, on: c.id, dismissed: false })
                          }
                        >
                          記到 {describeTransaction(c, ctx)}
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
    </div>
  )
}

/** The new transaction's account and category, picked from lists. */
function NewTransaction({
  line,
  ctx,
  onPick,
}: {
  line: InvoiceLine
  ctx: InvoiceContext
  onPick: (what: 'account' | 'category') => void
}) {
  const row =
    'flex w-full items-center justify-between rounded-md border border-rule px-3 py-2.5 active:bg-accent'
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">
        新增交易：{line.payee || '（沒有收付款對象）'}
      </p>
      <button type="button" className={row} onClick={() => onPick('account')}>
        <span className="text-muted-foreground">帳戶</span>
        <span>{ctx.accounts.get(line.accountId ?? '')?.name ?? '選擇'}</span>
      </button>
      <button type="button" className={row} onClick={() => onPick('category')}>
        <span className="text-muted-foreground">類別</span>
        <span>{ctx.categories.get(line.categoryId ?? '')?.path ?? '選擇'}</span>
      </button>
    </div>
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
