// Run with `pnpm test`; dependency-free like money.test.ts.
import assert from 'node:assert/strict'
import {
  adjustmentBlocked,
  adjustmentRow,
  anchorOf,
  asAdjustment,
  beforeOpening,
  bufferRows,
  categoryMode,
  evalAmount,
  findCategory,
  fitPath,
  foreignAccount,
  formatDate,
  fullDate,
  installmentPeriod,
  isAdjustment,
  isBlankNew,
  matchScore,
  moveInDay,
  newRow,
  normalizeInvoice,
  openedDate,
  openedOn,
  openingRow,
  orderOnly,
  parseDate,
  parseTsv,
  plannedId,
  plannedRows,
  putBack,
  rankCell,
  rebase,
  rowFromTransaction,
  rowStatus,
  rowsFromTransactions,
  runningBalances,
  saveInput,
  splitLinesOf,
  splittingProblem,
  syncRows,
  toInput,
  toTsv,
  validateRow,
  withSplits,
} from './register.ts'
import type {
  CategoryRef,
  Context,
  Occurrence,
  Transaction,
} from './register.ts'

// ---------- dates
const today = new Date(2026, 10, 17) // 2026-11-17
assert.equal(parseDate('t', today), '2026-11-17')
assert.equal(parseDate('今天', today), '2026-11-17')
assert.equal(parseDate('y', today), '2026-11-16')
assert.equal(parseDate('-17', today), '2026-10-31')
assert.equal(parseDate('+14', today), '2026-12-01')
assert.equal(parseDate('5', today), '2026-11-05')
assert.equal(parseDate('2/29', today), null)
assert.equal(parseDate('12/31', today), '2026-12-31')
assert.equal(parseDate('2025-1-2', today), '2025-01-02')
assert.equal(parseDate('2025/13/1', today), null)
assert.equal(parseDate('abc', today), null)
// Every date reads MM/DD (ADR-168); MM/DD typed keeps the year the cell had,
// another year is typed in full.
assert.equal(formatDate('2026-11-05'), '11/05')
assert.equal(formatDate('2025-11-05'), '11/05')
assert.equal(parseDate('01/07', today, '2027-01-07'), '2027-01-07')
assert.equal(parseDate('02/03', today, '2025-11-05'), '2025-02-03')
assert.equal(
  parseDate('11/05', today, null),
  '2026-11-05',
  'no date yet: this year',
)
assert.equal(parseDate('2027/01/09', today, '2026-12-01'), '2027-01-09')
assert.equal(parseDate('t', today, '2025-01-01'), '2026-11-17', 't is today')
assert.equal(parseDate('5', today, '2025-01-01'), '2026-11-05')

// ---------- amounts
assert.equal(evalAmount('1,280', 0), 1280)
assert.equal(evalAmount('120*3', 0), 360)
assert.equal(evalAmount('(450+30)/2', 0), 240)
assert.equal(evalAmount('10/3', 2), 333)
assert.equal(evalAmount('-5+2', 0), -3)
assert.equal(evalAmount('1/0', 0), null)
assert.equal(evalAmount('2*', 0), null)
assert.equal(evalAmount('abc', 0), null)
assert.equal(evalAmount('', 0), 0)

// ---------- matching
assert.ok(matchScore('外食', '飲食/外食') > matchScore('外食', '外面的食物'))
assert.ok(matchScore('ys', '飲食/ys') > 0)
assert.equal(matchScore('xyz', '飲食'), -1)

// ---------- rows
const bank = 'bank'
const card = 'card'
const loan = 'loan'
const food = 'food'
const ctx: Context = {
  minorUnits: 0,
  accounts: new Map([
    [bank, { id: bank, name: '台新', onBudget: true, closed: false }],
    [card, { id: card, name: '玉山卡', onBudget: true, closed: false }],
    [loan, { id: loan, name: '車貸', onBudget: false, closed: false }],
  ]),
  categories: new Map(),
}
const entry = (
  accountId: string,
  categoryId: string | null,
  amount: number,
): Transaction['entries'][number] => ({
  id: `${accountId}-${amount}`,
  accountId,
  categoryId,
  amount,
  memo: '',
  cleared: 'uncleared',
})
const tx = (
  id: string,
  entries: Transaction['entries'],
  extra: Partial<Transaction> = {},
): Transaction => ({
  id,
  date: '2026-11-03',
  payeeId: null,
  payeeName: null,
  note: '',
  needsReview: false,
  isOpening: false,
  invoiceNumbers: [],
  entries,
  ...extra,
})

// An expense round-trips unchanged.
const lunch = tx('lunch', [entry(card, food, -2400)], { payeeName: '鼎泰豐' })
const lunchRow = rowFromTransaction(lunch, card)
assert.equal(lunchRow.categoryId, food)
assert.equal(lunchRow.amount, -2400)
assert.equal(rowStatus(lunchRow, ctx), 'clean')
assert.equal(rowStatus({ ...lunchRow, note: '聚餐' }, ctx), 'changed')
assert.equal(rowStatus({ ...lunchRow, deleted: true }, ctx), 'deleted')
// Statuses are kept per row and context: asking again gives the same answer,
// and a context with other accounts compares afresh.
assert.equal(rowStatus(lunchRow, ctx), 'clean')
assert.equal(
  rowStatus(lunchRow, { ...ctx, minorUnits: ctx.minorUnits }),
  'clean',
)

