// Run with `pnpm test`; dependency-free like split.test.ts.
import assert from 'node:assert/strict'
import { newEntry } from './quick-entry.ts'
import {
  balanceText,
  chooseWay,
  entryFromExpense,
  expenseLocked,
  newSharedEntry,
  partToggles,
  setLine,
  settlementEntry,
  shareWith,
  sharedChoice,
  sharedInput,
  sharedLines,
  sharedNeeds,
  sharedProblem,
  sharedRow,
  unshare,
} from './quick-split.ts'
import type { QuickEntry } from './quick-entry.ts'
import type { Context } from './register.ts'
import type { People } from './split.ts'

const me = 'me'
const ming = 'ming'
const hua = 'hua'
const bank = 'bank'
const loan = 'loan'
const food = 'food'
const ctx: Context = {
  minorUnits: 0,
  accounts: new Map([
    [bank, { id: bank, name: '台新', onBudget: true, closed: false }],
    [loan, { id: loan, name: '車貸', onBudget: false, closed: false }],
  ]),
  categories: new Map([
    [
      food,
      {
        id: food,
        path: '飲食/外食',
        name: '外食',
        kind: 'expense',
        archived: false,
        isSystem: false,
      },
    ],
  ]),
}
const friend: People = {
  me,
  members: [
    { id: me, name: '我' },
    { id: ming, name: '小明' },
  ],
  friend: ming,
}
const group: People = {
  me,
  members: [
    { id: me, name: '我' },
    { id: ming, name: '小明' },
    { id: hua, name: '小華' },
  ],
  friend: null,
}
const withMing = { kind: 'friend' as const, id: ming }

// ---------- sharing a quick entry
const blank = newEntry('x1', '2026-12-08', bank)
let e: QuickEntry = shareWith(
  { ...blank, direction: 'in', transferTo: loan },
  withMing,
  friend,
  ctx,
)
assert.equal(e.direction, 'out')
assert.equal(e.transferTo, null, 'an expense has no transfer')
assert.equal(e.accountId, bank)
assert.equal(
  shareWith({ ...blank, accountId: loan }, withMing, friend, ctx).accountId,
  null,
  'only an on-budget account pays',
)
assert.equal(unshare(e).shared, null)
assert.equal(sharedChoice(e, friend, ctx).text, '我付・平分')
assert.deepEqual(sharedNeeds(e, friend, ctx), { account: true, category: true })
assert.deepEqual(sharedLines(e, friend, ctx), [], 'two halves: nothing to type')

assert.deepEqual(sharedProblem(e, friend, ctx), {
  field: 'payee',
  message: '請輸入收付款對象或說明，例如：鼎泰豐、晚餐',
})
e = { ...e, payee: '鼎泰豐', note: '晚餐' }
assert.equal(sharedProblem(e, friend, ctx)?.field, 'amount')
e = { ...e, amount: '1200' }
assert.deepEqual(sharedProblem(e, friend, ctx), {
  field: 'category',
  message: '我的份要記在哪個類別？',
})
e = { ...e, categoryId: food }
assert.equal(sharedProblem(e, friend, ctx), null)
assert.deepEqual(sharedInput(e, friend, ctx), {
  id: 'x1',
  kind: 'expense',
  date: '2026-12-08',
  description: '晚餐',
  note: '',
  total: 1200,
  splitMethod: 'equal',
  payers: [{ userId: me, amount: 1200 }],
  shares: [{ userId: me }, { userId: ming }],
  payee: '鼎泰豐',
  accountId: bank,
  categoryId: food,
})

// The friend paid it all and it is all mine: no account of mine.
const theirs = chooseWay(e, friend, ctx, '小明付・全算我')
assert.ok(typeof theirs !== 'string')
assert.equal(sharedChoice(theirs, friend, ctx).text, '小明付・全算我')
assert.deepEqual(sharedNeeds(theirs, friend, ctx), {
  account: false,
  category: true,
})
assert.deepEqual(sharedInput(theirs, friend, ctx)?.payers, [
  { userId: ming, amount: 1200 },
])
assert.equal(
  chooseWay(e, friend, ctx, '隨便'),
  '請從清單選，例如：我付・平分、小明付・全算我、我還小明',
)
assert.ok(sharedChoice(e, friend, ctx).options.includes('我還小明'))

