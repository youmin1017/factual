import assert from 'node:assert/strict'
import {
  NEW,
  accept,
  actionOf,
  brandChoices,
  brandParts,
  carrierAccount,
  carrierChanges,
  carrierWants,
  choiceText,
  companyTitle,
  confirmsPayment,
  defaultItemsNote,
  inShow,
  invoiceBatch,
  invoiceCellText,
  invoiceFacts,
  invoiceLines,
  invoiceProblem,
  isBrandGuess,
  isChanged,
  isShown,
  issuedText,
  itemAmountText,
  mergeSaved,
  parsePeriod,
  patchBrand,
  patchPart,
  patchSplit,
  payerChanged,
  periodText,
  pickTransaction,
  recordTexts,
  registerLink,
  shiftPeriod,
  sourceText,
  splitChoices,
  splitParties,
  statusText,
  takeBack,
  togetherIds,
  toggleDismiss,
  toggleItemsNote,
  transactionOptions,
  withCarrierAccount,
} from './invoices.ts'
import type {
  Invoice,
  InvoiceContext,
  InvoiceLine,
  SplitParty,
} from './invoices.ts'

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
      {
        id: 'car-phone',
        type: '3J0002',
        name: '',
        accountId: null as string | null,
        invoices: 3,
        lastDate: '2026-11-05' as string | null,
      },
    ],
    [
      'car-store',
      {
        id: 'car-store',
        type: 'EK0002',
        name: '會員卡',
        accountId: null,
        invoices: 0,
        lastDate: null,
      },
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
  numbers: [] as Array<string>,
  score: 0,
  unconfirmed: false,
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
    together: [],
    candidates: [],
    others: [],
    brand: '大大',
    brands: [],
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

// Cells: the brand, and the company when it says otherwise; items with
// quantities, the suggestion in 交易, guesses in the new transaction's parts.
const cell = (l: InvoiceLine, c: Parameters<typeof invoiceCellText>[1]) =>
  invoiceCellText(l, c, ctx)
assert.equal(cell(unrecorded, 'date'), '11/05')
assert.equal(cell(unrecorded, 'brand'), '大大', 'the company is the brand')
const [branded] = invoiceLines([
  invoice({
    id: 'inv-6',
    sellerName: '澐怡商行',
    brand: '果果迪',
    brands: ['果果迪', '果果迪外送'],
  }),
])
assert.deepEqual(brandParts(branded), { brand: '果果迪', company: '澐怡商行' })
assert.equal(cell(branded, 'brand'), '果果迪 澐怡商行')
assert.equal(isBrandGuess(branded), false, 'learned: not a guess')
assert.equal(isBrandGuess(unrecorded), true)
assert.equal(
  companyTitle(unrecorded.base),
  '大大股份有限公司信義分公司　統編 12345678',
)
assert.deepEqual(
  brandChoices(branded, ['大大', '果果迪']).map((o) => [o.value, o.hint]),
  [
    ['果果迪', '這家公司'],
    ['果果迪外送', '這家公司'],
    ['大大', undefined],
  ],
  "the company's brands first, then the payees",
)
assert.equal(cell(unrecorded, 'items'), '牛奶 ×2、麵包')
assert.equal(cell(unrecorded, 'amount'), '1,280')
assert.equal(issuedText(unrecorded.base), '11/05 18:00', 'in Taiwan')
assert.equal(itemAmountText(1200), '1,200')
assert.equal(itemAmountText(-12.5), '-12.5')

// The panel under the list: where it is recorded or would be (ADR-255).
assert.deepEqual(recordTexts(unrecorded, ctx), [
  '沒有相符的交易',
  '採用建議會新增：大大 · 玉山卡 · 飲食',
])
assert.deepEqual(recordTexts(suggested, ctx), [
  '有相符交易：11/05 大大超市 · 玉山卡',
  '這筆付了 80',
])
assert.deepEqual(recordTexts({ ...unrecorded, on: NEW }, ctx), [
  '新增交易：大大 · 玉山卡 · 飲食',
  '備註：用品項',
])
assert.deepEqual(
  recordTexts(
    invoiceLines([
      invoice({
        status: 'recorded',
        amount: 80,
        transaction: {
          ...tx('tx-9', '2026-11-04', '大大超市'),
          categoryId: food,
          note: ' 早餐 ',
          numbers: ['AB00000001', 'AB00000002'],
        },
      }),
    ])[0],
    ctx,
  ),
  [
    '記在 11/04 大大超市 · 玉山卡',
    '類別：飲食',
    '同一筆還有 AB00000002',
    '備註：早餐',
  ],
)
assert.deepEqual(recordTexts({ ...recorded, on: null }, ctx), [
  '從交易拿掉號碼，交易留著',
])
assert.deepEqual(recordTexts(dismissed, ctx), ['不記錄'])
assert.deepEqual(recordTexts(elsewhere, ctx), ['記在公司帳'])
assert.equal(cell(unrecorded, 'carrier'), '手機條碼')
assert.equal(cell(suggested, 'transaction'), '11/05 大大超市 · 玉山卡')
assert.equal(cell(unrecorded, 'account'), '玉山卡')
assert.equal(cell(unrecorded, 'category'), '飲食')
assert.equal(
  cell(recorded, 'account'),
  '玉山卡',
  "a recorded line shows its transaction's account (ADR-230)",
)
assert.equal(
  cell(recorded, 'category'),
  '',
  'a transaction without a category shows none, not the guess',
)
const [recordedOnBank] = invoiceLines([
  invoice({
    id: 'inv-6',
    status: 'recorded',
    transaction: {
      ...tx('tx-8', '2026-11-04', '大大超市', bank),
      categoryId: food,
    },
  }),
])
assert.equal(cell(recordedOnBank, 'account'), '台新')
assert.equal(cell(recordedOnBank, 'category'), '飲食')
assert.equal(
  cell(pickTransaction(suggested, 'tx-2') as InvoiceLine, 'account'),
  '玉山卡',
  "a candidate picked shows that transaction's account",
)
assert.deepEqual(
  invoiceFacts(recordedOnBank, ctx),
  {
    number: 'AB00000001',
    date: '2026-11-05',
    amount: 1280,
    brands: ['大大', '大大', '大大超市'],
    sellerName: '大大股份有限公司信義分公司',
    sellerTaxId: '12345678',
    items: '牛奶 ×2、麵包',
    carrier: '手機條碼',
    status: 'recorded',
    accountId: bank,
    categoryId: food,
  },
  'what the filter finds a line by: what its cells show',
)
assert.equal(
  invoiceFacts(suggested, ctx).brands.at(-1),
  '大大超市',
  "the suggestion's payee",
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
  payee: undefined,
  itemsNote: true,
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
  itemsNote: true,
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
    [NEW, '用帳戶、類別兩欄'],
    ['none', '忽略'],
  ],
)
assert.equal(transactionOptions(recorded, ctx).at(-1)?.label, '拿掉號碼')

