// Run with `pnpm test`; dependency-free like register.test.ts.
import assert from 'node:assert/strict'
import {
  canAdjust,
  cardDays,
  cardRows,
  categoryCells,
  categoryChoices,
  chooseAccount,
  choosePayee,
  chooseSide,
  chooseTransfer,
  defaultAccount,
  entryDraft,
  entryFromRow,
  entryInput,
  entryProblem,
  entryRow,
  frequentCategories,
  isBlankEntry,
  isExpression,
  needsCategory,
  newEntry,
  padValue,
  payeeChoices,
  payeeSuggestions,
  phoneLocked,
  pressPad,
  readEntryDraft,
  showExpression,
  toggleCleared,
  transferSides,
} from './quick-entry.ts'
import { rowFromTransaction, rowsFromTransactions } from './register.ts'
import type { PadKey, QuickEntry } from './quick-entry.ts'
import type { CategoryRef, Context } from './register.ts'

// ---------- the number pad
const type = (keys: Array<PadKey>, minorUnits = 0) =>
  keys.reduce((text, k) => pressPad(text, k, minorUnits), '')

assert.equal(type(['1', '2', '0']), '120')
assert.equal(type(['0', '0', '5']), '5', 'no leading zeros')
assert.equal(type(['00', '5']), '5', '00 does not start a number')
assert.equal(type(['1', '00']), '100')
assert.equal(type(['.', '5']), '5', 'no decimals in a currency without them')
assert.equal(type(['.', '5'], 2), '0.5')
assert.equal(type(['1', '.', '2', '5', '9'], 2), '1.25', 'two minor digits')
assert.equal(type(['1', '.', '.', '2'], 2), '1.2', 'one point')
assert.equal(type(['1', '.', '00'], 2), '1.00')
assert.equal(type(['1', '.', '5', '00'], 2), '1.50', 'only the room left')
assert.equal(type(['+']), '', 'no operator first')
assert.equal(type(['1', '2', '0', '*', '3']), '120*3')
assert.equal(type(['5', '+', '-', '2']), '5-2', 'an operator replaces one')
assert.equal(type(['5', '.', '+'], 2), '5+', '5. reads as 5')
assert.equal(type(['1', '2', 'back']), '1')
assert.equal(type(['1', '2', 'clear']), '')
assert.equal(type(['1', '+', '0', '0', '7']), '1+7', 'leading zeros per number')
assert.equal(type(Array.from({ length: 40 }, () => '9' as const)).length, 32)

assert.equal(padValue('', 0), null)
assert.equal(padValue('120', 0), 120)
assert.equal(padValue('120*3', 0), 360)
assert.equal(padValue('120+', 0), 120, 'an operator at the end waits')
assert.equal(padValue('1.5', 2), 150)
assert.equal(padValue('1.', 2), 100)
assert.equal(padValue('10/3', 2), 333)
assert.equal(padValue('5-8', 0), -3)
assert.equal(isExpression('120'), false)
assert.equal(isExpression('120+3'), true)
assert.equal(isExpression('120+'), true)
assert.equal(showExpression('120*3/2-1'), '120×3÷2−1')

// ---------- choices
const bank = 'bank'
const cash = 'cash'
const loan = 'loan'
const friend = 'friend'
const food = 'food'
const salary = 'salary'
const old = 'old'
const cat = (
  id: string,
  path: string,
  kind: 'expense' | 'income',
  extra: Partial<CategoryRef> = {},
): [string, CategoryRef] => [
  id,
  {
    id,
    path,
    name: path.split('/').at(-1) ?? path,
    kind,
    archived: false,
    isSystem: false,
    ...extra,
  },
]
const ctx: Context = {
  minorUnits: 0,
  accounts: new Map([
    [bank, { id: bank, name: '台新', onBudget: true, closed: false }],
    [cash, { id: cash, name: '現金', onBudget: true, closed: false }],
    [loan, { id: loan, name: '車貸', onBudget: false, closed: false }],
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
  ]),
  categories: new Map([
    cat(salary, '薪水', 'income'),
    cat(food, '飲食/外食', 'expense'),
    cat(old, '舊的', 'expense', { archived: true }),
    cat('sys', '待分類', 'expense', { isSystem: true }),
  ]),
}

assert.equal(defaultAccount(ctx, null), bank)
assert.equal(defaultAccount(ctx, cash), cash, 'the one used last')
assert.equal(defaultAccount(ctx, friend), bank, 'never a friend account')
assert.equal(defaultAccount(ctx, 'gone'), bank)
assert.equal(
  defaultAccount(
    { ...ctx, accounts: new Map([[loan, ctx.accounts.get(loan)!]]) },
    null,
  ),
  loan,
  'off budget when nothing else is open',
)