// The e-invoice numbers (ADR-209, ADR-217): tidied as typed, separated by
// spaces, part of the status.
assert.equal(normalizeInvoice(' xy-1234 5678 '), 'XY12345678')
assert.equal(normalizeInvoice('ＸＹ１２３４５６７８'), 'XY12345678')
assert.equal(
  normalizeInvoice('xy12345678, ab00000001 XY12345678'),
  'XY12345678 AB00000001',
)
assert.equal(normalizeInvoice(''), '')
assert.equal(normalizeInvoice('XY1234'), null)
assert.equal(normalizeInvoice('XY12345678 AB1'), null)
assert.equal(lunchRow.invoice, '')
assert.deepEqual(toInput(lunchRow, ctx).invoiceNumbers, [])
const numberedLunch = { ...lunchRow, invoice: 'XY12345678 AB00000001' }
assert.equal(rowStatus(numberedLunch, ctx), 'changed')
assert.deepEqual(toInput(numberedLunch, ctx).invoiceNumbers, [
  'XY12345678',
  'AB00000001',
])
const savedNumber = tx('inv', [entry(card, food, -58)], {
  invoiceNumbers: ['AB00000001', 'XY87654321'],
})
const savedRow = rowFromTransaction(savedNumber, card)
assert.equal(savedRow.invoice, 'AB00000001 XY87654321')
assert.equal(rowStatus(savedRow, ctx), 'clean')
assert.equal(
  rowStatus({ ...savedRow, invoice: 'XY87654321 AB00000001' }, ctx),
  'clean',
  'the order typed is no change',
)
assert.equal(rowStatus({ ...savedRow, invoice: '' }, ctx), 'changed')
// A row from an older draft has no field: it keeps the saved numbers, and a
// new one sends none.
const { invoice: _dropped, ...olderDraft } = savedRow
assert.equal(rowStatus(olderDraft, ctx), 'clean')
assert.deepEqual(toInput(olderDraft, ctx).invoiceNumbers, [
  'AB00000001',
  'XY87654321',
])
const { invoice: _none, ...olderNew } = newRow('o', '2026-11-03', card)
assert.equal(toInput(olderNew, ctx).invoiceNumbers, undefined)
assert.equal(
  isBlankNew({ ...newRow('b', '2026-11-03', card), invoice: 'AB12345678' }),
  false,
)

// A transfer seen from either side, and rebuilt with both entries.
const pay = tx('pay', [entry(bank, null, -2400), entry(card, null, 2400)])
const fromCard = rowFromTransaction(pay, card)
assert.equal(fromCard.transferTo, bank)
assert.equal(fromCard.amount, 2400)
assert.equal(categoryMode(fromCard, ctx), 'none')
assert.equal(rowStatus(fromCard, ctx), 'clean')
assert.deepEqual(
  toInput({ ...fromCard, amount: 3000 }, ctx).entries.map((e) => [
    e.accountId,
    e.amount,
  ]),
  [
    [card, 3000],
    [bank, -3000],
  ],
)

// A transfer keeps its payee: a group's settlement names who paid back
// (ADR-162), and clearing it must not drop the name.
const repaid = tx('repaid', [entry(bank, null, 300), entry(card, null, -300)], {
  payeeName: 'Astria',
})
const repaidRow = rowFromTransaction(repaid, bank)
assert.equal(repaidRow.transferTo, card)
assert.equal(repaidRow.payee, 'Astria')
assert.equal(rowStatus(repaidRow, ctx), 'clean')
assert.equal(toInput({ ...repaidRow, cleared: 'cleared' }, ctx).payee, 'Astria')

// Money to a tracking account needs a category, on the budget side.
const principal = newRow('p', '2026-11-10', bank)
const toLoan = { ...principal, transferTo: loan, amount: -8500 }
assert.equal(categoryMode(toLoan, ctx), 'required')
assert.equal(validateRow(toLoan, ctx)?.field, 'category')
const entries = toInput({ ...toLoan, categoryId: food }, ctx).entries
assert.deepEqual(
  entries.map((e) => [e.accountId, e.categoryId, e.amount]),
  [
    [bank, food, -8500],
    [loan, null, 8500],
  ],
)
// Seen from the loan, the same transaction shows the budget side's category.
const fromLoan = rowFromTransaction(
  tx('p', [entry(bank, food, -8500), entry(loan, null, 8500)]),
  loan,
)
assert.equal(fromLoan.categoryId, food)
assert.equal(rowStatus(fromLoan, ctx), 'clean')

// Budget accounts need a category; tracking accounts never send one.
assert.equal(
  validateRow({ ...newRow('x', '2026-11-01', bank), amount: -1 }, ctx)?.field,
  'category',
)
assert.equal(
  validateRow({ ...newRow('x', '2026-11-01', bank), amount: 0 }, ctx),
  null,
)

// A new row with only its date (and account) set is not saved (ADR-149).
const blank = newRow('b', '2026-11-01', bank)
assert.equal(isBlankNew(blank), true)
assert.equal(isBlankNew({ ...blank, date: '2026-10-05' }), true)
assert.equal(isBlankNew({ ...blank, payee: '全聯' }), false)
assert.equal(isBlankNew({ ...blank, amount: -1 }), false)
assert.equal(isBlankNew({ ...blank, note: '備註' }), false)
assert.equal(isBlankNew({ ...blank, categoryId: food }), false)
assert.equal(isBlankNew({ ...blank, transferTo: loan }), false)
assert.equal(
  toInput(
    { ...newRow('x', '2026-11-01', loan), categoryId: food, amount: 5 },
    ctx,
  ).entries[0].categoryId,
  null,
)

