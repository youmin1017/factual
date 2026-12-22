// Run with `pnpm test`; dependency-free like register.test.ts.
import assert from 'node:assert/strict'
import { reviewInput, reviewParts } from './phone-review.ts'
import { rowFromTransaction, splittingProblem } from './register.ts'
import type { Context, Transaction } from './register.ts'

const ctx: Context = {
  minorUnits: 0,
  accounts: new Map([
    ['bank', { id: 'bank', name: '台新', onBudget: true, closed: false }],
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

console.log('phone-review: ok')