assert.deepEqual(
  categoryChoices(ctx, 'out', '').map((c) => c.id),
  [food, salary],
  'expenses first going out; archived and system ones left out',
)
assert.deepEqual(
  categoryChoices(ctx, 'in', '').map((c) => c.id),
  [salary, food],
)
assert.deepEqual(
  categoryChoices(ctx, 'out', '外食').map((c) => c.id),
  [food],
)

const payees = [
  { name: '全家', lastCategoryId: food, transactionCount: 3 },
  { name: '公司', lastCategoryId: salary, transactionCount: 9 },
  { name: '舊店', lastCategoryId: old, transactionCount: 1 },
]
assert.deepEqual(
  payeeChoices(payees, '').list.map((p) => p.name),
  ['公司', '全家', '舊店'],
  'most used first',
)
assert.deepEqual(
  payeeChoices(payees, '全').list.map((p) => p.name),
  ['全家'],
)
assert.equal(payeeChoices(payees, '全').fresh, '全')
assert.equal(payeeChoices(payees, '全家').fresh, null)

// ---------- picking
const blank = newEntry('t1', '2026-12-08', bank)

// 餘額調整 is offered last where the entry may be a balance adjustment
// (ADR-204): not a transfer, not on an account splitting keeps.
{
  const withAdjust: Context = {
    ...ctx,
    categories: new Map([
      ...ctx.categories,
      cat('adj', '餘額調整', 'income', {
        isSystem: true,
        systemKey: 'balance_adjustment',
      }),
    ]),
  }
  assert.deepEqual(
    categoryChoices(withAdjust, 'out', '', blank).map((c) => c.id),
    [food, salary, 'adj'],
  )
  assert.deepEqual(
    categoryChoices(withAdjust, 'in', '餘額', blank).map((c) => c.id),
    ['adj'],
  )
  // Not without an entry (a shared expense), a transfer or a friend's account.
  assert.deepEqual(
    categoryChoices(withAdjust, 'out', '').map((c) => c.id),
    [food, salary],
  )
  assert.equal(canAdjust({ ...blank, transferTo: cash }, withAdjust), false)
  assert.equal(canAdjust({ ...blank, accountId: friend }, withAdjust), false)
  assert.equal(canAdjust({ ...blank, accountId: loan }, withAdjust), false)
  assert.equal(canAdjust({ ...blank, accountId: null }, withAdjust), true)
}
assert.equal(isBlankEntry(blank), true)
assert.equal(needsCategory(blank, ctx), true)

let e: QuickEntry = choosePayee(blank, ' 全家 ', payees, ctx)
assert.equal(e.payee, '全家')
assert.equal(e.categoryId, food, 'the payee fills its last category')
assert.equal(isBlankEntry(e), false)
e = choosePayee({ ...blank, categoryId: salary }, '全家', payees, ctx)
assert.equal(e.categoryId, salary, 'a picked category stays')
assert.equal(
  choosePayee(blank, '舊店', payees, ctx).categoryId,
  null,
  'never an archived category',
)

e = chooseTransfer({ ...blank, categoryId: food, payee: '全家' }, cash, ctx)
assert.equal(e.transferTo, cash)
assert.equal(e.payee, '')
assert.equal(e.categoryId, null, 'a transfer within the budget has no category')
assert.equal(needsCategory(e, ctx), false)
e = chooseTransfer({ ...blank, categoryId: food }, loan, ctx)
assert.equal(e.categoryId, food, 'out of the budget it keeps one')
assert.equal(needsCategory(e, ctx), true)
e = chooseAccount(e, loan, ctx)
assert.equal(e.transferTo, null, 'no transfer to itself')
assert.equal(e.categoryId, null, 'an off-budget account has no category')
e = choosePayee(e, '全家', payees, ctx)
assert.equal(e.categoryId, null)

// ---------- saving
assert.deepEqual(entryProblem(blank, ctx), {
  field: 'amount',
  message: '請輸入金額',
})
assert.deepEqual(entryProblem({ ...blank, amount: '0' }, ctx), {
  field: 'amount',
  message: '金額要大於 0',
})
assert.deepEqual(entryProblem({ ...blank, amount: '5-8' }, ctx), {
  field: 'amount',
  message: '金額要大於 0',
})
assert.deepEqual(entryProblem({ ...blank, amount: '120' }, ctx), {
  field: 'category',
  message: '請選類別',
})
assert.deepEqual(
  entryProblem({ ...blank, amount: '120', accountId: null }, ctx),
  { field: 'account', message: '請選帳戶' },
)
assert.deepEqual(
  entryProblem({ ...blank, amount: '120', date: '2026-02-30' }, ctx),
  { field: 'date', message: '日期不正確' },
)
assert.equal(
  entryProblem(
    { ...blank, amount: '120', accountId: friend, categoryId: food },
    ctx,
  )?.message,
  '朋友、群組和待確認付款帳戶只隨分帳變動，請到分帳頁記',
)

