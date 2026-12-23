import assert from 'node:assert/strict'
import {
  INVOICE_STATES,
  activityQuery,
  categoriesNamed,
  categoryWord,
  invoiceMatcher,
  matchedTotal,
  matcher,
  parseAmountTest,
  parseDates,
  parseQuery,
  payeeMatcher,
  queryCompletions,
  queryWord,
  termText,
  words,
} from './query.ts'
import type {
  InvoiceFacts,
  Query,
  QueryContext,
  QuerySources,
} from './query.ts'
import type { Transaction } from './register'

const today = new Date(2026, 11, 10) // 2026-12-10

function q(text: string): Query {
  const r = parseQuery(text, today)
  if ('error' in r) throw new Error(r.error)
  return r
}

// ---------- words

assert.deepEqual(words('cat:飲食  date:thismonth'), [
  'cat:飲食',
  'date:thismonth',
])
assert.deepEqual(words('cat:"飲食/外 食" 全聯'), ['cat:飲食/外 食', '全聯'])
assert.deepEqual(words('a　b'), ['a', 'b'], 'the full-width space splits')
assert.deepEqual(words(''), [])

// ---------- parsing

assert.deepEqual(q('cat:飲食').terms, [
  { field: 'cat', negate: false, value: '飲食' },
])
assert.equal(q('category:飲食').terms[0].field, 'cat', 'long names')
assert.equal(q('類別:飲食').terms[0].field, 'text', 'field names are English')
assert.ok('error' in parseQuery('date:本月', today), 'date words are English')
assert.equal(q('-cat:轉帳').terms[0].negate, true)
assert.equal(q('not:payee:全聯').terms[0].negate, true)
assert.equal(q('not:payee:全聯').terms[0].field, 'payee')
assert.deepEqual(
  q('全聯 晚餐').terms.map((t) => t.field),
  ['text', 'text'],
)
assert.equal(q('http://x').terms[0].field, 'text', 'unknown fields are text')
assert.deepEqual(q('').terms, [])
assert.ok('error' in parseQuery('cat:', today))
assert.ok('error' in parseQuery('date:yesteray', today))
assert.ok('error' in parseQuery('amt:abc', today))
assert.ok('error' in parseQuery('kind:支出', today))

// ---------- dates

assert.deepEqual(parseDates('2026', today), {
  from: '2026-01-01',
  to: '2026-12-31',
})
assert.deepEqual(parseDates('2026-02', today), {
  from: '2026-02-01',
  to: '2026-02-28',
})
assert.deepEqual(parseDates('2024/2', today), {
  from: '2024-02-01',
  to: '2024-02-29',
})
assert.deepEqual(parseDates('2026-11-05', today), {
  from: '2026-11-05',
  to: '2026-11-05',
})
assert.deepEqual(parseDates('2026Q3', today), {
  from: '2026-07-01',
  to: '2026-09-30',
})
assert.deepEqual(
  parseDates('2026-01..2026-03', today),
  { from: '2026-01-01', to: '2026-03-31' },
  'the end period is included',
)
assert.deepEqual(parseDates('2026-11..', today), {
  from: '2026-11-01',
  to: null,
})
assert.deepEqual(parseDates('..2026-03', today), {
  from: null,
  to: '2026-03-31',
})
assert.deepEqual(parseDates('thismonth', today), {
  from: '2026-12-01',
  to: '2026-12-31',
})
assert.deepEqual(parseDates('lastmonth', today), {
  from: '2026-11-01',
  to: '2026-11-30',
})
assert.deepEqual(parseDates('lastmonth', new Date(2026, 0, 3)), {
  from: '2025-12-01',
  to: '2025-12-31',
})
assert.deepEqual(parseDates('yesterday', new Date(2026, 2, 1)), {
  from: '2026-02-28',
  to: '2026-02-28',
})
assert.equal(parseDates('2026-13', today), null)
assert.equal(parseDates('2026-02-30', today), null)
assert.equal(parseDates('2026-03..2026-01', today), null)
assert.equal(parseDates('..', today), null)

// ---------- amounts

assert.deepEqual(parseAmountTest('>500'), {
  op: '>',
  value: 500,
  signed: false,
})
assert.deepEqual(parseAmountTest('-200'), {
  op: '=',
  value: -200,
  signed: true,
})
assert.deepEqual(parseAmountTest('<=1,000'), {
  op: '<=',
  value: 1000,
  signed: false,
})
assert.deepEqual(parseAmountTest('<0'), { op: '<', value: 0, signed: true })

