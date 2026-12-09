// Run with: node --experimental-strip-types src/lib/split.test.ts
import assert from 'node:assert/strict'
import { choiceText } from './split-lines.ts'
import {
  changedByText,
  describeLine,
  divide,
  effectOf,
  friendPeople,
  isBlankNewSplit,
  lineLocked,
  memberBalances,
  needs,
  newSplitRow,
  parseTotal,
  rowFromExpense,
  runningBalances,
  settleUp,
  sharesOf,
  splitCellText,
  splitPatch,
  splitStatus,
  toSplitInput,
  validateSplit,
} from './split.ts'
import type { Context } from './register.ts'
import type { People, SharedExpense, SplitRow } from './split.ts'

const people: People = {
  me: 'me',
  members: [
    { id: 'me', name: '我' },
    { id: 'ming', name: '小明' },
  ],
  friend: 'ming',
}
const ctx: Context = {
  accounts: new Map([
    ['bank', { id: 'bank', name: '台新', onBudget: true, closed: false }],
    ['loan', { id: 'loan', name: '車貸', onBudget: false, closed: false }],
  ]),
  categories: new Map([
    [
      'food',
      {
        id: 'food',
        path: '飲食',
        name: '飲食',
        kind: 'expense',
        archived: false,
        isSystem: false,
      },
    ],
  ]),
  minorUnits: 0,
}
const today = new Date(2026, 10, 20)

function row(extra: Partial<SplitRow>, who: People = people): SplitRow {
  return {
    ...newSplitRow('x', '2026-11-05', 'bank', 'food', who),
    description: '晚餐',
    total: 2400,
    ...extra,
  }
}
const list = (m: Map<string, number> | null) => (m ? [...m.values()] : null)

// A new line with nothing typed is left out by :w (ADR-166).
{
  const blank = newSplitRow('n', '2026-11-05', 'bank', 'food', people)
  assert.ok(isBlankNewSplit(blank))
  assert.ok(isBlankNewSplit({ ...blank, date: '2026-11-01' }), 'a date alone')
  assert.ok(!isBlankNewSplit({ ...blank, payee: '鼎泰豐' }))
  assert.ok(!isBlankNewSplit({ ...blank, total: 300 }))
  assert.ok(!isBlankNewSplit({ ...blank, note: '備註' }))
  assert.ok(!isBlankNewSplit({ ...blank, method: 'exact' }))
  assert.ok(!isBlankNewSplit({ ...blank, settlement: true }))
}

// divide matches the server's (split_test.go).
assert.deepEqual(divide(1001, [1, 1]), [501, 500])
assert.deepEqual(divide(100, [1, 1, 1]), [34, 33, 33])
assert.deepEqual(divide(10, [1, 2]), [3, 7])
assert.deepEqual(divide(999, [400000, 600000]), [400, 599])
assert.deepEqual(divide(7, [0, 3]), [0, 7])
assert.deepEqual(
  divide(9_000_000_000_000, [999_900_000_000, 1]),
  [8_999_999_999_991, 9],
)

// ---------- with a friend (M12)

// Shares and what the friend owes.
assert.deepEqual(list(sharesOf(row({}), people)), [1200, 1200])
assert.equal(effectOf(row({}), people), 1200)
assert.deepEqual(
  list(
    sharesOf(
      row({ method: 'shares', weights: { me: 2, ming: 1 }, total: 1000 }),
      people,
    ),
  ),
  [667, 333],
)
assert.equal(
  effectOf(
    row({
      method: 'shares',
      weights: { me: 2, ming: 1 },
      total: 1000,
      payer: 'ming',
    }),
    people,
  ),
  -667,
)
// With a friend a percentage is the caller's; the friend has the rest.
assert.deepEqual(
  list(sharesOf(row({ method: 'percent', weights: { me: 40 } }), people)),
  [960, 1440],
)
assert.equal(
  sharesOf(row({ method: 'percent', weights: { me: 140 } }), people),
  null,
)
assert.deepEqual(
  list(sharesOf(row({ method: 'exact', amounts: { me: 400 } }), people)),
  [400, 2000],
)
assert.equal(
  sharesOf(row({ method: 'exact', amounts: { me: 3000 } }), people),
  null,
)
// A settlement: Ming pays me 500 back.
const back = row({ settlement: true, payer: 'ming', total: 500 })
assert.equal(effectOf(back, people), -500)
assert.deepEqual(needs(back, people), { account: true, category: false })
assert.deepEqual(needs(row({ payer: 'ming' }), people), {
  account: false,
  category: true,
})
assert.deepEqual(
  runningBalances(
    [
      row({
        id: 'b',
        date: '2026-11-10',
        settlement: true,
        payer: 'ming',
        total: 1200,
      }),
      row({ id: 'a', date: '2026-11-05' }),
    ],
    people,
  ),
  [0, 1200],
)