const lunch: QuickEntry = {
  ...choosePayee(blank, '全家', payees, ctx),
  amount: '60*2',
  note: ' 午餐 ',
}
assert.equal(entryProblem(lunch, ctx), null)
assert.equal(entryRow(lunch, ctx)?.amount, -120, 'going out is negative')
assert.deepEqual(entryInput(lunch, ctx), {
  id: 't1',
  date: '2026-12-08',
  payee: '全家',
  note: '午餐',
  entries: [
    {
      accountId: bank,
      categoryId: food,
      amount: -120,
      memo: '',
      cleared: 'uncleared',
    },
  ],
})
// The e-invoice number (ADR-209): tidied, and refused when it is no number.
assert.deepEqual(
  entryInput({ ...lunch, invoice: 'xy 12345678 ab00000001' }, ctx)
    ?.invoiceNumbers,
  ['XY12345678', 'AB00000001'],
)
assert.deepEqual(entryProblem({ ...lunch, invoice: 'XY1234' }, ctx), {
  field: 'invoice',
  message:
    '發票號碼是兩個英文字母加八個數字，例如 XY12345678；幾張就用空白分開',
})
const pay: QuickEntry = {
  ...blank,
  direction: 'in',
  amount: '50000',
  payee: '公司',
  categoryId: salary,
}
assert.equal(entryRow(pay, ctx)?.amount, 50_000, 'coming in is positive')
const move = chooseTransfer({ ...blank, amount: '1000' }, cash, ctx)
assert.deepEqual(entryInput(move, ctx)?.entries, [
  {
    accountId: bank,
    categoryId: null,
    amount: -1000,
    memo: '',
    cleared: 'uncleared',
  },
  {
    accountId: cash,
    categoryId: null,
    amount: 1000,
    memo: '',
    cleared: 'uncleared',
  },
])
assert.equal(entryInput({ ...blank, amount: '1' }, ctx), null)

// ---------- the draft
assert.deepEqual(readEntryDraft(entryDraft(lunch)), lunch)
assert.equal(readEntryDraft(null), null)
assert.equal(readEntryDraft('{'), null)
assert.equal(readEntryDraft(JSON.stringify({ version: 0, entry: lunch })), null)
assert.equal(readEntryDraft(JSON.stringify({ version: 1, entry: {} })), null)

// ---------- changing a saved row
{
  const tx = {
    id: 'saved',
    date: '2026-12-01',
    payeeId: null,
    payeeName: '全家',
    note: '早餐',
    needsReview: false,
    isOpening: false,
    invoiceNumbers: [],
    dayOrder: 2,
    entries: [
      {
        id: 'e1',
        accountId: bank,
        categoryId: food,
        amount: -85,
        memo: '自己的備忘',
        cleared: 'cleared' as const,
      },
    ],
  }
  const row = rowFromTransaction(tx, bank)
  const edit = entryFromRow(row, 0)
  assert.deepEqual(
    { ...edit },
    {
      id: 'saved',
      direction: 'out',
      amount: '85',
      payee: '全家',
      transferTo: null,
      categoryId: food,
      accountId: bank,
      date: '2026-12-01',
      note: '早餐',
      invoice: '',
    },
  )
  assert.equal(phoneLocked(row, ctx, new Set()), null)
  assert.equal(
    phoneLocked(row, ctx, new Set(['saved'])),
    '分期的交易請在電腦上修改',
  )
  const changed = entryRow({ ...edit, amount: '90' }, ctx, row)
  assert.ok(changed)
  assert.equal(changed.amount, -90)
  assert.equal(changed.cleared, 'cleared', 'keeps its cleared state')
  assert.equal(changed.dayOrder, 2, 'same day: keeps its place')
  assert.deepEqual(entryInput({ ...edit, amount: '90' }, ctx, row)?.entries, [
    {
      accountId: bank,
      categoryId: food,
      amount: -90,
      memo: '自己的備忘',
      cleared: 'cleared',
    },
  ])
  assert.equal(
    entryRow({ ...edit, date: '2026-12-02' }, ctx, row)?.dayOrder,
    null,
    'another day: after its ordered ones',
  )
  const flipped = toggleCleared(row)
  assert.ok(typeof flipped !== 'string')
  assert.equal(flipped.cleared, 'uncleared')
  assert.equal(
    toggleCleared({ ...row, cleared: 'reconciled' }),
    '已對帳的交易不能改核對狀態',
  )
  const shared = rowFromTransaction({ ...tx, sharedExpenseId: 'x' }, bank)
  assert.equal(
    phoneLocked(shared, ctx, new Set()),
    '分帳產生的交易請到分帳頁修改',
  )
  const opening = rowFromTransaction({ ...tx, isOpening: true }, bank)
  assert.equal(phoneLocked(opening, ctx, new Set()), '期初餘額請在電腦上修改')

  // Cards: a transfer shown on both accounts is one card, where money left.
  const transfer = rowsFromTransactions(
    [
      {
        ...tx,
        id: 'move',
        payeeName: null,
        entries: [
          {
            ...tx.entries[0],
            id: 'm1',
            accountId: cash,
            categoryId: null,
            amount: 500,
          },
          {
            ...tx.entries[0],
            id: 'm2',
            accountId: bank,
            categoryId: null,
            amount: -500,
          },
        ],
      },
      { ...tx, date: '2026-12-03' },
    ],
    [bank, cash],
  )
  const cards = cardRows(transfer)
  assert.deepEqual(
    cards.map((r) => [r.id, r.accountId]),
    [
      ['saved', bank],
      ['move', bank],
    ],
  )
  assert.deepEqual(
    cardDays(cards).map((d) => [d.date, d.rows.length, d.total]),
    [
      ['2026-12-03', 1, -85],
      ['2026-12-01', 1, -500],
    ],
  )
}

