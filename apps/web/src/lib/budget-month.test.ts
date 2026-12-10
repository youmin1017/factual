// Run with `pnpm test`; dependency-free like money.test.ts.
import assert from 'node:assert/strict'
import {
  afterSubtree,
  available,
  budgetLines,
  categoryNodes,
  copyLastMonth,
  envelopeState,
  envelopeStateCounts,
  fillPlan,
  findEnvelope,
  guidesBelow,
  incomeLines,
  monthLabel,
  monthTotals,
  newPlace,
  offTarget,
  pageLines,
  pageMonths,
  pastePlan,
  pasteTargets,
  shiftMonth,
  siblingsOf,
  targetTotal,
  topDown,
  treeGuides,
  uniqueName,
} from './budget-month.ts'
import type { Schemas } from './api'

type Category = Schemas['Category']
type BudgetLine = ReturnType<typeof budgetLines>[number]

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
    archived: false,
    sortOrder: 0,
    budgetBase: null,
    labels: [],
    ...extra,
  }
}

const categories: Array<Category> = [
  cat('income', '收入', null, { kind: 'income', pooled: false }),
  cat('opening', '期初餘額', null, { kind: 'income', isSystem: true }),
  cat('food', '飲食', null, { sortOrder: 0 }),
  cat('eat-out', '外食', 'food'),
  cat('home', '居住', null, { pooled: false, sortOrder: 1 }),
  cat('rent', '房租', 'home', { sortOrder: 0 }),
  cat('power', '水電', 'home', { sortOrder: 1 }),
  cat('old', '舊類別', null, { archived: true, sortOrder: 2 }),
  cat('kept', '封存但有錢', null, { archived: true, sortOrder: 3 }),
]

const lines = budgetLines(categories, [
  { categoryId: 'food', allocated: 5000, activity: 0, carried: 300 },
  { categoryId: 'eat-out', allocated: 0, activity: -1200, carried: -100 },
  { categoryId: 'rent', allocated: 12000, activity: -12000, carried: 0 },
  { categoryId: 'power', allocated: 1000, activity: -1500, carried: 0 },
  { categoryId: 'kept', allocated: 0, activity: 0, carried: 400 },
])

// Tree order; income, system and empty archived categories are not lines.
assert.deepEqual(
  lines.map((l) => [l.path, l.kind, l.depth]),
  [
    ['飲食', 'envelope', 1],
    ['飲食/外食', 'member', 2],
    ['居住', 'group', 1],
    ['居住/房租', 'envelope', 2],
    ['居住/水電', 'envelope', 2],
    ['封存但有錢', 'envelope', 1],
  ],
)

// A pooled envelope takes in its subcategories' money; members show spending.
const food = lines[0]
assert.deepEqual(
  [food.allocated, food.activity, food.carried, food.balance],
  [5000, -1200, 200, 4000],
)
assert.deepEqual(
  [lines[1].allocated, lines[1].activity, lines[1].balance],
  [0, -1200, 0],
)

// A group sums its envelopes; overspending carries as a negative balance.
assert.deepEqual(
  [lines[2].allocated, lines[2].activity, lines[2].balance],
  [13000, -13500, -500],
)
assert.equal(lines[4].balance, -500)

// Totals count envelopes only, so groups and members are not counted twice.
assert.deepEqual(monthTotals(lines), {
  allocated: 18000,
  activity: -14700,
  balance: 3900,
})

// Copying last month fills only envelopes with nothing this month.
const thisMonth = budgetLines(categories, [
  { categoryId: 'rent', allocated: 13000, activity: 0, carried: 0 },
])
assert.deepEqual(copyLastMonth(thisMonth, lines), [
  { categoryId: 'food', amount: 5000 },
  { categoryId: 'power', amount: 1000 },
])

// Archived categories show on request even when empty.
assert.ok(
  budgetLines(categories, [], { showArchived: true }).some(
    (l) => l.id === 'old',
  ),
)

