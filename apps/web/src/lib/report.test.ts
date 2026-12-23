import assert from 'node:assert/strict'
import { labelsOf } from './labels.ts'
import {
  cellQuery,
  chartOf,
  chartScale,
  finishedPeriods,
  parentLine,
  percent,
  periodDate,
  periodHead,
  periodLabel,
  queryFor,
  rangeOf,
  readQuery,
  readSearch,
  reportFigures,
  reportLines,
  reportSpec,
  searchOf,
  shortAmount,
  summaryColumns,
  summaryValue,
  viewOf,
  visibleLines,
  withRange,
} from './report.ts'
import type { Schemas } from './api'
import type { QueryContext } from './query.ts'
import type {
  Report,
  ReportLine,
  ReportNames,
  ReportSearch,
  ReportView,
} from './report.ts'

const today = new Date(2026, 11, 10) // 2026-12-10

function category(
  id: string,
  name: string,
  over: Partial<Schemas['Category']> = {},
): Schemas['Category'] {
  return {
    id,
    name,
    kind: 'expense',
    pooled: false,
    isSystem: false,
    sortOrder: 0,
    archived: false,
    labels: [],
    ...over,
  } as Schemas['Category']
}
function account(
  id: string,
  name: string,
  kind: Schemas['AccountKind'],
  sortOrder = 0,
): Schemas['Account'] {
  return { id, name, kind, sortOrder } as Schemas['Account']
}

const categories = [
  category('food', '飲食', { pooled: true, sortOrder: 1 }),
  category('out', '外食', { parentId: 'food', sortOrder: 1 }),
  category('shop', '食材', { parentId: 'food', sortOrder: 2, labels: ['家'] }),
  category('car', '交通', { sortOrder: 2, labels: ['車'] }),
  category('fuel', '加油', { parentId: 'car', sortOrder: 1 }),
  category('tax', '稅', { sortOrder: 3, labels: ['車', '家'] }),
  category('pay', '薪資', { kind: 'income', sortOrder: 1 }),
  category('open', '期初餘額', {
    kind: 'income',
    isSystem: true,
    systemKey: 'opening_balance',
  }),
]
const paths: Record<string, string> = {
  out: '飲食/外食',
  shop: '飲食/食材',
  fuel: '交通/加油',
}
const accounts = [
  account('bank', '台新', 'bank', 1),
  account('card', '台新卡', 'credit_card', 2),
  account('loan', '車貸', 'loan', 3),
]
const names: ReportNames = {
  categories,
  payees: new Map([
    ['p1', '全聯'],
    ['p2', '中油'],
  ]),
  accounts,
}
const ctx: QueryContext = {
  categories: new Map(
    categories.map((c) => [
      c.id,
      { path: paths[c.id] ?? c.name, name: c.name, kind: c.kind },
    ]),
  ),
  labels: new Map(categories.map((c) => [c.id, labelsOf(categories, c.id)])),
  accounts: new Map(accounts.map((a) => [a.id, a])),
  minorUnits: 0,
}
const view = (over: Partial<ReportView> = {}): ReportView => ({
  ...viewOf({}),
  q: '',
  ...over,
})

// ---------- the address

assert.deepEqual(readSearch({ r: 'x', by: 'payee', step: 3, q: ' ' }), {
  r: undefined,
  by: 'payee',
  step: undefined,
  q: '',
})
assert.equal(viewOf({}).q, 'date:last12months')
assert.equal(viewOf({ q: '' }).q, '', 'an emptied query counts everything')
for (const s of [
  {},
  { r: 'netWorth', step: 'year', q: '' },
  { by: 'label', q: 'cat:飲食' },
] as Array<ReportSearch>)
  assert.deepEqual(viewOf(searchOf(viewOf(s))), viewOf(s))

// ---------- the query

const spec = (q: string, over: Partial<ReportView> = {}) => {
  const s = reportSpec(view({ q, ...over }), ctx, today)
  assert.ok(!('error' in s), q)
  return s
}
/** The filter as it is sent: what it does not ask is not there. */
const filter = (q: string): unknown =>
  JSON.parse(JSON.stringify(spec(q).filter ?? {}))

