import { api } from './api'
import type { Account } from './budget'

/** The registers of several accounts (ADR-071): /accounts/all and the two halves. */
export const registerGroups = {
  all: { title: '所有帳戶', scope: 'all', has: () => true },
  'on-budget': {
    title: '預算內帳戶',
    scope: 'onBudget',
    has: (a: Account) => a.onBudget,
  },
  'off-budget': {
    title: '預算外帳戶',
    scope: 'offBudget',
    has: (a: Account) => !a.onBudget,
  },
} as const

export type RegisterGroup = keyof typeof registerGroups

export function isRegisterGroup(id: string): id is RegisterGroup {
  return Object.hasOwn(registerGroups, id)
}

/** The transactions of one account's register, or of a group's. */
export function registerQuery(budgetId: string, viewKey: string) {
  return {
    queryKey: ['register', budgetId, viewKey],
    queryFn: async () => {
      if (isRegisterGroup(viewKey)) {
        const { data, error } = await api.GET('/budgets/{budgetId}/register', {
          params: {
            path: { budgetId },
            query: { scope: registerGroups[viewKey].scope },
          },
        })
        if (error) throw error
        return data
      }
      const { data, error } = await api.GET(
        '/budgets/{budgetId}/accounts/{accountId}/register',
        { params: { path: { budgetId, accountId: viewKey } } },
      )
      if (error) throw error
      return data
    },
    // The editor owns the rows once loaded; it reloads them after :w.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  }
}