// Income lines: a parent adds its subcategories; the system category shows
// only in a month it received something.
const withIncome: Array<Category> = [
  ...categories,
  cat('salary', '薪水', 'income', { kind: 'income', pooled: false }),
  cat('bonus', '獎金', 'income', {
    kind: 'income',
    pooled: false,
    sortOrder: 1,
  }),
]
const page = pageLines(withIncome, {
  envelopes: [
    { categoryId: 'food', allocated: 5000, activity: -800, carried: 0 },
  ],
  incomes: [
    { categoryId: 'salary', received: 40000 },
    { categoryId: 'bonus', received: 2000 },
  ],
})
assert.deepEqual(
  page.map((l) => [l.id, l.kind, l.depth]),
  [
    ['section:expense', 'section', 0],
    ['food', 'envelope', 1],
    ['eat-out', 'member', 2],
    ['home', 'group', 1],
    ['rent', 'envelope', 2],
    ['power', 'envelope', 2],
    ['section:income', 'section', 0],
    ['income', 'income', 1],
    ['salary', 'income', 2],
    ['bonus', 'income', 2],
  ],
)
assert.equal(page[0].allocated, 5000)
assert.equal(page[6].activity, 42000)
assert.equal(page[7].activity, 42000)
assert.equal(
  incomeLines(withIncome, [{ categoryId: 'opening', received: 100 }]).some(
    (l) => l.id === 'opening',
  ),
  true,
)

// Where o, O and A put a new category.
assert.deepEqual(newPlace(withIncome, page[4], 'below'), {
  parentId: 'home',
  kind: 'expense',
  index: 1,
  depth: 2,
})
assert.deepEqual(newPlace(withIncome, page[4], 'above'), {
  parentId: 'home',
  kind: 'expense',
  index: 0,
  depth: 2,
})
assert.deepEqual(newPlace(withIncome, page[3], 'child'), {
  parentId: 'home',
  kind: 'expense',
  index: 2,
  depth: 2,
})
// The fourth level is refused; a section adds top-level categories.
assert.equal(newPlace(withIncome, { ...page[4], depth: 3 }, 'child'), null)
assert.deepEqual(newPlace(withIncome, page[6], 'child'), {
  parentId: null,
  kind: 'income',
  index: 1,
  depth: 1,
})
assert.deepEqual(
  siblingsOf(withIncome, null, 'income').map((c) => c.id),
  ['income'],
)
// After 居住 and its subcategories comes the income section.
assert.equal(afterSubtree(page, 3), 6)
assert.equal(afterSubtree(page, 6), 10)

// Yanking categories takes the top-most ones, each with what is under it.
const nodes = categoryNodes(withIncome, ['rent', 'home', 'food', 'opening'])
assert.deepEqual(
  nodes.map((n) => [n.id, n.index, n.children.map((c) => c.id)]),
  [
    ['home', 1, ['rent', 'power']],
    ['food', 0, ['eat-out']],
  ],
)
assert.deepEqual(
  topDown(nodes).map((n) => n.id),
  ['home', 'rent', 'power', 'food', 'eat-out'],
)
assert.equal(nodes[0].children[1].parent, nodes[0])
assert.equal(uniqueName('房租', ['水電']), '房租')
assert.equal(uniqueName('房租', ['房租', '房租 2']), '房租 3')

// Pasted amounts go into the envelopes from the cursor down.
assert.deepEqual(
  pasteTargets(page, 3, 5).map((l) => l.id),
  ['rent', 'power'],
)
assert.deepEqual(
  pasteTargets(page, 0, 2).map((l) => l.id),
  ['food', 'rent'],
)

// Several months line up: a line shows when any month would show it.
const side = pageMonths(categories, [
  { month: '2026-11', envelopes: [], incomes: [] },
  {
    month: '2026-12',
    envelopes: [{ categoryId: 'old', allocated: 0, activity: -50, carried: 0 }],
    incomes: [{ categoryId: 'opening', received: 10 }],
  },
])
assert.deepEqual(
  side[0].lines.map((l) => l.id),
  side[1].lines.map((l) => l.id),
)
assert.ok(side[0].lines.some((l) => l.id === 'old'))
assert.ok(side[0].lines.some((l) => l.id === 'opening'))
assert.equal(side[0].lines.find((l) => l.id === 'old')?.activity, 0)
assert.equal(side[1].lines.find((l) => l.id === 'old')?.activity, -50)
assert.ok(!side[0].lines.some((l) => l.id === 'kept'))

assert.equal(shiftMonth('2026-11', 1), '2026-12')
assert.equal(shiftMonth('2026-12', 1), '2027-01')
assert.equal(shiftMonth('2026-01', -1), '2025-12')
assert.equal(shiftMonth('2026-03', -14), '2025-01')
assert.equal(monthLabel('2026-03'), '2026 年 3 月')

