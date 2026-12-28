// Run with: node --experimental-strip-types src/lib/card.test.ts
import assert from 'node:assert/strict'
import {
  billingText,
  deferPlan,
  isCardPayment,
  paymentDue,
  paymentRow,
  rowStatement,
} from './card.ts'
import { rowFromTransaction } from './register.ts'
import type { CardStatements } from './card.ts'
import type { Context, Transaction } from './register.ts'

const card = 'card'
const tx = (
  id: string,
  date: string,
  statementId: string | null,
): Transaction => ({
  id,
  date,
  payeeId: null,
  payeeName: '店家',
  note: '',
  needsReview: false,
  isOpening: false,
  invoiceNumbers: [],
  entries: [
    {
      id: `${id}-e`,
      accountId: card,
      categoryId: 'food',
      amount: -100,
      memo: '',
      cleared: 'uncleared',
      statementId,
    },
  ],
})
const statement = (id: string, end: string) => ({
  id,
  periodStart: '',
  periodEnd: end,
  dueDate: '',
  previousDue: 0,
  charges: 0,
  payments: 0,
  amountDue: 0,
  computedDue: 0,
  adjusted: false,
  paid: 0,
  remaining: 0,
  state: 'due' as const,
})
const data: CardStatements = {
  card: {
    statementDay: 5,
    dueDay: 25,
    dueAfterStatement: false,
    creditLimit: null,
    autopayAccountId: null,
    lastFour: null,
    limitGroupId: null,
    limitGroupName: null,
    groupLimit: null,
  },
  open: {
    id: 'open',
    periodStart: '2026-12-06',
    periodEnd: '2027-01-05',
    dueDate: '2027-01-25',
    charges: 0,
    payments: 0,
  },
  statements: [statement('dec', '2026-12-05'), statement('nov', '2026-11-05')],
}

const inDec = rowFromTransaction(tx('a', '2026-12-04', 'dec'), card)
const inNov = rowFromTransaction(tx('b', '2026-11-01', 'nov'), card)
const late = rowFromTransaction(tx('c', '2026-12-03', null), card)
const fresh = rowFromTransaction(tx('d', '2026-12-08', null), card)

assert.equal(rowStatement(inDec), 'dec')
assert.equal(rowStatement(late), null)
assert.equal(
  billingText(inDec, data),
  '列在 12/05 結帳的帳單（:defer 移到下一期）',
)
assert.equal(billingText(inNov, data), '列在 11/05 結帳的帳單')
assert.equal(
  billingText(late, data),
  '還沒列入帳單，01/05 結帳時列入（:defer 放回 12/05 那期）',
)
assert.equal(billingText(fresh, data), '本期消費，01/05 結帳時列入')
assert.equal(billingText({ ...fresh, base: null }, data), null)

// :defer: out of the latest statement first; else back into it.
assert.deepEqual(deferPlan([inDec, late], card, data), {
  billed: false,
  ids: ['a'],
})
assert.deepEqual(deferPlan([late, fresh], card, data), {
  billed: true,
  ids: ['c'],
})
assert.equal(typeof deferPlan([inNov, fresh], card, data), 'string')
assert.equal(
  typeof deferPlan([inDec], card, { ...data, statements: [] }),
  'string',
)

// Paying a card (ADR-170): what the latest bill still asks, a new transfer
// from either side, and every transfer into a card reads 繳卡費.
assert.deepEqual(paymentDue(data), { amount: 0, closing: '2026-12-05' })
assert.deepEqual(
  paymentDue({
    ...data,
    statements: [{ ...statement('dec', '2026-12-05'), remaining: 3000 }],
  }),
  { amount: 3000, closing: '2026-12-05' },
)
assert.deepEqual(
  paymentDue({
    ...data,
    statements: [{ ...statement('dec', '2026-12-05'), state: 'paid' }],
  }),
  { amount: 0, closing: null },
)
assert.deepEqual(paymentDue({ ...data, statements: [] }), {
  amount: 0,
  closing: null,
})
const fromCard = paymentRow('p', '2026-12-07', card, card, 'bank', 3000)
assert.equal(fromCard.accountId, card)
assert.equal(fromCard.transferTo, 'bank')
assert.equal(fromCard.amount, 3000)
const fromBank = paymentRow('q', '2026-12-07', 'bank', card, null, 3000)
assert.equal(fromBank.accountId, 'bank')
assert.equal(fromBank.transferTo, card)
assert.equal(fromBank.amount, -3000)
assert.equal(
  paymentRow('r', '2026-12-07', card, card, null, 0).transferTo,
  null,
)
const ctx: Context = {
  accounts: new Map([
    [
      card,
      {
        id: card,
        name: '台新',
        onBudget: true,
        closed: false,
        creditCard: true,
      },
    ],
    ['bank', { id: 'bank', name: '郵局', onBudget: true, closed: false }],
    ['cash', { id: 'cash', name: '現金', onBudget: true, closed: false }],
  ]),
  categories: new Map(),
  minorUnits: 0,
}
assert.ok(isCardPayment(fromCard, ctx))
assert.ok(isCardPayment(fromBank, ctx))
assert.ok(
  !isCardPayment({ ...fromBank, transferTo: 'cash' }, ctx),
  'between bank and cash',
)
assert.ok(
  !isCardPayment({ ...fromCard, amount: -100 }, ctx),
  'money out of the card (a refund to the bank) is not a payment',
)

console.log('card: ok')