// A split is one line per entry; clearing it clears every line.
const split = tx('s', [entry(card, food, -100), entry(card, 'other', -50)])
const splitRow = rowFromTransaction(split, card)
assert.equal(splitRow.splits?.length, 2)
assert.equal(splitRow.locked, null)
assert.equal(splitRow.amount, -150)
assert.equal(categoryMode(splitRow, ctx), 'split')
assert.equal(rowStatus(splitRow, ctx), 'clean')
assert.deepEqual(
  toInput({ ...splitRow, cleared: 'cleared' }, ctx).entries.map(
    (e) => e.cleared,
  ),
  ['cleared', 'cleared'],
)

// A loan payment: principal moves to the loan, interest is an expense.
const payment = tx('lp', [
  entry(bank, 'principal', -8500),
  entry(bank, 'interest', -1500),
  entry(loan, null, 8500),
])
const fromBank = rowFromTransaction(payment, bank)
assert.deepEqual(
  fromBank.splits?.map((l) => [l.transferTo, l.categoryId, l.amount]),
  [
    [loan, 'principal', -8500],
    [null, 'interest', -1500],
  ],
)
assert.equal(rowStatus(fromBank, ctx), 'clean')
// Seen from the loan the entries do not pair up: edited from the bank.
const paymentFromLoan = rowFromTransaction(payment, loan)
assert.equal(paymentFromLoan.locked, 'foreign')
assert.equal(paymentFromLoan.amount, 8500)
assert.equal(foreignAccount(paymentFromLoan), bank)
assert.equal(rowStatus(paymentFromLoan, ctx), 'clean')

// Turning a row into a split and back.
const groceries = {
  ...newRow('g', '2026-11-04', card),
  payee: '全聯',
  categoryId: food,
  amount: -1730,
}
const [first] = splitLinesOf(groceries, () => 'l1')
assert.deepEqual([first.categoryId, first.amount], [food, -1730])
const twoLines = withSplits(groceries, [
  { ...first, amount: -1280 },
  {
    id: 'l2',
    transferTo: null,
    categoryId: 'home',
    memo: '衛生紙',
    amount: -450,
    counterCleared: 'uncleared',
  },
  {
    id: 'l3',
    transferTo: null,
    categoryId: null,
    memo: '',
    amount: 0,
    counterCleared: 'uncleared',
  },
])
assert.equal(twoLines.splits?.length, 2)
assert.equal(twoLines.amount, -1730)
assert.equal(twoLines.categoryId, null)
assert.deepEqual(
  toInput(twoLines, ctx).entries.map((e) => [e.categoryId, e.memo]),
  [
    [food, ''],
    ['home', '衛生紙'],
  ],
)
const backToOne = withSplits(twoLines, [{ ...first, amount: -999 }])
assert.equal(backToOne.splits, null)
assert.deepEqual([backToOne.categoryId, backToOne.amount], [food, -999])
// Each line needs its category on a budget account.
assert.equal(
  validateRow(
    withSplits(groceries, [
      first,
      { ...first, id: 'l2', categoryId: null, amount: -5 },
    ]),
    ctx,
  )?.message,
  '拆分第 2 行：需要類別',
)

// Running balances: display order is newest first; deleted rows count 0.
const rows = [
  { ...newRow('c', '2026-11-05', card), amount: -30 },
  { ...newRow('b', '2026-11-03', card), amount: -20, deleted: true },
  { ...newRow('a', '2026-11-01', card), amount: 100 },
]
assert.deepEqual(runningBalances(rows), [70, 100, 100])
// A row moved to an account not shown (ADR-167) has left this account's balance.
assert.deepEqual(
  runningBalances(
    [{ ...rows[0], accountId: 'cash' }, rows[1], rows[2]],
    new Set([card]),
  ),
  [100, 100, 100],
)
assert.deepEqual(runningBalances(rows, new Set([card])), [70, 100, 100])
// On one day the opening balance counts first, wherever it is on screen.
const opening = rowFromTransaction(
  tx('o', [entry(card, 'open', -8640)], {
    date: '2026-11-01',
    isOpening: true,
  }),
  card,
)
assert.deepEqual(
  runningBalances([
    opening,
    { ...newRow('n1', '2026-11-01', card), amount: -1730 },
    { ...newRow('n2', '2026-11-01', card), amount: -5000 },
  ]),
  [-8640, -15370, -13640],
)