// Targets (ADR-086): on envelopes only; :fill sets them, :copylast skips them.
{
  const month = {
    envelopes: [
      { categoryId: 'food', allocated: 5000, activity: 0, carried: 0 },
      { categoryId: 'rent', allocated: 12000, activity: 0, carried: 0 },
    ],
    incomes: [],
    targets: [
      {
        categoryId: 'food',
        total: 6500,
        overspent: 0,
        base: 5000,
        schedules: [{ scheduleId: 's1', amount: 1500 }],
        goals: [],
      },
      {
        categoryId: 'rent',
        total: 12000,
        overspent: 0,
        base: null,
        schedules: [],
        goals: [],
      },
      // An archived envelope with a target still shows.
      {
        categoryId: 'old',
        total: 300,
        overspent: 0,
        base: 300,
        schedules: [],
        goals: [],
      },
    ],
  }
  const withTargets = pageLines(categories, month)
  const byId = new Map(withTargets.map((l) => [l.id, l]))
  assert.equal(byId.get('food')?.target?.total, 6500)
  assert.equal(byId.get('eat-out')?.target, null)
  assert.ok(byId.has('old'))
  assert.equal(targetTotal(withTargets), 6500 + 12000 + 300)
  const foodLine = byId.get('food')
  const rentLine = byId.get('rent')
  assert.ok(foodLine && rentLine)
  assert.ok(offTarget(foodLine))
  assert.ok(!offTarget(rentLine))
  // Only envelopes off their target, and not archived ones.
  assert.deepEqual(
    fillPlan(withTargets, { pool: 10000 }).set.map((f) => [
      f.line.id,
      f.amount,
    ]),
    [['food', 6500]],
  )
  // Run again once filled: nothing to do.
  const filled = withTargets.map((l) =>
    l.id === 'food' ? { ...l, allocated: 6500 } : l,
  )
  assert.deepEqual(fillPlan(filled, { pool: 10000 }), { set: [], short: [] })
  // The pool limits it; what the envelope has counts first.
  const tight = fillPlan(withTargets, { pool: 1000 })
  assert.deepEqual(
    tight.set.map((f) => [f.line.id, f.amount]),
    [['food', 6000]],
  )
  assert.deepEqual(
    tight.short.map((x) => [x.line.id, x.goalId, x.missing]),
    [['food', null, 500]],
  )
  // :fill! fills it whatever the pool.
  assert.deepEqual(
    fillPlan(withTargets, { pool: -50, force: true }).set.map((f) => f.amount),
    [6500],
  )
  // Nothing in the pool takes nothing back from envelopes below target.
  assert.deepEqual(fillPlan(withTargets, { pool: -50 }).set, [])

  // :fill with goals (ADR-093): bases and schedules first in page order,
  // then the goals in priority order, until the pool runs out.
  {
    const goalMonth = {
      envelopes: [
        { categoryId: 'food', allocated: 0, activity: 0, carried: 0 },
        { categoryId: 'rent', allocated: 0, activity: 0, carried: 0 },
        { categoryId: 'power', allocated: 900, activity: 0, carried: 0 },
      ],
      incomes: [],
      targets: [
        {
          categoryId: 'food',
          total: 3000 + 800,
          overspent: 0,
          base: 3000,
          schedules: [],
          goals: [{ goalId: 'phones', amount: 800 }],
        },
        {
          categoryId: 'rent',
          total: 10000 + 2000,
          overspent: 0,
          base: null,
          schedules: [{ scheduleId: 'rent', amount: 10000 }],
          goals: [{ goalId: 'trip', amount: 2000 }],
        },
        // Over its target: the rest goes back to the pool first.
        {
          categoryId: 'power',
          total: 600,
          overspent: 0,
          base: 600,
          schedules: [],
          goals: [],
        },
      ],
    }
    const goalLines = pageLines(categories, goalMonth)
    const order = new Map([
      ['trip', 0],
      ['phones', 1],
    ])
    // 14,000 + 300 given back: 3,000 and 10,000 first, then the trip (the
    // first goal) gets 1,300 of its 2,000 and the headphones nothing.
    const plan = fillPlan(goalLines, { pool: 14000, goalOrder: order })
    assert.deepEqual(
      plan.set.map((f) => [f.line.id, f.amount]),
      [
        ['food', 3000],
        ['rent', 11300],
        ['power', 600],
      ],
    )
    assert.deepEqual(
      plan.short.map((x) => [x.goalId, x.missing]),
      [
        ['trip', 700],
        ['phones', 800],
      ],
    )
    // The other priority: the headphones first.
    const other = fillPlan(goalLines, {
      pool: 14000,
      goalOrder: new Map([
        ['phones', 0],
        ['trip', 1],
      ]),
    })
    assert.deepEqual(
      other.set.map((f) => [f.line.id, f.amount]),
      [
        ['food', 3800],
        ['rent', 10500],
        ['power', 600],
      ],
    )
    assert.deepEqual(
      other.short.map((x) => [x.goalId, x.missing]),
      [['trip', 1500]],
    )
  }
  // :copylast leaves envelopes with a target alone.
  const empty = pageLines(categories, {
    ...month,
    envelopes: [],
  })
  assert.deepEqual(
    copyLastMonth(empty, lines).map((c) => c.categoryId),
    ['power'],
  )
}