assert.deepEqual(filter(''), {})
{
  const s = spec('date:last12months', { by: 'label' })
  assert.equal(s.from, '2026-01-01')
  assert.equal(s.to, '2026-12-31')
  assert.equal(s.by, 'category', 'labels are summed from the categories')
  assert.equal(spec('date:2026-03..').to, undefined, 'an open end is left out')
}
assert.deepEqual(filter('cat:飲食'), { categoryIds: ['food', 'out', 'shop'] })
assert.deepEqual(filter('cat:飲食 cat:加油'), {
  categoryIds: ['food', 'out', 'shop', 'fuel'],
})
assert.deepEqual(filter('cat:飲食 label:家'), { categoryIds: ['shop'] })
assert.deepEqual(filter('kind:income -cat:期初餘額'), {
  categoryIds: ['pay', 'open'],
  notCategoryIds: ['open'],
})
assert.deepEqual(filter('cat:沒有'), { categoryIds: [] }, 'names none')
assert.deepEqual(filter('acct:台新 -acct:車貸'), {
  accountIds: ['bank', 'card'],
  notAccountIds: ['loan'],
})
assert.deepEqual(filter('payee:全聯 -note:退貨 生日 -聚餐'), {
  payees: ['全聯'],
  notNotes: ['退貨'],
  words: ['生日'],
  notWords: ['聚餐'],
})
assert.deepEqual(filter('amt:>500 amt:<=-20 -amt:7'), {
  amounts: [
    { signed: false, min: 501 },
    { signed: true, max: -20 },
  ],
  notAmounts: [{ signed: false, min: 7, max: 7 }],
})
const refused = (report: ReportView['report'], q: string) =>
  'error' in readQuery({ report, q }, today)
assert.ok(refused('activity', 'is:review'))
assert.ok(refused('activity', 'date:2026-01 date:2026-03'), 'one range')
assert.ok(refused('activity', '-date:2026-01'))
assert.ok(refused('netWorth', 'cat:飲食'))
assert.ok(!refused('netWorth', 'acct:台新 date:2026'))
assert.ok(refused('budget', '全聯'))
assert.ok(!refused('budget', 'label:車'))

assert.equal(
  withRange('cat:"外 食" date:2026 -全聯', 'thisyear'),
  'date:thisyear cat:"外 食" -全聯',
)
assert.equal(withRange('date:2026 cat:飲食', ''), 'cat:飲食')
assert.equal(rangeOf('cat:飲食 date:lastyear'), 'lastyear')
assert.equal(
  queryFor('netWorth', 'date:2026 cat:飲食 acct:台新'),
  'date:2026 acct:台新',
)
assert.equal(rangeOf('cat:飲食'), '')

// ---------- periods

const nov = { from: '2026-11-01', to: '2026-11-30' }
const dec = { from: '2026-12-01', to: '2026-12-31' }
const cut = { from: '2026-10-15', to: '2026-10-31' }
assert.equal(periodHead('month', nov), '2026-11')
assert.equal(
  periodHead('quarter', { from: '2026-10-01', to: '2026-12-31' }),
  '2026Q4',
)
assert.equal(periodLabel('month', nov), '2026 年 11 月')
assert.equal(periodLabel('month', cut), '2026 年 10 月（10/15 到 10/31）')
assert.equal(periodDate('month', nov), '2026-11')
assert.equal(periodDate('month', cut), '2026-10-15..2026-10-31')
assert.equal(periodDate('year', nov), '2026-11-01..2026-11-30')
assert.deepEqual(
  finishedPeriods('month', [cut, nov, dec], today),
  [1],
  'neither the cut one nor the month still running',
)
assert.deepEqual(finishedPeriods('month', [dec], today), [0])

// ---------- 收支

const periods = [nov, dec]
const activity: Report = {
  periods,
  rows: [
    { id: 'pay', kind: 'income', amounts: [40000, 0] },
    { id: 'food', kind: 'expense', amounts: [-1000, -200] },
    { id: 'out', kind: 'expense', amounts: [-300, 50] },
    { id: 'fuel', kind: 'expense', amounts: [0, -700] },
    { id: 'tax', kind: 'expense', amounts: [-500, 0] },
  ],
}
const lines = (r: Report, v: ReportView) => reportLines(r, v, names, ctx, today)
const brief = (ls: Array<ReportLine>) =>
  ls.map((l) => `${'  '.repeat(l.depth)}${l.name} ${l.amounts.join(' ')}`)
