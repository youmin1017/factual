// Run with: node --experimental-strip-types src/lib/card-lines.test.ts
import assert from 'node:assert/strict'
import {
  cardCellNumeric,
  cardCellOptions,
  cardCellPatch,
  cardCellText,
  cardFromValues,
  cardLines,
  cardValuesOf,
} from './card-lines.ts'
import type { CardCell, CardRefs } from './card-lines.ts'

const refs: CardRefs = { payers: new Map([['bank', '台新']]), minorUnits: 0 }
const cell = (key: CardCell['key'], after = false): CardCell =>
  cardLines({ ...cardValuesOf(null, 0), dueAfter: after })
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
    ['limit', 'autopay'],
    ['lastFour'],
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
}
const v = cardValuesOf(saved, 0)
assert.deepEqual(v, {
  statementDay: '5',
  dueAfter: false,
  dueDay: '20',
  limit: '80000',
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

// Nothing filled in is no settings; half filled in is not complete.
assert.equal(cardFromValues(cardValuesOf(null, 0), 0), null)
assert.equal(typeof cardFromValues({ ...v, dueDay: '' }, 0), 'string')

console.log('card-lines: ok')