// ---------- matching

const categories: QueryContext['categories'] = new Map([
  ['food', { path: '飲食', name: '飲食', kind: 'expense' }],
  ['out', { path: '飲食/外食', name: '外食', kind: 'expense' }],
  ['groc', { path: '飲食/食材', name: '食材', kind: 'expense' }],
  ['fuel', { path: '交通/加油', name: '加油', kind: 'expense' }],
  ['salary', { path: '薪水', name: '薪水', kind: 'income' }],
])
const ctx: QueryContext = {
  categories,
  labels: new Map([
    ['fuel', ['車']],
    ['out', []],
  ]),
  accounts: new Map([
    ['bank', { name: '台新銀行' }],
    ['card', { name: '國泰 CUBE' }],
    ['friend', { name: '小明' }],
  ]),
  minorUnits: 0,
}

assert.deepEqual(
  [...categoriesNamed('飲食', categories)].toSorted(),
  ['food', 'groc', 'out'],
  'a path takes what is under it',
)
assert.deepEqual([...categoriesNamed('外食', categories)], ['out'], 'a name')
assert.deepEqual(
  [...categoriesNamed('加', categories)],
  ['fuel'],
  'else part of a path',
)

let n = 0
function tx(
  date: string,
  payee: string | null,
  entries: Array<[string, string | null, number, string?]>,
  note = '',
): Transaction {
  const id = `t${++n}`
  return {
    id,
    date,
    payeeId: null,
    payeeName: payee,
    note,
    needsReview: false,
    isOpening: false,
    invoiceNumbers: [],
    entries: entries.map(([accountId, categoryId, amount, memo], i) => ({
      id: `${id}-${i}`,
      accountId,
      categoryId,
      amount,
      memo: memo ?? '',
      cleared: 'uncleared',
    })),
  }
}

const lunch = tx('2026-11-03', '八方雲集', [['card', 'out', -120]], '午餐')
const market = tx('2026-11-20', '全聯', [
  ['bank', 'groc', -800, '菜'],
  ['bank', 'fuel', -200, '雨刷'],
])
const pay = tx('2026-12-05', '公司', [['bank', 'salary', 50000]])
const cardPay = tx('2026-12-06', null, [
  ['bank', null, -3000],
  ['card', null, 3000],
])
// A shared expense: I paid 240, half is mine (ADR-106).
const shared = tx('2026-12-08', '火鍋', [
  ['friend', 'out', -120],
  ['card', null, -240],
  ['friend', null, 240],
])
const all = [lunch, market, pay, cardPay, shared]

function hits(text: string): Array<string> {
  const m = matcher(q(text), ctx)
  return all.filter((t) => m.transaction(t)).map((t) => t.id)
}

assert.deepEqual(
  hits(''),
  all.map((t) => t.id),
  'an empty query keeps all',
)
assert.deepEqual(hits('cat:飲食'), [lunch.id, market.id, shared.id])
assert.deepEqual(hits('cat:外食'), [lunch.id, shared.id])
assert.deepEqual(hits('cat:外食 cat:加油'), [lunch.id, market.id, shared.id])
assert.deepEqual(hits('label:車'), [market.id])
assert.deepEqual(hits('kind:expense'), [lunch.id, market.id, shared.id])
assert.deepEqual(hits('kind:Income'), [pay.id])
assert.deepEqual(hits('-kind:expense'), [pay.id, cardPay.id])
assert.deepEqual(hits('date:2026-11'), [lunch.id, market.id])
assert.deepEqual(hits('date:thismonth cat:飲食'), [shared.id])
assert.deepEqual(hits('payee:全聯'), [market.id])
assert.deepEqual(hits('note:雨刷'), [market.id], 'a memo is a note')
assert.deepEqual(hits('acct:國泰'), [lunch.id, cardPay.id, shared.id])
assert.deepEqual(hits('-cat:飲食'), [pay.id, cardPay.id])
assert.deepEqual(hits('amt:>1000'), [pay.id, cardPay.id])
assert.deepEqual(hits('amt:>0'), [pay.id, cardPay.id, shared.id], 'signed')
// Waiting for review (ADR-221): `is:review`, refused for other states.
const reviewed = { ...shared, needsReview: true }
assert.deepEqual(
  all
    .map((t) => (t === shared ? reviewed : t))
    .filter((t) => matcher(q('is:review'), ctx).transaction(t))
    .map((t) => t.id),
  [shared.id],
)
assert.match((parseQuery('is:done') as { error: string }).error, /is:review/)
assert.deepEqual(
  hits('cat:飲食 amt:>500'),
  [market.id],
  'entry words hold on one entry together',
)
assert.deepEqual(hits('cat:加油 amt:>500'), [], 'the 800 is not the fuel entry')
assert.deepEqual(hits('外食'), [lunch.id, shared.id], 'free text: category')
assert.deepEqual(hits('台新 菜'), [market.id], 'free words all hold')
assert.deepEqual(hits('-全聯 date:2026-11'), [lunch.id])

