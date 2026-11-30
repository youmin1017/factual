// Run with: node --experimental-strip-types src/lib/notifications.test.ts
import assert from 'node:assert/strict'
import { whenText } from './notifications.ts'

const now = new Date(2026, 10, 30, 21, 30)
const at = (d: Date) => d.toISOString()
assert.equal(whenText(at(new Date(2026, 10, 30, 21, 29, 40)), now), '剛剛')
assert.equal(whenText(at(new Date(2026, 10, 30, 21, 5)), now), '25 分鐘前')
assert.equal(whenText(at(new Date(2026, 10, 30, 8, 5)), now), '08:05')
assert.equal(whenText(at(new Date(2026, 10, 29, 23, 50)), now), '昨天 23:50')
assert.equal(whenText(at(new Date(2026, 10, 20, 9, 0)), now), '11/20')

console.log('notifications: ok')
