// Run with: node --experimental-strip-types src/lib/split-lines.test.ts
import assert from 'node:assert/strict'
import {
  choiceOptions,
  choicePatch,
  choiceText,
  hasLines,
  memberLinesBetween,
  needsLines,
  owedOn,
  owingOn,
  owingView,
  patchMemberLines,
  repaidLocked,
  repaidPatch,
  repaidText,
  repaidTo,
  repaidView,
  shownLines,
  splitCells,
  splitFooter,
  splitLineLocked,
  splitLinePatch,
  splitLineText,
  splitLineToggles,
  splitLines,
  splitsFromCells,
  withHidden,
} from './split-lines.ts'
import {
  effectOf,
  newSplitRow,
  sharesOf,
  sumPatch,
  toSplitInput,
  totalOf,
  validateSplit,
} from './split.ts'
import type { Context } from './register.ts'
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
  payee: '',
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
  settles: null,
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
// The parts' methods have no payer: who paid is typed in the lines.
assert.deepEqual(options.slice(4, 7), ['指定金額', '比例', '份數'])
assert.ok(!options.some((o) => o.endsWith('付・指定金額')))
assert.ok(options.includes('我還小明') && options.includes('小明還我'))
assert.ok(
  !options.some((o) => o.startsWith('多人付')),
  'no 多人付 with a friend',
)
assert.equal(
  hasLines(p, pair),
  true,
  'what was paid back is typed in the lines',
)

// 全算: the other one bears all of it, and stays so when the total changes.
const mineAll = apply(p, choicePatch(p, pair, '小明付・全算我'))
assert.equal(choiceText(mineAll, pair), '小明付・全算我')
assert.equal(effectOf(mineAll, pair), -1000)
assert.equal(effectOf({ ...mineAll, total: 1500 }, pair), -1500)
assert.equal(hasLines(mineAll, pair), true)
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
assert.equal(meLine.showShare, false, 'the part is the share')
assert.equal(splitLineLocked(exact, pair, 'ming', 'part'), null)
assert.equal(choiceText(exact, pair), '指定金額')
assert.equal(exact.payer, 'me', 'the payer is kept')
// Both lines show what each paid, and either may be typed.
assert.equal(meLine.showPaid, true)
assert.deepEqual(
  splitLines(exact, pair, 0).map((l) => l.paid),
  ['1,000', '0'],
)
assert.equal(splitLineLocked(exact, pair, 'ming', 'paid'), null)
const hePaidAll = apply(
  exact,
  splitLinePatch(exact, pair, 'ming', 'paid', '1000', 0),
)
assert.equal(hePaidAll.payer, 'ming')
assert.deepEqual(hePaidAll.amounts, exact.amounts, 'the parts stay')
const shared = apply(
  exact,
  splitLinePatch(exact, pair, 'ming', 'paid', '400', 0),
)
assert.equal(shared.payer, null)
assert.deepEqual(shared.paid, { me: 600 })
assert.equal(choiceText(shared, pair), '指定金額')
// An equal split's payer is the choice's.
assert.match(splitLineLocked(p, pair, 'me', 'paid') ?? '', /誰付・怎麼分/)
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