// The e-invoice numbers (ADR-209, ADR-217).
{
  const withInvoice = { ...lunch, invoiceNumbers: ['AB00000001', 'XY12345678'] }
  const m = (text: string) => {
    const x = matcher(q(text), ctx)
    return [withInvoice, market]
      .filter((t) => x.transaction(t))
      .map((t) => t.id)
  }
  assert.deepEqual(m('inv:XY12345678'), [lunch.id])
  assert.deepEqual(m('inv:xy1234'), [lunch.id], 'a part, case ignored')
  assert.deepEqual(m('inv:none'), [market.id])
  assert.deepEqual(m('inv:any'), [lunch.id])
  assert.deepEqual(m('-inv:any'), [market.id])
  assert.deepEqual(m('12345678'), [lunch.id], 'free text finds the number')
  assert.equal(q('invoice:none').terms[0].field, 'inv')
  assert.deepEqual(
    queryCompletions('inv:n', 5, {
      categories: [],
      labels: [],
      accounts: [],
      payees: [],
    }).options.map((o) => o.word),
    ['inv:none'],
  )
}

// What the query counts on the accounts shown: the budget page's 活動.
const onBudget = new Set(['bank', 'card', 'friend'])
assert.deepEqual(
  matchedTotal(matcher(q('cat:飲食'), ctx), all, onBudget),
  { count: 3, total: -120 - 800 - 120 },
  'my half of the shared expense',
)
assert.deepEqual(
  matchedTotal(matcher(q('date:thismonth'), ctx), all, onBudget),
  { count: 3, total: 50000 - 120 },
  'transfers between accounts shown net out',
)
assert.deepEqual(
  matchedTotal(matcher(q('date:thismonth'), ctx), all, new Set(['card'])),
  { count: 3, total: 3000 - 240 },
)

assert.deepEqual(
  matchedTotal(matcher(q('kind:expense date:2026-12'), ctx), all, onBudget),
  { count: 1, total: -120 },
  'the 支出 heading: every expense category',
)

// ---------- writing words

assert.equal(queryWord('cat', '飲食/外食'), 'cat:飲食/外食')
assert.equal(
  activityQuery('kind', 'expense', '2026-11'),
  'kind:expense date:2026-11',
)
assert.equal(queryWord('cat', '日常 用品'), 'cat:"日常 用品"')
assert.deepEqual(q(queryWord('cat', '日常 用品')).terms[0].value, '日常 用品')

// ---------- completion

const sources: QuerySources = {
  categories: ['飲食', '飲食/外食', '飲食/食材', '交通/加油', '日常 用品'],
  labels: ['車'],
  accounts: ['台新銀行', '國泰 CUBE'],
  payees: ['全聯', '全家', '八方雲集'],
}
const words_ = (text: string, caret = text.length) =>
  queryCompletions(text, caret, sources, today).options.map((o) => o.word)

