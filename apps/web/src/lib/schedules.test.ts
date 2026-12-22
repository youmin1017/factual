// Run with: node --experimental-strip-types src/lib/schedules.test.ts
import assert from 'node:assert/strict'
import {
  comingTotals,
  lineAccount,
  managedOf,
  newScheduleRow,
  nextOf,
  parseMode,
  rowFromSchedule,
  ruleText,
  scheduleAmountText,
  scheduleCellText,
  scheduleCells,
  scheduleFromRow,
  schedulePatch,
  scheduleStatus,
  schedulesFromCells,
  toScheduleInput,
  validateSchedule,
} from './schedules.ts'
import type { Context } from './register.ts'
import type { Schedule, ScheduleRow } from './schedules.ts'

const ctx: Context = {
  accounts: new Map([
    ['bank', { id: 'bank', name: '台新', onBudget: true, closed: false }],
    ['card', { id: 'card', name: '玉山卡', onBudget: true, closed: false }],
    ['loan', { id: 'loan', name: '車貸', onBudget: false, closed: false }],
  ]),
  categories: new Map([
    [
      'food',
      {
        id: 'food',
        path: '飲食',
        name: '飲食',
        kind: 'expense',
        archived: false,
        isSystem: false,
      },
    ],
    [
      'fun',
      {
        id: 'fun',
        path: '娛樂/訂閱',
        name: '訂閱',
        kind: 'expense',
        archived: false,
        isSystem: false,
      },
    ],
  ]),
  minorUnits: 0,
}
const today = '2026-11-23'

function apply(
  row: ScheduleRow,
  col: Parameters<typeof schedulePatch>[1],
  text: string,
): ScheduleRow {
  const p = schedulePatch(row, col, text, ctx, today)
  if (typeof p === 'string') throw new Error(`${col} ${text}: ${p}`)
  return { ...row, ...p }
}

// A new line: typing a rule starts it at its first occurrence from today.
let row = newScheduleRow('s1', 'card')
assert.equal(scheduleStatus(row), 'new')
assert.deepEqual(validateSchedule(row, ctx), {
  field: 'rule',
  message: '請輸入週期，例如：每月 5 日',
})
row = apply(row, 'rule', ' 每月5號 假日順延 ')
// Kept the one way rules are shown.
assert.equal(row.source, '每月 5 日，遇假日延後')
assert.equal(row.rule, 'FREQ=MONTHLY;BYMONTHDAY=5')
assert.equal(row.shift, 'nextWorkday')
assert.equal(row.start, '2026-12-05')
// 2026-12-05 is a Saturday.
assert.deepEqual(nextOf(row, today), {
  nominal: '2026-12-05',
  date: '2026-12-07',
})
assert.equal(validateSchedule(row, ctx)?.field, 'outflow')

row = apply(row, 'payee', 'Netflix')
row = apply(row, 'outflow', '390')
assert.equal(row.amount, -390)
assert.equal(validateSchedule(row, ctx)?.field, 'category')
row = apply(row, 'category', '訂閱')
assert.equal(row.categoryId, 'fun')
assert.equal(validateSchedule(row, ctx), null)
assert.equal(row.budgetMode, 'full')

// An amount is a plain number; whether it is an estimate is its own column.
row = apply(row, 'outflow', '1,200')
assert.equal(row.amount, -1200)
assert.equal(
  typeof schedulePatch(row, 'outflow', '~1200', ctx, today),
  'string',
)
row = { ...row, estimate: true }
assert.equal(scheduleAmountText(row, 'outflow', 0), '1,200')
assert.equal(scheduleAmountText(row, 'outflow', 0, true), '1200')
assert.equal(scheduleAmountText(row, 'inflow', 0), '')
assert.equal(scheduleCellText(row, 'outflow', ctx, null), '1200')

// The budget mode by label, its start, or its code.
assert.equal(parseMode('平均'), 'spread')
assert.equal(parseMode('攤'), 'spread')
assert.equal(parseMode('全'), 'full')
assert.equal(parseMode('不'), 'notBudgeted')
assert.equal(parseMode('spread'), 'spread')
assert.equal(parseMode('x'), null)
assert.equal(typeof schedulePatch(row, 'mode', 'x', ctx, today), 'string')

// 下次 sets the start; a date the rule does not give starts from there.
row = apply(row, 'next', '2027/1/5')
assert.equal(row.start, '2027-01-05')
assert.deepEqual(nextOf(row, today), {
  nominal: '2027-01-05',
  date: '2027-01-05',
})

