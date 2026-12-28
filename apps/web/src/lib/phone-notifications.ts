// The 手機通知 page (ADR-243): what the user's phone sent (ADR-242), a line
// each, newest first, and what became of it: waiting to be recorded,
// recorded on a transaction, or deleted (the API's `dismissed`, ADR-244:
// out of sight, found again with `is:deleted` until the 90 days are up).
// Recording is done by saving a transaction that names it, never here; a
// line only is deleted, brought back, or taken off its transaction. What `:w` waits to change is kept
// beside the notifications (`Wants`), so new ones may arrive meanwhile.
// Their words are other people's: shown as text, never read. Pure, tested
// with node.

import { shortDate } from './invoices.ts'
import { formatAmount } from './money.ts'
import { queryWord } from './query.ts'
import { isoDate } from './register.ts'
import type { Schemas } from './api'
import type { PhoneFacts } from './query.ts'

export type PhoneNotification = Schemas['PhoneNotification']
export type NotificationStatus = PhoneNotification['status']
export type NotificationBatch = Schemas['PhoneNotificationBatch']

export type NotificationColumn =
  | 'received'
  | 'app'
  | 'title'
  | 'text'
  | 'record'

export const notificationColumns: Array<NotificationColumn> = [
  'received',
  'app',
  'title',
  'text',
  'record',
]

export const notificationLabels: Record<NotificationColumn, string> = {
  received: '收到',
  app: 'App',
  title: '標題',
  text: '內容',
  record: '記帳',
}

export const statusLabels: Record<NotificationStatus, string> = {
  waiting: '待記帳',
  recorded: '已記帳',
  dismissed: '已刪除',
}

export interface NotificationLine {
  id: string
  base: PhoneNotification
  /** As wanted; the saved one until changed. */
  status: NotificationStatus
}

/**
 * A change not saved yet: from what the notification was to what is wanted.
 * It holds only while it is still that: one Claude recorded meanwhile is
 * not taken off its transaction by a choice made before.
 */
export interface Want {
  from: NotificationStatus
  to: NotificationStatus
}
export type Wants = ReadonlyMap<string, Want>

export function notificationLines(
  items: Array<PhoneNotification>,
  wants: Wants = new Map(),
): Array<NotificationLine> {
  return items.map((n) => {
    const want = wants.get(n.id)
    return {
      id: n.id,
      base: n,
      status: want && want.from === n.status ? want.to : n.status,
    }
  })
}

export function isNotificationChanged(l: NotificationLine): boolean {
  return l.status !== l.base.status
}

/** What the lines still want otherwise than saved. */
export function wantsOf(lines: Array<NotificationLine>): Map<string, Want> {
  return new Map(
    lines
      .filter(isNotificationChanged)
      .map((l) => [l.id, { from: l.base.status, to: l.status }]),
  )
}

/** What each of the lines was: a step of the history, laid back by `stepped`. */
export type Step = ReadonlyMap<string, NotificationStatus>

export function stepOf(lines: Array<NotificationLine>): Step {
  return new Map(lines.map((l) => [l.id, l.status]))
}

/**
 * The lines with a step laid over what is saved now, so that in standard
 * mode undoing sends the opposite. One taken off its transaction and saved
 * stays off: only a transaction records it.
 */
export function stepped(
  lines: Array<NotificationLine>,
  step: Step,
): Array<NotificationLine> {
  return lines.map((l) => {
    const status = step.get(l.id)
    if (status === undefined || status === l.status) return l
    if (status === 'recorded' && l.base.status !== 'recorded') return l
    return { ...l, status }
  })
}

/**
 * `dd` (and `x`): those waiting are deleted; when none of them waits, the deleted
 * wait again. One recorded is left alone. The lines that changed, or why
 * none did.
 */
export function toggleDismissed(
  lines: Array<NotificationLine>,
): Array<NotificationLine> | string {
  const waiting = lines.filter((l) => l.status === 'waiting')
  if (waiting.length > 0) {
    // Taken off its transaction and dismissed is two changes to one.
    const next = waiting.filter((l) => l.base.status !== 'recorded')
    return next.length > 0
      ? next.map((l) => ({ ...l, status: 'dismissed' }))
      : '取消記帳要先儲存，才能刪除（:w 儲存）'
  }
  const dismissed = lines.filter((l) => l.status === 'dismissed')
  if (dismissed.length > 0)
    return dismissed.map((l) => ({ ...l, status: 'waiting' }))
  return lines.length > 0
    ? '已經記帳的不能刪除（:unlink 取消記帳）'
    : '還沒有收到通知'
}