// What the 誰付・怎麼分 cell says (split-lines.ts has the rest).
assert.equal(
  choiceText(row({ payer: null, paid: { me: 1000 } }), people),
  '多人付・平分',
)
assert.equal(
  choiceText(row({ method: 'exact', amounts: { me: 300 } }), people),
  '指定金額',
)
assert.equal(choiceText(back, people), '小明還我')
assert.equal(splitCellText(row({}), 'amount', ctx), '2400')
assert.deepEqual(parseTotal('2,400', 0), { total: 2400 })
assert.equal(typeof parseTotal('JPY 3000', 0), 'string')
assert.deepEqual(splitPatch('account', '台新', ctx, today), {
  accountId: 'bank',
})
assert.equal(typeof splitPatch('account', '車貸', ctx, today), 'string')
assert.deepEqual(splitPatch('date', '11/7', ctx, today), { date: '2026-11-07' })

// What is sent: the caller first in the shares, account and category only
// when they are needed; a settlement names its receiver.
assert.deepEqual(toSplitInput(row({ payer: 'ming' }), people), {
  id: 'x',
  kind: 'expense',
  date: '2026-11-05',
  description: '晚餐',
  note: '',
  total: 2400,
  splitMethod: 'equal',
  payers: [{ userId: 'ming', amount: 2400 }],
  shares: [{ userId: 'me' }, { userId: 'ming' }],
  categoryId: 'food',
})
assert.deepEqual(
  toSplitInput(
    row({
      payer: null,
      paid: { me: 1000 },
      method: 'shares',
      weights: { me: 2, ming: 1 },
    }),
    people,
  ).payers,
  [
    { userId: 'me', amount: 1000 },
    { userId: 'ming', amount: 1400 },
  ],
)
assert.deepEqual(
  toSplitInput(row({ method: 'percent', weights: { me: 40 } }), people).shares,
  [
    { userId: 'me', weight: 40 },
    { userId: 'ming', weight: 60 },
  ],
)
assert.deepEqual(toSplitInput(back, people), {
  id: 'x',
  kind: 'settlement',
  date: '2026-11-05',
  description: '晚餐',
  note: '',
  total: 500,
  splitMethod: 'exact',
  payers: [{ userId: 'ming', amount: 500 }],
  shares: [{ userId: 'me' }],
  accountId: 'bank',
})

// Validation, field by field.
const check = (r: SplitRow, who = people) => validateSplit(r, ctx, who)
assert.equal(check(row({})), null)
// A payee, what it was, or both (ADR-162); a settlement says what it was.
assert.equal(check(row({ description: ' ' }))?.field, 'payee')
assert.equal(check(row({ description: '', payee: '鼎泰豐' })), null)
assert.equal(
  check(
    row({
      description: '',
      payee: '小明',
      settlement: true,
      payer: 'ming',
      method: 'exact',
    }),
  )?.field,
  'description',
)
assert.equal(toSplitInput(row({ payee: ' 鼎泰豐 ' }), people).payee, '鼎泰豐')
assert.equal(
  toSplitInput(row({ payee: '小明', settlement: true, payer: 'ming' }), people)
    .payee,
  undefined,
  "a settlement's transactions name the other one",
)
assert.equal(check(row({ total: null }))?.field, 'amount')
assert.equal(check(row({ payer: null, paid: { me: 2400 } }))?.field, 'split')
assert.equal(
  check(row({ settlement: true, payer: null, paid: { me: 1 } }))?.message,
  '還款只有一個人付',
)
assert.equal(
  check(row({ method: 'percent', weights: { me: 140 } }))?.field,
  'split',
)
assert.equal(check(row({ accountId: null }))?.field, 'account')
assert.equal(check(row({ accountId: 'loan' }))?.field, 'account')
assert.equal(check(row({ categoryId: null }))?.field, 'category')
assert.equal(check(row({ payer: 'ming', accountId: null })), null)