// ---------- the order within a day (ADR-178)
{
  const day = (id: string, extra: Partial<Transaction> = {}) =>
    rowFromTransaction(
      tx(id, [entry(card, food, -100)], { date: '2026-11-05', ...extra }),
      card,
    )
  // Newest first: c was made last, a first; d is on the day before.
  const before = rowFromTransaction(
    tx('d', [entry(card, food, -1)], { date: '2026-11-04' }),
    card,
  )
  const shown = [day('c'), day('b'), day('a'), before]
  const keys = (r: Array<{ id: string }>) => r.map((x) => x.id)

  const down = moveInDay(shown, new Set([shown[0].key]), 1)
  assert.ok(typeof down !== 'string')
  assert.deepEqual(keys(down), ['b', 'c', 'a', 'd'])
  assert.deepEqual(
    down.map((r) => r.dayOrder),
    [3, 2, 1, null],
    'the day numbered from the bottom up, the day before untouched',
  )
  assert.ok(orderOnly(down[0], ctx), 'only its place changed')
  assert.equal(rowStatus(down[0], ctx), 'changed')
  assert.equal(toInput(down[0], ctx).dayOrder, 3)
  assert.equal(toInput(before, ctx).dayOrder, undefined, 'never moved')
  // A count moves further, a block together, never past the day.
  const block = moveInDay(shown, new Set([shown[0].key, shown[1].key]), 5)
  assert.ok(typeof block !== 'string')
  assert.deepEqual(keys(block), ['a', 'c', 'b', 'd'])
  assert.match(String(moveInDay(shown, new Set([shown[2].key]), 1)), /最下面/)
  assert.match(String(moveInDay(shown, new Set([shown[0].key]), -1)), /最上面/)
  assert.match(
    String(moveInDay(shown, new Set([shown[0].key, before.key]), 1)),
    /同一天/,
  )
  // What keeps a balance starts or ends its day; a 預定 row is not in yet.
  const opened = day('o', { isOpening: true })
  assert.match(String(moveInDay([opened], new Set([opened.key]), 1)), /期初/)
  const stays = moveInDay(
    [shown[0], shown[1], opened],
    new Set([shown[1].key]),
    1,
  )
  assert.match(String(stays), /最下面/, 'not past the opening balance')
  // Saved again in that order, nothing is left to save.
  const saved = rowFromTransaction(
    tx('c', [entry(card, food, -100)], { date: '2026-11-05', dayOrder: 2 }),
    card,
  )
  assert.equal(rowStatus(saved, ctx), 'clean')
  assert.equal(rowStatus({ ...saved, dayOrder: null }, ctx), 'clean')
  assert.ok(!orderOnly({ ...down[0], note: '改了' }, ctx), 'saved whole')
  // dd then p puts the same transaction back, one row down (ddp) or up
  // (ddkP), the day numbered again; the mark comes off.
  const cutC = shown.map((r, i) => (i === 0 ? { ...r, deleted: true } : r))
  const ddp = putBack(cutC, [shown[0]], 0, true, ctx, new Set([card]))
  assert.deepEqual(keys(ddp.rows), ['b', 'c', 'a', 'd'])
  assert.equal(ddp.at, 1)
  assert.deepEqual(
    ddp.rows.map((r) => [r.deleted, r.dayOrder]),
    [
      [false, 3],
      [false, 2],
      [false, 1],
      [false, null],
    ],
  )
  assert.ok(orderOnly(ddp.rows[1], ctx), 'saved as an order, not again')
  const cutA = shown.map((r, i) => (i === 2 ? { ...r, deleted: true } : r))
  // ddkP: after dd on a the cursor is on d; k takes it to b, P puts a above.
  const ddkP = putBack(cutA, [shown[2]], 1, false, ctx, new Set([card]))
  assert.deepEqual(keys(ddkP.rows), ['c', 'a', 'b', 'd'])
  // The last row cut: the cursor is on the one above, p puts it back below.
  const cutD = shown.map((r, i) => (i === 3 ? { ...r, deleted: true } : r))
  const last = putBack(cutD, [shown[3]], 3, true, ctx, new Set([card]))
  assert.deepEqual(keys(last.rows), ['c', 'b', 'a', 'd'])
  assert.ok(!last.rows[3].deleted)
  // A new row moved stands where it was put in the running balance.
  const fresh = { ...newRow('n', '2026-11-05', card), amount: -7 }
  const balances = moveInDay([shown[0], fresh], new Set([fresh.key]), -1)
  assert.ok(typeof balances !== 'string')
  assert.deepEqual(runningBalances(balances), [-107, -100])
}

