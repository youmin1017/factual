import assert from 'node:assert/strict'
import { gridLayout } from './grid-layout.ts'

const grid = {
  columns: ['date', 'payee', 'note', 'amount'] as const,
  widths: { date: 80, payee: 200, note: 200, amount: 100 },
  narrowest: { payee: 120, note: 80, amount: 80 },
  stretch: { payee: 0.5, note: 0.5 },
  gutter: 20,
}

// Exactly as wide as the columns want.
let l = gridLayout({ ...grid, room: 600 })
assert.equal(l.width, 600)
assert.equal(l.template, '20px 80px 200px 200px 100px')
assert.deepEqual(l.lefts, { date: 20, payee: 100, note: 300, amount: 500 })

// Room to spare goes to the text columns.
l = gridLayout({ ...grid, room: 700 })
assert.equal(l.width, 700)
assert.deepEqual(l.widths, { date: 80, payee: 250, note: 250, amount: 100 })

// Less room: the columns with slack (220) give up half of it each.
l = gridLayout({ ...grid, room: 490 })
assert.deepEqual(l.widths, { date: 80, payee: 160, note: 140, amount: 90 })
assert.equal(l.width, 490)

// Below the narrowest the grid scrolls rather than squeezing further.
l = gridLayout({ ...grid, room: 300 })
assert.deepEqual(l.widths, { date: 80, payee: 120, note: 80, amount: 80 })
assert.equal(l.width, 380)

// Not measured yet: as the columns want.
assert.equal(gridLayout({ ...grid, room: 0 }).width, 600)

// A trailing column counts, without being one of the columns.
l = gridLayout({ ...grid, room: 700, trailing: 100 })
assert.equal(l.width, 700)
assert.equal(l.template, '20px 80px 200px 200px 100px 100px')

console.log('grid-layout: ok')
