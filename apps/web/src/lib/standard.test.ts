// Run with: node --experimental-strip-types src/lib/standard.test.ts
import assert from 'node:assert/strict'
import { plainWords, rebaseLines } from './standard.ts'

interface Line {
  id: string
  base: string | null
  deleted: boolean
  text: string
}
const line = (id: string, base: string | null, text = id): Line => ({
  id,
  base,
  deleted: false,
  text,
})

// Undoing an edit saved since: the old text, over the new base.
assert.deepEqual(
  rebaseLines([line('a', 'v1', 'old')], [line('a', 'v2', 'new')]),
  [line('a', 'v2', 'old')],
)
// Undoing an addition saved since: the line is marked deleted.
assert.deepEqual(rebaseLines([], [line('b', 'v1')]), [
  { ...line('b', 'v1'), deleted: true },
])
// Undoing a deletion saved since: the line is new again; one never saved goes.
assert.deepEqual(
  rebaseLines([line('c', 'v1'), { ...line('d', null), deleted: true }], []),
  [line('c', null)],
)

assert.equal(plainWords('已暫停 2 個排程（:w 儲存）'), '已暫停 2 個排程')
assert.equal(plainWords('已清除（u 可以復原）'), '已清除（Ctrl-Z 可以復原）')
assert.equal(plainWords('已複製 3 個（p 貼上）'), '已複製 3 個（Ctrl-V 貼上）')
assert.equal(plainWords('還差 100，:fill 補上'), '還差 100，:fill 補上')

console.log('standard: ok')