// ---------- kept balances (ADR-150)
{
  const withPool: Context = {
    ...ctx,
    categories: new Map([
      [
        'pool',
        {
          id: 'pool',
          path: '期初餘額',
          name: '期初餘額',
          kind: 'income',
          archived: false,
          isSystem: true,
          systemKey: 'opening_balance',
        },
      ],
      [
        'adjust',
        {
          id: 'adjust',
          path: '餘額調整',
          name: '餘額調整',
          kind: 'income',
          archived: false,
          isSystem: true,
          systemKey: 'balance_adjustment',
        },
      ],
      [
        food,
        {
          id: food,
          path: '飲食',
          name: '飲食',
          kind: 'expense',
          archived: false,
          isSystem: false,
        },
      ],
    ]),
  }
  // An opening balance keeps a balance; typing another amount moves it.
  const kept = rowFromTransaction(
    tx('k', [entry(bank, 'pool', 54000)], {
      date: '2026-11-01',
      isOpening: true,
      anchorBalance: 50000,
    }),
    bank,
  )
  assert.equal(kept.locked, 'opening')
  assert.equal(anchorOf(kept), 50000)
  assert.equal(isAdjustment(kept), false)
  assert.equal(toInput(kept, withPool).anchorBalance, 50000)
  assert.equal(rowStatus(kept, withPool), 'clean')
  assert.equal(
    toInput({ ...kept, amount: 55000 }, withPool).anchorBalance,
    51000,
  )
  // A transaction keeping nothing sends no balance.
  assert.equal(toInput(lunchRow, ctx).anchorBalance, undefined)

  // :balance makes the balance at the day's end what it says, in the 餘額調整
  // category on a budget account (ADR-200), from the rows of that account up
  // to then.
  const account = [
    { ...newRow('c', '2026-11-12', bank), amount: -100 },
    { ...newRow('l', '2026-11-10', bank), amount: -300 },
    { ...newRow('x', '2026-11-10', card), amount: -999 },
    kept,
  ]
  const adjust = adjustmentRow(
    'a',
    '2026-11-10',
    bank,
    45000,
    account,
    withPool,
  )
  assert.equal(adjust.amount, 45000 - 54000 + 300)
  assert.equal(adjust.categoryId, 'adjust')
  assert.equal(adjust.payee, '餘額調整')
  assert.equal(isAdjustment(adjust), true)
  assert.equal(isBlankNew(adjust), false)
  assert.equal(toInput(adjust, withPool).anchorBalance, 45000)
  assert.equal(
    adjustmentRow('t', '2026-11-10', loan, -9, [], withPool).categoryId,
    null,
  )
  // It counts last on its day, after rows unsaved or saved.
  assert.deepEqual(
    runningBalances([account[0], adjust, account[1], kept]),
    [44900, 45000, 53700, 54000],
  )

  // Picking 餘額調整 as a row's category makes it an adjustment (ADR-200):
  // its amount is the change, the balance it keeps the day's end with it.
  const tip = { ...newRow('t', '2026-11-10', bank), amount: 500 }
  const made = asAdjustment(tip, [...account, tip], withPool)
  assert.ok(typeof made !== 'string')
  assert.equal(made.categoryId, 'adjust')
  assert.equal(made.payee, '餘額調整')
  assert.equal(made.locked, 'opening')
  assert.equal(isAdjustment(made), true)
  assert.equal(anchorOf(made), 54000 - 300 + 500)
  assert.equal(toInput(made, withPool).anchorBalance, 54200)
  // A payee typed stays; typing another amount moves the balance kept.
  const named = asAdjustment({ ...tip, payee: '對帳' }, account, withPool)
  assert.ok(typeof named !== 'string')
  assert.equal(named.payee, '對帳')
  assert.equal(anchorOf({ ...made, amount: 800 }), 54500)
  // Not a transfer, a split, a 預定 row, an opening or a row splitting
  // keeps, nor on an account off budget or splitting's.
  assert.equal(
    adjustmentBlocked({ ...tip, transferTo: card }, withPool),
    '轉帳不能改成餘額調整',
  )
  assert.ok(adjustmentBlocked(kept, withPool))
  assert.ok(
    adjustmentBlocked(
      { ...newRow('o', '2026-11-10', loan), amount: 1 },
      withPool,
    ),
  )
  const friend = {
    ...withPool,
    accounts: new Map([
      ...withPool.accounts,
      [
        'f',
        {
          id: 'f',
          name: '小明',
          onBudget: true,
          closed: false,
          splitting: 'friend' as const,
        },
      ],
    ]),
  }
  assert.ok(adjustmentBlocked(newRow('fr', '2026-11-10', 'f'), friend))
  assert.equal(adjustmentBlocked(made, withPool), null)
  assert.equal(asAdjustment(tip, account, ctx), '這個帳本沒有「餘額調整」類別')

  // Rows before the account's opening balance are history (ADR-199): their
  // categories are not spent from.
  const opened = openedOn([...account, tip])
  assert.equal(opened.get(bank), '2026-11-01')
  assert.equal(opened.get(card), undefined)
  const old = {
    ...newRow('old', '2026-10-30', bank),
    categoryId: food,
    amount: -1698,
  }
  assert.equal(beforeOpening(old, opened), true)
  assert.equal(beforeOpening({ ...old, date: '2026-11-01' }, opened), false)
  assert.equal(beforeOpening({ ...old, accountId: card }, opened), false)
  assert.equal(beforeOpening(kept, opened), false)
}

// Categories by path, or by a name that is unique.
const cats: Array<CategoryRef> = [
  {
    id: '1',
    path: '飲食',
    name: '飲食',
    kind: 'expense',
    archived: false,
    isSystem: false,
  },
  {
    id: '2',
    path: '飲食/外食',
    name: '外食',
    kind: 'expense',
    archived: false,
    isSystem: false,
  },
  {
    id: '3',
    path: '交通/外食',
    name: '外食',
    kind: 'expense',
    archived: false,
    isSystem: false,
  },
  {
    id: '4',
    path: '期初餘額',
    name: '期初餘額',
    kind: 'income',
    archived: false,
    isSystem: true,
  },
]
assert.equal(findCategory('飲食/外食', cats)?.id, '2')
assert.equal(findCategory('外食', cats), null)
assert.equal(findCategory('飲食', cats)?.id, '1')
assert.equal(findCategory('期初餘額', cats), null)

