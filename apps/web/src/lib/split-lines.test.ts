// Run with: node --experimental-strip-types src/lib/split-lines.test.ts
import assert from 'node:assert/strict'
import {
  choiceOptions,
  choicePatch,
  choiceText,
  hasLines,
  needsLines,
  splitLineLocked,
  splitLinePatch,
  splitLineToggles,
  splitLines,
} from './split-lines.ts'
import { effectOf, sharesOf, toSplitInput, validateSplit } from './split.ts'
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
const ctx = { accounts: new Map(), categories: new Map(), minorUnits: 0 }

// ---------- with a friend: one cell says who paid and how it is divided

const p = line({ among: ['me', 'ming'], total: 1000 })
assert.equal(choiceText(p, pair), '我付・平分')
const options = choiceOptions(p, pair)
assert.deepEqual(options.slice(0, 4), [
  '我付・平分',
  '我付・全算小明',
  '小明付・平分',
  '小明付・全算我',
])
assert.ok(options.includes('小明付・指定金額'))
assert.ok(options.includes('我還小明') && options.includes('小明還我'))
assert.ok(
  !options.some((o) => o.startsWith('多人付')),
  'no 多人付 with a friend',
)
assert.equal(hasLines(p, pair), false, 'an equal split has nothing to type')

// 全算: the other one bears all of it, and stays so when the total changes.
const mineAll = apply(p, choicePatch(p, pair, '小明付・全算我'))
assert.equal(choiceText(mineAll, pair), '小明付・全算我')
assert.equal(effectOf(mineAll, pair), -1000)
assert.equal(effectOf({ ...mineAll, total: 1500 }, pair), -1500)
assert.equal(hasLines(mineAll, pair), false)
const hisAll = apply(p, choicePatch(p, pair, '我付・全算小明'))
assert.equal(choiceText(hisAll, pair), '我付・全算小明')
assert.equal(effectOf(hisAll, pair), 1000)
assert.equal(toSplitInput(hisAll, pair).shares.length, 2, 'both have a share')

// Paying back is a choice of the same cell.
const back = apply(p, choicePatch(p, pair, '小明還我'))
assert.equal(back.settlement, true)
assert.equal(choiceText(back, pair), '小明還我')
assert.equal(effectOf(back, pair), -1000)
assert.equal(hasLines(back, pair), false)
assert.equal(
  choiceText(apply(back, choicePatch(back, pair, '我付・平分')), pair),
  '我付・平分',
)

// 指定金額 starts at half each; the friend's part is the rest.
const exact = apply(p, choicePatch(p, pair, '我付・指定金額'))
assert.deepEqual(exact.amounts, { me: 500 })
assert.equal(needsLines(exact, pair), true)
const [meLine, mingLine] = splitLines(exact, pair, 0)
assert.equal(mingLine.part, '500')
assert.equal(mingLine.partDerived, true)
assert.equal(meLine.showPaid, false, 'only when several paid')
assert.equal(meLine.showShare, false, 'the part is the share')
assert.match(splitLineLocked(exact, pair, 'ming', 'part') ?? '', /總額減掉/)
assert.match(splitLineLocked(exact, pair, 'me', 'paid') ?? '', /誰付・怎麼分/)
const seven = apply(exact, splitLinePatch(exact, pair, 'me', 'part', '700', 0))
assert.deepEqual(Object.fromEntries(sharesOf(seven, pair) ?? []), {
  me: 700,
  ming: 300,
})
// Changing only who paid keeps the parts.
const hePaid = apply(seven, choicePatch(seven, pair, '小明付・指定金額'))
assert.equal(hePaid.payer, 'ming')
assert.deepEqual(hePaid.amounts, { me: 700 })

// 比例 starts at 50%; the friend's shows the rest.
const pct = apply(p, choicePatch(p, pair, '我付・比例'))
assert.deepEqual(pct.weights, { me: 50 })
const thirty = apply(pct, splitLinePatch(pct, pair, 'me', 'part', '30', 0))
assert.equal(splitLines(thirty, pair, 0)[1].part, '70%')
assert.equal(splitLines(thirty, pair, 0)[0].partHint, '%')
assert.equal(splitLines(thirty, pair, 0)[0].showShare, true)

