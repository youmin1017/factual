import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Amount } from '#/components/amount'
import { PageLoading } from '#/components/loading'
import { Figure, PageHead } from '#/components/page-title'
import { PhoneSchedules } from '#/components/phone/phone-schedules'
import { ScheduleGrid } from '#/components/schedules/schedule-grid'
import { useIsMobile } from '#/hooks/use-mobile'
import { apiErrorMessage } from '#/lib/apiError'
import {
  accountsQuery,
  categoriesQuery,
  holidaysQuery,
  payeesQuery,
  schedulesQuery,
  splittingKind,
  summaryQuery,
  upcomingQuery,
} from '#/lib/budget'
import { useKeymap } from '#/lib/preferences'
import { categoryRefs } from '#/lib/register'
import { daysOff } from '#/lib/schedule-rule'
import { comingTotals } from '#/lib/schedules'
import type { AccountRef, Context } from '#/lib/register'

export const Route = createFileRoute('/_app/b/$budgetId/schedules')({
  staticData: { crumb: '排程', wide: true, phone: true },
  component: SchedulesPage,
})

/** Below 768px a page of its own (ADR-234). */
function SchedulesPage() {
  const { budget } = Route.useRouteContext()
  return useIsMobile() ? (
    <PhoneSchedules budget={budget} />
  ) : (
    <DesktopSchedules />
  )
}

// Schedules (ADR-084): edited as a grid, saved with :w; what comes due is
// posted as transactions on its date (ADR-085).
function DesktopSchedules() {
  const { budget } = Route.useRouteContext()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const year = new Date().getFullYear()

  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))
  const holidays = useQuery(holidaysQuery(year))
  const schedules = useQuery({
    ...schedulesQuery(budget.id),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
  // What the schedules move in the next 30 days, for the head.
  const upcoming = useQuery(upcomingQuery(budget.id))
  const keymap = useKeymap()

  const failed = [accounts, categories, payees, holidays, schedules].find(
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
    !holidays.data ||
    !schedules.data
  ) {
    return <PageLoading />
  }

  const refs = new Map<string, AccountRef>(
    accounts.data.map((a) => [
      a.id,
      {
        id: a.id,
        name: a.name,
        onBudget: a.onBudget,
        // Friend accounts move only through shared expenses (ADR-106):
        // shown by name, never offered for an entry.
        closed: a.closed || splittingKind(a.kind),
      },
    ]),
  )
  const ctx: Context = {
    accounts: refs,
    categories: categoryRefs(categories.data),
    minorUnits: budget.minorUnits,
  }

  const { count: comingCount, ...coming } = comingTotals(upcoming.data ?? [])
  const comingHint = `接下來 30 天還沒入帳的 ${comingCount} 筆（暫停的、只在帳戶間移動的不算）`

  async function reload() {
    // Saving posts what is due: registers, balances and months change too.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['register', budget.id] }),
      queryClient.invalidateQueries({ queryKey: ['budget-month', budget.id] }),
      queryClient.invalidateQueries({
        queryKey: accountsQuery(budget.id).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: summaryQuery(budget.id).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: payeesQuery(budget.id).queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: ['upcoming', budget.id] }),
    ])
    return queryClient.fetchQuery({
      ...schedulesQuery(budget.id),
      staleTime: 0,
    })
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <PageHead
        title="排程"
        hint="訂閱、房租、帳單：到期當天自動入帳。預算方式決定它怎麼算進預算的目標（:fill）。"
        figures={
          comingCount > 0 && (
            <>
              <Figure label="30 天內支出" title={comingHint}>
                <Amount value={coming.out} minorUnits={budget.minorUnits} />
              </Figure>
              <Figure label="30 天內收入" title={comingHint}>
                <Amount value={coming.in} minorUnits={budget.minorUnits} />
              </Figure>
            </>
          )
        }
      />
      <ScheduleGrid
        budgetId={budget.id}
        ctx={ctx}
        schedules={schedules.data}
        payees={payees.data.map((p) => ({
          name: p.name,
          lastCategoryId: p.lastCategoryId,
        }))}
        keymap={keymap}
        off={daysOff(holidays.data)}
        reload={reload}
        onQuit={() =>
          void navigate({ to: '/b/$budgetId', params: { budgetId: budget.id } })
        }
      />
    </div>
  )
}
