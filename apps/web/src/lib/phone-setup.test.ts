import assert from 'node:assert/strict'
import {
  macroDroidBody,
  phoneSetup,
  phoneSystemOf,
  phoneSystems,
  phoneUrl,
} from './phone-setup.ts'

const origin = 'https://f.example'
assert.equal(phoneUrl(origin), 'https://f.example/api/phone-notifications')
assert.equal(macroDroidBody.split('\n').length, 3, 'app, title and text')

// Both systems send to the same place with the same header.
for (const { value } of phoneSystems) {
  const steps = phoneSetup(value, origin)
  assert.equal(
    steps.filter((s) => s.copy?.text === phoneUrl(origin)).length,
    1,
    `${value} has the address to paste`,
  )
  assert.equal(
    steps.filter((s) => s.text.includes('Authorization')).length,
    1,
    `${value} says where the token goes`,
  )
}

// MacroDroid pastes plain text; Shortcuts fills the JSON fields the server reads.
const body = (system: 'android' | 'iphone') =>
  phoneSetup(system, origin).find((s) => s.label === '內容')
assert.equal(body('android')?.copy?.text, macroDroidBody)
assert.equal(body('android')?.fields, undefined)
assert.equal(body('iphone')?.copy, undefined)
assert.deepEqual(
  body('iphone')?.fields?.map((f) => f.name),
  ['app', 'title', 'text'],
)

assert.equal(
  phoneSystemOf(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1',
  ),
  'iphone',
)
assert.equal(
  phoneSystemOf(
    'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  ),
  'android',
)

console.log('phone-setup: ok')
