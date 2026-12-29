// Run with: node --experimental-strip-types src/lib/account-groups.test.ts
import assert from 'node:assert/strict'
import {
  groupRuns,
  isCardGroup,
  keepTogether,
  withCardGroups,
} from './account-groups.ts'
import type { Account } from './accounts.ts'

const account = (id: string, group: string | null = null) =>
  ({
    id,
    card: group
      ? { limitGroupId: group, limitGroupName: `${group}銀行` }
      : null,
  }) as Account

// Cards of a group are one entry, where the first is; one alone is itself.
const listed = withCardGroups([
  account('bank'),
  account('a1', 'A'),
  account('cash'),
  account('b1', 'B'),
  account('a2', 'A'),
])
assert.deepEqual(
  listed.map((x) =>
    isCardGroup(x) ? [x.name, ...x.accounts.map((a) => a.id)] : x.id,
  ),
  ['bank', ['A銀行', 'a1', 'a2'], 'cash', 'b1'],
)
assert.deepEqual(withCardGroups([]), [])

// Lines are named by their group: a1, a2, b1…; x, y and z are in none.
const line = (id: string) => ({ id })
const lines = (text: string) => text.split(' ').map(line)
const groupOf = (l: { id: string }) => (/^[ab]/.test(l.id) ? l.id[0] : null)
const text = (list: Array<{ id: string }>) => list.map((l) => l.id).join(' ')

const runs = groupRuns(lines('a1 a2 x b1 y a3'), groupOf)
assert.deepEqual([...runs.keys()], [0, 1])
assert.deepEqual(runs.get(1), { id: 'a', from: 0, to: 1 })
assert.equal(groupRuns(lines('a1 b1 b2'), groupOf).get(2)?.from, 1)

// Without moves a group is where its first line is.
assert.equal(text(keepTogether(lines('a1 x a2 y'), groupOf)), 'a1 a2 x y')
assert.equal(text(keepTogether(lines('x a1 a2 y'), groupOf)), 'x a1 a2 y')

/** The lines after one step, as the accounts page swaps neighbours. */
function step(from: string, id: string, dir: 1 | -1): string {
  const list = lines(from)
  const i = list.findIndex((l) => l.id === id)
  const j = i + dir
  if (j < 0 || j >= list.length) return from
  ;[list[i], list[j]] = [list[j], list[i]]
  return text(keepTogether(list, groupOf, new Set([id]), dir))
}
// Inside its group a card moves by itself; past its edge the group goes too.
assert.equal(step('x a1 a2 y', 'a1', 1), 'x a2 a1 y')
assert.equal(step('x a2 a1 y', 'a1', 1), 'x y a2 a1')
assert.equal(step('x a1 a2 y', 'a1', -1), 'a1 a2 x y')
assert.equal(step('x a1 a2 y', 'a2', -1), 'x a2 a1 y')
// Another account passes a group whole, and so does another group.
assert.equal(step('x a1 a2 a3 y', 'x', 1), 'a1 a2 a3 x y')
assert.equal(step('x a1 a2 a3 y', 'y', -1), 'x y a1 a2 a3')
assert.equal(step('a1 a2 b1 b2', 'a2', 1), 'b1 b2 a1 a2')
assert.equal(step('a1 a2 b1 b2', 'b1', -1), 'b1 b2 a1 a2')
// A card put anywhere takes its group with it (`:m`, `dd` and `p`).
assert.equal(
  text(keepTogether(lines('a2 x y a1'), groupOf, new Set(['a1']))),
  'x y a2 a1',
)
assert.equal(
  text(keepTogether(lines('a2 x a1 y'), groupOf, new Set(['a2']))),
  'a2 a1 x y',
)

console.log('account-groups: ok')