const all = lines(activity, view())
assert.deepEqual(brief(all), [
  '結餘 38200 -850',
  '收入 40000 0',
  '  薪資 40000 0',
  '支出 1800 850',
  '  飲食 1300 150',
  '    外食 300 -50',
  '  交通 0 700',
  '    加油 0 700',
  '  稅 500 0',
])
const at = (id: string, of = all) => {
  const l = of.find((x) => x.id === id)
  assert.ok(l, id)
  return l
}
assert.equal(at('section:expense').total, 2650)
assert.equal(at('section:expense').average, 1800, 'December is still running')
assert.equal(at('food').share, 1450 / 2650)
assert.equal(at('net').share, null)
// Spending only: what it comes to is the heading's.
const spending = {
  ...activity,
  rows: activity.rows.filter((r) => r.kind === 'expense'),
}
assert.equal(lines(spending, view())[0].name, '支出')
assert.deepEqual(lines({ periods: [], rows: [] }, view()), [])
assert.deepEqual(lines({ periods, rows: [] }, view()), [])

// Categories are folded until opened, headings open until folded.
assert.deepEqual(
  visibleLines(all, new Set()).map((l) => l.name),
  ['結餘', '收入', '薪資', '支出', '飲食', '交通', '稅'],
)
assert.deepEqual(
  visibleLines(all, new Set(['section:income', 'food'])).map((l) => l.name),
  ['結餘', '收入', '支出', '飲食', '外食', '交通', '稅'],
)
assert.equal(parentLine(all, 'out')?.id, 'food')
assert.equal(parentLine(all, 'food')?.id, 'section:expense')
assert.equal(parentLine(all, 'net'), null)

// Labels overlap: 稅 counts in both, and the heading is not their sum.
const byLabel = lines(spending, view({ by: 'label' }))
assert.deepEqual(brief(byLabel), [
  '支出 1800 850',
  '  車 500 700',
  '  家 500 0',
  '  沒有標籤 1300 150',
])
const byPayee = lines(
  {
    periods,
    rows: [
      { kind: 'expense', amounts: [-900, 0] },
      { id: 'p1', kind: 'expense', amounts: [-10, 0] },
      { id: 'p2', kind: 'expense', amounts: [-20, 0] },
    ],
  },
  view({ by: 'payee' }),
)
assert.deepEqual(
  byPayee.map((l) => l.name),
  ['支出', '中油', '全聯', '沒有對象'],
)

// ---------- 淨值

const worth: Report = {
  periods,
  rows: [
    { id: 'card', amounts: [-300, -100] },
    { id: 'bank', amounts: [5000, 6000] },
    { id: 'loan', amounts: [-9000, -8500] },
  ],
}
const net = lines(worth, view({ report: 'netWorth' }))
assert.deepEqual(brief(net), [
  '淨值 -4300 -2600',
  '資產 5000 6000',
  '  台新 5000 6000',
  '負債 -9300 -8600',
  '  台新卡 -300 -100',
  '  車貸 -9000 -8500',
])
assert.equal(at('net', net).total, 1700, 'what it changed by')
assert.deepEqual(
  brief(lines(worth, view({ report: 'netWorth', q: 'acct:車貸' }))),
  ['負債 -9000 -8500', '  車貸 -9000 -8500'],
)

// ---------- 預算與實際

const budget: Report = {
  periods,
  rows: [
    {
      id: 'food',
      kind: 'expense',
      amounts: [-1000, 0],
      allocated: [2000, 500],
    },
    { id: 'out', kind: 'expense', amounts: [-300, -600], allocated: [0, 0] },
    { id: 'fuel', kind: 'expense', amounts: [0, -700], allocated: [0, 1000] },
  ],
}
const against = lines(budget, view({ report: 'budget' }))
assert.deepEqual(brief(against), [
  '所有預算 700 200',
  '  飲食 700 -100',
  '    外食 300 600',
  '  交通 0 300',
  '    加油 0 300',
])
assert.deepEqual(at('food', against).budget, {
  allocated: [2000, 500],
  spent: [1300, 600],
})
assert.equal(at('out', against).budget, null, 'it shares its parent’s')
const sums = (l: ReportLine, report: ReportView['report']) =>
  summaryColumns(report).map((c) => summaryValue(l, c.key))