// Either line may be typed: the friend's sets the caller's to the rest.
const hisThree = apply(
  exact,
  splitLinePatch(exact, pair, 'ming', 'part', '300', 0),
)
assert.deepEqual(hisThree.amounts, { me: 700 })
assert.equal(splitLines(hisThree, pair, 0)[1].part, '300')
assert.match(
  String(splitLinePatch(exact, pair, 'ming', 'part', '1200', 0)),
  /超過/,
)
assert.match(
  String(
    splitLinePatch({ ...exact, total: null }, pair, 'ming', 'part', '300', 0),
  ),
  /先填/,
)
const hisTwenty = apply(pct, splitLinePatch(pct, pair, 'ming', 'part', '20', 0))
assert.deepEqual(hisTwenty.weights, { me: 80 })
assert.equal(splitLines(hisTwenty, pair, 0)[1].part, '20%')
assert.match(
  String(splitLinePatch(pct, pair, 'ming', 'part', '120', 0)),
  /0 到 100/,
)
// Shares are each one's own.
const shares = apply(p, choicePatch(p, pair, '我付・份數'))
const twoShares = apply(
  shares,
  splitLinePatch(shares, pair, 'ming', 'part', '2', 0),
)
assert.deepEqual(twoShares.weights, { me: 1, ming: 2 })
// What each paid, when both did: the friend's sets the caller's too.
const both = line({
  among: ['me', 'ming'],
  total: 1000,
  payer: null,
  paid: { me: 600 },
})
assert.equal(splitLineLocked(both, pair, 'ming', 'paid'), null)
assert.deepEqual(
  apply(both, splitLinePatch(both, pair, 'ming', 'paid', '300', 0)).paid,
  { me: 700 },
)
assert.equal(
  apply(both, splitLinePatch(both, pair, 'ming', 'paid', '1000', 0)).payer,
  'ming',
  'one who paid it all is the payer',
)

// ---------- in a group

let row = line()
assert.equal(choiceText(row, group), '我付・平分')
const gOptions = choiceOptions(row, group)
assert.ok(gOptions.includes('多人付・平分'))
// The parts' methods name no payer in a group either.
assert.deepEqual(
  gOptions.filter((o) => !o.includes('・') && !o.includes('還')),
  ['指定金額', '比例', '份數'],
)
assert.ok(!gOptions.some((o) => o.endsWith('付・份數')))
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

// ---------- a group's 指定金額: no total typed is the parts' sum (ADR-146)
{
  let r = line({ total: null })
  r = apply(r, choicePatch(r, group, '指定金額'))
  assert.equal(r.payer, 'me', 'who paid is kept')
  assert.equal(choiceText(r, group), '指定金額')
  r = apply(r, splitLinePatch(r, group, 'me', 'part', '400', 0))
  r = apply(r, splitLinePatch(r, group, 'ming', 'part', '300', 0))
  r = apply(r, splitLinePatch(r, group, 'hua', 'part', '200', 0))
  assert.equal(r.total, null)
  assert.equal(totalOf(r, group), 900)
  assert.equal(effectOf(r, group), 500)
  // Only the account and category are left to say.
  assert.equal(validateSplit(r, ctx, group)?.field, 'account')
  assert.equal(toSplitInput(r, group).total, 900)
  // A typed total is checked; :sum sets it to the parts' sum.
  const typed = { ...r, total: 1000 }
  assert.match(validateSplit(typed, ctx, group)?.message ?? '', /:sum/)
  assert.deepEqual(sumPatch(typed, group), { total: 900 })
  assert.equal(typeof sumPatch(line(), group), 'string', 'nothing to add up')
  assert.equal(typeof sumPatch(line(), pair), 'string', 'not with a friend')
  // Who paid is typed in the lines: another's payment comes off the payer's.
  assert.equal(splitLineLocked(r, group, 'ming', 'paid'), null)
  const twoPaid = apply(r, splitLinePatch(r, group, 'ming', 'paid', '300', 0))
  assert.equal(twoPaid.payer, null)
  assert.deepEqual(twoPaid.paid, { me: 600, ming: 300 })
  assert.equal(effectOf(twoPaid, group), 200)
  const his = apply(
    twoPaid,
    splitLinePatch(twoPaid, group, 'me', 'paid', '', 0),
  )
  // The total is the parts'; what each paid must come to it.
  assert.match(validateSplit(his, ctx, group)?.message ?? '', /每個人付的/)
  const all = apply(
    twoPaid,
    splitLinePatch(twoPaid, group, 'ming', 'paid', '900', 0),
  )
  assert.equal(all.payer, null, 'me still said 600')
  // An equal split's payer is still the choice's.
  assert.match(
    splitLineLocked(line(), group, 'ming', 'paid') ?? '',
    /誰付・怎麼分/,
  )
}

