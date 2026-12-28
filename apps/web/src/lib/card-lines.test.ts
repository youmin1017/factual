// Run with: node --experimental-strip-types src/lib/card-lines.test.ts
import assert from 'node:assert/strict'
import {
  cardCellAlarm,
  cardCellLocked,
  cardCellNumeric,
  cardCellOptions,
  cardCellPatch,
  cardCellPlaceholder,
  cardCellText,
  cardFromValues,
  cardLines,
  cardValuesOf,
  creditLeft,
  followGroup,
  limitGroups,
  newNameOptions,
  sameLimits,
} from './card-lines.ts'
import type { CardSettings } from './accounts.ts'
import type { CardCell, CardRefs, CardValues } from './card-lines.ts'

const refs: CardRefs = {
  payers: new Map([['bank', '台新']]),
  groups: new Map(),
  available: null,
  minorUnits: 0,
}
const cell = (key: CardCell['key'], after = false): CardCell =>
  cardLines({ ...cardValuesOf(null, 0), dueAfter: after })
    .flatMap((l) => l.cells)
    .find((c) => c.key === key) as CardCell
const cellOf = (values: CardValues, key: CardCell['key']): CardCell =>
  cardLines(values)
    .flatMap((l) => l.cells)
    .find((c) => c.key === key) as CardCell
const ok = <T>(x: T | string): T => {
  assert.notEqual(typeof x, 'string', String(x))
  return x as T
}

// Related settings to a line, as a loan's terms.
assert.deepEqual(
  cardLines(cardValuesOf(null, 0)).map((l) => l.cells.map((c) => c.key)),
  [
    ['statementDay', 'dueBasis'],
    ['dueDay'],
    ['limit', 'group'],
    ['available'],
    ['autopay', 'lastFour'],
  ],
)
assert.equal(cell('dueDay').label, '繳款截止日（日）')
assert.equal(cell('dueDay', true).label, '繳款截止日（結帳後天數）')

// Saved settings read into the lines and back.
const saved = {
  statementDay: 5,
  dueDay: 20,
  dueAfterStatement: false,
  creditLimit: 80000,
  autopayAccountId: 'bank',
  lastFour: '0270',
  limitGroupId: null,
  limitGroupName: null,
  groupLimit: null,
}
const v = cardValuesOf(saved, 0)
assert.deepEqual(v, {
  statementDay: '5',
  dueAfter: false,
  dueDay: '20',
  limit: '80000',
  groupId: '',
  groupName: '',
  cardLimit: '',
  autopay: 'bank',
  lastFour: '0270',
})
assert.deepEqual(cardFromValues(v, 0), saved)
assert.equal(cardCellText(v, cell('autopay'), refs), '台新')
assert.equal(
  cardCellText(cardValuesOf(null, 0), cell('autopay'), refs),
  '不扣繳',
)

// 結帳日 + N 天 (ADR-148): picked from the list, the number counts days.
assert.equal(cardCellText(v, cell('dueBasis'), refs), '每月固定日')
assert.deepEqual(
  cardCellOptions(cell('dueBasis'), refs)?.map((o) => o.label),
  ['每月固定日', '結帳日後天數'],
)
const after = ok(cardCellPatch(v, cell('dueBasis'), '結帳日後天數', refs))
assert.equal(after.dueAfter, true)
assert.equal(after.dueDay, '20')
assert.equal(cardCellText(after, cell('dueBasis'), refs), '結帳日後天數')
assert.equal(ok(cardCellPatch(after, cell('dueDay'), '45', refs)).dueDay, '45')
assert.equal(typeof cardCellPatch(after, cell('dueDay'), '61', refs), 'string')
assert.equal(typeof cardCellPatch(v, cell('dueDay'), '45', refs), 'string')
assert.equal(typeof cardCellPatch(v, cell('dueBasis'), '隔月', refs), 'string')
// Back to a day of the month: a number past 31 is cleared.
const back = ok(
  cardCellPatch(
    { ...after, dueDay: '45' },
    cell('dueBasis'),
    '每月固定日',
    refs,
  ),
)
assert.deepEqual([back.dueAfter, back.dueDay], [false, ''])
assert.deepEqual(cardFromValues({ ...after, dueDay: '18' }, 0), {
  ...saved,
  dueDay: 18,
  dueAfterStatement: true,
})
assert.deepEqual(
  cardValuesOf({ ...saved, dueDay: 18, dueAfterStatement: true }, 0),
  {
    ...v,
    dueAfter: true,
    dueDay: '18',
  },
)

