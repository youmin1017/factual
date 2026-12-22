import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { ledgerChanged, splittingChanged } from '#/lib/budget'
import { problemMessages, toInput } from '#/lib/register'
import { splitProblemMessages } from '#/lib/split'
import type { QueryClient } from '@tanstack/react-query'
import type { ShareScope } from '#/lib/quick-split'
import type { Context, Row, TransactionInput } from '#/lib/register'
import type { SharedExpenseInput } from '#/lib/split'

/**
 * What the phone's pages save through (ADR-156): the pages' own batch
 * endpoints, one change at a time. Each says what went wrong in the user's
 * words, or null once saved.
 */

export const OFFLINE = '無法連線至伺服器，請稍後再試'

/** The words for a problem code, the batch's own ones first. */
export function problemText(
  p: { code: string; message: string } | undefined,
  own: Record<string, string> = {},
): string {
  if (!p) return '無法儲存'
  if (own[p.code]) return own[p.code]
  const known = errorCodeMessage(p.code)
  return known === '發生未知錯誤' ? p.message : known
}

/** Changes and deletes transactions through the register's batch. */
export async function transactionBatch(
  budgetId: string,
  body: { upserts: Array<TransactionInput>; deletes: Array<string> },
): Promise<string | null> {
  const { data, error, response } = await api.POST(
    '/budgets/{budgetId}/transactions/batch',
    { params: { path: { budgetId } }, body },
  )
  if (response.status === 422 && error && 'errors' in error)
    return problemText(error.errors.at(0), problemMessages)
  return data ? null : apiErrorMessage(error)
}

/** Changes and deletes shared expenses through a friend's or group's batch. */
export async function expenseBatch(
  scope: ShareScope,
  body: { upserts: Array<SharedExpenseInput>; deletes: Array<string> },
): Promise<string | null> {
  const { data, error, response } =
    scope.kind === 'friend'
      ? await api.POST('/friends/{friendId}/expenses/batch', {
          params: { path: { friendId: scope.id } },
          body,
        })
      : await api.POST('/groups/{groupId}/expenses/batch', {
          params: { path: { groupId: scope.id } },
          body,
        })
  if (response.status === 422 && error && 'errors' in error)
    return problemText(error.errors.at(0), splitProblemMessages)
  return data ? null : apiErrorMessage(error)
}

/**
 * Deleted rows as the batch puts them back, with their ids, as the
 * register's undo does after a save.
 */
export function restoreInputs(
  rows: Array<Row>,
  ctx: Context,
): Array<TransactionInput> {
  return rows.map((r) => toInput({ ...r, deleted: false }, ctx))
}

/**
 * What a save changes is reloaded: the budget's ledger, and with a shared
 * expense the friends', groups' and their expenses' pages.
 */
export async function afterSave(
  queryClient: QueryClient,
  budgetId: string,
  shared: boolean,
): Promise<void> {
  await Promise.all([
    ledgerChanged(queryClient, budgetId),
    ...(shared ? [splittingChanged(queryClient)] : []),
  ])
}

const day = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** `今天`, `昨天`, `前天`, `明天`, else the date as every date reads, with its weekday. */
export function dayLabel(date: string, today: string): string {
  const named = dayName(date, today)
  return named ? `${named}　${plainDay(date, today)}` : plainDay(date, today)
}

/** The word for a day near today, or null. */
export function dayName(date: string, today: string): string | null {
  const diff = Math.round(
    (day(today).getTime() - day(date).getTime()) / 86_400_000,
  )
  if (diff === -1) return '明天'
  return ['今天', '昨天', '前天'][diff] ?? null
}

/** `12/22（二）`, with the year when it is another one and not close ahead. */
export function plainDay(date: string, today: string): string {
  const weekday = '日一二三四五六'[day(date).getDay()]
  const ahead = (day(date).getTime() - day(today).getTime()) / 86_400_000
  const soon = ahead > 0 && ahead < 120
  const shown =
    soon || date.slice(0, 4) === today.slice(0, 4)
      ? date.slice(5).replace('-', '/')
      : date.replaceAll('-', '/')
  return `${shown}（${weekday}）`
}