// What each paid shows as typed while it does not add up yet.
{
  let r = line({ total: 500 })
  r = apply(r, choicePatch(r, group, '多人付・平分'))
  r = apply(r, splitLinePatch(r, group, 'me', 'paid', '200', 0))
  assert.deepEqual(
    splitLines(r, group, 0).map((l) => l.paid),
    ['200', '', ''],
  )
  assert.equal(splitLineText(r, group, 'me', 'paid', 0), '200')
  r = apply(r, splitLinePatch(r, group, 'ming', 'paid', '100', 0))
  assert.deepEqual(
    splitLines(r, group, 0).map((l) => l.paid),
    ['200', '100', ''],
  )
  // 指定金額 with no total yet: the payer is shown once the parts say it.
  let x = line({ total: null })
  x = apply(x, choicePatch(x, group, '指定金額'))
  x = apply(x, splitLinePatch(x, group, 'ming', 'paid', '300', 0))
  assert.deepEqual(
    splitLines(x, group, 0).map((l) => l.paid),
    ['', '300', ''],
  )
}

// The 合計 line: what is left to fill in, and the total the parts say.
{
  const foot = (r: SplitRow) => {
    const v = splitFooter(r, group, 0)
    assert.ok(v)
    return v
  }
  let r = line({ total: 500 })
  r = apply(r, choicePatch(r, group, '多人付・平分'))
  r = apply(r, splitLinePatch(r, group, 'me', 'paid', '200', 0))
  let f = foot(r)
  assert.equal(f.paid, '-300')
  assert.equal(f.paidTitle, '每個人付的加起來 200，要 500')
  assert.equal(f.paidTally, 'short')
  assert.equal(f.fix, 200)
  assert.equal(f.fixFrom, 'paid')
  r = apply(r, splitLinePatch(r, group, 'ming', 'paid', '300', 0))
  f = foot(r)
  assert.equal(f.paidTally, 'even')
  assert.equal(f.paid, '500', 'adds up: the total itself')
  assert.equal(f.fix, null)

  let x = line({ total: 1000 })
  x = apply(x, choicePatch(x, group, '指定金額'))
  x = apply(x, splitLinePatch(x, group, 'me', 'part', '400', 0))
  x = apply(x, splitLinePatch(x, group, 'ming', 'part', '700', 0))
  f = foot(x)
  assert.equal(f.part, '+100')
  assert.equal(f.partTitle, '每個人的份加起來 1,100，要 1,000')
  assert.equal(f.partTally, 'over')
  assert.equal(f.fix, 1100)
  assert.equal(f.fixFrom, 'parts')
  assert.equal(f.paid, '', 'one paid it all')
  // No total typed: the parts are the total, nothing to fix.
  f = foot({ ...x, total: null })
  assert.equal(f.part, '1,100')
  assert.equal(f.fix, null)

  let pc = line({ total: 900 })
  pc = apply(pc, choicePatch(pc, group, '比例'))
  pc = apply(pc, splitLinePatch(pc, group, 'me', 'part', '60', 0))
  assert.equal(foot(pc).part, '-40%')

  // Nothing adds up per member: no 合計; with a friend never.
  assert.equal(splitFooter(line(), group, 0), null)
  assert.equal(splitFooter(exact, pair, 0), null)
}

