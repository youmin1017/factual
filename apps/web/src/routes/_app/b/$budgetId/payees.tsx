import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { PageTitle } from '#/components/page-title'
import { PayeeGrid } from '#/components/payees/payee-grid'
import { PhonePayees } from '#/components/phone/phone-payees'
import { FilterBar } from '#/components/register/filter-bar'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import { categoriesQuery, payeesQuery } from '#/lib/budget'
import { useKeymap } from '#/lib/preferences'
import { parseQuery, payeeMatcher, queryWord } from '#/lib/query'
import { categoryRefs } from '#/lib/register'

interface PayeesSearch {
  q?: string
}

export const Route = createFileRoute('/_app/b/$budgetId/payees')({
  staticData: { crumb: '收付款對象', wide: true, phone: true },
  validateSearch: (search: Record<string, unknown>): PayeesSearch => ({
    q:
      typeof search.q === 'string' && search.q.trim() !== ''
        ? search.q
        : undefined,
  }),
  component: PayeesPage,
})

/** Below 768px a page of its own (ADR-234). */
function PayeesPage() {
  const { budget } = Route.useRouteContext()
  const { q = '' } = Route.useSearch()
  const navigate = useNavigate({ from: Route.fullPath })
  if (!useIsMobile()) return <DesktopPayees />
  return (
    <PhonePayees
      budget={budget}
      q={q}
      onFilter={(text) =>
        void navigate({ search: text ? { q: text } : {}, replace: true })
      }
    />
  )
}

// Payees are created by typing a new name in the register (ADR-065); here
// they are tidied up in a grid (ADR-225): renamed, merged when one shop has
// several spellings, deleted when nothing uses them (ADR-069), and the
// companies whose invoices suggest each are forgotten (ADR-215). `/`
// filters them with the register's queries, kept in the address as `?q=`.
function DesktopPayees() {
  const { budget } = Route.useRouteContext()
  const { q = '' } = Route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const payees = useQuery(payeesQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const keymap = useKeymap()
  const filterInput = useRef<HTMLInputElement>(null)

  const failed = [payees, categories].find((x) => x.isError)
  if (failed) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {apiErrorMessage(failed.error)}
      </p>
    )
  }
  if (!payees.data || !categories.data) {
    return <p className="text-sm text-muted-foreground">載入中…</p>
  }

  const refs = categoryRefs(categories.data)
  const parsed = q ? parseQuery(q) : null
  const read =
    parsed && !('error' in parsed) ? payeeMatcher(parsed, refs) : parsed
  const match = read && !('error' in read) ? read : null
  const error = read && 'error' in read ? read.error : null

  /** Applies a query: it goes into the address, so it is kept and linked. */
  function onFilter(text: string): string | null {
    if (text) {
      const p = parseQuery(text)
      if ('error' in p) return p.error
      const m = payeeMatcher(p, refs)
      if ('error' in m) return m.error
    }
    void navigate({
      to: '/b/$budgetId/payees',
      params: { budgetId: budget.id },
      search: text ? { q: text } : {},
    })
    return null
  }

  async function reload() {
    // Registers show payee names.
    await queryClient.invalidateQueries({ queryKey: ['register', budget.id] })
    return queryClient.fetchQuery({ ...payeesQuery(budget.id), staleTime: 0 })
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="border-b pb-4">
        <PageTitle
          title="收付款對象"
          hint="在明細輸入新的名稱就會建立。同一家店有幾種寫法時，在「合併到」填要留下的名稱（或選取後 :merge），交易、排程和發票公司會一起移過去；沒有交易的可以 dd 刪除。發票公司是在發票頁的品牌欄學到的：那家公司以後的發票會猜這個名稱，za 展開後 dd 可以讓它不再對應。"
        />
        <FilterBar
          key={q}
          className="mt-1.5 max-w-3xl"
          text={q}
          error={error}
          summary={null}
          minorUnits={budget.minorUnits}
          label="篩選收付款對象"
          placeholder="篩選：名稱、公司或統編，cat:飲食 payee:全聯（/）"
          sources={{
            fields: ['payee', 'cat'],
            categories: categories.data
              .filter((c) => !c.archived)
              .map((c) => refs.get(c.id)?.path ?? c.name),
            labels: [],
            accounts: [],
            payees: payees.data
              .toSorted((a, b) => b.transactionCount - a.transactionCount)
              .map((p) => p.name),
          }}
          onApply={onFilter}
          onLeave={() =>
            document
              .querySelector<HTMLElement>('[data-pane="payees"]')
              ?.focus({ preventScroll: true })
          }
          inputRef={filterInput}
        />
      </div>
      <PayeeGrid
        budgetId={budget.id}
        payees={payees.data}
        categories={refs}
        keymap={keymap}
        readOnly={budget.role === 'viewer'}
        match={match}
        filterInput={filterInput}
        reload={reload}
        onOpenTransactions={(name) =>
          void navigate({
            to: '/b/$budgetId/accounts/$accountId',
            params: { budgetId: budget.id, accountId: 'all' },
            search: { q: queryWord('payee', name) },
          })
        }
        onQuit={() =>
          void navigate({ to: '/b/$budgetId', params: { budgetId: budget.id } })
        }
      />
    </div>
  )
}
