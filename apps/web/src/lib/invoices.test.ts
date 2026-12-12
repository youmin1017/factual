import assert from 'node:assert/strict'
import {
  NEW,
  accept,
  actionOf,
  carrierAccount,
  carrierChanges,
  carrierWants,
  choiceText,
  inShow,
  invoiceBatch,
  invoiceCellText,
  invoiceLines,
  invoiceProblem,
  isChanged,
  isShown,
  mergeSaved,
  parsePeriod,
  parseShow,
  patchPart,
  periodText,
  pickTransaction,
  registerLink,
  sellerText,
  shiftPeriod,
  sourceText,
  statusText,
  takeBack,
  toggleDismiss,
  transactionOptions,
  withCarrierAccount,
} from './invoices.ts'
import type { Invoice, InvoiceContext, InvoiceLine } from './invoices.ts'

const card = 'acc-card'
const bank = 'acc-bank'
const loan = 'acc-loan'
const food = 'cat-food'

const ctx: InvoiceContext = {
  accounts: new Map([
    [card, { id: card, name: '玉山卡', onBudget: true, closed: false }],
    [bank, { id: bank, name: '台新', onBudget: true, closed: false }],
    [loan, { id: loan, name: '車貸', onBudget: false, closed: false }],
    [
      'acc-friend',
      {
        id: 'acc-friend',
        name: '小明',
        onBudget: true,
        closed: false,
        splitting: 'friend',
      },
    ],
  ]),
  categories: new Map([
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
    [
      'cat-open',
      {
        id: 'cat-open',
        path: '期初餘額',
        name: '期初餘額',
        kind: 'income',
        archived: false,
        isSystem: true,
      },
    ],
  ]),
  minorUnits: 0,
  carriers: new Map([
    [
      'car-phone',
      { id: 'car-phone', type: '3J0002', name: '', accountId: null },
    ],
    [
      'car-store',
      { id: 'car-store', type: 'EK0002', name: '會員卡', accountId: null },
    ],
  ]),
}

const tx = (id: string, date: string, payee: string, account = card) => ({
  id,
  date,
  payee,
  accountId: account,
  note: '',
  paid: 80,
  score: 0,
})

function invoice(over: Partial<Invoice>): Invoice {
  return {
    id: 'inv-1',
    number: 'AB00000001',
    issuedAt: '2026-11-05T10:00:00Z',
    date: '2026-11-05',
    amount: 1280,
    currency: 'TWD',
    prize: 0,
    sellerTaxId: '12345678',
    sellerName: '大大股份有限公司信義分公司',
    sellerBrand: '',
    carrierId: 'car-phone',
    items: [
      { name: '牛奶', quantity: 2, amount: 100 },
      { name: '麵包', quantity: 1, amount: 30 },
    ],
    status: 'unrecorded',
    transaction: null,
    elsewhere: null,
    suggestion: null,
    candidates: [],
    guess: {
      payee: '大大',
      accountId: card,
      categoryId: food,
      note: '牛奶、麵包',
    },
    ...over,
  }
}

const [unrecorded] = invoiceLines([invoice({})])
const [suggested] = invoiceLines([
  invoice({
    id: 'inv-2',
    status: 'suggested',
    suggestion: 'tx-1',
    candidates: [
      tx('tx-1', '2026-11-05', '大大超市'),
      tx('tx-2', '2026-11-07', ''),
    ],
  }),
])
const [recorded] = invoiceLines([
  invoice({
    id: 'inv-3',
    status: 'recorded',
    transaction: tx('tx-9', '2026-11-04', '大大超市'),
  }),
])
const [dismissed] = invoiceLines([
  invoice({ id: 'inv-4', status: 'dismissed' }),
])
const [elsewhere] = invoiceLines([
  invoice({ id: 'inv-5', status: 'elsewhere', elsewhere: '公司帳' }),
])

