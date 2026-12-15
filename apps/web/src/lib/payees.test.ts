import assert from 'node:assert/strict'
import {
  isPayeeChanged,
  keptOf,
  kindGuessed,
  mergeInto,
  mergeSavedPayees,
  mergeTarget,
  payeeBatch,
  payeeCellText,
  payeeLines,
  payeeRows,
  payeeStatus,
  renamePayee,
  setKind,
  toggleDeleted,
  toggleForgotten,
} from './payees.ts'
import type { PayeeLine } from './payees.ts'

const guesses: Record<string, 'person' | 'business'> = {
  px: 'business',
  old: 'person',
}
const payee = (
  id: string,
  name: string,
  transactionCount: number,
  sellers: Array<[string, string]> = [],
) => ({
  id,
  name,
  lastCategoryId: id === 'px' ? 'food' : null,
  kind: null as 'person' | 'business' | null,
  kindGuess: guesses[id] ?? null,
  transactionCount,
  sellers: sellers.map(([taxId, n]) => ({ taxId, name: n })),
})
const saved = [
  payee('px', '全聯', 5, [
    ['12345678', '全聯實業股份有限公司'],
    ['87654321', '大全聯有限公司'],
  ]),
  payee('px2', '全聯福利中心', 2),
  payee('seven', '7-11', 1),
  payee('old', '舊店', 0),
]
const fresh = () => payeeLines(saved)
const ok = (r: Array<PayeeLine> | string): Array<PayeeLine> => {
  if (typeof r === 'string') throw new Error(r)
  return r
}
const byId = (lines: Array<PayeeLine>, id: string) =>
  lines.find((l) => l.id === id) as PayeeLine
const categories = new Map([['food', { path: '飲食/食材' }]])

// Cells.
{
  const lines = fresh()
  assert.equal(
    payeeCellText(lines[0], 'sellers', lines, categories),
    '全聯實業、大全聯',
  )
  assert.equal(
    payeeCellText(lines[0], 'category', lines, categories),
    '飲食/食材',
  )
  assert.equal(payeeCellText(lines[0], 'count', lines, categories), '5')
  assert.equal(payeeStatus(lines[0]), 'clean')
}

// Renaming: not empty, not another's name, unless that one goes away.
{
  let lines = fresh()
  assert.match(renamePayee(lines, 'px2', ' ') as string, /不能空白/)
  assert.match(renamePayee(lines, 'px2', '全聯') as string, /已經有「全聯」/)
  assert.match(renamePayee(lines, 'px2', 'x'.repeat(65)) as string, /64/)
  lines = ok(mergeInto(lines, ['px'], 'px2'))
  lines = ok(renamePayee(lines, 'px2', ' 全聯 '))
  assert.equal(byId(lines, 'px2').name, '全聯')
  assert.equal(
    payeeCellText(byId(lines, 'px'), 'merge', lines, categories),
    '全聯',
  )
  assert.deepEqual(payeeBatch(lines), {
    changes: [
      { id: 'px', mergeInto: 'px2' },
      { id: 'px2', name: '全聯' },
    ],
    deletes: [],
  })
}

// Merging: what was merged into a payee merged away follows it.
{
  let lines = ok(mergeInto(fresh(), ['px2'], 'seven'))
  lines = ok(mergeInto(lines, ['seven'], 'px'))
  assert.equal(byId(lines, 'px2').mergeInto, 'px')
  assert.equal(byId(lines, 'seven').mergeInto, 'px')
  assert.match(mergeInto(lines, ['old'], 'seven') as string, /不會留下來/)
  assert.match(mergeTarget(lines, '7-11') as string, /選留下來的那個/)
  assert.match(mergeTarget(lines, '沒有') as string, /沒有「沒有」/)
  assert.equal((mergeTarget(lines, '全聯') as PayeeLine).id, 'px')
  assert.equal(mergeInto(lines, ['px'], 'px'), '不能合併到自己')
  // Cleared, a line is itself again.
  lines = ok(mergeInto(lines, ['seven'], null))
  assert.equal(isPayeeChanged(byId(lines, 'seven')), false)
  // :merge keeps the most used.
  assert.equal(keptOf(fresh(), ['seven', 'px2', 'px'])?.id, 'px')
}

