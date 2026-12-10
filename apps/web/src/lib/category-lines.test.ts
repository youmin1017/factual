import assert from 'node:assert/strict'
import { budgetLines, incomeLines, labelLines } from './budget-month.ts'
import {
  baseText,
  categorySettings,
  hasSettings,
  parseBase,
  settingLines,
  settingOn,
  settingPlace,
} from './category-lines.ts'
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

const categories = [
  cat('transport', '交通', null, { labels: ['車'] }),
  cat('fuel', '油錢', 'transport'),
  cat('fixed', '固定', null, { pooled: false, sortOrder: 1 }),
  cat('insurance', '車險', 'fixed', { budgetBase: 2000, archived: true }),
  cat('salary', '薪水', null, { kind: 'income', pooled: false }),
  cat('opening', '期初餘額', null, {
    kind: 'income',
    isSystem: true,
    systemKey: 'opening_balance',
  }),
]
const lines = budgetLines(categories, [], { all: true })
const line = (id: string) => {
  const l = [...lines, ...incomeLines(categories, [], { all: true })].find(
    (x) => x.id === id,
  )
  assert.ok(l, id)
  return l
}
const keys = (id: string) => categorySettings(line(id)).map((s) => s.key)

// What each line has under it (ADR-165).
assert.deepEqual(keys('transport'), ['labels', 'base', 'pooled', 'archived'])
assert.deepEqual(keys('fuel'), ['labels', 'archived'], 'a member has no base')
assert.deepEqual(
  keys('fixed'),
  ['labels', 'pooled', 'archived'],
  'a group budgets in its subcategories',
)
assert.deepEqual(keys('insurance'), ['labels', 'base', 'archived'])
assert.deepEqual(keys('salary'), ['archived'], 'income: no labels, no base')
assert.equal(hasSettings(line('opening')), false, 'system categories')
assert.ok(
  labelLines(categories, lines).every((l) => !hasSettings(l)),
  'label lines',
)
assert.equal(
  categorySettings(line('transport')).find((s) => s.key === 'pooled')?.toggle,
  true,
)

// Two to a line: what is ticked, then what is typed; one line for two.
const laid = (id: string) =>
  settingLines(line(id)).map((cells) => cells.map((c) => c.key))
assert.deepEqual(laid('transport'), [
  ['pooled', 'archived'],
  ['labels', 'base'],
])
assert.deepEqual(laid('fixed'), [['pooled', 'archived'], ['labels']])
assert.deepEqual(laid('insurance'), [['archived'], ['labels', 'base']])
assert.deepEqual(laid('fuel'), [['labels', 'archived']])
assert.deepEqual(laid('salary'), [['archived']])
assert.deepEqual(settingLines(line('opening')), [])
assert.deepEqual(settingPlace(settingLines(line('transport')), 'archived'), {
  line: 0,
  cell: 1,
})
assert.equal(settingPlace(settingLines(line('fuel')), 'base'), null)

assert.equal(settingOn(line('transport'), 'pooled'), true)
assert.equal(settingOn(line('fixed'), 'pooled'), false)
assert.equal(settingOn(line('insurance'), 'archived'), true)

assert.equal(baseText(line('insurance'), 0), '2,000')
assert.equal(baseText(line('transport'), 0), '')
assert.equal(parseBase('1500+500', 0), 2000)
assert.equal(parseBase('', 0), 0, 'empty removes it')
assert.match(String(parseBase('-1', 0)), /負/)
assert.match(String(parseBase('abc', 0)), /不是金額/)

console.log('category-lines: ok')