// Loaded lines are what is saved.
assert.equal(recorded.on, 'tx-9')
assert.equal(dismissed.dismissed, true)
for (const l of [unrecorded, suggested, recorded, dismissed, elsewhere])
  assert.equal(isChanged(l), false)
assert.equal(statusText(unrecorded), '未記錄')
assert.equal(statusText(suggested), '有相符交易')
assert.equal(statusText(recorded), '已記錄')
assert.equal(statusText(elsewhere), '記在公司帳')

// Cells: the shop by its name before 有限公司, items with quantities, the
// suggestion in 交易, guesses in the new transaction's parts.
const cell = (l: InvoiceLine, c: Parameters<typeof invoiceCellText>[1]) =>
  invoiceCellText(l, c, ctx)
assert.equal(cell(unrecorded, 'date'), '11/05')
assert.equal(cell(unrecorded, 'seller'), '大大')
assert.equal(sellerText(invoice({ sellerBrand: '大大超市' })), '大大超市')
assert.equal(cell(unrecorded, 'items'), '牛奶 ×2、麵包')
assert.equal(cell(unrecorded, 'amount'), '1,280')
assert.equal(cell(unrecorded, 'carrier'), '手機條碼')
assert.equal(cell(suggested, 'transaction'), '11/05 大大超市 · 玉山卡')
assert.equal(cell(unrecorded, 'account'), '玉山卡')
assert.equal(cell(unrecorded, 'category'), '飲食')
assert.equal(
  cell(recorded, 'payee'),
  '',
  'a recorded line has no new transaction',
)
assert.equal(cell(elsewhere, 'transaction'), '記在公司帳')

// A: the suggestion, else a new transaction from the guesses.
const took = accept(suggested) as InvoiceLine
assert.equal(took.on, 'tx-1')
assert.equal(statusText(took), '將記到交易')
assert.deepEqual(actionOf(took), {
  invoiceId: 'inv-2',
  action: 'link',
  transactionId: 'tx-1',
})
const made = accept(unrecorded) as InvoiceLine
assert.equal(made.on, NEW)
assert.equal(cell(made, 'transaction'), '新增交易')
assert.deepEqual(actionOf(made), {
  invoiceId: 'inv-1',
  action: 'create',
  payee: '大大',
  accountId: card,
  categoryId: food,
  note: '牛奶、麵包',
})
assert.equal(typeof accept(recorded), 'string')
assert.equal(
  (accept(dismissed) as InvoiceLine).dismissed,
  false,
  'accepting brings it back',
)

// x dismisses and brings back; a recorded one is not dismissed.
const gone = toggleDismiss(unrecorded) as InvoiceLine
assert.deepEqual(actionOf(gone), { invoiceId: 'inv-1', action: 'dismiss' })
assert.equal(isChanged(toggleDismiss(gone) as InvoiceLine), false)
assert.deepEqual(actionOf(toggleDismiss(dismissed) as InvoiceLine), {
  invoiceId: 'inv-4',
  action: 'restore',
})
assert.equal(typeof toggleDismiss(recorded), 'string')

// dd: a choice goes back; a recorded number comes off.
assert.equal(isChanged(takeBack(took) as InvoiceLine), false)
const off = takeBack(recorded) as InvoiceLine
assert.equal(statusText(off), '將拿掉號碼')
assert.deepEqual(actionOf(off), { invoiceId: 'inv-3', action: 'unlink' })
assert.equal(isChanged(takeBack(off) as InvoiceLine), false)
assert.equal(typeof takeBack(unrecorded), 'string')

// The 交易 cell's list: candidates, a new one, none.
const options = transactionOptions(suggested, ctx)
assert.deepEqual(
  options.map((o) => [o.value, o.hint]),
  [
    ['tx-1', '相符'],
    ['tx-2', undefined],
    [NEW, '用右邊三欄'],
    ['none', '忽略'],
  ],
)
assert.equal(transactionOptions(recorded, ctx).at(-1)?.label, '拿掉號碼')
assert.equal((pickTransaction(suggested, 'tx-2') as InvoiceLine).on, 'tx-2')
assert.equal(
  (pickTransaction(suggested, 'none') as InvoiceLine).dismissed,
  true,
)
assert.equal(
  (pickTransaction(recorded, 'none') as InvoiceLine).dismissed,
  false,
  'a recorded one only loses its number',
)
assert.equal(typeof pickTransaction(suggested, 'tx-elsewhere'), 'string')