// ---------- copied as spreadsheet cells, with a header, and pasted back (ADR-155)
{
  const full: Context = {
    accounts: new Map([
      ['bank', { id: 'bank', name: '台新', onBudget: true, closed: false }],
      ['cash', { id: 'cash', name: '現金', onBudget: true, closed: false }],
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
    ]),
    minorUnits: 0,
  }
  const today = new Date(2026, 10, 20)
  const dinner = line({
    payee: '鼎泰豐',
    accountId: 'bank',
    categoryId: 'food',
    note: '生日',
  })
  // 小明 paid it all, I paid nothing: no account to say.
  const taxi = line({
    description: '計程車',
    total: 300,
    payer: 'ming',
    among: ['me', 'ming'],
    categoryId: 'food',
    accountId: 'bank',
  })
  const cells = splitCells([dinner, taxi], group, full)
  assert.deepEqual(cells[0], [
    '日期',
    '收付款對象',
    '說明',
    '金額',
    '誰付・怎麼分',
    '類別',
    '帳戶',
    '備註',
  ])
  assert.deepEqual(cells[1], [
    '2026-11-05',
    '鼎泰豐',
    '晚餐',
    '900',
    '我付・平分',
    '飲食',
    '台新',
    '生日',
  ])
  assert.deepEqual(cells[2].slice(4), ['小明付・2 人平分', '飲食', '', ''])
  // A group's 指定金額 with no total shows its parts' sum.
  let parts = line({ total: null })
  parts = apply(parts, choicePatch(parts, group, '指定金額'))
  parts = apply(parts, splitLinePatch(parts, group, 'me', 'part', '400', 0))
  parts = apply(parts, splitLinePatch(parts, group, 'ming', 'part', '200', 0))
  assert.equal(splitCells([parts], group, full)[1][3], '600')

  let n = 0
  const fresh = () => newSplitRow(`p${++n}`, '2026-11-20', 'cash', null, group)
  const round = splitsFromCells(cells.slice(0, 2), group, full, today, fresh)
  assert.deepEqual(round.problems, [])
  const [copy] = round.rows
  assert.equal(copy.id, 'p1')
  for (const k of [
    'date',
    'payee',
    'description',
    'total',
    'payer',
    'method',
    'among',
    'categoryId',
    'accountId',
    'note',
  ] as const)
    assert.deepEqual(copy[k], dinner[k], k)

  // With a friend: who paid and 全算 read back.
  const lunch = line({
    among: ['me', 'ming'],
    total: 500,
    categoryId: 'food',
    accountId: 'bank',
  })
  const all = apply(lunch, choicePatch(lunch, pair, '我付・全算小明'))
  const pairBack = splitsFromCells(
    splitCells([all], pair, full),
    pair,
    full,
    today,
    () => newSplitRow('q', '2026-11-20', 'cash', null, pair),
  )
  assert.deepEqual(pairBack.problems, [])
  assert.equal(choiceText(pairBack.rows[0], pair), '我付・全算小明')
  assert.equal(pairBack.rows[0].total, 500)
  // I bear nothing of it: the category is passed over, not read.
  assert.equal(pairBack.rows[0].categoryId, null)

  // No header: the typed columns in order; a cell that cannot be read
  // leaves its line out, named by its number.
  const loose = splitsFromCells(
    [
      ['11/3', '', '早餐', '120', '小華付・平分'],
      ['11/4', '', '午餐', '兩百'],
      ['11/4', '50嵐', '飲料', '90', '我付', '飲食'],
    ],
    group,
    full,
    today,
    fresh,
  )
  assert.equal(loose.rows.length, 1)
  assert.equal(loose.rows[0].date, '2026-11-03')
  assert.equal(loose.rows[0].payer, 'hua')
  assert.equal(loose.rows[0].total, 120)
  assert.deepEqual(
    loose.problems.map((x) => x.line),
    [2, 3],
  )
  assert.match(loose.problems[0].message, /^金額：/)
  assert.match(loose.problems[1].message, /^誰付・怎麼分：/)
}