// A transfer to a tracking account still needs a category; one between
// budget accounts has none.
row = apply(row, 'payee', '@車貸')
assert.equal(row.transferTo, 'loan')
assert.equal(row.categoryId, 'fun')
row = apply(row, 'payee', '@台新')
assert.equal(row.categoryId, null)
assert.equal(validateSchedule(row, ctx), null)
assert.equal(
  typeof schedulePatch(row, 'category', '飲食', ctx, today),
  'string',
)
assert.equal(
  typeof schedulePatch(row, 'payee', '@玉山卡', ctx, today),
  'string',
)
assert.equal(scheduleCellText(row, 'payee', ctx, null), '@台新')
assert.equal(toScheduleInput(row).payee, '')

// A saved schedule is clean until changed; the server's next is shown
// while its rule and start are untouched.
const saved: Schedule = {
  id: 's2',
  source: '每月 5 日',
  rule: 'FREQ=MONTHLY;BYMONTHDAY=5',
  start: '2026-11-05',
  holidayShift: 'noShift',
  payee: '房東',
  note: '',
  accountId: 'bank',
  transferAccountId: null,
  categoryId: 'food',
  amount: -12000,
  estimate: false,
  budgetMode: 'full',
  paused: false,
  nextOccurrence: '2027-01-05',
  nextDate: '2027-01-05',
  skips: ['2026-12-05'],
  managed: null,
}
let s = rowFromSchedule(saved)
assert.equal(scheduleStatus(s), 'clean')
assert.deepEqual(nextOf(s, today), {
  nominal: '2027-01-05',
  date: '2027-01-05',
})
// Retyping the same rule, however written, changes nothing.
s = apply(s, 'rule', 'monthly on the 5th')
assert.equal(s.start, '2026-11-05')
assert.equal(scheduleStatus(s), 'clean')
// English is kept as rules are shown, too.
assert.equal(apply(s, 'rule', 'every 2 weeks on fri').source, '每 2 週五')
assert.equal(ruleText({ ...s, source: 'monthly on the 5th' }), '每月 5 日')
// A different rule starts again from today.
s = apply(s, 'rule', '每月 10 日')
assert.equal(s.start, '2026-12-10')
assert.deepEqual(nextOf(s, today), {
  nominal: '2026-12-10',
  date: '2026-12-10',
})
assert.equal(
  scheduleStatus({ ...rowFromSchedule(saved), deleted: true }),
  'deleted',
)
assert.equal(
  scheduleStatus({ ...rowFromSchedule(saved), paused: true }),
  'changed',
)

// Ended rules have no next.
assert.equal(
  nextOf(
    rowFromSchedule({ ...saved, nextOccurrence: null, nextDate: null }),
    today,
  ),
  null,
)
assert.equal(
  typeof schedulePatch(
    newScheduleRow('x', 'bank'),
    'rule',
    '每月 5 日 到 2020/1/1',
    ctx,
    today,
  ),
  'string',
)
assert.equal(
  typeof schedulePatch(newScheduleRow('x', 'bank'), 'next', '12/5', ctx, today),
  'string',
)

// :schedule on a register row: monthly on its day, from after it, never today.
{
  const { newRow } = await import('./register.ts')
  const paid = {
    ...newRow('t1', '2026-11-05', 'card'),
    payee: '健身房',
    categoryId: 'food',
    amount: -1500,
  }
  const made = scheduleFromRow(paid, 's9', '2026-11-23')
  assert.ok(typeof made !== 'string')
  assert.equal(made.input.source, '每月 5 日')
  assert.equal(made.input.rule, 'FREQ=MONTHLY;BYMONTHDAY=5')
  assert.equal(made.first, '2026-12-05')
  assert.equal(made.input.start, '2026-12-05')
  assert.equal(made.input.amount, -1500)
  assert.equal(made.input.budgetMode, 'full')
  // Entered today for today: the next one is next month's.
  const todays = scheduleFromRow(
    { ...paid, date: '2026-11-23' },
    's9',
    '2026-11-23',
  )
  assert.ok(typeof todays !== 'string')
  assert.equal(todays.first, '2026-12-23')
  // The 31st, or a shorter month's last day (ADR-175).
  const late = scheduleFromRow(
    { ...paid, date: '2026-10-31' },
    's9',
    '2026-11-23',
  )
  assert.ok(typeof late !== 'string')
  assert.equal(late.input.source, '每月 31 日（小月月底）')
  assert.equal(late.first, '2026-11-30')
  assert.equal(
    scheduleFromRow({ ...paid, amount: 0 }, 's9', '2026-11-23'),
    '金額是 0 的交易不能變成排程',
  )
}

