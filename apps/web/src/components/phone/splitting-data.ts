import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { usePhoneFrame } from '#/components/phone/context'
import { OFFLINE } from '#/components/phone/saving'
import { api } from '#/lib/api'
import { apiErrorMessage } from '#/lib/apiError'
import {
  friendRequestsQuery,
  friendsQuery,
  groupInvitesQuery,
  groupsQuery,
  splittingChanged,
} from '#/lib/budget'
import {
  batchSize,
  partyProblemMessage,
  partyRows,
  partyStatus,
  toBatch,
  validateParty,
} from '#/lib/splitting'
import type { Budget } from '#/lib/budget'
import type { PartyRow } from '#/lib/splitting'

export type SaveResult =
  | { error: string }
  /** The tokens of the links made, by the id chosen for each. */
  | { error: null; links: ReadonlyMap<string, string> }

/** The friends and groups, and how the phone changes them. */
export interface Parties {
  me: string
  rows: Array<PartyRow>
  budgets: Array<Budget>
  ready: boolean
  /** What kept them from loading. */
  failed: unknown
  busy: boolean
  /** Saves the lines as they are given, through the 分帳 page's batch. */
  save: (next: Array<PartyRow>) => Promise<SaveResult>
  /** Saves one line changed; a text is why it cannot be. */
  change: (id: string, patch: Partial<PartyRow> | string) => Promise<SaveResult>
}

/**
 * The 分帳 page's own lines (`splitting.ts`) for the phone (ADR-234): the
 * same rows, rules and batch endpoint as its grid, each change saved at
 * once.
 */
export function useParties(): Parties {
  const { user, budgets } = usePhoneFrame()
  const queryClient = useQueryClient()
  const friends = useQuery(friendsQuery)
  const groups = useQuery(groupsQuery)
  const requests = useQuery(friendRequestsQuery)
  const invites = useQuery(groupInvitesQuery)
  const [busy, setBusy] = useState(false)
  const queries = [friends, groups, requests, invites]
  const rows = partyRows(
    groups.data ?? [],
    friends.data ?? [],
    user.id,
    requests.data ?? [],
    invites.data ?? [],
  )

  async function save(next: Array<PartyRow>): Promise<SaveResult> {
    for (const r of next) {
      if (r.deleted || partyStatus(r, user.id) === 'clean') continue
      const problem = validateParty(r, next)
      if (problem) return { error: problem.message }
    }
    const body = toBatch(next, user.id)
    if (batchSize(body) === 0) return { error: null, links: new Map() }
    setBusy(true)
    try {
      const { data, error, response } = await api.POST('/splitting/batch', {
        body,
      })
      if (response.status === 422 && error && 'errors' in error) {
        const p = error.errors.at(0)
        return {
          error: p
            ? (partyProblemMessage(p.code, p.message) ?? p.message)
            : '無法儲存',
        }
      }
      if (!data) return { error: apiErrorMessage(error) }
      await Promise.all([
        splittingChanged(queryClient),
        // Each has an account in a budget, whose months hold its shares.
        ...[
          friendRequestsQuery.queryKey,
          groupInvitesQuery.queryKey,
          ['get', '/budgets/{budgetId}/accounts'],
          ['get', '/budgets/{budgetId}/summary'],
          ['budget-month'],
          ['register'],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ])
      return {
        error: null,
        links: new Map(
          [...data.invites, ...data.shares].map((l) => [l.id, l.token]),
        ),
      }
    } catch {
      return { error: OFFLINE }
    } finally {
      setBusy(false)
    }
  }

  return {
    me: user.id,
    rows,
    budgets,
    ready: queries.every((q) => q.data !== undefined),
    failed: queries.find((q) => q.isError)?.error,
    busy,
    save,
    change: async (id, patch) =>
      typeof patch === 'string'
        ? { error: patch }
        : save(rows.map((r) => (r.id === id ? { ...r, ...patch } : r))),
  }
}
