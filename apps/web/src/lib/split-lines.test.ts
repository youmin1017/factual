// Run with: node --experimental-strip-types src/lib/split-lines.test.ts
import assert from 'node:assert/strict'
import {
  methodPatch,
  methodText,
  needsLines,
  payerOptions,
  payerPatch,
  splitLineLocked,
  splitLinePatch,
  splitLineToggles,
  splitLines,
} from './split-lines.ts'
import { sharesOf, validateSplit } from './split.ts'
import type { People, SplitRow } from './split.ts'

const group: People = {
  me: 'me',
  members: [
    { id: 'me', name: '我' },
    { id: 'ming', name: '小明' },
    { id: 'hua', name: '小華' },
  ],
  friend: null,
}
const pair: People = {
  me: 'me',
  members: [
    { id: 'me', name: '我' },
    { id: 'ming', name: '小明' },
  ],
  friend: 'ming',
}
const line = (extra: Partial<SplitRow> = {}): SplitRow => ({
  id: 'x',
  base: null,
  deleted: false,
  date: '2026-11-05',
  description: '晚餐',
  total: 900,
  foreign: null,
  payer: 'me',
  paid: {},
  settlement: false,
  receiver: null,
  method: 'equal',
  among: ['me', 'ming', 'hua'],
  amounts: {},
  weights: {},
  categoryId: null,
  accountId: null,
  note: '',
  ...extra,
})
const apply = (row: SplitRow, patch: Partial<SplitRow> | string): SplitRow => {
  assert.equal(typeof patch, 'object', String(patch))
  return { ...row, ...(patch as Partial<SplitRow>) }
}

// The lines: who paid, their part, their share.
let row = line()
assert.deepEqual(
  splitLines(row, group, 0).map((l) => [l.name, l.paid, l.part, l.share]),
  [
    ['我', '900', '分', '300'],
    ['小明', '', '分', '300'],
    ['小華', '', '分', '300'],
  ],
)
assert.equal(methodText(row), '平分')
assert.equal(needsLines(row), false)

// Taking 小華 out of an equal split, then back.
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '', 0))
assert.deepEqual(row.among, ['me', 'ming'])
assert.equal(splitLineToggles(row, 'part'), true)
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '', 0))
assert.deepEqual(row.among, ['me', 'ming', 'hua'])

// Exact amounts: written as typed, checked at :w.
row = apply(row, methodPatch(row, group, '指定金額'))
assert.equal(needsLines(row), true)
row = apply(row, splitLinePatch(row, group, 'me', 'part', '400', 0))
assert.equal(sharesOf(row, group), null, 'not added up yet')
assert.equal(
  validateSplit(
    row,
    { accounts: new Map(), categories: new Map(), minorUnits: 0 },
    group,
  )?.field,
  'split',
)
row = apply(row, splitLinePatch(row, group, 'ming', 'part', '300', 0))
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '100+100', 0))
assert.deepEqual(Object.fromEntries(sharesOf(row, group) ?? []), {
  me: 400,
  ming: 300,
  hua: 200,
})
assert.match(splitLinePatch(row, group, 'hua', 'part', '-5', 0) as string, /份/)

// Shares start at one each; percentages are typed with or without %.
row = apply(row, methodPatch(row, group, '份數'))
assert.deepEqual(row.weights, { me: 1, ming: 1, hua: 1 })
row = apply(row, methodPatch(row, group, '比例'))
row = apply(row, splitLinePatch(row, group, 'me', 'part', '50%', 0))
assert.equal(row.weights.me, 50)
assert.match(
  splitLinePatch(row, group, 'me', 'part', '120', 0) as string,
  /0 到 100/,
)

// Several paid: a member's payment; one who paid all of it is the payer.
assert.deepEqual(payerOptions(row, group), ['我', '小明', '小華', '多人付'])
row = apply(line(), payerPatch(line(), group, '多人付'))
assert.equal(row.payer, null)
row = apply(row, splitLinePatch(row, group, 'me', 'paid', '600', 0))
row = apply(row, splitLinePatch(row, group, 'ming', 'paid', '300', 0))
assert.deepEqual(row.paid, { me: 600, ming: 300 })
row = apply(row, splitLinePatch(row, group, 'me', 'paid', '', 0))
row = apply(row, splitLinePatch(row, group, 'ming', 'paid', '900', 0))
assert.equal(row.payer, 'ming')
assert.match(payerPatch(row, group, '阿狗') as string, /清單/)

// A settlement in place of the old 類型: one payer, a receiver to pick.
row = apply(line(), methodPatch(line(), group, '還款'))
assert.equal(row.settlement, true)
assert.equal(row.receiver, 'ming')
assert.equal(methodText(row), '還款')
assert.deepEqual(payerOptions(row, group), ['我', '小明', '小華'])
assert.match(splitLineLocked(row, group, 'ming', 'paid') ?? '', /誰付/)
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '', 0))
assert.equal(row.receiver, 'hua')
assert.equal(splitLines(row, group, 0)[2].part, '收款')
assert.match(payerPatch(row, group, '多人付') as string, /一個人/)
row = apply(row, methodPatch(row, group, '平分'))
assert.equal(row.settlement, false)
assert.match(methodPatch(row, group, '亂分') as string, /清單/)

// With a friend: the friend's part is the rest, and an equal split is fixed.
const p = line({ among: ['me', 'ming'], total: 1000 })
assert.match(splitLineLocked(p, pair, 'me', 'part') ?? '', /平分/)
const exact = apply(p, methodPatch(p, pair, '指定金額'))
assert.equal(splitLineLocked(exact, pair, 'me', 'part'), null)
assert.match(splitLineLocked(exact, pair, 'ming', 'part') ?? '', /總額減掉/)
// The caller's part starts at half; the friend's shows the rest.
assert.deepEqual(exact.amounts, { me: 500 })
assert.equal(splitLines(exact, pair, 0)[1].part, '500')
assert.equal(splitLines(exact, pair, 0)[1].partDerived, true)
const pct = apply(p, methodPatch(p, pair, '比例'))
assert.deepEqual(pct.weights, { me: 50 })
const thirty = apply(pct, splitLinePatch(pct, pair, 'me', 'part', '30', 0))
assert.equal(splitLines(thirty, pair, 0)[1].part, '70%')
assert.equal(splitLines(thirty, pair, 0)[0].paidHint, '付了')
assert.equal(splitLines(thirty, pair, 0)[0].partHint, '%')
const mine = apply(exact, splitLinePatch(exact, pair, 'me', 'part', '700', 0))
assert.deepEqual(Object.fromEntries(sharesOf(mine, pair) ?? []), {
  me: 700,
  ming: 300,
})
const both = apply(p, payerPatch(p, pair, '多人付'))
assert.match(
  splitLineLocked(both, pair, 'ming', 'paid') ?? '',
  /總額減掉我付的/,
)

console.log('split-lines: ok')