// A saved expense reads back into the same line.
const saved: SharedExpense = {
  id: 'x',
  kind: 'expense',
  date: '2026-11-06',
  payee: '大都會車隊',
  description: '計程車',
  note: '',
  currency: 'TWD',
  total: 1000,
  foreign: null,
  splitMethod: 'shares',
  payers: [{ userId: 'ming', amount: 1000 }],
  shares: [
    { userId: 'me', amount: 667, weight: 2 },
    { userId: 'ming', amount: 333, weight: 1 },
  ],
  recordedBy: 'me',
  updatedBy: null,
  settles: null,
  editable: true,
  mine: { transactionId: 't', accountId: null, categoryId: 'food' },
}
const loaded = rowFromExpense(saved, people)
assert.equal(loaded.payer, 'ming')
assert.deepEqual(loaded.weights, { me: 2, ming: 1 })
assert.equal(splitStatus(loaded, people), 'clean')
assert.equal(splitStatus({ ...loaded, note: '機場' }, people), 'changed')
for (const x of [
  {
    ...saved,
    kind: 'settlement' as const,
    splitMethod: 'exact' as const,
    payers: [{ userId: 'me', amount: 300 }],
    shares: [
      { userId: 'me', amount: 0, weight: null },
      { userId: 'ming', amount: 300, weight: null },
    ],
    total: 300,
    mine: { transactionId: 't', accountId: 'bank', categoryId: null },
  },
  {
    ...saved,
    splitMethod: 'percent' as const,
    shares: [
      { userId: 'me', amount: 400, weight: 40 },
      { userId: 'ming', amount: 600, weight: 60 },
    ],
  },
  {
    ...saved,
    splitMethod: 'exact' as const,
    payers: [
      { userId: 'me', amount: 300 },
      { userId: 'ming', amount: 700 },
    ],
    shares: [
      { userId: 'me', amount: 250, weight: null },
      { userId: 'ming', amount: 750, weight: null },
    ],
    mine: { transactionId: 't', accountId: 'bank', categoryId: 'food' },
  },
]) {
  assert.equal(splitStatus(rowFromExpense(x, people), people), 'clean')
}

// ---------- in a group (M13)

const trip: People = {
  me: 'me',
  members: [
    { id: 'me', name: '我' },
    { id: 'ming', name: '小明' },
    { id: 'hua', name: '小華' },
  ],
  friend: null,
}
const g = (extra: Partial<SplitRow>) => row({ total: 3000, ...extra }, trip)

