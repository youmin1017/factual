/**
 * A transaction others recorded, looked over on the phone (ADR-221,
 * ADR-234): splitting generated it, so its date and amounts stay, and the
 * user may say what it was spent on and which account paid (ADR-038). The
 * register's own rule for it is `splittingProblem`. Pure, tested with node.
 */
import type { Context, Transaction, TransactionInput } from './register.ts'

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