// ---------- paid repay on the expense (ADR-158)
{
  const bank = { id: 'bank', name: '台新', onBudget: true, closed: false }
  const cash = { id: 'cash', name: '現金', onBudget: true, closed: false }
  const money = {
    ...ctx,
    accounts: new Map([
      ['bank', bank],
      ['cash', cash],
    ]),
  }
  const fresh = { id: 'r1', date: '2026-11-20', accountId: 'cash' }
  // 小明 owes 300 of a 900 dinner I paid from the bank.
  const dinner = line({ accountId: 'bank' })
  assert.deepEqual(repaidTo(dinner, group, 'ming'), { to: 'me' })
  assert.equal(typeof repaidTo(dinner, group, 'me'), 'string', 'the payer')
  assert.equal(owedOn(dinner, group, 'ming'), 300)
  assert.equal(owedOn(dinner, group, 'me'), 0)
  const owes = owingOn([dinner], group)
  const mingOwes = owes.get('x')?.get('ming')
  assert.deepEqual(mingOwes, { owed: 300, repaid: 0, left: 300 })
  assert.equal(
    repaidText(dinner, [dinner], 'ming', 'repaid', 300, money),
    '300',
  )
  assert.equal(
    repaidView(dinner, [dinner], group, 'ming', mingOwes, money).text,
    '欠 300',
  )
  assert.equal(
    repaidView(dinner, [dinner], group, 'me', owes.get('x')?.get('me'), money)
      .text,
    '',
    'the payer owed nothing',
  )
  assert.equal(owingView(dinner, owes, group, 0).text, '600')
  assert.equal(
    owingView(dinner, owes, group, 0).title,
    '小明還欠 300、小華還欠 300',
  )
  assert.match(
    String(repaidLocked(dinner, [dinner], group, 'ming', 'account')),
    /先在/,
  )

  // Typing 已還 adds a settlement of its own, into the account I paid from.
  const added = repaidPatch(
    dinner,
    [dinner],
    group,
    'ming',
    'repaid',
    '300',
    money,
    fresh,
  )
  assert.ok(typeof added === 'object' && added.kind === 'add')
  const repay = added.row
  assert.equal(repay.settlement, true)
  assert.equal(repay.settles, 'x')
  assert.equal(repay.payer, 'ming')
  assert.equal(repay.receiver, 'me')
  assert.equal(repay.total, 300)
  assert.equal(repay.date, '2026-11-20')
  assert.equal(repay.description, '還款：晚餐')
  assert.equal(repay.accountId, 'bank')
  assert.equal(validateSplit(repay, money, group), null)
  assert.equal(toSplitInput(repay, group).settles, 'x')
  assert.equal(effectOf(repay, group), -300, 'what 小明 owed me comes off')
  const rows = [dinner, repay]
  const owesNow = owingOn(rows, group)
  const view = repaidView(
    dinner,
    rows,
    group,
    'ming',
    owesNow.get('x')?.get('ming'),
    money,
    new Date(2026, 11, 4),
  )
  assert.equal(view.text, '已還 300')
  assert.equal(view.settled, true)
  assert.equal(view.account, '台新')
  assert.equal(owingView(dinner, owesNow, group, 0).text, '300', '小華 still')
  assert.equal(
    owingView(repay, owesNow, group, 0).text,
    '',
    'its amount says it',
  )
  assert.equal(repaidText(dinner, rows, 'ming', 'repaid', 0, money), '300')
  assert.equal(repaidText(dinner, rows, 'ming', 'account', 0, money), '台新')
  // Repaid on the member line: shown there, not as a line of its own
  // (ADR-160), with its date under 日期.
  assert.deepEqual(
    shownLines(rows).map((r) => r.id),
    ['x'],
  )
  assert.equal(view.date, '11/20')
  assert.equal(repaidText(dinner, rows, 'ming', 'date', 0, money), '2026-11-20')
  assert.deepEqual(
    repaidPatch(dinner, rows, group, 'ming', 'date', '11/22', money, fresh),
    { kind: 'update', id: 'r1', patch: { date: '2026-11-22' } },
  )
  assert.match(
    String(repaidLocked(dinner, [dinner], group, 'ming', 'date')),
    /先在/,
  )
  // A change to the shown lines keeps it; with its expense marked deleted
  // (or gone) it is a line of its own again.
  const edited = withHidden([{ ...dinner, note: '鼎泰豐' }], rows)
  assert.deepEqual(
    edited.map((r) => r.id),
    ['x', 'r1'],
  )
  assert.deepEqual(
    shownLines([{ ...dinner, deleted: true }, repay]).map((r) => r.id),
    ['x', 'r1'],
  )
  assert.deepEqual(
    shownLines([repay]).map((r) => r.id),
    ['r1'],
  )
  // 小華 pays back on a :settle line that names no expense: settled too.
  const settle = {
    ...repay,
    id: 'r9',
    payer: 'hua',
    settles: null,
    accountId: 'cash',
  }
  const all = owingOn([...rows, settle], group)
  assert.equal(owingView(dinner, all, group, 0).text, '已結清')
  assert.equal(
    repaidView(dinner, rows, group, 'hua', all.get('x')?.get('hua'), money)
      .text,
    '已結清',
  )
  // What is still owed goes on the latest expenses: a payment that names
  // none pays off the oldest.
  const lunch = line({ id: 'y', date: '2026-11-06', total: 300 })
  const part = { ...settle, total: 400 }
  const fifo = owingOn([dinner, lunch, part], group)
  assert.equal(fifo.get('x')?.get('hua')?.left, 0)
  assert.equal(fifo.get('y')?.get('hua')?.left, 0, '100 + 300 = 400')
  assert.equal(fifo.get('y')?.get('ming')?.left, 100)
  // Of two on one day, the one higher up (newest first, ADR-161) is the later.
  const sameDay = line({ id: 'z', date: dinner.date, total: 300 })
  const order = owingOn([sameDay, dinner, { ...settle, total: 300 }], group)
  assert.equal(order.get('z')?.get('hua')?.left, 100)
  assert.equal(order.get('x')?.get('hua')?.left, 0)
  // Marked deleted, a line counts for nothing.
  assert.equal(
    owingOn([dinner, { ...repay, deleted: true }], group)
      .get('x')
      ?.get('ming')?.left,
    300,
  )

  // Changed, its account named, removed.
  assert.deepEqual(
    repaidPatch(dinner, rows, group, 'ming', 'repaid', '200', money, fresh),
    { kind: 'update', id: 'r1', patch: { total: 200 } },
  )
  assert.deepEqual(
    repaidPatch(dinner, rows, group, 'ming', 'repaid', '300', money, fresh),
    { kind: 'none' },
  )
  assert.deepEqual(
    repaidPatch(dinner, rows, group, 'ming', 'account', '現金', money, fresh),
    { kind: 'update', id: 'r1', patch: { accountId: 'cash' } },
  )
  assert.equal(
    typeof repaidPatch(
      dinner,
      rows,
      group,
      'ming',
      'account',
      '沒有',
      money,
      fresh,
    ),
    'string',
  )
  assert.deepEqual(
    repaidPatch(dinner, rows, group, 'ming', 'repaid', '', money, fresh),
    { kind: 'remove', id: 'r1' },
  )
  assert.equal(
    typeof repaidPatch(
      dinner,
      rows,
      group,
      'ming',
      'repaid',
      '-5',
      money,
      fresh,
    ),
    'string',
  )
  // Twice paid repay: changed in those settlements.
  const twice = [...rows, { ...repay, id: 'r2' }]
  assert.match(
    String(repaidLocked(dinner, twice, group, 'ming', 'repaid')),
    /2 次/,
  )
  assert.equal(owingOn(twice, group).get('x')?.get('ming')?.repaid, 600)
  // A deleted one does not count; turned into an expense it is unlinked.
  assert.equal(
    repaidView(
      dinner,
      [dinner, { ...repay, deleted: true }],
      group,
      'ming',
      undefined,
      money,
    ).account,
    '',
  )
  assert.equal(
    apply(repay, choicePatch(repay, group, '我付・平分')).settles,
    null,
  )

  // Between two others, no account of mine.
  const hers = line({ payer: 'hua' })
  const add2 = repaidPatch(
    hers,
    [hers],
    group,
    'ming',
    'repaid',
    '300',
    money,
    fresh,
  )
  assert.ok(typeof add2 === 'object' && add2.kind === 'add')
  assert.equal(add2.row.receiver, 'hua')
  assert.equal(add2.row.accountId, null)
  assert.match(
    String(repaidLocked(hers, [hers, add2.row], group, 'ming', 'account')),
    /沒有經過我/,
  )
  // I pay 小華 repay: out of the account given.
  const mine2 = repaidPatch(
    hers,
    [hers],
    group,
    'me',
    'repaid',
    '300',
    money,
    fresh,
  )
  assert.ok(typeof mine2 === 'object' && mine2.kind === 'add')
  assert.equal(mine2.row.accountId, 'cash')
  // Several paid: no one to pay repay on the line.
  assert.equal(typeof repaidTo(line({ payer: null }), group, 'ming'), 'string')

  // With a friend the other one is paid repay, also when bothPaid paid.
  const bothPaid = line({
    among: ['me', 'ming'],
    payer: null,
    paid: { me: 600 },
  })
  assert.deepEqual(repaidTo(bothPaid, pair, 'ming'), { to: 'me' })
  assert.deepEqual(repaidTo(bothPaid, pair, 'me'), { to: 'ming' })
  const fr = repaidPatch(
    bothPaid,
    [bothPaid],
    pair,
    'ming',
    'repaid',
    '150',
    money,
    fresh,
  )
  assert.ok(typeof fr === 'object' && fr.kind === 'add')
  assert.equal(fr.row.receiver, null, 'the other one')
  assert.equal(toSplitInput(fr.row, pair).shares.length, 1)
  assert.equal(owedOn(bothPaid, pair, 'ming'), 150)
}

