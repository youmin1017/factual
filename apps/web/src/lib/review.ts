/**
 * Transactions that wait for the user to look them over (待確認, ADR-221,
 * ADR-239): what a schedule posted with an estimated amount, and what others
 * recorded that splitting wrote for them. Of the second kind the date and
 * amounts stay, and the user may say what it was spent on and which account
 * paid (ADR-038); one they paid waits until that account is named. The
 * register's own rule for them is `splittingProblem`, the server's
 * `KeepPaymentWaiting`. Pure, tested with node.
 */
import type { Context, Row, Transaction, TransactionInput } from './register.ts'

/** What can be changed of it, by the entry it is kept in. */
export interface ReviewParts {
  /** The entries with a category, one for most. */
  categories: Array<{ id: string; categoryId: string; amount: number }>
  /** The payment that waits for its account to be named; null for none. */
  payment: { id: string; amount: number } | null
}

export function reviewParts(tx: Transaction, ctx: Context): ReviewParts {
  const waiting = tx.entries.find(
    (e) =>
      e.categoryId === null &&
      ctx.accounts.get(e.accountId)?.splitting === 'suspense',
  )
  return {
    categories: tx.entries.flatMap((e) =>
      e.categoryId === null
        ? []
        : [{ id: e.id, categoryId: e.categoryId, amount: e.amount }],
    ),
    payment: waiting ? { id: waiting.id, amount: waiting.amount } : null,
  }
}

/** The transaction with other categories and the account that paid. */
export function reviewInput(
  tx: Transaction,
  changes: {
    /** Category by entry id. */
    categories: Record<string, string | undefined>
    /** The account that paid what waited. */
    accountId: string | null
  },
  ctx: Context,
): TransactionInput {
  const { payment } = reviewParts(tx, ctx)
  return {
    id: tx.id,
    date: tx.date,
    payee: tx.payeeName ?? '',
    note: tx.note,
    entries: tx.entries.map((e) => ({
      accountId:
        e.id === payment?.id && changes.accountId
          ? changes.accountId
          : e.accountId,
      categoryId: changes.categories[e.id] ?? e.categoryId,
      amount: e.amount,
      memo: e.memo,
      cleared: e.cleared,
    })),
    ...(tx.dayOrder == null ? {} : { dayOrder: tx.dayOrder }),
  }
}

/**
 * What the user paid in a row's transaction that others recorded, and the
 * account they say it was from; null when nothing of it waited.
 */
export interface Payment {
  /** What was paid, as the account's change: negative, unless they were paid. */
  amount: number
  /** The account named so far, unsaved; null while it is not known. */
  accountId: string | null
}

export function paymentOf(row: Row, ctx: Context): Payment | null {
  if (!row.base?.sharedExpenseId || row.deleted) return null
  const { payment } = reviewParts(row.base, ctx)
  if (!payment) return null
  const from = onPaymentSide(row, ctx)
    ? row.accountId
    : row.splits
      ? row.splits.find((l) => paysIt(l, payment.amount, row.base, ctx))
          ?.transferTo
      : row.transferTo
  const named = from && ctx.accounts.get(from)?.splitting !== 'suspense'
  return { amount: payment.amount, accountId: named ? from : null }
}

/**
 * Whether the row is the payment itself, on the suspense account or on the
 * account named instead, not the friend's or group's side of it.
 */
export function onPaymentSide(row: Row, ctx: Context): boolean {
  return (
    ctx.accounts.get(row.accountId)?.splitting === 'suspense' ||
    !row.base?.entries.some((e) => e.accountId === row.accountId)
  )
}

/** Whether a split's line is the transfer the payment is the other side of. */
function paysIt(
  line: { transferTo: string | null; amount: number },
  amount: number,
  base: Transaction | null,
  ctx: Context,
): boolean {
  const { transferTo } = line
  return (
    transferTo !== null &&
    line.amount === -amount &&
    (ctx.accounts.get(transferTo)?.splitting === 'suspense' ||
      !base?.entries.some((e) => e.accountId === transferTo))
  )
}

/** The change to a row that says which account its payment was from. */
export function payFrom(
  row: Row,
  accountId: string,
  ctx: Context,
): Partial<Row> {
  const payment = paymentOf(row, ctx)
  if (!payment) return {}
  if (onPaymentSide(row, ctx)) return { accountId }
  if (!row.splits) return { transferTo: accountId }
  const at = row.splits.findIndex((l) =>
    paysIt(l, payment.amount, row.base, ctx),
  )
  return {
    splits: row.splits.map((l, i) =>
      i === at ? { ...l, transferTo: accountId } : l,
    ),
  }
}

/** The accounts a payment can have been from: the budget's own, still open. */
export function payingAccounts(ctx: Context) {
  return [...ctx.accounts.values()].filter(
    (a) => a.onBudget && !a.closed && !a.splitting,
  )
}

/** What a row waits for, or null when it waits for nothing. */
export type Waiting =
  /** The account that paid is not named. */
  | 'account'
  /** Someone else recorded it. */
  | 'shared'
  /** A schedule posted it with an estimated amount. */
  | 'estimate'

export function waitingFor(row: Row, ctx: Context): Waiting | null {
  if (!row.base || row.planned || row.deleted) return null
  const payment = paymentOf(row, ctx)
  if (payment && payment.accountId === null) return 'account'
  if (!row.base.needsReview) return null
  return row.base.sharedExpenseId ? 'shared' : 'estimate'
}

/**
 * What the line under the register says of a row that waits (ADR-239), as
 * `Hints` draws it: why it waits and what confirms it.
 */
export function waitingHint(
  row: Row,
  ctx: Context,
  how: { changed: boolean; standard: boolean },
  money: (amount: number) => string,
): string | null {
  const waits = waitingFor(row, ctx)
  if (!waits) return null
  const payment = paymentOf(row, ctx)
  const paid = payment
    ? `${payment.amount < 0 ? '你付了' : '你收到'} ${money(Math.abs(payment.amount))}`
    : ''
  if (waits === 'account')
    return how.standard
      ? `別人記的分帳，${paid}：按這一列的「選付款帳戶」，選好就確認`
      : `別人記的分帳，${paid} · A 選是哪個帳戶 · :w 儲存並確認`
  if (how.changed) {
    if (how.standard) return null
    const from = payment?.accountId && ctx.accounts.get(payment.accountId)?.name
    return `${from ? `${paid}（${from}）` : '改過的待確認交易'} · :w 儲存並確認`
  }
  const why =
    waits === 'estimate' ? '排程用估計金額記的' : '別人記的分帳，已經算進預算'
  if (how.standard)
    return `${why}：沒問題就按這一列的「確認」，改了${waits === 'estimate' ? '金額' : '類別或備註'}也會一起確認`
  return `${why} · A 確認 · i ${waits === 'estimate' ? '改金額' : '改類別或備註'} · :w 儲存時一起確認`
}
