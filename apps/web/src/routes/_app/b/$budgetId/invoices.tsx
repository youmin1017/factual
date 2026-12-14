import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { CarrierGrid } from '#/components/invoices/carrier-grid'
import { InvoiceGrid } from '#/components/invoices/invoice-grid'
import { SourceLine } from '#/components/invoices/source-line'
import { PageTitle } from '#/components/page-title'
import { PhoneInvoices } from '#/components/phone/phone-invoices'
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
import { isPeriod, splitParties } from '#/lib/invoices'
import { useKeymap } from '#/lib/preferences'
import { categoryRefs } from '#/lib/register'
import type { Context } from '#/lib/register'

interface InvoicesSearch {
  /** The period shown, as 11512; the current one when absent. */
  period?: string
  /** The carriers' list instead of the invoices (ADR-216). */
  view?: 'carriers'
}

export const Route = createFileRoute('/_app/b/$budgetId/invoices')({
  staticData: { crumb: '發票', wide: true },
  validateSearch: (search: Record<string, unknown>): InvoicesSearch => ({
    period:
      typeof search.period === 'string' && isPeriod(search.period)
        ? search.period
        : undefined,
    view: search.view === 'carriers' ? 'carriers' : undefined,
  }),
  component: InvoicesPage,
})

// The 發票 page (ADR-212): the caller's e-invoices of one period, fetched
// from 發票存摺 (ADR-210, ADR-214) and matched to this budget's
// transactions (ADR-211), to record what is missing; `?view=carriers`
// lists the carriers and the accounts they pay from (ADR-216).
function InvoicesPage() {
  const { budget } = Route.useRouteContext()
  const { period, view } = Route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const phone = useIsMobile()

  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))
  const page = useQuery(invoicesQuery(budget.id, period))
  // Whom an invoice may be shared with (ADR-222).
  const friends = useQuery(friendsQuery)
  const groups = useQuery(groupsQuery)
  const keymap = useKeymap()

  const failed = [accounts, categories, payees, page, friends, groups].find(
    (q) => q.isError,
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
      search: { period: next },
    })
  }

  function toView(next: 'carriers' | undefined) {
    void navigate({
      to: '/b/$budgetId/invoices',
      params: { budgetId: budget.id },
      search: { period, view: next },
    })
  }

  const quit = () =>
    void navigate({ to: '/b/$budgetId', params: { budgetId: budget.id } })

  if (phone) {
    return (
      <PhoneInvoices
        budgetId={budget.id}
        page={page.data}
        ctx={ctx}
        payees={payees.data.map((p) => p.name)}
        parties={parties}
        readOnly={readOnly}
        reload={reload}
        onSaved={saved}
        onPeriod={toPeriod}
      />
    )
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-2 border-b pb-4">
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
        />
      )}
    </div>
  )
}
