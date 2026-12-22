// Run with `pnpm test`; dependency-free like query.test.ts.
import assert from 'node:assert/strict'
import {
  dropWord,
  filterParts,
  hasWord,
  toggleWord,
  typedAmount,
  withText,
} from './phone-filter.ts'

const labels = (q: string) => filterParts(q).chips.map((c) => c.label)

assert.deepEqual(filterParts(''), { text: '', chips: [], error: null })
assert.deepEqual(filterParts('全聯 cat:"飲食/外 食" 牛奶'), {
  text: '全聯 牛奶',
  chips: [{ word: 'cat:"飲食/外 食"', label: '飲食/外 食' }],
  error: null,
})
assert.deepEqual(
  labels(
    'date:thismonth date:2026-11 date:2026 date:2026Q3 date:2026-01..2026-03 date:2026-11.. date:..2026-11-05',
  ),
  [
    '本月',
    '2026 年 11 月',
    '2026 年',
    '2026 年第 3 季',
    '2026 年 1 月到2026 年 3 月',
    '2026 年 11 月起',
    '到2026/11/05',
  ],
)
assert.deepEqual(
  labels('amt:>500 amt:>=500 amt:<500 amt:<=500 amt:500 amt:-200 amt:+30'),
  [
    '超過 500',
    '500 以上',
    '不到 500',
    '500 以下',
    '金額 500',
    '金額 −200',
    '金額 +30',
  ],
)
assert.deepEqual(
  labels('kind:expense is:review -cat:交通 -早餐 label:車 inv:none'),
  ['支出', '待確認', '不含交通', '不含早餐', '標籤 車', '沒有發票'],
)
{
  const bad = filterParts('date:哪天 全聯')
  assert.equal(bad.text, 'date:哪天 全聯', 'nothing typed is lost')
  assert.match(bad.error ?? '', /看不懂的日期/)
}

// ---------- typing keeps the chips, and a typed field becomes one
assert.equal(withText('cat:交通 全聯', '捷運 站'), 'cat:交通 捷運 站')
assert.equal(withText('cat:交通 全聯', ' '), 'cat:交通')
assert.deepEqual(labels(withText('全聯', 'payee:全聯')), ['全聯'])

// ---------- chips
assert.equal(toggleWord('', 'cat', '飲食/外 食'), 'cat:"飲食/外 食"')
assert.equal(
  toggleWord('cat:交通', 'cat', '飲食'),
  'cat:交通 cat:飲食',
  'one more to look in',
)
assert.equal(
  toggleWord('全聯 date:thismonth', 'date', 'lastmonth'),
  '全聯 date:lastmonth',
  'one date at a time',
)
assert.equal(toggleWord('全聯 date:thismonth', 'date', 'thismonth'), '全聯')
assert.equal(hasWord('-is:review', 'is', 'review'), false)
assert.equal(
  toggleWord('-cat:交通', 'cat', '交通'),
  '-cat:交通 cat:交通',
  'a negated word is another one',
)
{
  const q = 'cat:"飲食/外 食" date:2026-11 全聯'
  for (const c of filterParts(q).chips)
    assert.equal(filterParts(dropWord(q, c.word)).chips.length, 1)
  assert.equal(dropWord(q, 'date:2026-11'), 'cat:"飲食/外 食" 全聯')
}

assert.equal(typedAmount('1,280'), '1280')
assert.equal(typedAmount('12.5'), '12.5')
assert.equal(typedAmount('7-11'), null)
assert.equal(typedAmount(''), null)

console.log('phone-filter: ok')
