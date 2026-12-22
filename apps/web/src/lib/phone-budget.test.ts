// Run with `pnpm test`; dependency-free like budget-month.test.ts.
import assert from 'node:assert/strict'
import {
  coverAllocation,
  itemsShown,
  leftByCategory,
  moveAllocations,
  phoneBudgetItems,
} from './phone-budget.ts'
import type { BudgetLine } from './budget-month.ts'

const line = (over: Partial<BudgetLine>): BudgetLine => ({
  id: 'x',
  name: 'x',
  path: 'x',
  depth: 1,
  kind: 'envelope',
  section: 'expense',
  category: null,
  hasChildren: false,
  allocated: 0,
  activity: 0,
  balance: 0,
  carried: 0,
  archived: false,
  target: null,
  spoken: null,
  ...over,
})

const lines = [
  line({ id: 'section:expense', kind: 'section', depth: 0 }),
  line({ id: 'food', kind: 'group', hasChildren: true, balance: 300 }),
  line({
    id: 'eat',
    depth: 2,
    allocated: 1000,
    carried: 200,
    activity: -900,
    balance: 300,
    spoken: { categoryId: 'eat', schedules: 100, goals: 0 },
  }),
  line({ id: 'snack', kind: 'member', depth: 3, activity: -50 }),
  line({
    id: 'car',
    allocated: 500,
    activity: -800,
    balance: -300,
    target: {
      categoryId: 'car',
      base: 600,
      total: 600,
      schedules: [],
      goals: [],
    },
  }),
  line({ id: 'gift', allocated: 0, balance: 0 }),
  line({ id: 'pay', kind: 'income', section: 'income', activity: 5000 }),
]
const items = phoneBudgetItems(lines)
assert.deepEqual(
  items.map((i) => [i.line.id, i.kind]),
  [
    ['food', 'group'],
    ['eat', 'envelope'],
    ['car', 'envelope'],
    ['gift', 'envelope'],
  ],
  'sections, members and income left out',
)
assert.equal(items[1].left, 200, '可動用 leaves what schedules hold')
assert.equal(items[1].spent, 0.75)
assert.equal(items[2].spent, 1, 'overspent: a full bar')
assert.equal(items[2].overspent, true)
assert.equal(items[2].offTarget, true)
assert.equal(items[3].spent, 0)
assert.equal(
  phoneBudgetItems([line({ carried: -500, balance: -500 })])[0].spent,
  1,
  'overspent before this month: a full bar too',
)
assert.equal(items[0].left, 300, 'a group shows its balance')

assert.equal(coverAllocation(lines[4]), 800, 'enough to bring it back to 0')
assert.equal(coverAllocation(lines[2]), null)

// ---------- what asks for something
assert.deepEqual(
  itemsShown(items, 'overspent').map((i) => i.line.id),
  ['car'],
  'a group with nothing left under it goes',
)
{
  const within = phoneBudgetItems([
    line({ id: 'food', kind: 'group', hasChildren: true }),
    line({ id: 'eat', depth: 2, allocated: 10, activity: -30, balance: -20 }),
    line({ id: 'home', kind: 'group', hasChildren: true }),
    line({ id: 'rent', depth: 2, allocated: 10, balance: 10 }),
  ])
  assert.deepEqual(
    itemsShown(within, 'overspent').map((i) => i.line.id),
    ['food', 'eat'],
    'and one with a budget kept stays over it',
  )
  assert.equal(itemsShown(within, 'all').length, 4)
}

// ---------- moving money, and what a category has left
{
  const eat = lines[2]
  const car = lines[4]
  assert.deepEqual(moveAllocations(eat, car, 300), [
    { categoryId: 'eat', amount: 700 },
    { categoryId: 'car', amount: 800 },
  ])
  const left = leftByCategory(lines)
  assert.equal(left.get('eat'), 200, 'less what its schedules hold')
  assert.equal(left.get('snack'), 200, "a member has its budget's")
  assert.equal(left.get('car'), -300)
  assert.equal(left.has('food'), false, 'a group has none of its own')
  assert.equal(left.has('pay'), false)
}

console.log('phone-budget: ok')