// ---------- registers of several accounts (ADR-071)
const both = new Set([bank, card])
const multi = rowsFromTransactions([lunch, pay], [bank, card])
// Newest first; the card payment is on both of its accounts.
assert.deepEqual(
  multi.map((r) => [r.id, r.accountId, r.amount]),
  [
    ['pay', card, 2400],
    ['pay', bank, -2400],
    ['lunch', card, -2400],
  ],
)
assert.equal(new Set(multi.map((r) => r.key)).size, 3)
// Changing one side rebuilds the other.
const paidMore = syncRows(
  multi.with(0, { ...multi[0], amount: 3000 }),
  0,
  ctx,
  both,
)
assert.deepEqual(
  paidMore.map((r) => [r.key, r.amount]),
  [
    [multi[0].key, 3000],
    [multi[1].key, -3000],
    [multi[2].key, -2400],
  ],
)
assert.equal(rowStatus(paidMore[1], ctx), 'changed')
const entriesOf = (row: (typeof paidMore)[number]) =>
  toInput(row, ctx).entries.toSorted((x, y) =>
    x.accountId.localeCompare(y.accountId),
  )
assert.deepEqual(entriesOf(paidMore[0]), entriesOf(paidMore[1]))
// Paying from the loan instead: the bank row goes (the loan is not shown).
const fromLoanNow = syncRows(
  multi.with(0, { ...multi[0], transferTo: loan, categoryId: food }),
  0,
  ctx,
  both,
)
assert.deepEqual(
  fromLoanNow.map((r) => r.id),
  ['pay', 'lunch'],
)
// Deleting one side deletes the other.
const gone = syncRows(
  multi.with(1, { ...multi[1], deleted: true }),
  1,
  ctx,
  both,
)
assert.deepEqual(
  gone.map((r) => r.deleted),
  [true, true, false],
)
// The invoice number is the transaction's: both rows of a transfer keep it.
const numbered = syncRows(
  multi.with(0, { ...multi[0], invoice: 'AB12345678' }),
  0,
  ctx,
  both,
)
assert.deepEqual(
  numbered.map((r) => r.invoice),
  ['AB12345678', 'AB12345678', ''],
)
assert.deepEqual(toInput(numbered[1], ctx).invoiceNumbers, ['AB12345678'])
// A new transfer gets a row on the other account when it is shown.
const fresh = {
  ...newRow('n', '2026-11-06', bank),
  transferTo: card,
  amount: -100,
}
const withOther = syncRows([fresh], 0, ctx, both)
assert.deepEqual(
  withOther.map((r) => [r.accountId, r.amount, r.base]),
  [
    [bank, -100, null],
    [card, 100, null],
  ],
)

// ---------- 預定 rows (ADR-085)
{
  const rent: Occurrence = {
    scheduleId: '6f1c2a10-0000-4000-8000-000000000001',
    occurrence: '2026-12-05',
    date: '2026-12-07',
    payee: '房東',
    note: '房租',
    accountId: bank,
    transferAccountId: null,
    categoryId: food,
    amount: -20000,
    estimate: false,
  }
  const loanPayment: Occurrence = {
    ...rent,
    scheduleId: '6f1c2a10-0000-4000-8000-000000000002',
    occurrence: '2026-11-25',
    date: '2026-11-25',
    payee: '',
    note: '',
    transferAccountId: loan,
    amount: -8000,
    estimate: true,
  }
  // One id per occurrence, every time, shaped as a UUID.
  const id = plannedId(rent.scheduleId, rent.occurrence)
  assert.equal(id, plannedId(rent.scheduleId, rent.occurrence))
  assert.notEqual(id, plannedId(rent.scheduleId, '2027-01-05'))
  assert.match(
    id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )

  const saved = [lunch]
  const buffer = bufferRows(saved, [loanPayment, rent], [bank, card, loan])
  // 預定 rows first, latest first; a transfer is on both of its accounts.
  assert.deepEqual(
    buffer.map((r) => [r.date, r.accountId, Boolean(r.planned)]),
    [
      ['2026-12-07', bank, true],
      ['2026-11-25', loan, true],
      ['2026-11-25', bank, true],
      ['2026-11-03', card, false],
    ],
  )
  const [rentRow, , loanRow] = buffer
  assert.equal(rentRow.payee, '房東')
  assert.equal(rentRow.categoryId, food)
  assert.equal(loanRow.transferTo, loan)
  assert.deepEqual(loanRow.planned, {
    scheduleId: loanPayment.scheduleId,
    occurrence: '2026-11-25',
    estimate: true,
  })
  // Untouched, a 預定 row is clean; edited, it posts its occurrence on :w.
  assert.equal(rowStatus(rentRow, ctx), 'clean')
  const edited = { ...rentRow, amount: -21000 }
  assert.equal(rowStatus(edited, ctx), 'changed')
  assert.deepEqual(saveInput(edited, ctx).occurrence, {
    scheduleId: rent.scheduleId,
    occurrence: '2026-12-05',
  })
  assert.equal(saveInput(lunchRow, ctx).occurrence, undefined)
  // Editing one side of a 預定 transfer keeps the other side 預定.
  const synced = syncRows(
    buffer.with(2, { ...loanRow, amount: -9000 }),
    2,
    ctx,
    new Set([bank, card, loan]),
  )
  const other = synced.find((r) => r.id === loanRow.id && r.accountId === loan)
  assert.ok(other)
  assert.equal(other.amount, 9000)
  assert.equal(other.planned?.occurrence, '2026-11-25')
  // They are not in the balance yet.
  assert.deepEqual(runningBalances(buffer), [-2400, -2400, -2400, -2400])
}