// Purchases of another amount, last, to pick by hand (ADR-232): an Uber
// order paid less than the restaurant's invoice after a coupon.
const [coupon] = invoiceLines([
  invoice({
    id: 'inv-7',
    others: [
      { ...tx('tx-uber', '2026-11-05', 'Uber Eats'), paid: 280 },
      {
        ...tx('tx-more', '2026-11-06', ''),
        paid: 1_250,
        numbers: ['ZZ00000001'],
      },
    ],
  }),
])
assert.deepEqual(
  transactionOptions(coupon, ctx).map((o) => [o.value, o.hint]),
  [
    [NEW, '用帳戶、類別兩欄'],
    ['none', '忽略'],
    ['tx-uber', '金額不同 · 付 280'],
    ['tx-more', '金額不同 · 付 1,250，已有 1 張'],
  ],
)
const onUber = pickTransaction(coupon, 'tx-uber') as InvoiceLine
assert.equal(onUber.on, 'tx-uber')
assert.equal(statusText(onUber), '將記到交易')
assert.equal(cell(onUber, 'transaction'), '11/05 Uber Eats · 玉山卡')
assert.deepEqual(
  [actionOf(onUber)?.action, actionOf(onUber)?.transactionId],
  ['link', 'tx-uber'],
  'linked as any candidate is',
)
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
assert.equal(typeof patchPart(recorded, 'account', '台新', ctx), 'string')
assert.equal(
  (patchPart(off, 'account', '台新', ctx) as InvoiceLine).on,
  NEW,
  'once its number is off it can be recorded anew',
)