// 可動用 and finding an envelope by name (ADR-095).
{
  const month = {
    envelopes: [
      { categoryId: 'food', allocated: 6000, activity: 0, carried: -1200 },
    ],
    incomes: [],
    spokenFor: [{ categoryId: 'food', schedules: 3800, goals: 1000 }],
  }
  const spoken = pageLines(categories, month)
  const spokenFood = spoken.find((l) => l.id === 'food')
  assert.ok(spokenFood)
  assert.deepEqual(spokenFood.spoken, {
    categoryId: 'food',
    schedules: 3800,
    goals: 1000,
  })
  assert.equal(available(spokenFood), 4800 - 3800 - 1000)
  // Members and groups never hold any of it.
  assert.equal(spoken.find((l) => l.id === 'eat-out')?.spoken, null)
  const rent = spoken.find((l) => l.id === 'rent')
  assert.ok(rent)
  assert.equal(available(rent), 0)

  const found = (text: string) => {
    const got = findEnvelope(spoken, text)
    return typeof got === 'string' ? got : got.id
  }
  assert.equal(found('居住/房租'), 'rent')
  assert.equal(found('房租'), 'rent')
  assert.equal(found(' 飲食 '), 'food')
  assert.match(found('外食'), /共用預算/)
  assert.match(found('居住'), /找不到/)
  assert.match(found(''), /名稱/)

  // Pasting: lines naming budgets set them by name, wherever the cursor is.
  const num = (t: string) => (/^-?\d+$/.test(t.trim()) ? Number(t) : null)
  const byName = pastePlan(
    spoken,
    [
      ['居住', '0'],
      ['居住/房租', '1200'],
      ['飲食', 'x'],
      ['旅行', '5'],
    ],
    0,
    num,
  )
  assert.deepEqual(
    byName.set.map((s) => [s.line.id, s.amount]),
    [['rent', 1200]],
  )
  assert.deepEqual(byName.missing, ['旅行'])
  assert.equal(byName.unread, 1)
  // Amounts alone fill the budgets from the cursor down, keeping their places.
  const firstEnvelope = spoken.findIndex((l) => l.kind === 'envelope')
  const alone = pastePlan(spoken, [['10'], ['-'], ['30', '40']], 0, num)
  const down = pasteTargets(spoken, 0, 3)
  assert.deepEqual(
    alone.set.map((s) => [s.line.id, s.amount]),
    [
      [down[0].id, 10],
      [down[2].id, 30],
    ],
  )
  assert.equal(alone.unread, 1)
  assert.ok(firstEnvelope >= 0)
}