/**
 * `:unlink`: the recorded wait again, their transactions staying; when none
 * of them is recorded, those taken off and not saved yet are put back. The
 * lines that changed, or why none did.
 */
export function unlinkNotifications(
  lines: Array<NotificationLine>,
): Array<NotificationLine> | string {
  const recorded = lines.filter((l) => l.status === 'recorded')
  if (recorded.length > 0)
    return recorded.map((l) => ({ ...l, status: 'waiting' }))
  const off = lines.filter((l) => l.base.status === 'recorded')
  if (off.length > 0) return off.map((l) => ({ ...l, status: 'recorded' }))
  return lines.length > 0 ? '還沒有記帳' : '還沒有收到通知'
}

/** At most this many go into one request (the API's limit). */
const BATCH = 1000

/** What `:w` sends, a request each. */
export function notificationBatches(
  lines: Array<NotificationLine>,
  most = BATCH,
): Array<NotificationBatch> {
  const changed = lines.filter(isNotificationChanged)
  const out: Array<NotificationBatch> = []
  for (let i = 0; i < changed.length; i += most) {
    const part = changed.slice(i, i + most)
    const ids = (status: NotificationStatus) =>
      part.filter((l) => l.status === status).map((l) => l.id)
    out.push({ dismiss: ids('dismissed'), restore: ids('waiting') })
  }
  return out
}

/** When it came, on the user's clock: 12/28 14:05. */
export function receivedText(iso: string): string {
  const d = new Date(iso)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${shortDate(isoDate(d))} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** On one line: a bank's text often has several. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** What it is called: its title, else its app, else the start of its text. */
export function notificationName(n: PhoneNotification): string {
  return n.title || n.app || oneLine(n.text)
}

/** The budgets by id, for their names and minor units. */
export type BudgetsById = ReadonlyMap<
  string,
  { name: string; minorUnits: number }
>

/** What it was recorded as, `全聯 -350`; null when the user cannot see it. */
export function recordedText(
  n: PhoneNotification,
  budgets: BudgetsById,
): string | null {
  const t = n.transaction
  const budget = n.budgetId ? budgets.get(n.budgetId) : undefined
  if (!t || !budget) return null
  return [t.payee, formatAmount(t.amount, budget.minorUnits)]
    .filter(Boolean)
    .join(' ')
}

/** The 記帳 column: what it was recorded as, else where it stands. */
export function recordText(l: NotificationLine, budgets: BudgetsById): string {
  return (
    (l.status === 'recorded' ? recordedText(l.base, budgets) : null) ??
    statusLabels[l.status]
  )
}

/** The same in full, for the pointer and the phone's sheet. */
export function recordHint(l: NotificationLine, budgets: BudgetsById): string {
  if (l.status !== 'recorded') {
    if (l.base.status === 'recorded') return '儲存後變回待記帳，交易留著'
    return statusLabels[l.status]
  }
  const { transaction, budgetId } = l.base
  const text = recordedText(l.base, budgets)
  const budget = budgetId ? budgets.get(budgetId) : undefined
  if (!transaction || !text || !budget)
    return '記在你已經不在的帳本，或那筆交易看不到了'
  return `記在「${budget.name}」${shortDate(transaction.date)} ${text}`
}

export function notificationCellText(
  l: NotificationLine,
  column: NotificationColumn,
  budgets: BudgetsById,
): string {
  switch (column) {
    case 'received':
      return receivedText(l.base.receivedAt)
    case 'app':
      return l.base.app
    case 'title':
      return l.base.title
    case 'text':
      return oneLine(l.base.text)
    case 'record':
      return recordText(l, budgets)
  }
}

/** What the filter reads: as saved, so a line changed stays until `:w`. */
export function phoneFacts(n: PhoneNotification): PhoneFacts {
  return {
    texts: [n.app, n.title, n.text, n.transaction?.payee ?? ''],
    date: isoDate(new Date(n.receivedAt)),
    status: n.status,
  }
}

/**
 * Where `gx` goes: the register of the account the transaction paid from,
 * filtered to its day and payee; null for one not recorded, or recorded
 * where the user is no longer.
 */
export function notificationLink(
  n: PhoneNotification,
): { budgetId: string; accountId: string; q: string } | null {
  const t = n.transaction
  if (!t || !n.budgetId) return null
  const q = [`date:${t.date}`]
  if (t.payee) q.push(queryWord('payee', t.payee))
  return { budgetId: n.budgetId, accountId: t.accountId, q: q.join(' ') }
}

/** The server's problem codes in the page's words. */
export const notificationProblemMessages: Record<string, string> = {
  not_found: '這則通知超過 90 天，已經清掉了',
  notification_recorded: '這則剛剛記帳了，不能刪除',
}
