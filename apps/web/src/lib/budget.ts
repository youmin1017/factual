import { queryOptions } from '@tanstack/react-query'
import { $api, api } from './api'
import { isoDate } from './register'
import type { QueryClient } from '@tanstack/react-query'
import type { Schemas } from './api'
import type { AccountRef } from './register'
import type { ReportSpec, ReportView } from './report'

export type Budget = Schemas['Budget']
export type Account = Schemas['Account']
export type AccountKind = Schemas['AccountKind']
/** The kinds an account is created with; friend accounts come with friends. */
export type NewAccountKind = Schemas['NewAccountKind']
export type Category = Schemas['Category']
export type Payee = Schemas['Payee']

/** The caller's budgets; empty until they create one. */
export const budgetsQueryOptions = queryOptions({
  queryKey: ['budgets'],
  queryFn: async ({ signal }) => {
    const { data, error } = await api.GET('/budgets', { signal })
    if (error) throw error
    return data
  },
})

/** The budget to open when none is named: the default one, else the first. */
export function homeBudget(budgets: Array<Budget>): Budget | undefined {
  return budgets.find((b) => b.isDefault) ?? budgets[0]
}

export function accountsQuery(budgetId: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/accounts', {
    params: { path: { budgetId } },
  })
}

export function summaryQuery(budgetId: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/summary', {
    params: { path: { budgetId } },
  })
}

/** One month of the budget page (M6); every month shares the key prefix. */
export function budgetMonthQuery(budgetId: string, month: string) {
  return queryOptions({
    queryKey: ['budget-month', budgetId, month],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET(
        '/budgets/{budgetId}/months/{month}',
        { params: { path: { budgetId, month } }, signal },
      )
      if (error) throw error
      return data
    },
  })
}

export function categoriesQuery(budgetId: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/categories', {
    params: { path: { budgetId } },
  })
}

export function payeesQuery(budgetId: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/payees', {
    params: { path: { budgetId } },
  })
}

/** One period of the caller's invoices, matched to the budget (ADR-211); the current one without a period. */
export function invoicesQuery(budgetId: string, period?: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/invoices', {
    params: { path: { budgetId }, query: period ? { period } : {} },
  })
}

/** The caller's key to 發票存摺 (ADR-210). */
export function invoiceSourceQuery() {
  return $api.queryOptions('get', '/invoice-source')
}

/** A credit card's statements (ADR-088). */
export function statementsQuery(budgetId: string, accountId: string) {
  return $api.queryOptions(
    'get',
    '/budgets/{budgetId}/accounts/{accountId}/statements',
    { params: { path: { budgetId, accountId } } },
  )
}

/**
 * A loan account's terms, standing and table (ADR-096..098); null while it
 * has no terms. Reloaded with its register, whose saves change it.
 */
export function loanQuery(budgetId: string, accountId: string) {
  return queryOptions({
    queryKey: ['loan', budgetId, accountId],
    queryFn: async ({ signal }) => {
      const { data, error, response } = await api.GET(
        '/budgets/{budgetId}/accounts/{accountId}/loan',
        { params: { path: { budgetId, accountId } }, signal },
      )
      if (response.status === 404) return null
      if (error) throw error
      return data
    },
  })
}

export type CardSettings = Schemas['CardSettings']
export type Statement = Schemas['Statement']

export const accountKinds: Array<{
  value: NewAccountKind
  label: string
  /** Whether its balance is usually money owed (entered as a positive debt). */
  debt: boolean
}> = [
  { value: 'bank', label: '銀行', debt: false },
  { value: 'cash', label: '現金', debt: false },
  { value: 'credit_card', label: '信用卡', debt: true },
  { value: 'loan', label: '貸款', debt: true },
  { value: 'investment', label: '投資', debt: false },
]

/** Accounts kept by splitting, not by hand: friends and groups, and the suspense account (ADR-038). */
export function splittingKind(kind: AccountKind): boolean {
  return kind === 'friend' || kind === 'suspense'
}

export function accountKindLabel(kind: AccountKind): string {
  if (kind === 'friend') return '朋友'
  if (kind === 'suspense') return '待確認付款'
  return accountKinds.find((k) => k.value === kind)?.label ?? kind
}

/** Every account of the budget as the register's rules see them (`AccountRef`). */
export function accountRefs(accounts: Array<Account>): Map<string, AccountRef> {
  return new Map(
    accounts.map((a) => [
      a.id,
      {
        id: a.id,
        name: a.name,
        onBudget: a.onBudget,
        // Friend accounts move only through shared expenses (ADR-106):
        // shown by name, never offered for an entry.
        closed: a.closed || splittingKind(a.kind),
        splitting: a.kind === 'friend' || a.kind === 'suspense' ? a.kind : null,
        creditCard: a.kind === 'credit_card',
        autopay: a.card?.autopayAccountId ?? null,
      },
    ]),
  )
}

/**
 * A report's sums (ADR-238), with the view they are for: while another is
 * on its way the last one stays shown, and is read as what it was.
 */
export function reportQuery(
  budgetId: string,
  view: ReportView,
  spec: ReportSpec,
) {
  return queryOptions({
    queryKey: ['report', budgetId, view, spec],
    queryFn: async ({ signal }) => {
      const { data, error } = await api.POST('/budgets/{budgetId}/report', {
        params: { path: { budgetId } },
        body: spec,
        signal,
      })
      if (error) throw error
      return { view, report: data }
    },
  })
}