assert.deepEqual(sums(at('food', against), 'budget'), [2500, 1900, 600, 0.76])
assert.deepEqual(sums(at('out', against), 'budget'), [null, 900, null, null])
assert.deepEqual(sums(at('bank', net), 'netWorth'), [1000])
assert.deepEqual(sums(at('net'), 'activity'), [38200, 37350, null])
const figures = (ls: Array<ReportLine>, report: ReportView['report']) =>
  reportFigures(ls, report).map((f) => `${f.label} ${f.value}`)
assert.deepEqual(figures(all, 'activity'), [
  '收入 40000',
  '支出 2650',
  '結餘 37350',
])
assert.deepEqual(figures(lines(spending, view()), 'activity'), ['支出 2650'])
assert.deepEqual(figures(net, 'netWorth'), ['增減 1700', '淨值 -2600'])
assert.deepEqual(figures(against, 'budget'), [
  '分配 3500',
  '花費 2600',
  '差額 900',
])
assert.deepEqual(figures([], 'budget'), [])
assert.equal(percent(0.724), '72%')
assert.equal(percent(0.001), '<1%')
assert.equal(percent(0), '0%')
// A part of an envelope brings the whole one: its allocation is not divided.
assert.deepEqual(
  brief(lines(budget, view({ report: 'budget', q: 'cat:外食' }))).slice(0, 2),
  ['所有預算 700 -100', '  飲食 700 -100'],
)
assert.deepEqual(
  brief(lines(budget, view({ report: 'budget', q: '-cat:飲食' }))).slice(0, 2),
  ['所有預算 0 300', '  交通 0 300'],
)

// ---------- the transactions behind a cell

const behind = (
  l: ReportLine,
  period: typeof nov | null,
  over: Partial<ReportView> = {},
) => {
  const c = cellQuery(l, period, view(over), periods, ctx, names)
  return typeof c === 'string' ? c : `${c.accountId} ${c.q}`
}
assert.equal(behind(at('food'), nov), 'on-budget cat:飲食 date:2026-11')
assert.equal(
  behind(at('fuel'), null),
  'on-budget cat:交通/加油 date:2026-11-01..2026-12-31',
)
assert.equal(
  behind(at('section:expense'), dec, { q: 'date:2026 -payee:全聯' }),
  'on-budget kind:expense -payee:全聯 date:2026-12',
)
assert.equal(
  behind(at('section:income'), nov),
  'on-budget kind:income -cat:期初餘額 date:2026-11',
)
assert.match(behind(at('net'), nov), /結餘/)
// The query keeps a part of the line only: that part is named.
assert.equal(
  behind(at('food'), nov, { q: 'cat:外食 cat:加油 全聯' }),
  'on-budget cat:飲食/外食 全聯 date:2026-11',
)
assert.equal(
  behind(at('section:expense'), nov, { q: 'cat:飲食 cat:加油' }),
  'on-budget cat:飲食 cat:交通/加油 date:2026-11',
)
assert.equal(
  behind(at('out'), nov, { q: 'cat:飲食' }),
  'on-budget cat:飲食/外食 date:2026-11',
)
assert.equal(
  behind(byLabel[1], nov, { by: 'label' }),
  'on-budget label:車 kind:expense date:2026-11',
)
assert.match(behind(byLabel[3], nov, { by: 'label' }), /沒有標籤/)
assert.equal(
  behind(byPayee[1], nov, { by: 'payee', q: 'payee:中 cat:交通' }),
  'on-budget payee:中油 kind:expense cat:交通 date:2026-11',
)
assert.equal(
  behind(byPayee[1], nov, { by: 'payee' }),
  'on-budget payee:中油 kind:expense date:2026-11',
)
assert.match(behind(byPayee[3], nov, { by: 'payee' }), /沒有收付款對象/)
assert.equal(
  behind(at('bank', net), dec, { report: 'netWorth' }),
  'bank date:2026-12',
)
// A budget filtered by a part of an envelope has all of it, and what the
// headings come to is only what is shown.
const part = { report: 'budget', q: 'cat:外食 cat:加油' } as const
assert.equal(
  behind(at('food', against), nov, part),
  'on-budget cat:飲食 date:2026-11',
)
assert.equal(
  behind(at('section:expense', against), nov, part),
  'on-budget cat:飲食 cat:交通/加油 date:2026-11',
)
assert.equal(
  behind(at('car', against), nov, part),
  'on-budget cat:交通/加油 date:2026-11',
)
assert.equal(
  behind(at('food', against), nov, { report: 'budget', q: '-cat:外食' }),
  'on-budget cat:飲食 date:2026-11',
  'ruling out a part rules out nothing',
)
assert.equal(
  behind(at('section:expense', against), nov, { report: 'budget' }),
  'on-budget kind:expense date:2026-11',
)