// :installment N: the first stays on the row (with the remainder), the
// rest still to come become a counted schedule; past dates count as paid.
{
  const { newRow } = await import('./register.ts')
  const { installmentPlan } = await import('./schedules.ts')
  const laptop = {
    ...newRow('t2', '2026-11-15', 'card'),
    payee: 'Apple',
    categoryId: 'food',
    amount: -10000,
  }
  const plan = installmentPlan(laptop, 3, 's10', '2026-11-23')
  assert.ok(typeof plan !== 'string')
  assert.equal(plan.first, -3334)
  assert.equal(plan.each, -3333)
  assert.equal(plan.first + plan.each * 2, -10000)
  assert.equal(plan.left, 2)
  assert.equal(plan.past, 0)
  assert.equal(plan.input.source, '每月 15 日，共 2 次')
  assert.equal(plan.input.start, '2026-12-15')
  assert.equal(plan.input.amount, -3333)
  assert.equal(plan.input.budgetMode, 'full')
  assert.equal(plan.input.note, '分期（共 3 期）')
  // Bought in July in 12, the card's opening balance on 10/01 (ADR-175):
  // August and September are in that balance; October and November are
  // posted when the plan is saved.
  const old = installmentPlan(
    { ...laptop, date: '2026-07-15', amount: -12000 },
    12,
    's11',
    '2026-11-23',
    0,
    '2026-10-01',
  )
  assert.ok(typeof old !== 'string')
  assert.equal(old.past, 2)
  assert.equal(old.left, 9)
  assert.equal(old.due, 2)
  assert.equal(old.input.start, '2026-10-15')
  assert.equal(old.input.source, '每月 15 日，共 9 次')
  // No opening balance: every period after the purchase is the schedule's.
  const fresh = installmentPlan(
    { ...laptop, date: '2026-07-15', amount: -12000 },
    12,
    's11',
    '2026-11-23',
  )
  assert.ok(typeof fresh !== 'string')
  assert.equal(fresh.past, 0)
  assert.equal(fresh.left, 11)
  assert.equal(fresh.due, 4)
  assert.equal(fresh.input.start, '2026-08-15')
  // Bought on 10/30: the 30th, February's last day (ADR-175); 11/30 is due.
  const late = installmentPlan(
    { ...laptop, date: '2026-10-30' },
    6,
    's12',
    '2026-12-08',
    0,
    '2026-11-20',
  )
  assert.ok(typeof late !== 'string')
  assert.equal(late.input.start, '2026-11-30')
  assert.equal(late.input.source, '每月 30 日（小月月底），共 5 次')
  assert.equal(late.due, 1)
  assert.equal(
    typeof installmentPlan(
      { ...laptop, date: '2025-01-15' },
      3,
      's',
      '2026-11-23',
      0,
      '2026-01-01',
    ),
    'string',
    'every period before the opening balance',
  )
  assert.equal(
    installmentPlan({ ...laptop, amount: 500 }, 3, 's', '2026-11-23'),
    '只有支出可以分期',
  )
  assert.equal(installmentPlan(laptop, 1, 's', '2026-11-23'), '期數是 2 到 120')
  // The schedule names the purchase (ADR-171); what cannot be split says why.
  assert.equal(plan.input.installmentOf, 't2')
  assert.equal(plan.input.installmentTotal, -10000, 'the purchase, all periods')
  assert.equal(plan.input.installmentCount, 3)
  assert.equal(plan.input.installmentRate, 0)
  // With interest (ADR-172): equal payments of principal and interest.
  const { installmentAmounts, installmentPreview, readInstallmentForm } =
    await import('./schedules.ts')
  assert.deepEqual(installmentAmounts(-10000, 3), {
    first: -3334,
    each: -3333,
    paid: -10000,
  })
  const withRate = installmentAmounts(-12000, 12, 6)
  assert.equal(withRate.each, -1033, '12,000 at 6% a year over 12 months')
  assert.equal(withRate.first, -1033)
  assert.equal(withRate.paid, -12396)
  const charged = installmentPlan(laptop, 12, 's13', '2026-11-23', 6)
  assert.ok(typeof charged !== 'string')
  assert.equal(charged.each, installmentAmounts(-10000, 12, 6).each)
  assert.equal(charged.input.installmentRate, 60000)
  assert.equal(charged.input.installmentTotal, -10000, 'the purchase itself')
  assert.equal(
    installmentPlan(laptop, 12, 's', '2026-11-23', 150),
    '年利率是 0 到 100',
  )
  assert.deepEqual(readInstallmentForm({ count: '12', rate: '' }), {
    count: 12,
    rate: 0,
  })
  assert.deepEqual(readInstallmentForm({ count: '6', rate: '2.5' }), {
    count: 6,
    rate: 2.5,
  })
  assert.equal(typeof readInstallmentForm({ count: '12', rate: 'x' }), 'string')
  assert.deepEqual(readInstallmentForm({ count: '', rate: '6' }), {
    count: 0,
    rate: 0,
  })
  assert.equal(
    installmentPreview(-12000, { count: ' ', rate: '' }, 0),
    '不分期：這筆改回全額',
  )
  assert.equal(typeof readInstallmentForm({ count: '1', rate: '' }), 'string')
  assert.equal(
    installmentPreview(-12000, { count: '12', rate: '' }, 0),
    '每期 1,000，共 12,000',
  )
  assert.equal(
    installmentPreview(-10000, { count: '3', rate: '0' }, 0),
    '第 1 期 3,334，之後每期 3,333，共 10,000',
  )
  assert.equal(
    installmentPreview(-12000, { count: '12', rate: '6' }, 0),
    '每期 1,033，共 12,396（利息 396）',
  )
  const { installmentBlocked } = await import('./schedules.ts')
  assert.equal(installmentBlocked(laptop), null)
  assert.equal(
    installmentBlocked({ ...laptop, amount: 500 }),
    '只有支出可以分期',
  )
  assert.equal(
    installmentBlocked({ ...laptop, transferTo: 'bank' }),
    '轉帳不能分期',
  )
}