// Typing and picking.
assert.equal(ok(cardCellPatch(v, cell('dueDay'), ' 25 ', refs)).dueDay, '25')
assert.equal(typeof cardCellPatch(v, cell('dueDay'), '32', refs), 'string')
assert.equal(
  typeof cardCellPatch(v, cell('statementDay'), '5日', refs),
  'string',
)
assert.equal(
  ok(cardCellPatch(v, cell('limit'), '100,000', refs)).limit,
  '100000',
)
assert.equal(ok(cardCellPatch(v, cell('limit'), '', refs)).limit, '')
assert.equal(ok(cardCellPatch(v, cell('autopay'), '不扣繳', refs)).autopay, '')
assert.equal(typeof cardCellPatch(v, cell('autopay'), '玉山', refs), 'string')
assert.deepEqual(
  cardCellOptions(cell('autopay'), refs)?.map((o) => o.label),
  ['不扣繳', '台新'],
)
assert.equal(cardCellOptions(cell('limit'), refs), null)
// The limit is an amount: typed and shown with the user's grouping (ADR-122).
assert.equal(cardCellNumeric(cell('limit')), 'amount')
assert.equal(cardCellNumeric(cell('dueDay')), 'number')
assert.equal(cardCellNumeric(cell('autopay')), null)
assert.equal(cardCellNumeric(cell('dueBasis')), null)

// The number's last four digits: four digits, a leading zero kept (ADR-245).
assert.equal(cardCellText(v, cell('lastFour'), refs), '0270')
assert.equal(
  ok(cardCellPatch(v, cell('lastFour'), ' 2700 ', refs)).lastFour,
  '2700',
)
assert.equal(ok(cardCellPatch(v, cell('lastFour'), '', refs)).lastFour, '')
for (const bad of ['270', '27000', '27O0'])
  assert.equal(typeof cardCellPatch(v, cell('lastFour'), bad, refs), 'string')
assert.equal(cardCellNumeric(cell('lastFour')), 'number')
assert.equal(
  typeof cardFromValues({ ...cardValuesOf(null, 0), lastFour: '2700' }, 0),
  'string',
)

// Cards sharing a limit (ADR-248): a new group takes over the card's limit.
const typed = (x: CardValues, text: string, groups = refs.groups) =>
  newNameOptions(x, text, groups).map((o) => o.label)
assert.deepEqual(typed(v, ' 永豐信用卡 '), ['新增群組「永豐信用卡」'])
assert.deepEqual(typed(v, ''), [])
assert.deepEqual(typed(v, '不共用'), [])
const jcb = ok(cardCellPatch(v, cell('group'), '新增群組「永豐信用卡」', refs))
assert.deepEqual(
  { ...jcb, groupId: '' },
  { ...v, groupName: '永豐信用卡', limit: '80000', cardLimit: '' },
)
assert.match(jcb.groupId, /^[0-9a-f-]{36}$/)
assert.deepEqual(cardFromValues(jcb, 0), {
  ...saved,
  creditLimit: null,
  limitGroupId: jcb.groupId,
  limitGroupName: '永豐信用卡',
  groupLimit: 80000,
})
assert.deepEqual(
  cardLines(jcb).map((l) => l.cells.map((c) => c.label)),
  [
    ['結帳日（日）', '截止日算法'],
    ['繳款截止日（日）'],
    ['信用額度（共用）', '額度群組'],
    ['卡片額度', '可用額度'],
    ['自動扣繳', '卡號末四碼'],
  ],
)

// Another card picks it from the list, its own limit kept as its cap.
const shared = { ...refs, groups: limitGroups([v, jcb]) }
assert.deepEqual(
  [...shared.groups.values()],
  [{ name: '永豐信用卡', limit: '80000' }],
)
assert.deepEqual(
  cardCellOptions(cell('group'), shared)?.map((o) => o.label),
  ['不共用', '永豐信用卡'],
)
assert.deepEqual(typed(v, '永豐信用卡', shared.groups), [])
const dawho = ok(
  cardCellPatch({ ...v, limit: '15000' }, cell('group'), '永豐信用卡', shared),
)
assert.deepEqual(
  [dawho.groupId, dawho.limit, dawho.cardLimit],
  [jcb.groupId, '80000', '15000'],
)
assert.equal(cardCellText(dawho, cell('group'), shared), '永豐信用卡')
assert.equal(cardCellPatch(jcb, cell('group'), '永豐信用卡', shared), jcb)
assert.equal(typeof cardCellPatch(v, cell('group'), '永豐', shared), 'string')

