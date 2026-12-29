/**
 * A credit card's register and its statements (ADR-088): which statement a
 * row is billed in, and what `:defer` moves. Pure, tested with plain node.
 */
import { foreignAccount, formatDate, newRow } from './register.ts'
import type { Schemas } from './api'
import type { Context, Row } from './register.ts'

export type CardStatements = Schemas['CardStatements']

/** The statement the row's entries on its account are billed in, if any. */
export function rowStatement(row: Row): string | null {
  return (
    row.base?.entries.find(
      (e) => e.accountId === row.accountId && e.statementId,
    )?.statementId ?? null
  )
}

/** Where a saved row of the card is billed, for the status line. */
export function billingText(row: Row, data: CardStatements): string | null {
  if (!row.base || row.planned || row.base.isOpening) return null
  const latest = data.statements.at(0)
  const id = rowStatement(row)
  if (id) {
    const st = data.statements.find((s) => s.id === id)
    if (!st) return null
    const closing = formatDate(st.periodEnd)
    return st.id === latest?.id
      ? `列在 ${closing} 結帳的帳單（:defer 移到下一期）`
      : `列在 ${closing} 結帳的帳單`
  }
  const next = data.open ? formatDate(data.open.periodEnd) : null
  const when = next ? `${next} 結帳時列入` : '下次結帳時列入'
  if (latest && row.date <= latest.periodEnd) {
    return `還沒列入帳單，${when}（:defer 放回 ${formatDate(latest.periodEnd)} 那期）`
  }
  return `本期消費，${when}`
}

/**
 * `:defer` on rows of the card: those billed in the latest statement leave
 * it (the next closing bills them); otherwise unbilled ones dated up to its
 * closing day go back in. A message when there is nothing to move.
 */
export function deferPlan(
  rows: Array<Row>,
  cardId: string,
  data: CardStatements,
): { billed: boolean; ids: Array<string> } | string {
  const latest = data.statements.at(0)
  if (!latest) return '這張卡還沒有結過帳，本期的消費結帳時才會列入'
  const mine = rows.filter(
    (r) => r.base && !r.planned && !r.base.isOpening && r.accountId === cardId,
  )
  if (mine.length === 0) return '這裡沒有已儲存的刷卡交易'
  const unique = (list: Array<Row>) => [...new Set(list.map((r) => r.id))]
  const inLatest = mine.filter((r) => rowStatement(r) === latest.id)
  if (inLatest.length > 0) return { billed: false, ids: unique(inLatest) }
  const back = mine.filter(
    (r) => !rowStatement(r) && (r.base?.date ?? r.date) <= latest.periodEnd,
  )
  if (back.length > 0) return { billed: true, ids: unique(back) }
  return '只能調整最近一期帳單：把那期的交易移到下一期，或把還沒列入、日期在結帳日以前的放回去'
}

// ---------- paying a card (ADR-170)

/**
 * Whether a row is a card payment, 繳卡費: a transfer into a credit card,
 * seen from the account it is paid from or from the card (money coming in
 * from an account that is not a card); a new one with no amount yet too.
 * So is one payment for several cards (ADR-249), a split whose lines are
 * all transfers into cards, on either side.
 */
export function isCardPayment(row: Row, ctx: Context): boolean {
  const card = (id: string | null) =>
    Boolean(id && ctx.accounts.get(id)?.creditCard)
  const mine = card(row.accountId)
  if (row.splits) {
    return (
      !mine &&
      row.amount <= 0 &&
      row.splits.length > 0 &&
      row.splits.every((l) => card(l.transferTo))
    )
  }
  if (row.locked === 'foreign') return paidFrom(row, ctx) !== null
  if (!row.transferTo) return false
  if (card(row.transferTo) && !mine) return row.amount <= 0
  if (mine && !card(row.transferTo)) return row.amount >= 0
  return false
}

/**
 * On a card's register, the account a payment for several cards came from
 * (its row is split there, ADR-249); null when the row is no such payment.
 */
export function paidFrom(row: Row, ctx: Context): string | null {
  if (row.locked !== 'foreign' || row.amount <= 0) return null
  if (!ctx.accounts.get(row.accountId)?.creditCard) return null
  const from = foreignAccount(row)
  if (!from || from === row.accountId) return null
  const account = ctx.accounts.get(from)
  if (!account || account.creditCard) return null
  const mine = row.base?.entries.filter((e) => e.accountId === row.accountId)
  return mine?.every((e) => e.categoryId === null) ? from : null
}

/**
 * The names of the cards an occurrence pays, when it is one autopay payment
 * for the cards of a limit group (ADR-251); none for any other occurrence.
 */
export function cardsPaidBy(
  o: Pick<Schemas['Occurrence'], 'accountId' | 'entries'>,
  ctx: Context,
): Array<string> {
  const others = (o.entries ?? [])
    .filter((e) => e.accountId !== o.accountId)
    .map((e) => ctx.accounts.get(e.accountId))
  return others.every((a) => a?.creditCard) ? others.map((a) => a!.name) : []
}

/** The names of the cards a split pays, 台新、玉山; null for another split. */
export function cardsPaid(row: Row, ctx: Context): string | null {
  if (!row.splits || !isCardPayment(row, ctx)) return null
  return row.splits
    .map((l) => ctx.accounts.get(l.transferTo ?? '')?.name ?? '')
    .join('、')
}

/** What a card's latest bill still asks, and the day it closed; 0 when paid. */
export function paymentDue(data: CardStatements): {
  amount: number
  closing: string | null
} {
  const latest = data.statements.at(0)
  if (!latest || latest.state === 'paid') return { amount: 0, closing: null }
  return { amount: Math.max(0, latest.remaining), closing: latest.periodEnd }
}

/**
 * A new card payment as a row of the register of `accountId`, the card or
 * the account it is paid from (`from`, null when not chosen yet): a
 * transfer of `amount` into the card, dated `date`, like any new row until
 * :w (ADR-170).
 */
export function paymentRow(
  id: string,
  date: string,
  accountId: string,
  card: string,
  from: string | null,
  amount: number,
): Row {
  const onCard = accountId === card
  return {
    ...newRow(id, date, accountId),
    transferTo: onCard ? from : card,
    amount: onCard ? amount : -amount,
  }
}
