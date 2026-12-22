import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { CarrierGrid } from '#/components/invoices/carrier-grid'
import { InvoiceGrid } from '#/components/invoices/invoice-grid'
import { SourceLine } from '#/components/invoices/source-line'
import { PageTitle } from '#/components/page-title'
import { PhoneInvoices } from '#/components/phone/phone-invoices'
import { FilterBar } from '#/components/register/filter-bar'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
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
  invoiceFacts,
  invoiceLines,
  isPeriod,
  splitParties,
} from '#/lib/invoices'
import { useKeymap } from '#/lib/preferences'
import { INVOICE_STATES, invoiceMatcher, parseQuery } from '#/lib/query'
import { categoryRefs } from '#/lib/register'
import type { Context } from '#/lib/register'

interface InvoicesSearch {
  /** The period shown, as 11512; the current one when absent. */
  period?: string
  /** The carriers' list instead of the invoices (ADR-216). */
  view?: 'carriers'
  /** The filter (ADR-230); every invoice without one. */
  q?: string
}

export const Route = createFileRoute('/_app/b/$budgetId/invoices')({
  staticData: { crumb: '發票', wide: true, phone: true },
  validateSearch: (search: Record<string, unknown>): InvoicesSearch => ({
    period:
      typeof search.period === 'string' && isPeriod(search.period)
        ? search.period
        : undefined,
    view: search.view === 'carriers' ? 'carriers' : undefined,
    q:
      typeof search.q === 'string' && search.q.trim() !== ''
        ? search.q
        : undefined,
  }),
  component: InvoicesPage,
})

/** Below 768px a page of its own (ADR-156, ADR-234). */
function InvoicesPage() {
  const { budget } = Route.useRouteContext()
  const { period } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  if (!useIsMobile()) return <DesktopInvoices />
  return (
    <PhoneInvoices
      budget={budget}
      period={period}
      onPeriod={(next) =>
        void navigate({ search: { period: next }, replace: true })
      }
    />
  )
}