// Typing a part makes it a new transaction; names are checked.
const typed = patchPart(suggested, 'account', '台新', ctx) as InvoiceLine
assert.equal(typed.on, NEW)
assert.equal(typed.accountId, bank)
assert.equal(
  typeof patchPart(unrecorded, 'account', '小明', ctx),
  'string',
  'a friend account is not offered',
)
assert.equal(
  typeof patchPart(unrecorded, 'category', '期初餘額', ctx),
  'string',
  'nor a system category',
)
assert.equal(
  (patchPart(unrecorded, 'payee', ' 大大超市 ', ctx) as InvoiceLine).payee,
  '大大超市',
)
assert.equal(typeof patchPart(recorded, 'payee', 'x', ctx), 'string')
assert.equal(
  (patchPart(off, 'payee', '小店', ctx) as InvoiceLine).on,
  NEW,
  'once its number is off it can be recorded anew',
)

// What :w refuses: a new transaction without an account, or without a
// category on a budget account; an off-budget account needs none.
assert.equal(
  invoiceProblem({ ...made, accountId: null }, ctx),
  '新增交易要有帳戶',
)
assert.equal(
  invoiceProblem({ ...made, categoryId: null }, ctx),
  '預算內的帳戶要有類別',
)
assert.equal(
  invoiceProblem({ ...made, accountId: loan, categoryId: null }, ctx),
  null,
)
assert.equal(invoiceProblem(took, ctx), null)

// The batch: one action per changed line, and the carriers' accounts.
assert.deepEqual(
  invoiceBatch([unrecorded, took, gone], new Map([['car-store', bank]])),
  {
    actions: [
      { invoiceId: 'inv-2', action: 'link', transactionId: 'tx-1' },
      { invoiceId: 'inv-1', action: 'dismiss' },
    ],
    carriers: [{ carrierId: 'car-store', accountId: bank }],
  },
)

// :show keeps what is to do, and anything changed.
assert.equal(isShown(unrecorded, 'todo'), true)
assert.equal(isShown(recorded, 'todo'), false)
assert.equal(isShown(off, 'todo'), true)
assert.equal(isShown(elsewhere, 'done'), true)
assert.equal(isShown(dismissed, 'ignored'), true)
assert.equal(isShown(dismissed, 'todo'), false)
assert.equal(parseShow('all'), 'all')
assert.equal(parseShow('已忽略'), 'ignored')
assert.equal(parseShow('some'), null)

// After a save, lines changed meanwhile keep their choice over the new base.
const merged = mergeSaved(
  [
    invoice({}),
    invoice({
      id: 'inv-2',
      status: 'recorded',
      transaction: tx('tx-1', '2026-11-05', '大大超市'),
    }),
  ],
  [gone],
)
assert.equal(merged[0].dismissed, true)
assert.equal(merged[1].on, 'tx-1')
assert.equal(isChanged(merged[1]), false)

// Periods: two months named by the ROC year and the even month.
assert.equal(shiftPeriod('11512', 1), '11602')
assert.equal(shiftPeriod('11602', -1), '11512')
assert.equal(shiftPeriod('11504', -6), '11404')
assert.equal(periodText('11512'), '115年 11–12月')
assert.equal(parsePeriod('11510', '11512'), '11510')
assert.equal(parsePeriod('2026-03', '11512'), '11504')
assert.equal(parsePeriod('9', '11512'), '11510')
assert.equal(parsePeriod('11511', '11512'), null)
assert.equal(parsePeriod('13', '11512'), null)