assert.deepEqual(
  words_('').slice(0, 3),
  ['cat:', 'label:', 'kind:'],
  'every field when nothing is typed',
)
assert.deepEqual(words_('da'), ['date:'])
assert.ok(queryCompletions('da', 2, sources, today).options[0].field)
assert.deepEqual(words_('cat:飲'), [
  'cat:飲食',
  'cat:飲食/外食',
  'cat:飲食/食材',
])
assert.deepEqual(words_('cat:外'), ['cat:飲食/外食'], 'inside a path too')
assert.deepEqual(
  queryCompletions(
    'cat:fix',
    7,
    { ...sources, categories: ['Fixed/Car', 'Fixed'] },
    today,
  ).options.map((o) => o.word),
  ['cat:Fixed', 'cat:Fixed/Car'],
  'a parent first',
)
assert.deepEqual(words_('cat:日常'), ['cat:"日常 用品"'], 'quoted with a space')
assert.deepEqual(words_('payee:全'), ['payee:全聯', 'payee:全家'])
assert.deepEqual(words_('kind:'), ['kind:expense', 'kind:income'])
assert.deepEqual(words_('date:this'), ['date:thismonth', 'date:thisyear'])
assert.deepEqual(words_('date:2026-1').slice(0, 2), [
  'date:2026-12',
  'date:2026-11',
])
assert.deepEqual(words_('amt:'), [], 'amounts are typed')
assert.deepEqual(words_('is:'), ['is:review'])
assert.deepEqual(
  words_('全'),
  ['payee:全聯', 'payee:全家'],
  'a bare word offers the names it matches',
)
assert.deepEqual(
  words_('cat:飲食'),
  ['cat:飲食/外食', 'cat:飲食/食材'],
  'not itself',
)
// The word at the caret, a negation kept.
const mid = queryCompletions('cat:飲 date:2026-11', 5, sources, today)
assert.deepEqual([mid.from, mid.to], [0, 5])
const neg = queryCompletions('-pay', 4, sources, today)
assert.deepEqual([neg.from, neg.to, neg.options[0].word], [1, 4, 'payee:'])
const after = queryCompletions('cat:飲食 ', 7, sources, today)
assert.deepEqual([after.from, after.to], [7, 7], 'a new word after a space')

// The 收付款對象 page: free words, payee: and cat: only.
{
  const facts = (
    name: string,
    lastCategoryId: string | null,
    sellers: Array<[string, string]> = [],
  ) => ({
    name,
    lastCategoryId,
    sellers: sellers.map(([taxId, company]) => ({ taxId, name: company })),
  })
  const px = facts('全聯', 'out', [['12345678', '全聯實業股份有限公司']])
  const family = facts('全家', 'fuel')
  const seven = facts('7-11', null, [['22555003', '統一超商股份有限公司']])
  const kept = (text: string) => {
    const read = parseQuery(text)
    if ('error' in read) throw new Error(read.error)
    const m = payeeMatcher(read, categories)
    if ('error' in m) throw new Error(m.error)
    return [px, family, seven].filter(m).map((p) => p.name)
  }
  assert.deepEqual(kept(''), ['全聯', '全家', '7-11'])
  assert.deepEqual(kept('全'), ['全聯', '全家'])
  assert.deepEqual(kept('統一'), ['7-11'], 'by a company')
  assert.deepEqual(kept('2255'), ['7-11'], 'by the start of a tax ID')
  assert.deepEqual(kept('cat:飲食'), ['全聯'], 'by the last category')
  assert.deepEqual(kept('-cat:飲食 全'), ['全家'])
  assert.deepEqual(kept('payee:全聯 payee:7'), ['全聯', '7-11'])
  const dated = parseQuery('date:thismonth')
  assert.ok(!('error' in dated) && 'error' in payeeMatcher(dated, categories))
  const only = queryCompletions(
    '',
    0,
    { ...sources, fields: ['payee', 'cat'] },
    today,
  )
  assert.deepEqual(
    only.options.map((o) => o.word),
    ['payee:', 'cat:'],
  )
  assert.deepEqual(
    queryCompletions(
      '全',
      1,
      { ...sources, fields: ['payee', 'cat'] },
      today,
    ).options.map((o) => o.word),
    ['payee:全聯', 'payee:全家'],
  )
}