// A card's autopay is listed read-only (ADR-152): nothing typed changes it,
// and gx opens the card.
const autopay = rowFromSchedule({
  ...saved,
  id: 's3',
  payee: '',
  note: '自動扣繳',
  accountId: 'bank',
  transferAccountId: 'card',
  categoryId: null,
  amount: 0,
  budgetMode: 'notBudgeted',
  skips: [],
  managed: { kind: 'autopay', accountId: 'card' },
})
assert.equal(managedOf(autopay)?.kind, 'autopay')
assert.equal(scheduleStatus(autopay), 'clean')
assert.match(
  schedulePatch(autopay, 'note', '改', ctx, today) as string,
  /卡片的設定/,
)
assert.equal(lineAccount(autopay), 'card')
assert.equal(managedOf(s), null)
assert.equal(lineAccount(s), 'bank')

// Copied as spreadsheet cells, with a header, and pasted back as new lines.
{
  let rent = newScheduleRow('r1', 'bank')
  rent = apply(rent, 'rule', '每月 5 日')
  rent = apply(rent, 'payee', '房東')
  rent = apply(rent, 'category', '飲食')
  rent = apply(rent, 'outflow', '12000')
  rent = { ...rent, estimate: true }
  const cells = scheduleCells([rent], ctx, (r) => nextOf(r, today))
  assert.deepEqual(cells[0].slice(0, 3), ['週期', '下次', '收付款對象'])
  assert.equal(cells[1][0], '每月 5 日')
  let n = 0
  const fresh = () => newScheduleRow(`p${++n}`, 'card')
  const back = schedulesFromCells(cells, ctx, today, fresh)
  assert.deepEqual(back.problems, [])
  const [copy] = back.rows
  assert.equal(copy.id, 'p1')
  for (const k of [
    'rule',
    'start',
    'payee',
    'categoryId',
    'accountId',
    'amount',
    'estimate',
    'budgetMode',
  ] as const)
    assert.deepEqual(copy[k], rent[k], k)
  // No header: the grid's order; a cell that cannot be read leaves its line out.
  const loose = schedulesFromCells(
    [
      ['每週一', '', '健身房', '', '', '', '500'],
      ['每月 1 日', '', '', '', '不存在'],
    ],
    ctx,
    today,
    fresh,
  )
  assert.equal(loose.rows.length, 1)
  assert.equal(loose.rows[0].amount, -500)
  assert.equal(loose.rows[0].accountId, 'card')
  assert.equal(loose.problems[0].line, 2)
  assert.match(loose.problems[0].message, /^類別：/)
}

// What is coming: out and in apart; a transfer counts when it spends an
// envelope, whole or in part.
{
  const plain = { transferAccountId: null, categoryId: 'food' }
  const part = { memo: '', accountId: 'bank' }
  assert.deepEqual(
    comingTotals([
      { ...plain, amount: -500 },
      { ...plain, amount: 60000 },
      { amount: -8000, transferAccountId: 'card', categoryId: null },
      { amount: -5000, transferAccountId: 'fund', categoryId: 'invest' },
      {
        amount: -12000,
        transferAccountId: 'loan',
        categoryId: null,
        entries: [
          { ...part, categoryId: 'home', amount: -9000 },
          { ...part, categoryId: 'interest', amount: -3000 },
          { ...part, accountId: 'loan', categoryId: null, amount: 9000 },
        ],
      },
    ]),
    { count: 4, out: 17500, in: 60000 },
  )
  assert.deepEqual(comingTotals([]), { count: 0, out: 0, in: 0 })
}

console.log('schedules: ok')