// ---------- in a group

let row = line()
assert.equal(choiceText(row, group), '我付・平分')
const gOptions = choiceOptions(row, group)
assert.ok(gOptions.includes('多人付・份數'))
assert.ok(gOptions.includes('小明還小華'))
assert.ok(!gOptions.some((o) => o.includes('全算')), '全算 is for a friend')
assert.equal(hasLines(row, group), true, 'members in or out of 平分')
assert.deepEqual(
  splitLines(row, group, 0).map((l) => [l.name, l.part, l.share]),
  [
    ['我', '分', '300'],
    ['小明', '分', '300'],
    ['小華', '分', '300'],
  ],
)

// Taking 小華 out of an equal split, then back; the cell says so.
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '', 0))
assert.deepEqual(row.among, ['me', 'ming'])
assert.equal(splitLineToggles(row, 'part'), true)
assert.equal(choiceText(row, group), '我付・2 人平分')
assert.deepEqual(choicePatch(row, group, '我付・2 人平分'), {}, 'unchanged')
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '', 0))
assert.deepEqual(row.among, ['me', 'ming', 'hua'])

// Exact amounts: written as typed, checked at :w.
row = apply(row, choicePatch(row, group, '我付・指定金額'))
assert.equal(needsLines(row, group), true)
row = apply(row, splitLinePatch(row, group, 'me', 'part', '400', 0))
assert.equal(sharesOf(row, group), null, 'not added up yet')
assert.equal(validateSplit(row, ctx, group)?.field, 'split')
row = apply(row, splitLinePatch(row, group, 'ming', 'part', '300', 0))
row = apply(row, splitLinePatch(row, group, 'hua', 'part', '100+100', 0))
assert.deepEqual(Object.fromEntries(sharesOf(row, group) ?? []), {
  me: 400,
  ming: 300,
  hua: 200,
})
assert.match(splitLinePatch(row, group, 'hua', 'part', '-5', 0) as string, /份/)

// Shares start at one each; percentages are typed with or without %.
row = apply(row, choicePatch(row, group, '我付・份數'))
assert.deepEqual(row.weights, { me: 1, ming: 1, hua: 1 })
row = apply(row, choicePatch(row, group, '我付・比例'))
row = apply(row, splitLinePatch(row, group, 'me', 'part', '50%', 0))
assert.equal(row.weights.me, 50)
assert.match(
  splitLinePatch(row, group, 'me', 'part', '120', 0) as string,
  /0 到 100/,
)

// Several paid: what each paid, under 金額; one who paid all is the payer.
row = apply(line(), choicePatch(line(), group, '多人付・平分'))
assert.equal(row.payer, null)
assert.equal(splitLines(row, group, 0)[0].showPaid, true)
assert.equal(splitLines(row, group, 0)[0].paidHint, '付了')
row = apply(row, splitLinePatch(row, group, 'me', 'paid', '600', 0))
row = apply(row, splitLinePatch(row, group, 'ming', 'paid', '300', 0))
assert.deepEqual(row.paid, { me: 600, ming: 300 })
assert.equal(choiceText(row, group), '多人付・平分')
row = apply(row, splitLinePatch(row, group, 'me', 'paid', '', 0))
row = apply(row, splitLinePatch(row, group, 'ming', 'paid', '900', 0))
assert.equal(row.payer, 'ming')
assert.equal(choiceText(row, group), '小明付・平分')

// Paying back between two others; anything not in the list is refused.
row = apply(line(), choicePatch(line(), group, '小明還小華'))
assert.equal(row.settlement, true)
assert.equal(row.payer, 'ming')
assert.equal(row.receiver, 'hua')
assert.equal(effectOf(row, group), 0)
assert.match(choicePatch(row, group, '阿狗付・平分') as string, /清單/)

console.log('split-lines: ok')