// ---------- several member lines at once (ADR-161)

{
  // Three expenses, the first and the last open: from the second member
  // line of the first to the first of the last, expense lines left out.
  const open = (index: number) => index !== 1
  assert.deepEqual(
    memberLinesBetween({ row: 2, sub: 0 }, { row: 0, sub: 1 }, 3, open),
    [
      { row: 0, sub: 1 },
      { row: 0, sub: 2 },
      { row: 2, sub: 0 },
    ],
  )
  // From an expense's own line (-1), all its members.
  assert.equal(
    memberLinesBetween({ row: 0, sub: -1 }, { row: 0, sub: 5 }, 3, open).length,
    3,
  )

  const bank = { id: 'bank', name: '台新', onBudget: true, closed: false }
  const cash = { id: 'cash', name: '現金', onBudget: true, closed: false }
  const money = {
    ...ctx,
    accounts: new Map([
      ['bank', bank],
      ['cash', cash],
    ]),
  }
  let n = 0
  const fresh = () => ({
    id: `r${++n}`,
    date: '2026-11-20',
    accountId: 'cash',
  })
  const dinner = line({ accountId: 'bank' })
  const twoOwe = [
    { id: 'x', member: 'ming' },
    { id: 'x', member: 'hua' },
  ]
  // 已還 on twoOwe: two repayments; the payer's own line is passed over.
  const paid = patchMemberLines(
    [dinner],
    [...twoOwe, { id: 'x', member: 'me' }],
    'repaid',
    '300',
    group,
    money,
    fresh,
  )
  assert.equal(paid.rows.length, 3)
  assert.deepEqual(paid.changed, ['r1', 'r2'])
  assert.equal(paid.skipped, 1)
  assert.match(paid.error, /我付的/)
  // Their account changed on twoOwe at once.
  const moved = patchMemberLines(
    paid.rows,
    twoOwe,
    'account',
    '現金',
    group,
    money,
    fresh,
  )
  assert.deepEqual(
    moved.rows.filter((r) => r.settlement).map((r) => r.accountId),
    ['cash', 'cash'],
  )
  assert.deepEqual(moved.changed, ['r1', 'r2'])
  // Emptied: the unsaved repayments go.
  const gone = patchMemberLines(
    moved.rows,
    twoOwe,
    'repaid',
    '',
    group,
    money,
    fresh,
  )
  assert.deepEqual(
    gone.rows.map((r) => r.id),
    ['x'],
  )
  // 平分: 不分 takes twoOwe out, a second time changes nothing.
  const out = patchMemberLines(
    [dinner],
    twoOwe,
    'part',
    '不分',
    group,
    money,
    fresh,
  )
  assert.deepEqual(out.rows[0].among, ['me'])
  assert.equal(
    patchMemberLines(out.rows, twoOwe, 'part', '不分', group, money, fresh)
      .changed.length,
    0,
  )
  assert.equal(
    patchMemberLines([dinner], twoOwe, 'part', '300', group, money, fresh)
      .skipped,
    2,
  )
}

console.log('split-lines: ok')