// The brand (ADR-215): typed without changing what the line does; empty
// is the server's again.
const named = patchBrand(unrecorded, ' 大大超市 ') as InvoiceLine
assert.equal(named.brand, '大大超市')
assert.equal(named.on, null)
assert.equal(statusText(named), '將改品牌')
assert.equal(actionOf(named), null, 'not recorded: no action')
assert.equal(isChanged(patchBrand(named, '') as InvoiceLine), false)
assert.equal(typeof patchBrand(elsewhere, '小店'), 'string')
assert.equal(typeof patchBrand(unrecorded, '店'.repeat(65)), 'string')
// On a recorded line it renames the transaction's payee.
const renamed = patchBrand(recorded, '大大超市信義') as InvoiceLine
assert.deepEqual(actionOf(renamed), {
  invoiceId: 'inv-3',
  action: 'link',
  transactionId: 'tx-9',
  payee: '大大超市信義',
  itemsNote: false,
})
// Linking sends the brand typed, or the server's for a transaction
// without a payee; a payee of its own is kept.
assert.equal(
  (actionOf({ ...named, on: 'tx-1' }) as { payee?: string }).payee,
  '大大超市',
)
assert.equal(
  (actionOf({ ...suggested, on: 'tx-2' }) as { payee?: string }).payee,
  '大大',
)