// An invoice recorded elsewhere is not accepted again here by a key.
assert.equal(typeof accept(elsewhere), 'string')

// gx: the recorded transaction by its number, a candidate by its day.
assert.deepEqual(registerLink(recorded), {
  accountId: card,
  q: 'inv:AB00000001',
})
assert.deepEqual(registerLink(suggested), {
  accountId: card,
  q: 'date:2026-11-05',
})
assert.deepEqual(registerLink({ ...suggested, on: 'tx-2' }), {
  accountId: card,
  q: 'date:2026-11-07',
})
assert.equal(registerLink(unrecorded), null)
assert.equal(registerLink(made), null)

// Carriers: what :carrier wants against what is saved.
const carriers = [...ctx.carriers.values()]
const wants = carrierWants(carriers)
assert.equal(carrierChanges(wants, carriers).size, 0)
wants.set('car-store', bank)
assert.deepEqual([...carrierChanges(wants, carriers)], [['car-store', bank]])
wants.set('car-store', null)
assert.equal(
  carrierChanges(wants, carriers).size,
  0,
  'back as saved: nothing to send',
)
assert.deepEqual(carrierAccount('台新', ctx), { accountId: bank })
assert.deepEqual(carrierAccount(' ', ctx), { accountId: null })
assert.equal(
  typeof carrierAccount('小明', ctx),
  'string',
  'a friend account pays for nothing',
)

// What a choice does, for the phone.
assert.equal(choiceText(took, ctx), '記到 11/05 大大超市 · 玉山卡')
assert.equal(choiceText(gone, ctx), '不記錄')
assert.match(choiceText(made, ctx), /^新增交易：/)

// A dismissed line shows no new transaction's parts.
assert.equal(cell(dismissed, 'payee'), '')
assert.equal(cell(unrecorded, 'payee'), '大大')

// Counts are of what is saved; a line changed is shown in every list.
assert.equal(inShow(made.base, 'done'), false)
assert.equal(isShown(made, 'done'), true)
assert.equal(inShow(recorded.base, 'done'), true)
assert.equal(inShow(dismissed.base, 'todo'), false)

// :carrier: lines of the carrier still on the guessed account take its account.
const phoneLines = withCarrierAccount(
  [unrecorded, { ...made, accountId: bank }],
  'car-phone',
  loan,
)
assert.equal(
  phoneLines[0].accountId,
  loan,
  "still the guess: takes the carrier's account",
)
assert.equal(phoneLines[1].accountId, bank, 'typed: kept')
assert.equal(
  withCarrierAccount([unrecorded], 'car-phone', null)[0].accountId,
  card,
  'not a means of payment: the guess stays',
)
assert.equal(
  withCarrierAccount([unrecorded], 'car-store', bank)[0],
  unrecorded,
  'another carrier: untouched',
)

// The key in a sentence: connected, expiring soon, refused.
const source = {
  status: 'ok' as const,
  keyHint: 'abcd',
  expiresOn: '2027-03-01',
  error: '',
  syncedAt: null,
  invoices: 0,
  canSave: true,
}
const now = new Date(2026, 11, 12)
assert.deepEqual(sourceText(source, now), [
  '已連結發票存摺（金鑰 …abcd），2027-03-01 到期，還沒取得發票',
  'info',
])
assert.deepEqual(
  sourceText({ ...source, expiresOn: '2026-12-15' }, now)[0],
  '已連結發票存摺（金鑰 …abcd），3 天後到期，還沒取得發票',
)
assert.equal(
  sourceText({ ...source, expiresOn: '2026-12-15' }, now)[1],
  'error',
)
assert.equal(
  sourceText({ ...source, error: '連不上發票存摺' }, now)[1],
  'error',
)
assert.equal(sourceText({ ...source, status: 'invalid' }, now)[1], 'error')
assert.equal(
  sourceText({ ...source, status: 'none' }, now)[0],
  '還沒有連結發票存摺',
)

console.log('invoices: ok')
