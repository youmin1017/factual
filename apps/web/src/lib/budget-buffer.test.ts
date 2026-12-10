// Run with: node --experimental-strip-types src/lib/budget-buffer.test.ts
import assert from 'node:assert/strict'
import {
  batchOf,
  changeCount,
  createCategory,
  emptyBuffer,
  lineStatuses,
  moveCategory,
  overlay,
  rebaseBuffer,
  removeCategory,
  setAllocations,
  setBase,
  updateCategory,
} from './budget-buffer.ts'
import type { Schemas } from './api'

type Category = Schemas['Category']
type BudgetMonth = Schemas['BudgetMonth']

function category(
  id: string,
  name: string,
  parentId: string | null,
  sortOrder: number,
  extra: Partial<Category> = {},
): Category {
  return {
    id,
    parentId,
    name,
    kind: 'expense',
    pooled: true,
    isSystem: false,
    sortOrder,
    archived: false,
    budgetBase: null,
    labels: [],
    ...extra,
  }
}

const saved = [
  category('food', '飲食', null, 0),
  category('car', '交通', null, 1),
  category('gas', '加油', 'car', 0),
]
const ids = new Set(saved.map((c) => c.id))
let b = emptyBuffer(saved)
assert.equal(changeCount(b, saved), 0)

// A new category goes where it was asked for; its siblings are numbered again.
b = createCategory(b, 'rent', {
  parentId: null,
  name: '房租',
  kind: 'expense',
  index: 1,
})
const order = b.categories
  .filter((c) => c.parentId === null)
  .toSorted((x, y) => x.sortOrder - y.sortOrder)
  .map((c) => c.id)
assert.deepEqual(order, ['food', 'rent', 'car'])
// Moving under another parent.
b = moveCategory(b, 'gas', 'food', 0)
assert.equal(b.categories.find((c) => c.id === 'gas')?.parentId, 'food')
b = updateCategory(b, 'food', { name: '伙食' })

// Allocations remember what the server had; going back drops the change.
b = setAllocations(
  b,
  '2026-11',
  [{ categoryId: 'food', amount: 5000 }],
  () => 3000,
)
b = setAllocations(
  b,
  '2026-11',
  [{ categoryId: 'rent', amount: 15000 }],
  () => 0,
)
b = setAllocations(
  b,
  '2026-11',
  [{ categoryId: 'food', amount: 3000 }],
  () => 9999,
)
assert.equal(Object.keys(b.allocations).length, 1)
b = setAllocations(
  b,
  '2026-11',
  [{ categoryId: 'food', amount: 4000 }],
  () => 3000,
)
b = setBase(b, 'food', 2000)

// The months are shown through the buffer.
const nov: BudgetMonth = {
  month: '2026-11',
  pool: 50000,
  income: 0,
  envelopes: [
    { categoryId: 'food', allocated: 3000, activity: -1000, carried: 0 },
  ],
  incomes: [],
  targets: [],
  spokenFor: [],
}
const dec: BudgetMonth = {
  ...nov,
  month: '2026-12',
  envelopes: [{ categoryId: 'food', allocated: 0, activity: 0, carried: 2000 }],
}
const shownNov = overlay(nov, b, saved)
assert.equal(shownNov.pool, 50000 - 1000 - 15000)
assert.deepEqual(
  shownNov.envelopes.find((e) => e.categoryId === 'food'),
  { categoryId: 'food', allocated: 4000, activity: -1000, carried: 0 },
)
assert.equal(
  shownNov.envelopes.find((e) => e.categoryId === 'rent')?.allocated,
  15000,
)
assert.deepEqual(shownNov.targets, [
  {
    categoryId: 'food',
    base: 2000,
    total: 2000,
    overspent: 0,
    schedules: [],
    goals: [],
  },
])
const shownDec = overlay(dec, b, saved)
assert.equal(
  shownDec.envelopes.find((e) => e.categoryId === 'food')?.carried,
  3000,
)
assert.equal(
  shownDec.envelopes.find((e) => e.categoryId === 'rent')?.carried,
  15000,
)

// What :w sends.
const batch = batchOf(b, saved)
assert.deepEqual(batch.categories.map((c) => c.id).toSorted(), [
  'car',
  'food',
  'gas',
  'rent',
])
assert.deepEqual(
  batch.allocations.toSorted((x, y) =>
    x.categoryId.localeCompare(y.categoryId),
  ),
  [
    { categoryId: 'food', month: '2026-11', amount: 4000 },
    { categoryId: 'rent', month: '2026-11', amount: 15000 },
  ],
)
assert.deepEqual(batch.bases, [{ categoryId: 'food', amount: 2000 }])

// Removing: a new category leaves with its allocations, a saved one is deleted.
b = removeCategory(b, 'rent', ids)
assert.equal(batchOf(b, saved).allocations.length, 1)
b = removeCategory(b, 'car', ids)
assert.deepEqual(batchOf(b, saved).deleteCategories, ['car'])
assert.ok(changeCount(b, saved) > 0)

// Putting a deleted category back keeps its id.
b = createCategory(
  b,
  'new-id',
  { parentId: null, name: '交通', kind: 'expense' },
  saved,
)
assert.ok(b.categories.some((c) => c.id === 'car'))
assert.ok(!b.categories.some((c) => c.id === 'new-id'))
assert.deepEqual(batchOf(b, saved).deleteCategories, [])

