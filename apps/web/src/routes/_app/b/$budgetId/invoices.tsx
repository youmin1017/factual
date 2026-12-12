import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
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
  invoicesQuery,
  ledgerChanged,
  payeesQuery,
} from '#/lib/budget'
import { isPeriod } from '#/lib/invoices'
import { useKeymap } from '#/lib/preferences'
import { categoryRefs } from '#/lib/register'
import type { Context } from '#/lib/register'

interface InvoicesSearch {
  /** The period shown, as 11512; the current one when absent. */
  period?: string
}

export const Route = createFileRoute('/_app/b/$budgetId/invoices')({
  staticData: { crumb: '發票', wide: true },
  validateSearch: (search: Record<string, unknown>): InvoicesSearch => ({
    period:
      typeof search.period === 'string' && isPeriod(search.period)
        ? search.period
        : undefined,
  }),
  component: InvoicesPage,
})

// The 發票 page (ADR-212): the caller's e-invoices of one period, fetched
// from 發票存摺 (ADR-210) and matched to this budget's transactions
// (ADR-211), to record what is missing.
function InvoicesPage() {
  const { budget } = Route.useRouteContext()
  const { period } = Route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const phone = useIsMobile()

  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))
  const page = useQuery(invoicesQuery(budget.id, period))
  const keymap = useKeymap()

  const failed = [accounts, categories, payees, page].find((q) => q.isError)
  if (failed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(failed.error)}
      </p>
    )
  }
  if (!accounts.data || !categories.data || !payees.data || !page.data) {
    return <p className="text-sm text-muted-foreground">載入中…</p>
  }

  const ctx: Context = {
    accounts: accountRefs(accounts.data),
    categories: categoryRefs(categories.data),
    minorUnits: budget.minorUnits,
  }
  const readOnly = budget.role === 'viewer'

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

  if (phone) {
    return (
      <PhoneInvoices
        budgetId={budget.id}
        page={page.data}
        ctx={ctx}
        readOnly={readOnly}
        reload={reload}
        onSaved={() => ledgerChanged(queryClient, budget.id)}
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
            hint="從發票存摺取得你載具上的電子發票，和這個帳本的交易比對：有相符交易的按 A 採用，沒有的用右邊三欄新增交易，不用記的按 x 忽略，:w 儲存。"
          />
          {!page.data.matchable && (
            <p className="mt-1 text-sm text-destructive">
              這個帳本不是新台幣，發票只能看、不能比對
            </p>
          )}
        </div>
        <SourceLine source={page.data.source} />
      </div>
      <InvoiceGrid
        // A period is a grid of its own: nothing waits across periods.
        key={page.data.period}
        budgetId={budget.id}
        page={page.data}
        ctx={ctx}
        payees={payees.data.map((p) => p.name)}
        keymap={keymap}
        readOnly={readOnly}
        reload={reload}
        onSaved={() => ledgerChanged(queryClient, budget.id)}
        onPeriod={toPeriod}
        onQuit={() =>
          void navigate({ to: '/b/$budgetId', params: { budgetId: budget.id } })
        }
      />
    </div>
  )
}
