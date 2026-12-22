import assert from 'node:assert/strict'
import {
  asKind,
  comingOf,
  dueAtOnce,
  fromPayer,
  kindOf,
  ruleFormOf,
  startingRule,
  toggledWeekdays,
  withRule,
} from './phone-schedule.ts'
import { fieldPatch, formText } from './rule-form.ts'
import { newScheduleRow, ruleText } from './schedules.ts'
import type { Context } from './register.ts'
import type { ScheduleRow } from './schedules.ts'

const category = (id: string, path: string, kind: 'expense' | 'income') => ({
  id,
  name: path,
  path,
  kind,
  archived: false,
  isSystem: false,
  systemKey: null,
  parentId: null,
})
const ctx = {
  accounts: new Map([
    ['bank', { id: 'bank', name: '銀行', onBudget: true, closed: false }],
    ['cash', { id: 'cash', name: '現金', onBudget: true, closed: false }],
    ['stock', { id: 'stock', name: '證券', onBudget: false, closed: false }],
  ]),
  categories: new Map([
    ['rent', category('rent', '房租', 'expense')],
    ['pay', category('pay', '薪水', 'income')],
  ]),
  minorUnits: 0,
} as unknown as Context

const today = '2026-12-22'
const base: ScheduleRow = {
  ...newScheduleRow('a', 'bank'),
  payee: '房東',
  amount: -15000,
  categoryId: 'rent',
}

// ---------- which way the money goes
assert.equal(kindOf(base), 'out')
assert.equal(kindOf({ ...base, amount: 15000 }), 'in')
assert.equal(kindOf({ ...base, transferTo: 'cash' }), 'transfer')

const income = asKind(base, 'in', ctx)
assert.equal(income.amount, 15000)
assert.equal(income.categoryId, null, 'a spending category does not fit income')
assert.equal(asKind(income, 'out', ctx).amount, -15000)
assert.equal(asKind({ ...base, amount: 0 }, 'out', ctx).amount, 0)
assert.ok(!Object.is(asKind({ ...base, amount: 0 }, 'out', ctx).amount, -0))

// Between two accounts of the budget a transfer has no category; out of it, it does.
const within = asKind({ ...base, transferTo: 'cash' }, 'transfer', ctx)
assert.equal(within.payee, '')
assert.equal(within.categoryId, null)
assert.equal(
  asKind({ ...base, transferTo: 'stock' }, 'transfer', ctx).categoryId,
  'rent',
)

// A transfer written by the account that receives is turned round.
const received = { ...base, transferTo: 'cash', amount: 3000 }
assert.deepEqual(
  (({ accountId, transferTo, amount }) => ({ accountId, transferTo, amount }))(
    fromPayer(received),
  ),
  { accountId: 'cash', transferTo: 'bank', amount: -3000 },
)
assert.equal(fromPayer(base), base)

// ---------- the rule
assert.equal(startingRule(today), '每月 22 日')
assert.equal(startingRule('2026-12-30'), '每月最後一天')
const monthly = withRule(base, startingRule(today), ctx, today)
assert.ok(typeof monthly !== 'string')
assert.equal(monthly.start, today)
assert.equal(ruleText(monthly), '每月 22 日')
assert.equal(typeof withRule(base, '亂打', ctx, today), 'string')

const weekly = fieldPatch(ruleFormOf(monthly, today), 'freq', '每週', today)
assert.ok(typeof weekly !== 'string')
assert.deepEqual(weekly.weekdays, [1], '2026-12-22 is a Tuesday')
assert.equal(toggledWeekdays(weekly, 4), '二、五')
assert.equal(toggledWeekdays(weekly, 1), '二', 'the last day stays')
assert.equal(formText(weekly), '每週二')

assert.deepEqual(
  comingOf(monthly, today, 3).map((o) => o.date),
  ['2026-12-22', '2027-01-22', '2027-02-22'],
)
assert.deepEqual(comingOf(base, today, 3), [])

// ---------- what saving posts at once
assert.equal(dueAtOnce(monthly, today), 1)
assert.equal(dueAtOnce({ ...monthly, start: '2026-10-22' }, today), 3)
assert.equal(dueAtOnce({ ...monthly, start: '2027-01-22' }, today), 0)
assert.equal(dueAtOnce({ ...monthly, paused: true }, today), 0)
const daily = withRule(base, '每天', ctx, today)
assert.ok(typeof daily !== 'string')
assert.equal(dueAtOnce({ ...daily, start: '2026-08-15' }, today), 130)

console.log('phone-schedule: ok')