// Saved while the page went on: what changed since stays, over the saved state.
{
  const original = () => 0
  let sent = emptyBuffer(saved)
  sent = setAllocations(
    sent,
    '2026-01',
    [{ categoryId: 'food', amount: 100 }],
    original,
  )
  sent = setAllocations(
    sent,
    '2026-01',
    [{ categoryId: 'gas', amount: 50 }],
    original,
  )
  sent = createCategory(sent, 'rent', {
    parentId: null,
    name: '房租',
    kind: 'expense',
  })
  // After it was sent: food changed again, gas taken back, rent deleted, car renamed.
  let now = setAllocations(
    sent,
    '2026-01',
    [{ categoryId: 'food', amount: 300 }],
    original,
  )
  now = setAllocations(
    now,
    '2026-01',
    [{ categoryId: 'gas', amount: 0 }],
    original,
  )
  now = removeCategory(now, 'rent', ids)
  now = updateCategory(now, 'car', { name: '車' })
  // The server now has what was sent.
  const fresh = sent.categories
  const next = rebaseBuffer(now, sent, fresh)
  assert.deepEqual(batchOf(next, fresh), {
    categories: [
      {
        id: 'car',
        parentId: null,
        name: '車',
        kind: 'expense',
        pooled: true,
        archived: false,
        sortOrder: 1,
        labels: [],
      },
    ],
    deleteCategories: ['rent'],
    allocations: [
      { categoryId: 'food', month: '2026-01', amount: 300 },
      { categoryId: 'gas', month: '2026-01', amount: 0 },
    ],
    bases: [],
  })
  assert.equal(next.allocations['2026-01|food'].from, 100)
  // Nothing done meanwhile: nothing left.
  assert.equal(changeCount(rebaseBuffer(sent, sent, fresh), fresh), 0)
}

// Labels (ADR-164): a change to them alone is a change, sent with the category.
{
  let l = emptyBuffer(saved)
  l = updateCategory(l, 'gas', { labels: ['車'] })
  assert.equal(changeCount(l, saved), 1)
  assert.deepEqual(batchOf(l, saved).categories, [
    {
      id: 'gas',
      parentId: 'car',
      name: '加油',
      kind: 'expense',
      pooled: true,
      archived: false,
      sortOrder: 0,
      labels: ['車'],
    },
  ])
  l = updateCategory(l, 'gas', { labels: [] })
  assert.equal(changeCount(l, saved), 0, 'back to none')
  // New categories start without labels, unless given some (a copy).
  l = createCategory(l, 'new', { parentId: null, name: '新', kind: 'expense' })
  assert.deepEqual(l.categories.find((c) => c.id === 'new')?.labels, [])
  l = createCategory(l, 'copy', {
    parentId: null,
    name: '副本',
    kind: 'expense',
    labels: ['車'],
  })
  assert.deepEqual(l.categories.find((c) => c.id === 'copy')?.labels, ['車'])
}

// Lines with changes waiting are marked: + new, ~ changed (the category, its
// base or an allocation); saving or taking a change back clears the mark.
{
  const known = [
    category('food', '餐飲', null, 0),
    category('gas', '加油', null, 1),
  ]
  let l = emptyBuffer(known)
  assert.equal(lineStatuses(l, known).size, 0, 'nothing changed')
  l = createCategory(l, 'new', { parentId: null, name: '新', kind: 'expense' })
  assert.equal(lineStatuses(l, known).get('new'), 'new')
  assert.equal(lineStatuses(l, known).has('food'), false, 'others untouched')
  l = setAllocations(
    l,
    '2026-01',
    [{ categoryId: 'new', amount: 100 }],
    () => 0,
  )
  assert.equal(lineStatuses(l, known).get('new'), 'new', 'still new')
  l = setAllocations(
    l,
    '2026-01',
    [{ categoryId: 'food', amount: 500 }],
    () => 0,
  )
  assert.equal(lineStatuses(l, known).get('food'), 'changed', 'allocation')
  l = setAllocations(l, '2026-01', [{ categoryId: 'food', amount: 0 }], () => 0)
  assert.equal(lineStatuses(l, known).has('food'), false, 'taken back')
  l = setBase(l, 'gas', 300)
  assert.equal(lineStatuses(l, known).get('gas'), 'changed', 'base')
  l = updateCategory(l, 'gas', { name: '油錢' })
  assert.equal(lineStatuses(l, known).get('gas'), 'changed', 'renamed')
  // A new line renumbers its siblings: they are not marked; a line moved
  // past its neighbours is.
  const three = [
    category('a', 'A', null, 0),
    category('b', 'B', null, 5),
    category('c', 'C', null, 9),
  ]
  let m = createCategory(emptyBuffer(three), 'n', {
    parentId: null,
    name: 'N',
    kind: 'expense',
    index: 1,
  })
  assert.deepEqual([...lineStatuses(m, three)], [['n', 'new']])
  m = moveCategory(emptyBuffer(three), 'a', null, 2)
  assert.deepEqual([...lineStatuses(m, three).keys()], ['a'])
  // After :w the saved categories are what the buffer has: no marks.
  const fresh = l.categories
  assert.equal(lineStatuses(emptyBuffer(fresh), fresh).size, 0, 'saved')
}

console.log('budget-buffer: ok')