// 品項→備註 (ADR-218): ticked for a new transaction and for one linked
// now whose note is empty; never for a line staying as it is.
assert.equal(defaultItemsNote(made), true)
assert.equal(defaultItemsNote(took), true)
assert.equal(defaultItemsNote(recorded), false)
const [noted] = invoiceLines([
  invoice({
    id: 'inv-7',
    status: 'suggested',
    suggestion: 'tx-3',
    candidates: [{ ...tx('tx-3', '2026-11-05', '大大'), note: '早餐' }],
  }),
])
const linked = accept(noted) as InvoiceLine
assert.equal(defaultItemsNote(linked), false, "the owner's note is kept")
assert.equal(cell(linked, 'itemsNote'), '')
const asNote = toggleItemsNote(linked) as InvoiceLine
assert.equal(asNote.itemsNote, true)
assert.equal(cell(asNote, 'itemsNote'), '✓')
assert.equal((actionOf(asNote) as { itemsNote?: boolean }).itemsNote, true)
assert.equal(
  (toggleItemsNote(asNote) as InvoiceLine).itemsNote,
  null,
  'back to the default',
)
assert.equal(
  typeof toggleItemsNote(unrecorded),
  'string',
  'not on a transaction',
)
const rewrite = toggleItemsNote(recorded) as InvoiceLine
assert.equal(statusText(rewrite), '將寫入品項')
assert.deepEqual(actionOf(rewrite), {
  invoiceId: 'inv-3',
  action: 'link',
  transactionId: 'tx-9',
  payee: undefined,
  itemsNote: true,
})
assert.equal(
  typeof toggleItemsNote({ ...made, base: { ...made.base, items: [] } }),
  'string',
  'no items',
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

// The batch: one action per changed line, the brands of lines not
// recorded now, and the carriers' accounts.
assert.deepEqual(
  invoiceBatch(
    [unrecorded, took, gone, { ...named, id: 'inv-8' }, renamed],
    new Map([['car-store', bank]]),
  ),
  {
    actions: [
      {
        invoiceId: 'inv-2',
        action: 'link',
        transactionId: 'tx-1',
        payee: undefined,
        itemsNote: true,
      },
      { invoiceId: 'inv-1', action: 'dismiss' },
      {
        invoiceId: 'inv-3',
        action: 'link',
        transactionId: 'tx-9',
        payee: '大大超市信義',
        itemsNote: false,
      },
    ],
    brands: [{ invoiceId: 'inv-8', payee: '大大超市' }],
    carriers: [{ carrierId: 'car-store', accountId: bank }],
  },
)

// Invoices suggested together (ADR-217): A takes the others too.
const pair = invoiceLines([
  invoice({
    id: 'inv-a',
    number: 'AB00000011',
    status: 'suggested',
    suggestion: 'tx-1',
    together: ['AB00000012'],
    candidates: [tx('tx-1', '2026-11-05', '優食')],
  }),
  invoice({
    id: 'inv-b',
    number: 'AB00000012',
    status: 'suggested',
    suggestion: 'tx-1',
    together: ['AB00000011'],
    candidates: [tx('tx-1', '2026-11-05', '優食')],
  }),
  invoice({ id: 'inv-c', number: 'AB00000013' }),
])
assert.deepEqual(togetherIds(pair, pair[0]), ['inv-b'])
assert.deepEqual(togetherIds(pair, pair[2]), [])
assert.equal(statusText(pair[0]), '2 張合計相符')
assert.equal(transactionOptions(pair[0], ctx)[0].hint, '和 1 張合計相符')
const [carrying] = invoiceLines([
  invoice({
    id: 'inv-d',
    status: 'suggested',
    suggestion: 'tx-4',
    candidates: [
      { ...tx('tx-4', '2026-11-05', '優食'), numbers: ['AB00000099'] },
    ],
  }),
])
assert.equal(transactionOptions(carrying, ctx)[0].hint, '加到這筆（已有 1 張）')
assert.equal(statusText(accept(carrying) as InvoiceLine), '將加到交易')

// :show keeps what is to do, and anything changed.
assert.equal(isShown(unrecorded, 'todo'), true)
assert.equal(isShown(recorded, 'todo'), false)
assert.equal(isShown(off, 'todo'), true)
assert.equal(isShown(elsewhere, 'done'), true)
assert.equal(isShown(dismissed, 'ignored'), true)
assert.equal(isShown(dismissed, 'todo'), false)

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
assert.equal(cell(dismissed, 'account'), '')
assert.equal(cell(unrecorded, 'account'), '玉山卡')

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

// ---------- shared with a friend or a group (ADR-222)

// Only friends and groups recorded in this budget, groups first, no
// archived group.
type Friend = Parameters<typeof splitParties>[1][number]
type Group = Parameters<typeof splitParties>[2][number]
const parties = splitParties(
  'b-1',
  [
    { id: 'u-ming', displayName: '小明', budgetId: 'b-1' },
    { id: 'u-hua', displayName: '小華', budgetId: 'b-2' },
    { id: 'u-trip', displayName: '花蓮', budgetId: 'b-1' },
  ] as Array<Friend>,
  [
    { id: 'g-trip', name: '花蓮', budgetId: 'b-1', archived: false },
    { id: 'g-old', name: '舊團', budgetId: 'b-1', archived: true },
    { id: 'g-work', name: '同事', budgetId: 'b-2', archived: false },
  ] as Array<Group>,
)
assert.deepEqual(
  parties.map((p) => `${p.kind}:${p.name}`),
  ['group:花蓮', 'friend:小明', 'friend:花蓮'],
)
assert.deepEqual(splitChoices(parties)[0], {
  value: 'group:g-trip',
  label: '花蓮',
  hint: '群組',
})
const ming: SplitParty = parties[1]

// Picking or typing a friend makes the line a new shared expense.
const shared = patchSplit(unrecorded, 'friend:u-ming', parties) as InvoiceLine
assert.equal(shared.on, NEW)
assert.deepEqual(shared.split, ming)
assert.deepEqual(patchSplit(unrecorded, '小明', parties), shared)
assert.equal(
  patchSplit(unrecorded, '花蓮', parties),
  '有不只一個叫「花蓮」，從清單選',
)
assert.equal(
  patchSplit(unrecorded, '小華', parties),
  '這個帳本沒有叫「小華」的朋友或群組',
)
assert.equal(
  patchSplit(recorded, '小明', parties),
  '已記錄的發票：dd 拿掉號碼才能另外記成分帳',
)
// Emptied: a new transaction of the caller's own.
const own = patchSplit(shared, '', parties) as InvoiceLine
assert.equal(own.on, NEW)
assert.equal(own.split, null)

assert.equal(statusText(shared), '將新增分帳')
assert.equal(invoiceCellText(shared, 'transaction', ctx), '新增分帳')
assert.equal(invoiceCellText(shared, 'split', ctx), '小明')
assert.equal(invoiceCellText(unrecorded, 'split', ctx), '')
assert.equal(choiceText(shared, ctx), '新增分帳：大大 · 和小明 · 玉山卡 · 飲食')
assert.deepEqual(
  transactionOptions(shared, ctx).find((o) => o.value === NEW),
  { value: NEW, label: '新增分帳', hint: '和小明' },
)

// What :w sends: the friend or the group, the payee, account, category.
assert.deepEqual(actionOf(shared), {
  invoiceId: 'inv-1',
  action: 'split',
  friendId: 'u-ming',
  payee: '大大',
  accountId: card,
  categoryId: food,
  itemsNote: true,
})
const inGroup = patchSplit(unrecorded, 'group:g-trip', parties) as InvoiceLine
assert.equal(actionOf(inGroup)?.groupId, 'g-trip')
assert.equal(actionOf(inGroup)?.friendId, undefined)
// A brand typed goes with the expense, not into brands.
const sharedRenamed = patchBrand(shared, '大大超市') as InvoiceLine
assert.deepEqual(invoiceBatch([sharedRenamed]).brands, [])
assert.equal(invoiceBatch([sharedRenamed]).actions?.[0]?.payee, '大大超市')

// The caller pays from an account on the budget, with a category for
// their share.
assert.equal(invoiceProblem(shared, ctx), null)
assert.equal(
  invoiceProblem({ ...shared, accountId: null }, ctx),
  '分帳要有付款的帳戶',
)
assert.equal(
  invoiceProblem({ ...shared, accountId: loan }, ctx),
  '分帳要從預算內的帳戶付款',
)
assert.equal(
  invoiceProblem({ ...shared, categoryId: null }, ctx),
  '分帳要有類別（你那一份的）',
)

// Choosing something else lets go of whom it was shared with.
const sharedSuggested = patchSplit(suggested, '小明', parties) as InvoiceLine
assert.equal((accept(sharedSuggested) as InvoiceLine).split, null)
assert.equal((pickTransaction(shared, 'none') as InvoiceLine).split, null)
assert.equal((toggleDismiss(shared) as InvoiceLine).split, null)
assert.deepEqual((pickTransaction(shared, NEW) as InvoiceLine).split, ming)

// ---------- a payment someone else recorded, still to confirm (ADR-223)

const suspense = 'acc-suspense'
const confirmCtx: InvoiceContext = {
  ...ctx,
  accounts: new Map([
    ...ctx.accounts,
    [
      suspense,
      {
        id: suspense,
        name: '待確認付款',
        onBudget: true,
        closed: false,
        splitting: 'suspense',
      },
    ],
  ]),
}
const taxiTx = {
  ...tx('tx-taxi', '2026-11-05', '大車隊', suspense),
  unconfirmed: true,
}
const [taxiLine] = invoiceLines([
  invoice({
    id: 'inv-taxi',
    status: 'suggested',
    suggestion: 'tx-taxi',
    candidates: [taxiTx],
  }),
])
assert.equal(confirmsPayment(taxiLine), false, 'nothing chosen yet')
// Accepting it names the guessed account as the one that paid.
const takenTaxi = accept(taxiLine) as InvoiceLine
assert.equal(confirmsPayment(takenTaxi), true)
assert.equal(statusText(takenTaxi), '將記到並確認')
assert.equal(invoiceCellText(takenTaxi, 'account', confirmCtx), '玉山卡')
assert.equal(
  choiceText(takenTaxi, confirmCtx),
  '記到 11/05 大車隊 · 待確認付款，從玉山卡付款',
)
assert.deepEqual(actionOf(takenTaxi), {
  invoiceId: 'inv-taxi',
  action: 'link',
  transactionId: 'tx-taxi',
  payee: undefined,
  accountId: card,
  itemsNote: true,
})
// Typing 帳戶 changes the account that paid and keeps the link.
const byBank = patchPart(
  takenTaxi,
  'account',
  '台新',
  confirmCtx,
) as InvoiceLine
assert.equal(byBank.on, 'tx-taxi')
assert.equal(byBank.accountId, bank)
// Emptied, it stays to confirm.
const unnamed = patchPart(takenTaxi, 'account', '', confirmCtx) as InvoiceLine
assert.equal(unnamed.on, 'tx-taxi')
assert.equal(actionOf(unnamed)?.accountId, undefined)
assert.equal(statusText(unnamed), '將記到交易')
// Off the budget it cannot have paid.
assert.equal(
  invoiceProblem({ ...takenTaxi, accountId: loan }, confirmCtx),
  '付款帳戶要是預算內的帳戶',
)
assert.equal(invoiceProblem(takenTaxi, confirmCtx), null)

// Recorded on it without an account: nothing named until typed.
const [taxiRecorded] = invoiceLines([
  invoice({ id: 'inv-taxi', status: 'recorded', transaction: taxiTx }),
])
assert.equal(taxiRecorded.accountId, null)
assert.equal(isChanged(taxiRecorded), false)
assert.equal(statusText(taxiRecorded), '待確認付款')
const confirmed = patchPart(
  taxiRecorded,
  'account',
  '玉山卡',
  confirmCtx,
) as InvoiceLine
assert.equal(payerChanged(confirmed), true)
assert.equal(statusText(confirmed), '將確認付款')
assert.deepEqual(actionOf(confirmed), {
  invoiceId: 'inv-taxi',
  action: 'link',
  transactionId: 'tx-taxi',
  payee: undefined,
  accountId: card,
  itemsNote: false,
})
// An ordinary transaction takes no account: typing 帳戶 makes a new one.
assert.equal(
  (
    patchPart(
      accept(suggested) as InvoiceLine,
      'account',
      '台新',
      confirmCtx,
    ) as InvoiceLine
  ).on,
  NEW,
)

console.log('invoices: ok')
