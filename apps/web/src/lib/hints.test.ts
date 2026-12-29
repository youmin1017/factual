import assert from 'node:assert/strict'
import { hintKeys, keyParts, splitHints } from './hints.ts'

assert.deepEqual(splitHints('hjkl 移動 · :w 儲存 · ? 快捷鍵'), [
  { key: 'hjkl', text: '移動' },
  { key: ':w', text: '儲存' },
  { key: '?', text: '快捷鍵' },
])
// Several keys, and keys alone.
assert.deepEqual(splitHints('[ ] 換期 · yy dd p · Alt-j/k 順序'), [
  { key: '[ ]', text: '換期' },
  { key: 'yy dd p', text: '' },
  { key: 'Alt-j/k', text: '順序' },
])
// Words first: nothing is a key.
assert.deepEqual(splitHints('點格子編輯 · 已選 3 列 · 改完自動儲存'), [
  { key: '', text: '點格子編輯' },
  { key: '', text: '已選 3 列' },
  { key: '', text: '改完自動儲存' },
])
// A figure is not a key.
assert.deepEqual(splitHints('3 筆交易'), [{ key: '', text: '3 筆交易' }])

// The `?` reference: keys apart, a command whole, words as they are.
assert.deepEqual(keyParts('Ctrl-d Ctrl-u'), ['Ctrl-d', 'Ctrl-u'])
assert.deepEqual(keyParts(':w :q'), [':w', ':q'])
assert.deepEqual(keyParts(':move 500 飲食'), [':move 500 飲食'])
assert.equal(keyParts('選標籤時'), null)

// What a click on a hint's key presses: keys in a row, a command run, and
// nothing for a hint naming one key or another.
assert.deepEqual(hintKeys('dd'), ['d', 'd'])
assert.deepEqual(hintKeys('gx'), ['g', 'x'])
assert.deepEqual(hintKeys('?'), ['?'])
assert.deepEqual(hintKeys(':w'), [':', 'w', '<CR>'])
assert.deepEqual(hintKeys(':skip'), [':', 's', 'k', 'i', 'p', '<CR>'])
assert.deepEqual(hintKeys('Enter'), ['<CR>'])
assert.deepEqual(hintKeys('Ctrl-c'), ['<C-c>'])
for (const key of ['jk', 'hjkl', 'hl', '[ ]', 'yy dd p', 'Alt-j/k', ''])
  assert.equal(hintKeys(key), null, key)

console.log('hints: ok')