// Deleting: only what nothing uses, and dd again takes it back.
{
  const lines = fresh()
  const used = toggleDeleted(lines, ['seven'])
  assert.equal(used.changed, 0)
  assert.match(used.reason, /還有 1 筆交易/)
  const gone = toggleDeleted(lines, ['old'])
  assert.equal(byId(gone.lines, 'old').deleted, true)
  assert.deepEqual(payeeBatch(gone.lines), { changes: [], deletes: ['old'] })
  assert.equal(
    byId(toggleDeleted(gone.lines, ['old']).lines, 'old').deleted,
    false,
  )
  // One others are merged into stays.
  const target = ok(mergeInto(lines, ['seven'], 'old'))
  assert.match(toggleDeleted(target, ['old']).reason, /要合併到「舊店」/)
}

// Companies: lines under an open payee, forgotten with dd.
{
  let lines = fresh()
  const rows = payeeRows(lines, new Set(['px', 'seven']))
  assert.deepEqual(
    rows.map((r) => (r.kind === 'payee' ? r.line.name : r.seller.taxId)),
    ['全聯', '12345678', '87654321', '全聯福利中心', '7-11', '舊店'],
  )
  assert.equal(rows[0].kind === 'payee' && rows[0].open, true)
  assert.equal(rows[4].kind === 'payee' && rows[4].open, false, 'none to show')
  lines = toggleForgotten(lines, 'px', ['87654321'])
  assert.deepEqual(byId(lines, 'px').forgotten, ['87654321'])
  assert.deepEqual(payeeBatch(lines).changes, [
    { id: 'px', forget: ['87654321'] },
  ])
  lines = toggleForgotten(lines, 'px', ['87654321'])
  assert.equal(isPayeeChanged(byId(lines, 'px')), false)
  // Filtered, only the payees kept.
  assert.equal(
    payeeRows(lines, new Set(['px']), (l) => l.id !== 'px').length,
    3,
  )
}

// After a save: what still waits is laid over the new list.
{
  let lines = ok(mergeInto(fresh(), ['px2'], 'seven'))
  lines = toggleForgotten(lines, 'px', ['12345678'])
  const after = mergeSavedPayees(
    [saved[0], payee('seven', '7-11', 1)],
    lines.filter(isPayeeChanged),
  )
  assert.deepEqual(
    after.map((l) => [l.id, l.forgotten, l.mergeInto]),
    [
      ['px', ['12345678'], null],
      ['seven', [], null],
    ],
  )
}

// 類型: the guess until the user says; 自動 (or nothing) goes back to it.
{
  let lines = fresh()
  assert.equal(
    payeeCellText(byId(lines, 'px'), 'kind', lines, categories),
    '公司',
  )
  assert.equal(kindGuessed(byId(lines, 'px')), true)
  assert.equal(
    payeeCellText(byId(lines, 'seven'), 'kind', lines, categories),
    '',
  )
  lines = ok(setKind(lines, ['px', 'seven'], '人'))
  assert.equal(
    payeeCellText(byId(lines, 'px'), 'kind', lines, categories),
    '人',
  )
  assert.equal(kindGuessed(byId(lines, 'px')), false)
  assert.deepEqual(payeeBatch(lines).changes, [
    { id: 'px', kind: 'person' },
    { id: 'seven', kind: 'person' },
  ])
  assert.match(setKind(lines, ['px'], '狗') as string, /人」或「公司/)
  lines = ok(setKind(lines, ['px', 'seven'], '自動'))
  assert.equal(lines.some(isPayeeChanged), false)
  // A saved kind left to the guess is sent as auto.
  const said = payeeLines([{ ...saved[2], kind: 'business' }])
  assert.deepEqual(payeeBatch(ok(setKind(said, ['seven'], ''))).changes, [
    { id: 'seven', kind: 'auto' },
  ])
}

console.log('payees: ok')
