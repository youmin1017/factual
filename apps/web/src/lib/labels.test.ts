import assert from 'node:assert/strict'
import {
  LABELS_HEADING,
  budgetLines,
  labelLines,
  pageLines,
} from './budget-month.ts'
import {
  NEW_LABEL,
  inheritedLabels,
  labelOptions,
  labelProblem,
  labelsOf,
  labelsText,
  sameLabels,
  takeLabel,
  usedLabels,
} from './labels.ts'
import type { Schemas } from './api'

type Category = Schemas['Category']

function cat(
  id: string,
  name: string,
  parentId: string | null,
  extra: Partial<Category> = {},
): Category {
  return {
    id,
    name,
    parentId,
    kind: 'expense',
    pooled: true,
    isSystem: false,
    systemKey: null,
    archived: false,
    sortOrder: 0,
    budgetBase: null,
    labels: [],
    ...extra,
  }
}

// The car's costs spread over the tree by how they are funded (ADR-164):
// fuel shares the daily transport budget, the fixed costs are budgeted
// apart, and every fixed cost is labelled 固定 through its parent.
const categories: Array<Category> = [
  cat('transport', '交通', null, { sortOrder: 0 }),
  cat('fuel', '汽車油錢', 'transport', { labels: ['車'] }),
  cat('metro', '捷運', 'transport', { sortOrder: 1 }),
  cat('fixed', '固定', null, {
    sortOrder: 1,
    pooled: false,
    labels: ['固定'],
  }),
  cat('loan', '車貸', 'fixed', { labels: ['車'] }),
  cat('insurance', '車險', 'fixed', {
    sortOrder: 1,
    labels: ['車', '保險', '固定'],
  }),
  cat('rent', '房租', 'fixed', { sortOrder: 2 }),
  cat('service', '保養', null, { sortOrder: 2, labels: ['車'] }),
  cat('salary', '薪水', null, { kind: 'income', pooled: false }),
]

// ---------- a category's labels

assert.deepEqual(labelsOf(categories, 'fuel'), ['車'])
assert.deepEqual(labelsOf(categories, 'rent'), ['固定'], 'from its parent')
assert.deepEqual(
  labelsOf(categories, 'insurance'),
  ['固定', '車', '保險'],
  'the parent first, each once',
)
assert.deepEqual(inheritedLabels(categories, 'insurance'), ['固定'])
assert.deepEqual(inheritedLabels(categories, 'fixed'), [])
assert.deepEqual(usedLabels(categories), ['車', '固定', '保險'])
assert.equal(labelsText(['車', '稅']), '車・稅')
assert.ok(sameLabels(['車'], ['車']))
assert.ok(!sameLabels(['車', '稅'], ['稅', '車']))

// ---------- the picker

assert.equal(labelProblem(' 車 '), null)
assert.match(String(labelProblem('  ')), /空白/)
assert.match(String(labelProblem('車・稅')), /不能包含/)
assert.match(String(labelProblem('a/b')), /不能包含/)
assert.match(String(labelProblem('x'.repeat(33))), /32/)
assert.deepEqual(
  labelOptions(['車', '固定', '保險'], ['車'], '').map((o) => o.value),
  ['固定', '保險'],
  'what is picked is not offered again',
)
assert.deepEqual(
  labelOptions(['機車', '車', '車險'], [], '車').map((o) => o.value),
  ['車', '車險', '機車'],
  'those starting with it first',
)
assert.deepEqual(labelOptions(['車'], [], '稅').at(-1), {
  value: `${NEW_LABEL}稅`,
  label: '新增標籤「稅」',
  hint: undefined,
})
assert.ok(
  !labelOptions(['車'], [], '車').some((o) => o.value.startsWith(NEW_LABEL)),
  'no new label of a name in use',
)
assert.deepEqual(takeLabel(['車'], `${NEW_LABEL} 稅 `), ['車', '稅'])
assert.deepEqual(takeLabel([], '固定'), ['固定'])
assert.match(String(takeLabel(['車'], '車')), /已經有/)
assert.match(String(takeLabel([], `${NEW_LABEL}a、b`)), /不能包含/)
assert.match(
  String(takeLabel(['1', '2', '3', '4', '5', '6', '7', '8'], '9')),
  /最多 8/,
)

// ---------- the 標籤 section

const month = [
  { categoryId: 'transport', allocated: 5000, activity: 0, carried: 0 },
  { categoryId: 'fuel', allocated: 0, activity: -1500, carried: 0 },
  { categoryId: 'metro', allocated: 0, activity: -800, carried: 0 },
  { categoryId: 'loan', allocated: 13000, activity: -13000, carried: 0 },
  { categoryId: 'insurance', allocated: 2000, activity: 0, carried: 10000 },
  { categoryId: 'rent', allocated: 15000, activity: -15000, carried: 0 },
  { categoryId: 'service', allocated: 1000, activity: -500, carried: 3000 },
]
const expense = budgetLines(categories, month)
const labels = labelLines(categories, expense)
assert.deepEqual(
  labels.map((l) => [l.id, l.depth, l.kind]),
  [
    [LABELS_HEADING, 0, 'label'],
    ['label:車', 1, 'label'],
    ['label:固定', 1, 'label'],
    ['label:保險', 1, 'label'],
  ],
  'a heading, then the labels in the order the tree shows them',
)
const sums = (id: string) => {
  const l = labels.find((x) => x.id === id)
  return l && [l.allocated, l.activity, l.balance]
}
// 車: fuel's spending only (its envelope, 交通, is not the car's), the
// loan, the insurance and the service with their budgets.
assert.deepEqual(sums('label:車'), [16000, -15000, 15500])
assert.deepEqual(sums('label:固定'), [30000, -28000, 12000])
assert.deepEqual(sums('label:保險'), [2000, 0, 12000])

// A labelled envelope counts its members once, with their spending.
const tagged = categories.map((c) =>
  c.id === 'transport' ? { ...c, labels: ['交通'] } : c,
)
const both = labelLines(tagged, budgetLines(tagged, month))
const transport = both.find((l) => l.id === 'label:交通')
assert.deepEqual(
  transport && [transport.allocated, transport.activity, transport.balance],
  [5000, -2300, 2700],
)
assert.deepEqual(
  both.map((l) => l.name),
  ['標籤', '交通', '車', '固定', '保險'],
)

// No labels, no section; income categories are left out.
const plain = categories.map((c) => ({ ...c, labels: [] }))
assert.deepEqual(labelLines(plain, budgetLines(plain, month)), [])
const page = pageLines(categories, { envelopes: month, incomes: [] })
assert.equal(page.at(-4)?.id, LABELS_HEADING, 'after 收入')

console.log('labels: ok')