assert.equal(
  behind(at('section:expense', against), nov, {
    report: 'budget',
    q: '-cat:加油 -cat:稅',
  }),
  'on-budget cat:飲食 cat:交通 -cat:交通/加油 date:2026-11',
)

// Names that are a part of another's: an account by its own register, a
// payee without the longer ones, a category by its whole path.
const byAccount = lines(
  { periods, rows: [{ id: 'bank', kind: 'income', amounts: [9, 0] }] },
  view({ by: 'account' }),
)
assert.equal(
  behind(byAccount[1], nov, { by: 'account', q: 'acct:台新 -acct:車貸 薪' }),
  'bank kind:income -cat:期初餘額 -acct:車貸 薪 date:2026-11',
)
{
  const more: ReportNames = {
    ...names,
    payees: new Map([...names.payees, ['p3', '中油 直營']]),
  }
  const cell = cellQuery(
    byPayee[1],
    nov,
    view({ by: 'payee' }),
    periods,
    ctx,
    more,
  )
  assert.deepEqual(cell, {
    accountId: 'on-budget',
    q: 'payee:中油 -payee:"中油 直營" kind:expense date:2026-11',
  })
  const twice: QueryContext = {
    ...ctx,
    categories: new Map([
      ...ctx.categories,
      ['x', { path: '其他', name: '其他', kind: 'expense' }],
      ['y', { path: '飲食/其他', name: '其他', kind: 'expense' }],
    ]),
  }
  const other = { ...at('tax'), name: '其他', path: '其他', ref: 'x' }
  assert.deepEqual(cellQuery(other, nov, view(), periods, twice, names), {
    accountId: 'on-budget',
    q: 'cat:/其他 date:2026-11',
  })
}

// ---------- the chart

{
  const c = chartOf(all[0], all)
  assert.deepEqual(c.bars[0], {
    parts: [
      { tone: 'in', value: 40000 },
      { tone: 'out', value: -1800 },
    ],
    mark: 38200,
  })
  assert.deepEqual(
    c.series.map((s) => s.label),
    ['收入', '支出', '結餘'],
  )
  assert.deepEqual(chartScale(c, 0), {
    low: -1800,
    high: 40000,
    ticks: [0, 10000, 20000, 30000, 40000],
  })
  // Over what was allocated is told apart.
  const b = chartOf(at('food', against), against)
  assert.deepEqual(b.bars, [
    { parts: [{ tone: 'out', value: 1300 }], mark: 2000 },
    {
      parts: [
        { tone: 'out', value: 500 },
        { tone: 'over', value: 100 },
      ],
      mark: 500,
    },
  ])
  assert.deepEqual(chartOf(at('out'), all).bars[1].parts, [
    { tone: 'out', value: -50 },
  ])
  const ticks = (values: Array<number>, minorUnits = 0) =>
    chartScale(
      {
        bars: values.map((value) => ({
          parts: [{ tone: 'in', value }],
          mark: null,
        })),
        series: [],
      },
      minorUnits,
    ).ticks
  assert.deepEqual(ticks([]), [0])
  assert.deepEqual(ticks([1]), [0, 1])
  assert.deepEqual(ticks([150], 2), [0, 100], 'no cents on the axis')
  assert.deepEqual(ticks([132000, -75000]), [-50000, 0, 50000, 100000])
  assert.deepEqual(ticks([-900]), [-800, -600, -400, -200, 0])
}
assert.equal(shortAmount(8000, 0), '8,000')
assert.equal(shortAmount(-15000, 0), '-1.5萬')
assert.equal(shortAmount(200000, 0), '20萬')
assert.equal(shortAmount(300000000, 0), '3億')
assert.equal(shortAmount(123400, 2), '1,234')

console.log('report: ok')