// An envelope's state, the colour of its 餘額.
{
  const at = (l: Partial<BudgetLine>): BudgetLine => ({
    ...food,
    kind: 'envelope',
    allocated: 0,
    activity: 0,
    carried: 0,
    balance: 0,
    target: null,
    spoken: null,
    ...l,
  })
  assert.equal(envelopeState(at({})), 'empty')
  assert.equal(
    envelopeState(at({ activity: -300, balance: -300 })),
    'overspent',
  )
  assert.equal(envelopeState(at({ allocated: 500, activity: -500 })), 'spent')
  assert.equal(
    envelopeState(at({ allocated: 500, activity: -200, balance: 300 })),
    'funded',
  )
  // Less than the target asks, or than schedules and goals hold: short,
  // even with money left; overspent comes first.
  const target = {
    categoryId: food.id,
    total: 1000,
    overspent: 0,
    base: 1000,
    schedules: [],
    goals: [],
  }
  assert.equal(
    envelopeState(at({ allocated: 600, balance: 600, target })),
    'short',
  )
  assert.equal(
    envelopeState(at({ allocated: 1000, balance: 1000, target })),
    'funded',
  )
  assert.equal(
    envelopeState(
      at({
        allocated: 300,
        balance: 300,
        spoken: { categoryId: food.id, schedules: 500, goals: 0 },
      }),
    ),
    'short',
  )
  assert.equal(
    envelopeState(at({ allocated: 600, balance: -100, target })),
    'overspent',
  )
  const counts = envelopeStateCounts([
    at({}),
    at({ balance: -1 }),
    at({ allocated: 5, balance: 5 }),
    at({ allocated: 5, balance: 5, archived: true }),
    { ...at({ balance: -1 }), kind: 'group' },
  ])
  assert.deepEqual(counts, {
    overspent: 1,
    short: 0,
    funded: 1,
    spent: 0,
    empty: 1,
  })
}

// Tree lines tie a shared budget's subcategories to it.
{
  const at = (kind: BudgetLine['kind'], depth: number): BudgetLine => ({
    ...food,
    kind,
    depth,
  })
  const shown = (gs: Array<Array<{ depth: number; kind: string }>>) =>
    gs.map((g) => g.map((x) => `${x.kind}@${x.depth}`).join(' '))
  const tree = [
    at('envelope', 2), // Vehicle
    at('member', 3), //   Car
    at('member', 4), //     Tyres
    at('member', 3), //   Motorcycle
    at('envelope', 2), // Household
    at('envelope', 2), // Dining
    at('member', 3), //   Drink
  ]
  const guides = treeGuides(tree)
  assert.deepEqual(shown(guides), [
    'start@2',
    'tee@2 start@3',
    'through@2 end@3',
    'end@2',
    '',
    'start@2',
    'end@2',
  ])
  // Settings lines under Car carry what Tyres takes from above.
  assert.deepEqual(shown([guidesBelow(guides, 1)]), ['through@2 through@3'])
  assert.deepEqual(shown([guidesBelow(guides, 4)]), [''])
}

// A target asks back the overspending carried in (ADR-198).
{
  const insurance = (carried: number, overspent: number) =>
    budgetLines(
      categories,
      [{ categoryId: 'rent', allocated: 3396, activity: 0, carried }],
      {
        targets: [
          {
            categoryId: 'rent',
            total: 1698 + overspent,
            overspent,
            base: null,
            schedules: [{ scheduleId: 's', amount: 1698 }],
            goals: [],
          },
        ],
        spokenFor: [{ categoryId: 'rent', schedules: 1698, goals: 0 }],
      },
    ).find((l) => l.id === 'rent')
  // Two instalments paid before anything was allocated, the third ahead:
  // 3,396 makes good the two, and the target says 1,698 is still missing.
  const car = insurance(-3396, 3396)
  assert.equal(car?.target?.total, 5094)
  assert.ok(car)
  assert.ok(offTarget(car) && car.allocated < 5094)
  assert.equal(envelopeState(car), 'short')
  // Worked out again from what is carried as shown (an earlier month's
  // allocation waiting in the buffer), not from what the server said.
  assert.equal(insurance(-1000, 3396)?.target?.total, 2698)
  assert.equal(insurance(500, 3396)?.target?.total, 1698)
  // Overspending alone makes a target, and :fill makes it good first.
  const bare = budgetLines(categories, [
    { categoryId: 'power', allocated: 0, activity: 0, carried: -500 },
  ]).find((l) => l.id === 'power')
  assert.deepEqual(
    bare?.target && [bare.target.total, bare.target.overspent],
    [500, 500],
  )
  assert.deepEqual(
    fillPlan(bare ? [bare] : [], { pool: 300 }).set.map((f) => f.amount),
    [300],
  )
  assert.equal(
    budgetLines(categories, []).find((l) => l.id === 'power')?.target,
    null,
  )
}

console.log('budget-month: ok')
