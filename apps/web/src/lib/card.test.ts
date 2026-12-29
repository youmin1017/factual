// Run with: node --experimental-strip-types src/lib/card.test.ts
import assert from 'node:assert/strict'
import {
  billingText,
  cardsPaid,
  cardsPaidBy,
  deferPlan,
  isCardPayment,
  paidFrom,
  paymentDue,
  paymentRow,
  rowStatement,
} from './card.ts'
import { plannedRows, rowFromTransaction } from './register.ts'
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

// One payment for several cards (ADR-249): a split on the account it left,
// a row edited there on each card.
const two: Context = {
  ...ctx,
  accounts: new Map([
    ...ctx.accounts,
    [
      'jcb',
      {
        id: 'jcb',
        name: '永豐',
        onBudget: true,
        closed: false,
        creditCard: true,
      },
    ],
  ]),
}
const part = (id: string, accountId: string, amount: number) => ({
  id,
  accountId,
  categoryId: null,
  amount,
  memo: '',
  cleared: 'uncleared' as const,
})
const both = {
  ...tx('both', '2026-12-10', null),
  entries: [
    part('1', 'bank', -5000),
    part('2', card, 5000),
    part('3', 'bank', -3000),
    part('4', 'jcb', 3000),
  ],
}
const onBank = rowFromTransaction(both, 'bank')
assert.ok(isCardPayment(onBank, two))
assert.equal(cardsPaid(onBank, two), '台新、永豐')
assert.equal(paidFrom(onBank, two), null)
const onCard = rowFromTransaction(both, 'jcb')
assert.ok(isCardPayment(onCard, two))
assert.equal(paidFrom(onCard, two), 'bank')
assert.equal(cardsPaid(onCard, two), null)
const partly = {
  ...onBank,
  splits: onBank.splits!.map((l, i) => (i ? { ...l, transferTo: null } : l)),
}
assert.ok(!isCardPayment(partly, two), 'a part of it was spent')
assert.equal(cardsPaid(partly, two), null)
const refund = rowFromTransaction(
  { ...both, entries: both.entries.map((e) => ({ ...e, amount: -e.amount })) },
  'jcb',
)
assert.ok(!isCardPayment(refund, two), 'money back from the cards')

// The bank's one autopay payment for them (ADR-251), still to come: its 預定
// row reads the same on the account and on each card.
const occurrence = {
  scheduleId: 's',
  occurrence: '2026-12-25',
  date: '2026-12-25',
  payee: '',
  note: '自動扣繳',
  accountId: 'bank',
  transferAccountId: card,
  categoryId: null,
  amount: -8000,
  estimate: false,
  entries: both.entries.map(({ accountId, amount }) => ({
    accountId,
    categoryId: null,
    amount,
    memo: '',
  })),
}
assert.deepEqual(cardsPaidBy(occurrence, two), ['台新', '永豐'])
assert.deepEqual(cardsPaidBy({ accountId: 'bank' }, two), [])
assert.deepEqual(
  cardsPaidBy(
    {
      accountId: 'bank',
      entries: [{ ...occurrence.entries[0], accountId: 'cash' }],
    },
    two,
  ),
  [],
)
const coming = ['bank', card, 'jcb'].flatMap((id) =>
  plannedRows([occurrence], [id]),
)
assert.deepEqual(
  coming.map((r) => [r.accountId, r.amount, isCardPayment(r, two)]),
  [
    ['bank', -8000, true],
    [card, 5000, true],
    ['jcb', 3000, true],
  ],
)
assert.equal(cardsPaid(coming[0], two), '台新、永豐')
assert.equal(paidFrom(coming[2], two), 'bank')

console.log('card: ok')