// A loan payment's 預定 row (ADR-097): its occurrence lists the entries,
// so on the paying account it is a split of principal (a transfer to the
// loan) and interest, and stays clean until edited.
{
  const interest = 'interest'
  const loanDue: Occurrence = {
    scheduleId: '6f1c2a10-0000-4000-8000-000000000003',
    occurrence: '2026-12-10',
    date: '2026-12-10',
    payee: '',
    note: '第 23/240 期',
    accountId: bank,
    transferAccountId: null,
    categoryId: null,
    amount: -5059,
    estimate: false,
    entries: [
      { accountId: bank, categoryId: food, amount: -3400, memo: '本金' },
      { accountId: loan, categoryId: null, amount: 3400, memo: '本金' },
      { accountId: bank, categoryId: interest, amount: -1659, memo: '利息' },
    ],
  }
  const [row] = plannedRows([loanDue], [bank])
  assert.equal(row.amount, -5059)
  assert.deepEqual(
    row.splits?.map((l) => [l.transferTo, l.categoryId, l.amount, l.memo]),
    [
      [loan, food, -3400, '本金'],
      [null, interest, -1659, '利息'],
    ],
  )
  assert.equal(rowStatus(row, ctx), 'clean')
  assert.equal(saveInput(row, ctx).entries.length, 3)
}

// A cell opened on its own value offers everything, that value first;
// typing narrows the list again.
{
  const names = ['飲食', '飲食/外食', '交通', '交通/加油', '娛樂']
  const id = (s: string) => s
  assert.deepEqual(rankCell(names, '交通', '交通', id), [
    '交通',
    '飲食',
    '飲食/外食',
    '交通/加油',
    '娛樂',
  ])
  assert.deepEqual(rankCell(names, '交通', null, id), ['交通', '交通/加油'])
  assert.deepEqual(rankCell(names, '交', '交通', id), ['交通', '交通/加油'])
  assert.equal(rankCell(names, '交通', '交通', id, 2).length, 2)
}

// Splitting keeps friend, group and suspense accounts (ADR-106, ADR-038):
// a shared expense's transaction keeps its date, accounts and amounts.
{
  const friend = 'friend'
  const pending = 'pending'
  const other = 'other'
  const sctx: Context = {
    ...ctx,
    accounts: new Map([
      ...ctx.accounts,
      [
        friend,
        {
          id: friend,
          name: '小明',
          onBudget: true,
          closed: true,
          splitting: 'friend',
        },
      ],
      [
        pending,
        {
          id: pending,
          name: '待確認付款',
          onBudget: true,
          closed: true,
          splitting: 'suspense',
        },
      ],
      [other, { id: other, name: '其他', onBudget: true, closed: false }],
    ]),
  }
  // I paid 1000 from the bank; my share is 400.
  const paid = tx(
    'paid',
    [
      entry(friend, food, -400),
      entry(bank, null, -1000),
      entry(friend, null, 1000),
    ],
    { sharedExpenseId: 'expense' },
  )
  const row = rowFromTransaction(paid, friend)
  assert.ok(row.splits)
  assert.equal(splittingProblem(row, sctx), null)
  // Cleared, recategorized, a new note: kept.
  const lunchCat = 'lunch-cat'
  const edited = withSplits(
    { ...row, cleared: 'cleared', note: '午餐' },
    row.splits.map((l) => (l.categoryId ? { ...l, categoryId: lunchCat } : l)),
  )
  assert.equal(splittingProblem(edited, sctx), null)
  // Another amount, another date, no category, deleting: refused.
  const more = withSplits(
    row,
    row.splits.map((l) => (l.categoryId ? { ...l, amount: -500 } : l)),
  )
  assert.ok(splittingProblem(more, sctx))
  assert.ok(splittingProblem({ ...row, date: '2026-11-04' }, sctx))
  const uncategorized = withSplits(
    row,
    row.splits.map((l) => ({ ...l, categoryId: null })),
  )
  assert.ok(splittingProblem(uncategorized, sctx))
  assert.ok(splittingProblem({ ...row, deleted: true }, sctx))
  // The bank's side cannot move to another account.
  const moved = withSplits(
    row,
    row.splits.map((l) => (l.transferTo ? { ...l, transferTo: other } : l)),
  )
  assert.ok(splittingProblem(moved, sctx))

  // A payment from the suspense account may name the account it came from.
  const owed = tx(
    'owed',
    [
      entry(friend, food, -400),
      entry(pending, null, -1000),
      entry(friend, null, 1000),
    ],
    { sharedExpenseId: 'expense' },
  )
  const owedRow = rowFromTransaction(owed, friend)
  assert.ok(owedRow.splits)
  const named = withSplits(
    owedRow,
    owedRow.splits.map((l) => (l.transferTo ? { ...l, transferTo: bank } : l)),
  )
  assert.equal(splittingProblem(named, sctx), null)
  // Only one of the budget's own on-budget accounts.
  const offBudget = withSplits(
    owedRow,
    owedRow.splits.map((l) => (l.transferTo ? { ...l, transferTo: loan } : l)),
  )
  assert.ok(splittingProblem(offBudget, sctx))

  // Anything else on those accounts is splitting's, as is a new row there.
  const friendOpening = tx('opening', [entry(friend, food, 300)], {
    isOpening: true,
  })
  assert.ok(splittingProblem(rowFromTransaction(friendOpening, friend), sctx))
  assert.ok(splittingProblem(newRow('n', '2026-11-03', friend), sctx))
  assert.ok(
    splittingProblem(
      { ...newRow('t', '2026-11-03', bank), transferTo: friend, amount: -5 },
      sctx,
    ),
  )
  assert.equal(splittingProblem(newRow('m', '2026-11-03', bank), sctx), null)
  assert.equal(splittingProblem(lunchRow, sctx), null)
}

