import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  accountsQuery,
  categoriesQuery,
  payeesQuery,
  reportQuery,
} from '#/lib/budget'
import { labelsOf } from '#/lib/labels'
import { categoryRefs } from '#/lib/register'
import { reportLines, reportSpec } from '#/lib/report'
import type { Budget } from '#/lib/budget'
import type { QueryContext } from '#/lib/query'
import type { ReportNames, ReportView } from '#/lib/report'

/**
 * A report as the page and the phone's show it (ADR-238): the view of the
 * address made into the server's specification and its sums into lines.
 * While another report loads, `shown` is still the one before.
 */
export function useReport(budget: Budget, view: ReportView) {
  const accounts = useQuery(accountsQuery(budget.id))
  const categories = useQuery(categoriesQuery(budget.id))
  const payees = useQuery(payeesQuery(budget.id))

  const names: ReportNames = {
    categories: categories.data ?? [],
    payees: new Map((payees.data ?? []).map((p) => [p.id, p.name])),
    accounts: accounts.data ?? [],
  }
  const ctx: QueryContext = {
    categories: categoryRefs(names.categories),
    labels: new Map(
      names.categories.map((c) => [c.id, labelsOf(names.categories, c.id)]),
    ),
    accounts: new Map(names.accounts.map((a) => [a.id, a])),
    minorUnits: budget.minorUnits,
  }
  const ready = Boolean(accounts.data && categories.data && payees.data)
  const spec = reportSpec(view, ctx)
  const unread = 'error' in spec ? spec.error : null
  const sums = useQuery({
    ...reportQuery(
      budget.id,
      view,
      'error' in spec ? { report: view.report, step: view.step } : spec,
    ),
    enabled: ready && unread === null,
    placeholderData: keepPreviousData,
  })

  const shown = unread === null ? sums.data : undefined
  return {
    failed: [accounts, categories, payees, sums].find((x) => x.isError)?.error,
    loading: !ready || (unread === null && !sums.data),
    /** The report shown is the one before; another is on its way. */
    waiting: sums.isPlaceholderData,
    /** Why the query in the address cannot be read. */
    unread,
    names,
    ctx,
    /** The view the lines are of. */
    shown: shown?.view ?? view,
    periods: shown?.report.periods ?? [],
    lines: shown ? reportLines(shown.report, shown.view, names, ctx) : [],
  }
}
