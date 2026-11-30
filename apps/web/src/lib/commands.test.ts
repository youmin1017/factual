// Run with: node --experimental-strip-types src/lib/commands.test.ts
import assert from 'node:assert/strict'
import { commandsOf, completion, cycle, matchCommands } from './commands.ts'

// The reference's entries become commands; the rest are left out.
const groups = [
  {
    entries: [
      ['j k', '上下移動'],
      [':w  Ctrl-s', '儲存'],
      [':q  :wq', '離開、儲存後離開'],
      [':e!', '放棄所有未儲存的變更'],
      [':12', '跳到第 12 列'],
      [':', ':archive、:share 作用在選取的類別'],
      [':fund 3000', '撥款'],
      [':move 500 飲食', '移動'],
      [':archive :unarchive', '封存、取消封存'],
      [':fill!', '全部照目標分配'],
    ] as Array<[string, string]>,
  },
  {
    entries: [
      [':set invite / :set noinvite', '邀請設定'],
      [':approve email 備註', '核准 email'],
      [':invite 備註', '新增邀請連結'],
      [':w', '又一次儲存'],
      [':unskip 12/5', '取消略過'],
    ] as Array<[string, string]>,
  },
]
const commands = commandsOf(groups)
assert.deepEqual(
  commands.map((c) => [c.name, c.args]),
  [
    ['w', ''],
    ['q', ''],
    ['wq', ''],
    ['e!', ''],
    ['fund', '3000'],
    ['move', '500 飲食'],
    ['archive', ''],
    ['unarchive', ''],
    ['fill!', ''],
    ['set invite', ''],
    ['set noinvite', ''],
    ['approve', 'email 備註'],
    ['invite', '備註'],
    ['unskip', '12/5'],
  ],
)
assert.equal(commands[0].does, '儲存', 'the first entry of a name wins')

// Typing filters: everything, by prefix (the exact name first), then inside.
const names = (typed: string) =>
  matchCommands(commands, typed).map((c) => c.name)
assert.equal(names('').length, commands.length)
assert.deepEqual(names('w'), ['w', 'wq'])
assert.deepEqual(names('arch'), ['archive', 'unarchive'])
assert.deepEqual(names('archive'), ['archive', 'unarchive'])
assert.deepEqual(names('set '), ['set invite', 'set noinvite'])
assert.deepEqual(names('set no'), ['set noinvite'])
assert.deepEqual(names('fund 3000'), [])
assert.deepEqual(names('12'), [])
assert.deepEqual(names('  inv'), ['invite', 'set invite', 'set noinvite'])

// Choosing one: its name, with a space when arguments follow.
assert.equal(completion(commands[0]), 'w')
assert.equal(completion(commands[4]), 'fund ')

// Tab and Shift-Tab cycle, starting at either end.
assert.equal(cycle(commands, -1, 1), 0)
assert.equal(cycle(commands, -1, -1), commands.length - 1)
assert.equal(cycle(commands, commands.length - 1, 1), 0)
assert.equal(cycle(commands, 0, -1), commands.length - 1)
assert.equal(cycle([], -1, 1), -1)

console.log('commands: ok')
