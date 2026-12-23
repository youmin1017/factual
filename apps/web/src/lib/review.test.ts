// Run with `pnpm test`; dependency-free like register.test.ts.
import assert from 'node:assert/strict'
import {
  rowFromTransaction,
  rowStatus,
  splittingProblem,
  syncRows,
  toInput,
} from './register.ts'
import {
  onPaymentSide,
  payFrom,
  payingAccounts,
  paymentOf,
  reviewInput,
  reviewParts,
  waitingFor,
} from './review.ts'
import type { Context, Transaction } from './register.ts'

const ctx: Context = {
  minorUnits: 0,
  accounts: new Map([
    ['bank', { id: 'bank', name: '台新', onBudget: true, closed: false }],
    ['cash', { id: 'cash', name: '錢包', onBudget: true, closed: false }],
    ['fund', { id: 'fund', name: '證券', onBudget: false, closed: false }],
    [
      'wait',
      {
        id: 'wait',
        name: '待確認付款',
        onBudget: true,
        closed: true,
        splitting: 'suspense',
      },
    ],
    [
      'kai',
      {
        id: 'kai',
        name: '小凱',
        onBudget: true,
        closed: true,
        splitting: 'friend',
      },
    ],
  ]),
  categories: new Map(),
}
const entry = (
  id: string,
  accountId: string,
  categoryId: string | null,
  amount: number,
) => ({
  id,
  accountId,
  categoryId,
  amount,
  memo: '',
  cleared: 'uncleared' as const,
})
// Kai recorded a dinner the user paid 300 for, 100 of it their own share.
const tx: Transaction = {
  id: 't',
  date: '2026-12-01',
  payeeId: null,
  payeeName: '鼎泰豐',
  note: '晚餐',
  needsReview: true,
  isOpening: false,
  anchorBalance: null,
  dayOrder: 2,
  sharedExpenseId: 'x',
  invoiceNumbers: [],
  entries: [
    entry('a', 'wait', 'inbox', -100),
    entry('b', 'wait', null, -200),
    entry('c', 'kai', null, 200),
  ],
}

assert.deepEqual(reviewParts(tx, ctx), {
  categories: [{ id: 'a', categoryId: 'inbox', amount: -100 }],
  payment: { id: 'b', amount: -200 },
})

const input = reviewInput(
  { ...tx, entries: [entry('p', 'wait', null, -200), tx.entries[2]] },
  { categories: {}, accountId: 'bank' },
  ctx,
)
assert.deepEqual(
  input.entries.map((e) => [e.accountId, e.categoryId, e.amount]),
  [
    ['bank', null, -200],
    ['kai', null, 200],
  ],
  'only the account that paid changes',
)
assert.equal(input.dayOrder, 2)
assert.deepEqual(
  reviewInput(
    tx,
    { categories: { a: 'food' }, accountId: null },
    ctx,
  ).entries.map((e) => e.categoryId),
  ['food', null, null],
)
// What it sends is what the register's rule allows.
{
  const row = rowFromTransaction(tx, 'wait')
  assert.equal(splittingProblem(row, ctx), null)
}

// As the server writes it: Mei recorded a taxi the user paid 360 for, half
// of it theirs, so the transaction is Mei's (kai here) with the payment on
// the suspense account.
const taxi: Transaction = {
  ...tx,
  id: 'taxi',
  entries: [
    entry('s', 'kai', 'food', -180),
    entry('q', 'kai', null, 360),
    entry('r', 'wait', null, -360),
  ],
}
const paidFrom = (row: Parameters<typeof toInput>[0]) =>
  toInput(row, ctx)
    .entries.map((e) => `${e.accountId} ${e.categoryId ?? '-'} ${e.amount}`)
    .sort()
const named = ['bank - -360', 'kai - 360', 'kai food -180']
{
  const rows = ['wait', 'kai'].map((a) => rowFromTransaction(taxi, a))
  const all = new Set(['bank', 'wait', 'kai'])
  assert.deepEqual(
    rows.map((r) => [onPaymentSide(r, ctx), waitingFor(r, ctx)]),
    [
      [true, 'account'],
      [false, 'account'],
    ],
  )
  for (const [i, row] of rows.entries()) {
    assert.deepEqual(paymentOf(row, ctx), { amount: -360, accountId: null })
    // Named on either of its rows, the other follows and both save the same.
    const changed = { ...row, ...payFrom(row, 'bank', ctx) }
    assert.equal(splittingProblem(changed, ctx), null)
    const after = syncRows(rows.with(i, changed), i, ctx, all)
    assert.deepEqual(after.map((r) => r.accountId).sort(), ['bank', 'kai'])
    for (const r of after) {
      assert.deepEqual(paidFrom(r), named)
      assert.equal(rowStatus(r, ctx), 'changed')
      assert.deepEqual(paymentOf(r, ctx), { amount: -360, accountId: 'bank' })
      assert.equal(waitingFor(r, ctx), 'shared', 'saving confirms it')
      // Another account still, before it is saved.
      const again = { ...r, ...payFrom(r, 'cash', ctx) }
      assert.equal(paymentOf(again, ctx)?.accountId, 'cash')
    }
  }
}
// A settlement the user paid: two rows of a transfer, no split.
{
  const back: Transaction = {
    ...tx,
    entries: [entry('q', 'kai', null, 500), entry('r', 'wait', null, -500)],
  }
  for (const a of ['wait', 'kai']) {
    const row = rowFromTransaction(back, a)
    assert.equal(waitingFor(row, ctx), 'account')
    const changed = { ...row, ...payFrom(row, 'bank', ctx) }
    assert.equal(splittingProblem(changed, ctx), null)
    assert.deepEqual(paidFrom(changed), ['bank - -500', 'kai - 500'])
  }
}
// The others: shared without a payment, estimated, and what waits for nothing.
{
  const share = { ...taxi, entries: taxi.entries.slice(0, 1) }
  const row = rowFromTransaction(share, 'kai')
  assert.equal(paymentOf(row, ctx), null)
  assert.deepEqual(payFrom(row, 'bank', ctx), {})
  assert.equal(waitingFor(row, ctx), 'shared')
  assert.equal(
    waitingFor(
      rowFromTransaction({ ...share, needsReview: false }, 'kai'),
      ctx,
    ),
    null,
  )
  // Confirmed before its account was asked for: it still is.
  assert.equal(
    waitingFor(rowFromTransaction({ ...taxi, needsReview: false }, 'kai'), ctx),
    'account',
  )
  const bill: Transaction = {
    ...share,
    sharedExpenseId: null,
    entries: [entry('b', 'bank', 'food', -500)],
  }
  assert.equal(waitingFor(rowFromTransaction(bill, 'bank'), ctx), 'estimate')
}
assert.deepEqual(
  payingAccounts(ctx).map((a) => a.id),
  ['bank', 'cash'],
  'not 預算外, closed or splitting accounts',
)

console.log('review: ok')