// ---------- undo over what standard mode saved (ADR-155)
{
  const savedBase = { ...lunchRow.base!, note: 'saved' }
  const now = [
    { ...lunchRow, note: 'saved', base: savedBase },
    // Added and saved after the snapshot.
    { ...newRow('n', '2026-11-04', card), base: lunchRow.base, key: 'n' },
  ]
  const snapshot = [
    { ...lunchRow, note: 'before' },
    // Deleted and saved after the snapshot.
    { ...newRow('gone', '2026-11-02', card), base: lunchRow.base, key: 'gone' },
    // Marked deleted in the snapshot, gone now.
    { ...newRow('old', '2026-11-01', card), deleted: true, key: 'old' },
  ]
  const out = rebase(snapshot, now)
  // The snapshot's content over the base saved now.
  assert.equal(out[0].note, 'before')
  assert.equal(out[0].base?.note, 'saved')
  // A deletion saved since comes back as new.
  assert.equal(out[1].key, 'gone')
  assert.equal(out[1].base, null)
  // A row marked deleted then and gone now stays gone.
  assert.equal(
    out.some((r) => r.key === 'old'),
    false,
  )
  // A transaction saved since is deleted again.
  assert.deepEqual(
    out.filter((r) => r.key === 'n').map((r) => r.deleted),
    [true],
  )
}

// ---------- tab-separated text, as spreadsheets copy it
assert.equal(
  toTsv([
    ['日期', '備註'],
    ['2026-11-05', 'a\tb\nc'],
  ]),
  '日期\t備註\n2026-11-05\ta b c',
)
assert.deepEqual(parseTsv('a\tb\r\nc\t\n\n'), [
  ['a', 'b'],
  ['c', ''],
])
// Excel quotes values with tabs, line breaks or quotes.
assert.deepEqual(parseTsv('"x\ty"\t"say ""hi"""\n"two\nlines"\t1,280'), [
  ['x\ty', 'say "hi"'],
  ['two\nlines', '1,280'],
])

assert.equal(fullDate('2027-01-07'), '2027/01/07')

// Which period of its plan a row is (ADR-175): the purchase is the first;
// the schedule posts the rest, 11 from 11/30.
{
  const plans = new Map([
    [
      'buy',
      {
        scheduleId: 'plan',
        rule: '每月 30 日（小月月底），共 11 次',
        total: -12000,
        count: 12,
        each: -1000,
        rate: 0,
        left: 11,
        start: '2026-11-30',
      },
    ],
  ])
  const buy = { ...newRow('buy', '2026-10-30', card), amount: -1000 }
  assert.deepEqual(installmentPeriod(buy, plans), { n: 1, of: 12 })
  const posted = {
    ...newRow('p1', '2026-11-30', card),
    base: { scheduleId: 'plan', occurrenceDate: '2026-11-30' },
  } as unknown as Parameters<typeof installmentPeriod>[0]
  assert.deepEqual(installmentPeriod(posted, plans), { n: 2, of: 12 })
  const planned = {
    ...newRow('p2', '2027-02-28', card),
    planned: { scheduleId: 'plan', occurrence: '2027-02-28' },
  } as unknown as Parameters<typeof installmentPeriod>[0]
  assert.deepEqual(installmentPeriod(planned, plans), { n: 5, of: 12 })
  assert.equal(installmentPeriod(newRow('x', '2026-12-01', card), plans), null)
}

// ---------- category paths cut from the front
{
  const within = (n: number) => (text: string) => text.length <= n
  const path = 'Daily/Transportation/Parking'
  assert.equal(fitPath(path, within(40)), path)
  assert.equal(fitPath(path, within(25)), '…/Transportation/Parking')
  assert.equal(fitPath(path, within(12)), '…/Parking')
  // The last part is kept even when it does not fit; the cell cuts it.
  assert.equal(fitPath(path, within(3)), '…/Parking')
  assert.equal(fitPath('Parking', within(3)), 'Parking')
}

// o and O open a line on the cursor's date; today on the first line or an
// empty list.
{
  const near = { date: '2026-11-03' }
  assert.equal(openedDate(near, 1, '2026-12-15'), '2026-11-03', 'o')
  assert.equal(
    openedDate(near, 4, '2026-12-15'),
    '2026-11-03',
    'O below the top',
  )
  assert.equal(
    openedDate(near, 0, '2026-12-15'),
    '2026-12-15',
    'O on the first line',
  )
  assert.equal(
    openedDate(undefined, 0, '2026-12-15'),
    '2026-12-15',
    'nothing yet',
  )
}

// A register opens on the latest posted row, below the 預定 ones.
{
  const due = { scheduleId: 's', occurrence: '2026-12-29', estimate: false }
  assert.equal(openingRow([{ planned: due }, { planned: due }, {}, {}]), 2)
  assert.equal(openingRow([{}, { planned: due }, {}]), 0)
  assert.equal(openingRow([{ planned: due }]), 0)
  assert.equal(openingRow([]), 0)
}

console.log('register: ok')