/**
 * Marks what saving transactions changes as stale (and reloads what is
 * shown): payees, balances, registers, what schedules post next, the
 * budget's months, card statements and loans.
 */
export async function ledgerChanged(
  queryClient: QueryClient,
  budgetId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: payeesQuery(budgetId).queryKey }),
    queryClient.invalidateQueries({
      queryKey: accountsQuery(budgetId).queryKey,
    }),
    queryClient.invalidateQueries({
      queryKey: summaryQuery(budgetId).queryKey,
    }),
    // A transaction is in other accounts' and groups' registers too.
    queryClient.invalidateQueries({ queryKey: ['register', budgetId] }),
    // Posting an occurrence moves its schedule on (ADR-085); deleting one
    // posted early brings it back (ADR-208).
    queryClient.invalidateQueries({ queryKey: ['upcoming', budgetId] }),
    queryClient.invalidateQueries({
      queryKey: schedulesQuery(budgetId).queryKey,
    }),
    queryClient.invalidateQueries({ queryKey: ['budget-month', budgetId] }),
    // What a card's statements ask and were paid (ADR-088).
    queryClient.invalidateQueries({
      queryKey: ['get', '/budgets/{budgetId}/accounts/{accountId}/statements'],
    }),
    // What a loan owes and has paid (ADR-098).
    queryClient.invalidateQueries({ queryKey: ['loan', budgetId] }),
    queryClient.invalidateQueries({ queryKey: ['report', budgetId] }),
  ])
}

/**
 * After shared expenses were saved from outside the splitting pages (the
 * phone's entry, the 發票 page): friends' and groups' balances and expenses.
 */
export async function splittingChanged(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: friendsQuery.queryKey }),
    queryClient.invalidateQueries({ queryKey: groupsQuery.queryKey }),
    queryClient.invalidateQueries({
      queryKey: ['get', '/friends/{friendId}/expenses'],
    }),
    queryClient.invalidateQueries({
      queryKey: ['get', '/groups/{groupId}/expenses'],
    }),
  ])
}

/** Cash and bank accounts may be tracked outside the budget; the rest are fixed (ADR-024). */
export function onBudgetChoice(kind: AccountKind): boolean | 'choose' {
  if (kind === 'credit_card') return true
  if (kind === 'loan' || kind === 'investment') return false
  return 'choose'
}

export const currencies = [
  { code: 'TWD', label: '新台幣' },
  { code: 'USD', label: '美元' },
  { code: 'JPY', label: '日圓' },
  { code: 'EUR', label: '歐元' },
  { code: 'HKD', label: '港幣' },
  { code: 'CNY', label: '人民幣' },
  { code: 'GBP', label: '英鎊' },
  { code: 'KRW', label: '韓元' },
  { code: 'SGD', label: '新加坡幣' },
  { code: 'AUD', label: '澳幣' },
]

/** The budget's schedules (M9); the editor owns them once loaded. */
export function schedulesQuery(budgetId: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/schedules', {
    params: { path: { budgetId } },
  })
}

/**
 * The budget's goals with what the goals page needs to project them (M10);
 * the editor owns the lines once loaded, the figures follow each reload.
 */
export function goalsQuery(budgetId: string) {
  return $api.queryOptions('get', '/budgets/{budgetId}/goals', {
    params: { path: { budgetId } },
  })
}

/**
 * Occurrences not yet posted in the next 30 days: the registers' 預定 rows
 * (ADR-085). Like a register, read once and reloaded after changes.
 */
export function upcomingQuery(budgetId: string) {
  return {
    queryKey: ['upcoming', budgetId],
    queryFn: async () => {
      const until = new Date()
      until.setDate(until.getDate() + 30)
      const { data, error } = await api.GET(
        '/budgets/{budgetId}/schedules/upcoming',
        { params: { path: { budgetId }, query: { until: isoDate(until) } } },
      )
      if (error) throw error
      return data
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  }
}

/** Days off of this year and the next two (ADR-087). */
export function holidaysQuery(year: number) {
  return $api.queryOptions('get', '/holidays', {
    params: { query: { from: year, to: year + 2 } },
  })
}

/** The user's friends, with what each owes (M12, ADR-106). */
export const friendsQuery = $api.queryOptions('get', '/friends')

/** The groups the caller is invited to (M15). */
export const groupInvitesQuery = $api.queryOptions('get', '/group-invites')

/** Friend requests sent and received (ADR-139). */
export const friendRequestsQuery = $api.queryOptions('get', '/friend-requests')

/** The shared expenses with one friend; the friend's page owns them once loaded. */
export function friendExpensesQuery(friendId: string) {
  return $api.queryOptions('get', '/friends/{friendId}/expenses', {
    params: { path: { friendId } },
  })
}

/** The user's groups, with each member's balance (M13, ADR-115). */
export const groupsQuery = $api.queryOptions('get', '/groups')

/** A group's shared expenses; the group's page owns them once loaded. */
export function groupExpensesQuery(groupId: string) {
  return $api.queryOptions('get', '/groups/{groupId}/expenses', {
    params: { path: { groupId } },
  })
}