// The 發票 page's filter (ADR-230).
{
  const inv = (over: Partial<InvoiceFacts>): InvoiceFacts => ({
    number: 'AB12345678',
    date: '2026-11-05',
    amount: 300,
    brands: ['全聯'],
    sellerName: '全聯實業股份有限公司',
    sellerTaxId: '22555003',
    items: '牛奶 ×2',
    carrier: '手機條碼',
    status: 'unrecorded',
    accountId: null,
    categoryId: null,
    ...over,
  })
  const invoices = [
    inv({}),
    inv({
      number: 'CD87654321',
      brands: ['Uber Eats'],
      sellerName: '優步福爾摩沙',
      sellerTaxId: '53111111',
      items: '外送服務費',
      amount: 45,
      status: 'recorded',
      accountId: 'card',
      categoryId: 'fuel',
      date: '2026-11-20',
    }),
    inv({ number: 'EF11112222', status: 'dismissed', amount: 1200 }),
    inv({ number: 'GH33334444', status: 'suggested', items: '便當' }),
  ]
  const kept = (text: string) => {
    const read = parseQuery(text, today, INVOICE_STATES)
    assert.ok(!('error' in read), text)
    const m = invoiceMatcher(read, ctx)
    assert.ok(typeof m === 'function', text)
    return invoices.filter(m).map((f) => f.number)
  }
  assert.equal(kept('').length, 4, 'every invoice without a filter')
  assert.deepEqual(kept('is:todo'), ['AB12345678', 'GH33334444'])
  assert.deepEqual(kept('is:done'), ['CD87654321'])
  assert.deepEqual(kept('is:ignored'), ['EF11112222'])
  assert.deepEqual(kept('-is:ignored is:suggested is:unrecorded'), [
    'AB12345678',
    'GH33334444',
  ])
  assert.deepEqual(kept('uber'), ['CD87654321'], 'by the brand')
  assert.deepEqual(kept('優步'), ['CD87654321'], 'by the company')
  assert.deepEqual(kept('2255'), ['AB12345678', 'EF11112222', 'GH33334444'])
  assert.deepEqual(kept('便當'), ['GH33334444'], 'by the items')
  assert.deepEqual(kept('note:牛奶 -is:ignored'), ['AB12345678'])
  assert.deepEqual(kept('inv:CD-8765'), ['CD87654321'])
  assert.deepEqual(kept('amt:>100'), ['AB12345678', 'EF11112222', 'GH33334444'])
  assert.deepEqual(kept('amt:-45'), ['CD87654321'], 'an invoice is spending')
  assert.deepEqual(kept('date:2026-11-20'), ['CD87654321'])
  assert.deepEqual(kept('acct:國泰 cat:交通'), ['CD87654321'])
  assert.deepEqual(kept('payee:全聯 is:ignored'), ['EF11112222'])
  const label = parseQuery('label:車', today, INVOICE_STATES)
  assert.ok(!('error' in label) && 'error' in invoiceMatcher(label, ctx))
  assert.ok('error' in parseQuery('is:review', today, INVOICE_STATES))
  assert.ok('error' in parseQuery('is:todo', today), "the register's states")
  assert.deepEqual(
    queryCompletions(
      'is:',
      3,
      { ...sources, states: INVOICE_STATES },
      today,
    ).options.map((o) => o.word),
    INVOICE_STATES.map(([st]) => `is:${st}`),
  )
}

// ---------- rolling months, and a query written again (the reports')

assert.deepEqual(parseDates('last12months', today), {
  from: '2026-01-01',
  to: '2026-12-31',
})
assert.deepEqual(parseDates('last2months', new Date(2027, 0, 5)), {
  from: '2026-12-01',
  to: '2027-01-31',
})
assert.equal(parseDates('last0months', today), null)
for (const text of [
  'cat:"飲食/外 食" -payee:全聯 "生日 蛋糕" amt:>=500 date:2026Q3 -聚餐',
  'label:車 kind:expense',
])
  assert.equal(q(text).terms.map(termText).join(' '), text)

// A name used twice: `/` keeps to the one at the top.
{
  const twice: QueryContext['categories'] = new Map([
    ['a', { path: '其他', name: '其他', kind: 'expense' }],
    ['b', { path: '其他/雜項', name: '雜項', kind: 'expense' }],
    ['c', { path: '飲食/其他', name: '其他', kind: 'expense' }],
  ])
  assert.deepEqual([...categoriesNamed('其他', twice)], ['a', 'b', 'c'])
  assert.deepEqual([...categoriesNamed('/其他', twice)], ['a', 'b'])
  assert.deepEqual([...categoriesNamed('/其', twice)], [], 'whole paths only')
  assert.equal(categoryWord('其他', twice), 'cat:/其他')
  assert.equal(categoryWord('飲食/其他', twice), 'cat:飲食/其他')
}

console.log('query: ok')