// Equal among everyone, or some of them.
assert.deepEqual(list(sharesOf(g({}), trip)), [1000, 1000, 1000])
assert.equal(effectOf(g({}), trip), 2000)
assert.equal(choiceText(g({}), trip), '我付・平分')
const taxi = g({ total: 900, payer: 'hua', among: ['ming', 'me'] })
assert.deepEqual(
  [...(sharesOf(taxi, trip) ?? [])],
  [
    ['me', 450],
    ['ming', 450],
  ],
)
assert.equal(choiceText(taxi, trip), '小華付・2 人平分')
assert.deepEqual(needs(taxi, trip), { account: false, category: true })
// Nothing to me: snacks between the other two.
const snacks = g({ total: 600, payer: 'ming', among: ['ming', 'hua'] })
assert.equal(effectOf(snacks, trip), 0)
assert.deepEqual(needs(snacks, trip), { account: false, category: false })
assert.equal(
  check(g({ ...snacks, categoryId: null, accountId: null }), trip),
  null,
)
assert.match(describeLine(snacks, trip, 0) ?? '', /與我無關/)
// Several paid; exact shares; a settlement between two others.
const hotel = g({
  payer: null,
  paid: { me: 2000, hua: 1000 },
  method: 'exact',
  amounts: { me: 1000, ming: 1500, hua: 500 },
})
assert.equal(effectOf(hotel, trip), 1000)
assert.equal(choiceText(hotel, trip), '指定金額')
assert.equal(
  check(g({ ...hotel, paid: { me: 2000, hua: 500 } }), trip)?.field,
  'split',
)
assert.equal(
  check(g({ ...hotel, amounts: { me: 1000, ming: 1000 } }), trip)?.field,
  'split',
)
const payBack = g({
  settlement: true,
  method: 'exact',
  payer: 'ming',
  receiver: 'hua',
  total: 300,
})
assert.equal(choiceText(payBack, trip), '小明還小華')
assert.equal(effectOf(payBack, trip), 0)
assert.deepEqual(needs(payBack, trip), { account: false, category: false })
assert.deepEqual(toSplitInput(payBack, trip).shares, [{ userId: 'hua' }])
assert.equal(
  check(g({ settlement: true, payer: 'ming', receiver: null }), trip)?.field,
  'split',
)

// Balances over the lines, and who pays whom to settle them.
const balances = memberBalances([g({}), taxi, snacks], trip)
assert.deepEqual(
  [...balances],
  [
    ['me', 1550],
    ['ming', -1150],
    ['hua', -400],
  ],
)
assert.deepEqual(settleUp(balances, trip), [
  { from: 'ming', to: 'me', amount: 1150 },
  { from: 'hua', to: 'me', amount: 400 },
])
assert.deepEqual(
  settleUp(
    new Map([
      ['me', -500],
      ['ming', 300],
      ['hua', 200],
    ]),
    trip,
  ),
  [
    { from: 'me', to: 'ming', amount: 300 },
    { from: 'me', to: 'hua', amount: 200 },
  ],
)
assert.deepEqual(settleUp(new Map([['me', 0]]), trip), [])

// A saved group expense reads back into the same line.
const savedTaxi: SharedExpense = {
  ...saved,
  total: 900,
  splitMethod: 'equal',
  payers: [{ userId: 'hua', amount: 900 }],
  shares: [
    { userId: 'ming', amount: 450, weight: null },
    { userId: 'me', amount: 450, weight: null },
  ],
}
const loadedTaxi = rowFromExpense(savedTaxi, trip)
assert.deepEqual(loadedTaxi.among, ['me', 'ming'])
assert.equal(splitStatus(loadedTaxi, trip), 'clean')
const savedBack: SharedExpense = {
  ...saved,
  kind: 'settlement',
  total: 300,
  splitMethod: 'exact',
  payers: [{ userId: 'ming', amount: 300 }],
  shares: [
    { userId: 'hua', amount: 300, weight: null },
    { userId: 'ming', amount: 0, weight: null },
  ],
  mine: { transactionId: null, accountId: null, categoryId: null },
}
assert.equal(rowFromExpense(savedBack, trip).receiver, 'hua')
assert.equal(splitStatus(rowFromExpense(savedBack, trip), trip), 'clean')

console.log('split: ok')

// Lines someone else recorded that the caller may not change (ADR-128).
{
  const them = friendPeople('me', {
    id: 'ming',
    displayName: '小明',
    placeholder: false,
    mine: false,
    budgetId: 'b',
    accountId: 'a',
    balance: 0,
    expenseCount: 1,
    invite: null,
    share: null,
    iAllow: false,
    allowsMe: false,
    becomes: null,
  })
  const theirs = {
    ...saved,
    recordedBy: 'ming',
    editable: false,
    updatedBy: 'me',
  }
  const locked = rowFromExpense(theirs, them)
  assert.match(lineLocked(locked, them) ?? '', /小明 記的分帳/)
  assert.equal(changedByText(locked, them), '由 我 修改')
  assert.equal(
    lineLocked(rowFromExpense({ ...theirs, editable: true }, them), them),
    null,
  )
  console.log('split: edit rights ok')
}