// 指定金額 with a friend: my part typed on my line, the friend's the rest.
const exact = chooseWay(e, friend, ctx, '指定金額')
assert.ok(typeof exact !== 'string')
assert.equal(partToggles(exact), false)
const lines = sharedLines(exact, friend, ctx)
assert.deepEqual(
  lines.map((l) => [l.name, l.part]),
  [
    ['我', '600'],
    ['小明', '600'],
  ],
  'half each to start',
)
const mine = setLine(exact, friend, ctx, me, 'part', '400')
assert.ok(typeof mine !== 'string')
assert.deepEqual(
  sharedLines(mine, friend, ctx).map((l) => l.part),
  ['400', '800'],
)
assert.equal(
  setLine(exact, friend, ctx, me, 'part', '-1'),
  '份是多少？例如 300',
)

// ---------- a group's equal split: members switched in and out
let g = shareWith(
  { ...blank, payee: '全聯', amount: '900', categoryId: food },
  { kind: 'group', id: 'trip' },
  group,
  ctx,
)
assert.equal(sharedChoice(g, group, ctx).text, '我付・平分')
assert.equal(partToggles(g), true)
assert.deepEqual(
  sharedLines(g, group, ctx).map((l) => [l.name, l.part, l.share]),
  [
    ['我', '分', '300'],
    ['小明', '分', '300'],
    ['小華', '分', '300'],
  ],
)
const two = setLine(g, group, ctx, hua, 'part', '')
assert.ok(typeof two !== 'string')
g = two
assert.equal(sharedChoice(g, group, ctx).text, '我付・2 人平分')
assert.deepEqual(sharedInput(g, group, ctx)?.shares, [
  { userId: me },
  { userId: ming },
])

// A group's 指定金額 whose parts do not add up says so, without :sum.
const parts = chooseWay(g, group, ctx, '指定金額')
assert.ok(typeof parts !== 'string')
const typed = setLine(parts, group, ctx, me, 'part', '100')
assert.ok(typeof typed !== 'string')
assert.equal(sharedProblem(typed, group, ctx)?.field, 'split')
assert.ok(!sharedProblem(typed, group, ctx)?.message.includes(':sum'))

// ---------- settling up
const back = settlementEntry(
  'x2',
  '2026-12-08',
  withMing,
  friend,
  ming,
  me,
  350,
  0,
  bank,
)
assert.equal(back.direction, 'in')
assert.equal(sharedChoice(back, friend, ctx).text, '小明還我')
assert.deepEqual(sharedNeeds(back, friend, ctx), {
  account: true,
  category: false,
})
assert.equal(sharedProblem(back, friend, ctx), null)
assert.deepEqual(sharedInput(back, friend, ctx)?.payers, [
  { userId: ming, amount: 350 },
])
const settled = chooseWay(e, friend, ctx, '我還小明')
assert.ok(typeof settled !== 'string')
assert.equal(settled.categoryId, null, 'a settlement has no category')

// ---------- saved expenses
const saved = sharedRow(e, friend, ctx)
assert.ok(saved)
const base = {
  ...saved,
  note: '自己的備註',
  base: {
    editable: true,
    recordedBy: me,
  } as unknown as NonNullable<typeof saved.base>,
}
const again = entryFromExpense(base, withMing, 0)
assert.equal(again.amount, '1200')
assert.equal(again.note, '晚餐', 'the 說明 is the entry note')
assert.equal(
  sharedInput({ ...again, amount: '1300' }, friend, ctx, base)?.note,
  '自己的備註',
  'the expense keeps its own note',
)
assert.equal(expenseLocked(base, friend), null)
assert.equal(
  expenseLocked(
    { ...base, foreign: { currency: 'JPY', amount: 5000 } },
    friend,
  ),
  '外幣的分帳請在電腦上修改',
)
assert.equal(
  expenseLocked(
    {
      ...base,
      base: {
        editable: false,
        recordedBy: ming,
      } as unknown as NonNullable<typeof saved.base>,
    },
    friend,
  ),
  '小明 記的分帳，你不能修改（對方沒有允許你修改）',
)

// ---------- a friend's or group's page
const started = newSharedEntry('x3', '2026-12-08', withMing, friend)
assert.equal(started.accountId, null)
assert.equal(sharedChoice(started, friend, ctx).text, '我付・平分')
const money = (n: number) => String(n)
assert.equal(balanceText(0, friend, money), '已結清')
assert.equal(balanceText(300, friend, money), '小明欠我 300')
assert.equal(balanceText(-300, friend, money), '我欠小明 300')
assert.equal(balanceText(300, group, money), '別人欠我 300')

console.log('quick-split: ok')