// ---------- one tap away (ADR-234)
{
  const more: Context = {
    ...ctx,
    categories: new Map([
      cat('dine', '餐飲', 'expense'),
      cat('lunch', '餐飲/午餐', 'expense'),
      cat('bus', '交通', 'expense'),
      cat('gone', '舊的', 'expense', { archived: true }),
      cat('pay', '薪水', 'income'),
      cat('fix', '餘額調整', 'expense', { isSystem: true }),
    ]),
  }
  const known = [
    { name: '便當', lastCategoryId: 'lunch', transactionCount: 9 },
    { name: '捷運', lastCategoryId: 'bus', transactionCount: 12 },
    { name: '公司', lastCategoryId: 'pay', transactionCount: 20 },
    { name: '麵店', lastCategoryId: 'lunch', transactionCount: 4 },
    { name: '舊店', lastCategoryId: 'gone', transactionCount: 30 },
    { name: '沒用過', lastCategoryId: 'bus', transactionCount: 0 },
    { name: '沒類別', lastCategoryId: null, transactionCount: 30 },
  ]
  const fresh = newEntry('s', '2026-12-01', bank)
  const names = (x: QuickEntry, n = 5) =>
    payeeSuggestions(x, known, more, n).map((p) => p.name)
  assert.deepEqual(names(fresh), ['捷運', '便當', '麵店'])
  assert.deepEqual(names(fresh, 2), ['捷運', '便當'])
  assert.deepEqual(names({ ...fresh, direction: 'in' }), ['公司'])
  assert.deepEqual(names({ ...fresh, payee: '便當' }), [], 'one is picked')
  assert.deepEqual(names({ ...fresh, transferTo: cash }), [])

  assert.deepEqual(frequentCategories(known, more, 'out', 1), ['lunch'])
  assert.deepEqual(
    frequentCategories(known, more, 'out', 2),
    [],
    'no shortcut to everything',
  )

  assert.deepEqual(
    categoryCells([...more.categories.values()]).map((c) => [c.group, c.name]),
    [
      ['餐飲', '餐飲'],
      ['餐飲', '午餐'],
      ['支出', '交通'],
      ['支出', '舊的'],
      ['收入', '薪水'],
      ['調整餘額', '餘額調整'],
    ],
  )
}

// ---------- a transfer's two sides
{
  const out = newEntry('t', '2026-12-01', bank)
  const paid = chooseSide(out, 'to', cash, ctx)
  assert.deepEqual(transferSides(paid), { from: bank, to: cash })
  assert.equal(paid.accountId, bank)
  assert.deepEqual(
    transferSides(chooseSide(paid, 'from', cash, ctx)),
    { from: cash, to: bank },
    'the account of the other side changes places',
  )
  assert.deepEqual(
    transferSides(chooseSide(out, 'to', bank, ctx)),
    { from: null, to: bank },
    'an empty side stays empty',
  )
  const got: QuickEntry = { ...paid, direction: 'in' }
  assert.deepEqual(transferSides(got), { from: cash, to: bank })
  assert.deepEqual(transferSides(chooseSide(got, 'from', loan, ctx)), {
    from: loan,
    to: bank,
  })
}

console.log('quick-entry: ok')