// The name and the total are the group's: changed on one card, for all.
assert.deepEqual(typed(jcb, '永豐', shared.groups), [
  '新增群組「永豐」',
  '把「永豐信用卡」改名為「永豐」',
])
const renamed = ok(
  cardCellPatch(jcb, cell('group'), '把「永豐信用卡」改名為「永豐」', shared),
)
assert.deepEqual(renamed, { ...jcb, groupName: '永豐' })
const raised = ok(cardCellPatch(renamed, cell('limit'), '100,000', shared))
assert.deepEqual(followGroup(dawho, raised), {
  ...dawho,
  groupName: '永豐',
  limit: '100000',
})
assert.equal(followGroup(dawho, jcb), dawho)
assert.equal(followGroup(v, raised), v)
const long = '卡'.repeat(65)
assert.equal(
  typeof cardCellPatch(v, cell('group'), `新增群組「${long}」`, refs),
  'string',
)

// A card in a group moves to a new one with its cap as the total; leaving,
// the cap is its limit again.
const moved = ok(cardCellPatch(dawho, cell('group'), '新增群組「甲」', shared))
assert.notEqual(moved.groupId, dawho.groupId)
assert.deepEqual([moved.limit, moved.cardLimit], ['15000', ''])
for (const none of ['不共用', '']) {
  const left = ok(cardCellPatch(dawho, cell('group'), none, shared))
  assert.deepEqual(left, { ...v, limit: '15000' })
}
assert.equal(cardCellPatch(v, cell('group'), '', shared), v)

// Saved and read back; a group needs its total, a cap is optional.
const back2 = cardFromValues(dawho, 0) as CardSettings
assert.deepEqual([back2.creditLimit, back2.groupLimit], [15000, 80000])
assert.deepEqual(cardValuesOf(back2, 0), dawho)
assert.match(String(cardFromValues({ ...dawho, limit: '' }, 0)), /總額度/)
assert.equal(
  ok(cardCellPatch(dawho, cellOf(dawho, 'cardLimit'), '', shared)).cardLimit,
  '',
)
assert.equal(
  typeof cardCellPatch(dawho, cellOf(dawho, 'cardLimit'), '-1', shared),
  'string',
)
assert.equal(cardCellNumeric(cellOf(dawho, 'cardLimit')), 'amount')
assert.equal(cardCellNumeric(cell('group')), null)

// 可用額度 is only read: the server's, or none while the limits are not saved.
const left = (available: CardRefs['available']) => [
  cardCellText(v, cell('available'), { ...refs, available }),
  cardCellPlaceholder(v, cell('available'), { ...refs, available }),
  cardCellAlarm(cell('available'), { ...refs, available }),
]
assert.deepEqual(left(12345), ['12,345', '—', false])
assert.deepEqual(left(-1200), ['超額 1,200', '—', true])
assert.deepEqual(left(null), ['', '—', false])
assert.deepEqual(left('unsaved'), ['', '儲存後計算', false])
assert.equal(typeof cardCellLocked(cell('available')), 'string')
assert.equal(cardCellLocked(cell('limit')), null)
assert.ok(sameLimits(v, { ...v, dueDay: '1' }))
assert.ok(!sameLimits(v, jcb))

// Above the register: what is left, by how much it is over, and the group.
assert.equal(creditLeft({ availableCredit: null, card: saved }), null)
assert.deepEqual(creditLeft({ availableCredit: 12345, card: saved }), {
  label: '可用額度',
  over: false,
  amount: 12345,
  shared: null,
})
assert.deepEqual(creditLeft({ availableCredit: -1200, card: back2 }), {
  label: '超額',
  over: true,
  amount: 1200,
  shared: { name: '永豐信用卡', limit: 80000 },
})

// Nothing filled in is no settings; half filled in is not complete.
assert.equal(cardFromValues(cardValuesOf(null, 0), 0), null)
assert.equal(typeof cardFromValues({ ...v, dueDay: '' }, 0), 'string')

console.log('card-lines: ok')