// The 發票 page (ADR-212): the caller's e-invoices of one period, fetched
// from 發票存摺 (ADR-210, ADR-214) and matched to this budget's
// transactions (ADR-211), to record what is missing; `?view=carriers`
// lists the carriers and the accounts they pay from (ADR-216). Every
// invoice is listed; `/` filters them with the register's queries and
// `is:` for their state, kept in the address as `?q=` (ADR-230).
function DesktopInvoices() {
  const { budget } = Route.useRouteContext()
  const { period, view, q = '' } = Route.useSearch()
  const filterInput = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))
  const page = useQuery(invoicesQuery(budget.id, period))
  // Whom an invoice may be shared with (ADR-222).
  const friends = useQuery(friendsQuery)
  const groups = useQuery(groupsQuery)
  const keymap = useKeymap()

  const failed = [accounts, categories, payees, page, friends, groups].find(
    (x) => x.isError,
  )
  if (failed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(failed.error)}
      </p>
    )
  }
  if (
    !accounts.data ||
    !categories.data ||
    !payees.data ||
    !page.data ||
    !friends.data ||
    !groups.data
  ) {
    return <p className="text-sm text-muted-foreground">載入中…</p>
  }

  const ctx: Context = {
    accounts: accountRefs(accounts.data),
    categories: categoryRefs(categories.data),
    minorUnits: budget.minorUnits,
  }
  const readOnly = budget.role === 'viewer'
  const parties = splitParties(budget.id, friends.data, groups.data)
  const saved = () =>
    Promise.all([
      ledgerChanged(queryClient, budget.id),
      splittingChanged(queryClient),
    ]).then(() => undefined)

  async function reload() {
    return queryClient.fetchQuery({
      ...invoicesQuery(budget.id, period),
      staleTime: 0,
    })
  }

  function toPeriod(next: string) {
    void navigate({
      to: '/b/$budgetId/invoices',
      params: { budgetId: budget.id },
      search: { period: next, q: q || undefined },
    })
  }

  function toView(next: 'carriers' | undefined) {
    void navigate({
      to: '/b/$budgetId/invoices',
      params: { budgetId: budget.id },
      search: { period, view: next, q: q || undefined },
    })
  }

  const parsed = q ? parseQuery(q, new Date(), INVOICE_STATES) : null
  const read =
    parsed && !('error' in parsed) ? invoiceMatcher(parsed, ctx) : parsed
  const match = read && !('error' in read) ? read : null
  const error = read && 'error' in read ? read.error : null
  // What the filter keeps of the saved invoices (the grid's buffer may
  // keep a few more it changed).
  const kept = match
    ? invoiceLines(page.data.invoices).filter((l) =>
        match(
          invoiceFacts(l, {
            ...ctx,
            carriers: new Map(page.data.carriers.map((c) => [c.id, c])),
          }),
        ),
      )
    : null
  const summary = kept && {
    count: kept.length,
    total: kept.reduce((sum, l) => sum + l.base.amount, 0),
  }

  /** Applies a query: it goes into the address, so it is kept and linked. */
  function onFilter(text: string): string | null {
    if (text) {
      const p = parseQuery(text, new Date(), INVOICE_STATES)
      if ('error' in p) return p.error
      const m = invoiceMatcher(p, ctx)
      if ('error' in m) return m.error
    }
    void navigate({
      to: '/b/$budgetId/invoices',
      params: { budgetId: budget.id },
      search: { period, q: text || undefined },
    })
    return null
  }

  const quit = () =>
    void navigate({ to: '/b/$budgetId', params: { budgetId: budget.id } })

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="border-b pb-4">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-2">
          <div className="min-w-0">
            <PageTitle
              title="發票"
              hint={
                view === 'carriers'
                  ? '你在發票存摺的每個載具。悠遊卡、會員卡這類載具付款時，設定它從哪個帳戶付款，以後它的發票就猜這個帳戶；手機條碼不是付款方式，留空。'
                  : '從發票存摺取得你載具上的電子發票，和這個帳本的交易比對：有相符交易的按 A 採用，沒有的用帳戶、類別新增交易，和朋友或群組分的在分帳欄填他們（記成你付、平分的分帳），別人記、你付錢的分帳（待確認付款）採用時帳戶欄填實際付款的帳戶，不用記的按 x 忽略，:w 儲存。品牌欄打店家的品牌（例如公司是澐怡商行、品牌是果果迪），以後這家公司的發票都用它當收付款對象；勾選品項→備註會用發票的品項取代交易的備註。'
              }
            />
            {!page.data.matchable && (
              <p className="mt-1 text-sm text-destructive">
                這個帳本不是新台幣，發票只能看、不能比對
              </p>
            )}
          </div>
          <SourceLine source={page.data.source} />
        </div>
        {view !== 'carriers' && (
          <FilterBar
            key={q}
            className="mt-1.5 max-w-3xl"
            text={q}
            error={error}
            summary={summary}
            minorUnits={budget.minorUnits}
            label="篩選發票"
            unit="張"
            placeholder="篩選：品牌、公司、品項或號碼，is:todo cat:飲食 amt:>500（/）"
            sources={{
              fields: [
                'is',
                'payee',
                'cat',
                'acct',
                'note',
                'date',
                'amt',
                'inv',
              ],
              states: INVOICE_STATES,
              categories: categories.data
                .filter((c) => !c.archived)
                .map((c) => ctx.categories.get(c.id)?.path ?? c.name),
              labels: [],
              accounts: accounts.data
                .filter((a) => !a.closed)
                .map((a) => a.name),
              payees: payees.data
                .toSorted((a, b) => b.transactionCount - a.transactionCount)
                .map((p) => p.name),
            }}
            onApply={onFilter}
            onLeave={() =>
              document
                .querySelector<HTMLElement>('[data-pane="invoices"]')
                ?.focus({ preventScroll: true })
            }
            inputRef={filterInput}
          />
        )}
      </div>
      {view === 'carriers' ? (
        <CarrierGrid
          budgetId={budget.id}
          carriers={page.data.carriers}
          matchable={page.data.matchable}
          ctx={ctx}
          keymap={keymap}
          readOnly={readOnly}
          reload={reload}
          onInvoices={() => toView(undefined)}
          onQuit={quit}
        />
      ) : (
        <InvoiceGrid
          // A period is a grid of its own: nothing waits across periods.
          key={page.data.period}
          budgetId={budget.id}
          page={page.data}
          ctx={ctx}
          payees={payees.data.map((p) => p.name)}
          parties={parties}
          keymap={keymap}
          readOnly={readOnly}
          reload={reload}
          onSaved={saved}
          onPeriod={toPeriod}
          onCarriers={() => toView('carriers')}
          onQuit={quit}
          filter={q}
          match={match}
          filterInput={filterInput}
        />
      )}
    </div>
  )
}
